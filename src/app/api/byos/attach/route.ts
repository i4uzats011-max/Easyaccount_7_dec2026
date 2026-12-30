import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { chartOfAccounts, cloudStorageConnections, db, entities, journalLines, voucherAttachments, vouchers } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { decryptSecretOrLegacy } from "@/lib/crypto";
import { recordJournalAttachmentPattern } from "@/lib/journal-attachment-ml-store";
import {
  saveFileToVpsStorage,
  uploadFileToCustomerCloud,
  type AttachmentStorageProvider,
  type ByosProvider,
} from "@/lib/byos";

async function tryLearnJournalAttachment(params: {
  tenantId: string;
  entityId: string;
  voucherId: string;
  fileNames: string[];
}) {
  try {
    const [v] = await db
      .select()
      .from(vouchers)
      .where(and(eq(vouchers.id, params.voucherId), eq(vouchers.tenant_id, params.tenantId)))
      .limit(1);
    if (!v || v.voucher_type !== "JOURNAL") return;
    const jLines = await db
      .select({
        debit: journalLines.debit,
        credit: journalLines.credit,
        gstRate: journalLines.gst_rate,
        hsnCode: journalLines.hsn_code,
        ledgerName: chartOfAccounts.name,
        glCode: chartOfAccounts.gl_code,
      })
      .from(journalLines)
      .innerJoin(chartOfAccounts, eq(journalLines.account_id, chartOfAccounts.id))
      .where(and(eq(journalLines.voucher_id, v.id), eq(journalLines.tenant_id, params.tenantId)));
    if (jLines.length === 0) return;
    for (const fName of params.fileNames) {
      await recordJournalAttachmentPattern({
        tenantId: params.tenantId,
        entityId: params.entityId,
        voucherId: v.id,
        fileName: fName,
        partyName: v.party_name || "",
        partyGstin: v.party_gstin || "",
        nature: v.voucher_sub_type || "JOURNAL",
        supplyMode: v.is_import ? "IMPORT" : Number(v.igst_amount || 0) > 0 ? "INTER" : "INTRA",
        hsnSac: jLines.find((l) => l.hsnCode)?.hsnCode || "",
        gstRate: Number(jLines.find((l) => Number(l.gstRate || 0) > 0)?.gstRate || 0),
        isRcm: Boolean(v.is_rcm),
        transactionalAmount: Number(v.total_amount || 0) - Number(v.gst_amount || 0),
        taxableAmount: Number(v.taxable_amount || 0),
        narration: v.narration || "",
        lines: jLines.map((l) => ({
          side: Number(l.debit || 0) > 0 ? "Dr" : "Cr",
          ledgerName: l.ledgerName,
          glCode: l.glCode || "",
          amount: Number(l.debit || 0) > 0 ? Number(l.debit || 0) : Number(l.credit || 0),
          gstRate: Number(l.gstRate || 0),
          hsnCode: l.hsnCode || "",
        })),
      });
    }
  } catch {
    // Best-effort ML learning must never block attachment upload
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const contentType = request.headers.get("content-type") ?? "";

  if (contentType.includes("multipart/form-data")) {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return NextResponse.json({ error: "Invalid multipart form-data upload." }, { status: 400 });
    }
    const tenantId = String(form.get("tenantId") ?? "");
    const entityId = String(form.get("entityId") ?? "");
    const voucherId = String(form.get("voucherId") ?? "");
    const provider = String(form.get("provider") ?? "VPS_SERVER") as AttachmentStorageProvider;
    const files = form.getAll("files").filter((f): f is File => f instanceof File);

    if (!tenantId || !UUID_RE.test(tenantId) || !entityId || !UUID_RE.test(entityId) || !voucherId || !UUID_RE.test(voucherId) || files.length === 0) {
      return NextResponse.json(
        { error: "Valid tenantId, entityId, voucherId UUIDs and at least one file are required" },
        { status: 400 }
      );
    }

    const access = await ensureTenantAccess(tenantId, user.id, user.email);
    if (!access || (access.role !== "MASTER_ADMIN" && !access.permissions.canCreate && !access.permissions.canAlter)) {
      return NextResponse.json({ error: "RBAC: attachment upload permission denied" }, { status: 403 });
    }
    if (access.permissions.entityId && access.permissions.entityId !== entityId) {
      return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
    }
    const [targetVoucher] = await db
      .select({ id: vouchers.id })
      .from(vouchers)
      .where(and(eq(vouchers.id, voucherId), eq(vouchers.tenant_id, tenantId), eq(vouchers.entity_id, entityId)))
      .limit(1);
    if (!targetVoucher) {
      return NextResponse.json({ error: "Voucher not found in this company" }, { status: 404 });
    }
    for (const f of files) {
      if (f.size > 25 * 1024 * 1024) {
        return NextResponse.json({ error: `File "${f.name}" exceeds 25 MB limit.` }, { status: 413 });
      }
    }

    // User chose to store directly on our VPS Server local vault
    if (provider === "VPS_SERVER") {
      const saved = [];
      for (const file of files) {
        // Dedupe so auto-linked VPS staged PDF + client Save re-upload never attach the same file twice!
        const [dupAtt] = await db
          .select()
          .from(voucherAttachments)
          .where(
            and(
              eq(voucherAttachments.tenant_id, tenantId),
              eq(voucherAttachments.voucher_id, voucherId),
              eq(voucherAttachments.file_name, file.name)
            )
          )
          .limit(1);
        if (dupAtt && Number(dupAtt.file_size || 0) === file.size) {
          saved.push(dupAtt);
          continue;
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        const stored = await saveFileToVpsStorage({
          tenantId,
          entityId,
          voucherId,
          fileName: file.name,
          bytes,
        });
        const [inserted] = await db
          .insert(voucherAttachments)
          .values({
            tenant_id: tenantId,
            entity_id: entityId,
            voucher_id: voucherId,
            provider: "VPS_SERVER",
            file_id: stored.fileId,
            file_name: file.name,
            mime_type: file.type || "application/octet-stream",
            file_size: file.size,
            folder_path: stored.relativePath,
            web_view_link: `/api/byos/file/pending`,
            verified: true,
          })
          .returning();
        const [updated] = await db
          .update(voucherAttachments)
          .set({ web_view_link: `/api/byos/file/${inserted.id}` })
          .where(eq(voucherAttachments.id, inserted.id))
          .returning();
        saved.push(updated ?? inserted);
      }
      await tryLearnJournalAttachment({
        tenantId,
        entityId,
        voucherId,
        fileNames: saved.map((s) => s.file_name),
      });
      return NextResponse.json({ ok: true, attachments: saved }, { status: 201 });
    }

    const cloudProvider: ByosProvider =
      provider === "ONEDRIVE" || provider === "DROPBOX" ? provider : "GOOGLE_DRIVE";

    const [conn] = await db
      .select()
      .from(cloudStorageConnections)
      .where(
        and(
          eq(cloudStorageConnections.tenant_id, tenantId),
          eq(cloudStorageConnections.provider, cloudProvider)
        )
      )
      .limit(1);

    const cloudAccessToken = decryptSecretOrLegacy(conn?.access_token);
    if (!cloudAccessToken) {
      return NextResponse.json(
        {
          error: `${cloudProvider} OAuth is not linked yet. Switch destination to VPS Server, link ${cloudProvider}, or paste a Direct Shareable URL.`,
        },
        { status: 400 }
      );
    }

    const [entity] = await db
      .select()
      .from(entities)
      .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
      .limit(1);
    const branchFolder = `${conn.root_folder_path}/${entity?.company_code ?? "BRANCH"}`;

    const saved = [];
    for (const file of files) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let uploaded: Awaited<ReturnType<typeof uploadFileToCustomerCloud>>;
      try {
        uploaded = await uploadFileToCustomerCloud({
          provider: cloudProvider,
          accessToken: cloudAccessToken,
          folderPath: branchFolder,
          fileName: file.name,
          mimeType: file.type || "application/octet-stream",
          bytes,
        });
      } catch (err) {
        return NextResponse.json(
          { error: err instanceof Error ? `Cloud upload failed for "${file.name}": ${err.message}` : `Cloud upload failed for "${file.name}".` },
          { status: 502 }
        );
      }

      const [row] = await db
        .insert(voucherAttachments)
        .values({
          tenant_id: tenantId,
          entity_id: entityId,
          voucher_id: voucherId,
          provider: cloudProvider,
          file_id: uploaded.fileId,
          file_name: file.name,
          mime_type: file.type || "application/octet-stream",
          file_size: file.size,
          folder_path: branchFolder,
          web_view_link: uploaded.webViewLink,
          verified: uploaded.verified,
        })
        .returning();
      saved.push(row);
    }

    await tryLearnJournalAttachment({
      tenantId,
      entityId,
      voucherId,
      fileNames: saved.map((s) => s.file_name),
    });
    return NextResponse.json({ ok: true, attachments: saved }, { status: 201 });
  }

  // JSON mode: attach N shareable cloud URLs (Google Drive / OneDrive / Dropbox / Shareable URL)
  const body = (await request.json().catch(() => null)) as {
    tenantId?: string;
    entityId?: string;
    voucherId?: string;
    attachments?: Array<{
      provider?: "GOOGLE_DRIVE" | "ONEDRIVE" | "DROPBOX" | "VPS_SERVER" | "SHARE_URL";
      fileName: string;
      mimeType?: string;
      fileSize?: number;
      webViewLink: string;
      fileId?: string;
      folderPath?: string;
    }>;
  } | null;

  if (!body?.tenantId || !UUID_RE.test(body.tenantId) || !body.entityId || !UUID_RE.test(body.entityId) || !body.voucherId || !UUID_RE.test(body.voucherId) || !body.attachments?.length) {
    return NextResponse.json(
      { error: "Valid tenantId, entityId, voucherId UUIDs and attachments[] required" },
      { status: 400 }
    );
  }

  const access = await ensureTenantAccess(body.tenantId, user.id, user.email);
  if (!access || !access.permissions.canCreate) {
    return NextResponse.json({ error: "RBAC: attachment link permission denied" }, { status: 403 });
  }
  if (access.permissions.entityId && access.permissions.entityId !== body.entityId) {
    return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
  }

  const [voucher] = await db
    .select()
    .from(vouchers)
    .where(and(eq(vouchers.id, body.voucherId), eq(vouchers.tenant_id, body.tenantId), eq(vouchers.entity_id, body.entityId)))
    .limit(1);
  if (!voucher) return NextResponse.json({ error: "Voucher not found" }, { status: 404 });

  const inserted = [];
  for (const item of body.attachments.slice(0, 25)) {
    const cleanFileName = String(item.fileName || "").trim().slice(0, 200);
    if (!cleanFileName) {
      return NextResponse.json({ error: "Attachment fileName is required" }, { status: 400 });
    }
    let validUrl = "";
    try {
      const parsedUrl = new URL(item.webViewLink);
      if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
        throw new Error("Invalid protocol");
      }
      validUrl = parsedUrl.toString();
    } catch {
      return NextResponse.json({ error: `Invalid link: ${item.webViewLink}` }, { status: 400 });
    }

    const safeProvider =
      item.provider === "GOOGLE_DRIVE" || item.provider === "ONEDRIVE" || item.provider === "DROPBOX"
        ? item.provider
        : "SHARE_URL";
    const [row] = await db
      .insert(voucherAttachments)
      .values({
        tenant_id: body.tenantId,
        entity_id: body.entityId,
        voucher_id: body.voucherId,
        provider: safeProvider,
        file_id: item.fileId ?? `ext_${crypto.randomUUID().slice(0, 12)}`,
        file_name: cleanFileName,
        mime_type: item.mimeType ?? "application/octet-stream",
        file_size:
          Number.isFinite(Number(item.fileSize)) && Number(item.fileSize) >= 0
            ? Math.round(Number(item.fileSize))
            : 0,
        folder_path: item.folderPath ?? "/Accounting_Docs/FY_2026-27",
        web_view_link: validUrl,
        verified: true,
      })
      .returning();
    inserted.push(row);
  }

  await tryLearnJournalAttachment({
    tenantId: body.tenantId,
    entityId: body.entityId,
    voucherId: body.voucherId,
    fileNames: inserted.map((s) => s.file_name),
  });
  return NextResponse.json({ ok: true, attachments: inserted }, { status: 201 });
}
