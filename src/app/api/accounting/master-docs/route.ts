import { NextResponse, connection } from "next/server";
import fs from "node:fs/promises";
import path from "node:path";
import { and, desc, eq } from "drizzle-orm";
import { chartOfAccounts, db, entities, masterDocuments, partyProfiles } from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";
import { requireSessionUser } from "@/lib/auth/server";
import { getVpsStorageRoot, saveFileToVpsStorage } from "@/lib/byos";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_FILE_BYTES = 15 * 1024 * 1024; // 15 MB per file
const ALLOWED_EXT_RE = /\.(pdf|png|jpe?g|webp|gif|doc|docx|xls|xlsx|csv|txt|xml|json)$/i;
const ALLOWED_MIME_RE =
  /^(application\/pdf|image\/(png|jpe?g|webp|gif)|text\/(plain|csv|xml)|application\/(json|xml|msword|vnd\.openxmlformats-officedocument\.wordprocessingml\.document|vnd\.ms-excel|vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet|octet-stream))$/i;

function normalizeMasterKind(raw: string): "LEDGER" | "PARTY" | null {
  const up = raw.trim().toUpperCase();
  if (up === "LEDGER" || up === "PARTY") return up;
  return null;
}

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId") || "";
  const masterKind = normalizeMasterKind(url.searchParams.get("masterKind") || "LEDGER");
  const masterId = url.searchParams.get("masterId") || "";

  if (!UUID_RE.test(tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  }
  if (!masterKind || !UUID_RE.test(masterId)) {
    return NextResponse.json({ error: "Valid masterKind (LEDGER|PARTY) and masterId UUID required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  await ensureErpSchemaReady();

  // Verify the master record belongs to this tenant (and branch if restricted)
  let masterEntityId: string | null = null;
  if (masterKind === "LEDGER") {
    const [acc] = await db
      .select({ id: chartOfAccounts.id, entity_id: chartOfAccounts.entity_id })
      .from(chartOfAccounts)
      .where(and(eq(chartOfAccounts.id, masterId), eq(chartOfAccounts.tenant_id, tenantId)))
      .limit(1);
    if (!acc) return NextResponse.json({ error: "Ledger not found in tenant" }, { status: 404 });
    masterEntityId = acc.entity_id;
  } else {
    const [party] = await db
      .select({ id: partyProfiles.id, entity_id: partyProfiles.entity_id })
      .from(partyProfiles)
      .where(and(eq(partyProfiles.id, masterId), eq(partyProfiles.tenant_id, tenantId)))
      .limit(1);
    if (!party) return NextResponse.json({ error: "Party not found in tenant" }, { status: 404 });
    masterEntityId = party.entity_id;
  }

  if (access.permissions.entityId && masterEntityId && access.permissions.entityId !== masterEntityId) {
    return NextResponse.json({ error: "RBAC: restricted to another branch/company." }, { status: 403 });
  }

  const rows = await db
    .select({
      id: masterDocuments.id,
      tenant_id: masterDocuments.tenant_id,
      entity_id: masterDocuments.entity_id,
      master_kind: masterDocuments.master_kind,
      master_id: masterDocuments.master_id,
      doc_label: masterDocuments.doc_label,
      file_name: masterDocuments.file_name,
      mime_type: masterDocuments.mime_type,
      file_size: masterDocuments.file_size,
      provider: masterDocuments.provider,
      uploaded_by: masterDocuments.uploaded_by,
      created_at: masterDocuments.created_at,
    })
    .from(masterDocuments)
    .where(
      and(
        eq(masterDocuments.tenant_id, tenantId),
        eq(masterDocuments.master_kind, masterKind),
        eq(masterDocuments.master_id, masterId)
      )
    )
    .orderBy(desc(masterDocuments.created_at));

  return NextResponse.json({
    ok: true,
    documents: rows.map((r) => ({
      ...r,
      url: `/api/accounting/master-docs/${r.id}`,
    })),
  });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const formData = await request.formData().catch(() => null);
  if (!formData) {
    return NextResponse.json({ error: "multipart/form-data payload required" }, { status: 400 });
  }

  const tenantId = String(formData.get("tenantId") ?? "").trim();
  const rawEntityId = String(formData.get("entityId") ?? "").trim();
  const masterKind = normalizeMasterKind(String(formData.get("masterKind") ?? "LEDGER"));
  const masterId = String(formData.get("masterId") ?? "").trim();
  const rawLabel = String(formData.get("docLabel") ?? "").trim().slice(0, 120);

  if (!UUID_RE.test(tenantId) || !masterKind || !UUID_RE.test(masterId)) {
    return NextResponse.json(
      { error: "Valid tenantId, masterKind (LEDGER|PARTY), and masterId UUID required" },
      { status: 400 }
    );
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (
    access.role !== "MASTER_ADMIN" &&
    !access.permissions.canCreate &&
    !access.permissions.canAlter
  ) {
    return NextResponse.json({ error: "RBAC: permission denied to upload master documents." }, { status: 403 });
  }
  await ensureErpSchemaReady();

  // Verify target master belongs to tenant and resolve entity_id + display name
  let resolvedEntityId: string | null = null;
  let masterDisplayName = masterId;
  if (masterKind === "LEDGER") {
    const [acc] = await db
      .select({ id: chartOfAccounts.id, entity_id: chartOfAccounts.entity_id, name: chartOfAccounts.name })
      .from(chartOfAccounts)
      .where(and(eq(chartOfAccounts.id, masterId), eq(chartOfAccounts.tenant_id, tenantId)))
      .limit(1);
    if (!acc) return NextResponse.json({ error: "Ledger not found in tenant" }, { status: 404 });
    resolvedEntityId = acc.entity_id;
    masterDisplayName = acc.name;
  } else {
    const [party] = await db
      .select({ id: partyProfiles.id, entity_id: partyProfiles.entity_id, name: partyProfiles.name })
      .from(partyProfiles)
      .where(and(eq(partyProfiles.id, masterId), eq(partyProfiles.tenant_id, tenantId)))
      .limit(1);
    if (!party) return NextResponse.json({ error: "Party not found in tenant" }, { status: 404 });
    resolvedEntityId = party.entity_id;
    masterDisplayName = party.name;
  }

  if (!resolvedEntityId && rawEntityId && UUID_RE.test(rawEntityId)) {
    const [ent] = await db
      .select({ id: entities.id })
      .from(entities)
      .where(and(eq(entities.id, rawEntityId), eq(entities.tenant_id, tenantId)))
      .limit(1);
    if (ent) resolvedEntityId = ent.id;
  }

  if (access.permissions.entityId && resolvedEntityId && access.permissions.entityId !== resolvedEntityId) {
    return NextResponse.json({ error: "RBAC: restricted to another branch/company." }, { status: 403 });
  }

  const collectedFiles: File[] = [];
  const multi = formData.getAll("files");
  for (const item of multi) {
    if (item instanceof File && item.size > 0) collectedFiles.push(item);
  }
  const single = formData.get("file");
  if (single instanceof File && single.size > 0) collectedFiles.push(single);

  if (collectedFiles.length === 0) {
    return NextResponse.json({ error: "Please attach at least one non-empty file." }, { status: 400 });
  }
  if (collectedFiles.length > 20) {
    return NextResponse.json({ error: "Upload at most 20 files at once." }, { status: 400 });
  }

  const createdDocs: Array<Record<string, unknown>> = [];
  for (const file of collectedFiles) {
    if (file.size > MAX_FILE_BYTES) {
      return NextResponse.json(
        { error: `File "${file.name}" exceeds 15 MB limit.` },
        { status: 400 }
      );
    }
    const cleanFileName = (file.name || "document.pdf").replace(/[\r\n"/\\]/g, "_").trim().slice(0, 180) || "document";
    const mime = (file.type || "application/octet-stream").toLowerCase().trim();
    if (!ALLOWED_EXT_RE.test(cleanFileName) || !ALLOWED_MIME_RE.test(mime)) {
      return NextResponse.json(
        { error: `File type not allowed for "${cleanFileName}". Allowed: PDF, Images, Word, Excel, CSV, TXT, XML, JSON.` },
        { status: 400 }
      );
    }
    const docLabel =
      rawLabel ||
      cleanFileName.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim().slice(0, 100) ||
      "KYC Document";

    const bytes = new Uint8Array(await file.arrayBuffer());
    const stored = await saveFileToVpsStorage({
      tenantId,
      entityId: resolvedEntityId || "shared",
      voucherId: `master_${masterKind.toLowerCase()}_${masterId}`,
      fileName: cleanFileName,
      bytes,
    });

    const [inserted] = await db
      .insert(masterDocuments)
      .values({
        tenant_id: tenantId,
        entity_id: resolvedEntityId,
        master_kind: masterKind,
        master_id: masterId,
        doc_label: docLabel,
        file_name: cleanFileName,
        mime_type: mime,
        file_size: bytes.byteLength,
        provider: "VPS_SERVER",
        storage_path: stored.relativePath,
        uploaded_by: user.email || user.id,
      })
      .returning({
        id: masterDocuments.id,
        tenant_id: masterDocuments.tenant_id,
        entity_id: masterDocuments.entity_id,
        master_kind: masterDocuments.master_kind,
        master_id: masterDocuments.master_id,
        doc_label: masterDocuments.doc_label,
        file_name: masterDocuments.file_name,
        mime_type: masterDocuments.mime_type,
        file_size: masterDocuments.file_size,
        provider: masterDocuments.provider,
        uploaded_by: masterDocuments.uploaded_by,
        created_at: masterDocuments.created_at,
      });

    await appendTamperEvidentAuditLog({
      tenantId,
      entityId: resolvedEntityId,
      actorUserId: user.id,
      actorEmail: user.email || "",
      action: "MASTER_DOC_ADDED",
      resourceType: masterKind === "LEDGER" ? "chart_of_accounts" : "party_profiles",
      resourceId: masterId,
      partyName: masterDisplayName,
      summary: `Attached "${docLabel}" (${cleanFileName}) to ${masterKind === "LEDGER" ? "Ledger" : "Party"} "${masterDisplayName}"`,
      after: {
        documentId: inserted.id,
        docLabel,
        fileName: cleanFileName,
        fileSize: bytes.byteLength,
        mimeType: mime,
        storageProvider: "VPS_SERVER",
      },
    });

    createdDocs.push({
      ...inserted,
      url: `/api/accounting/master-docs/${inserted.id}`,
    });
  }

  return NextResponse.json({ ok: true, documents: createdDocs }, { status: 201 });
}

export async function DELETE(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId") || "";
  const id = url.searchParams.get("id") || "";
  if (!UUID_RE.test(tenantId) || !UUID_RE.test(id)) {
    return NextResponse.json({ error: "Valid tenantId and id UUID required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (
    access.role !== "MASTER_ADMIN" &&
    !access.permissions.canDelete &&
    !access.permissions.canAlter
  ) {
    return NextResponse.json(
      { error: "RBAC: delete or alter authority required to remove master documents." },
      { status: 403 }
    );
  }
  await ensureErpSchemaReady();

  const [existing] = await db
    .select()
    .from(masterDocuments)
    .where(and(eq(masterDocuments.id, id), eq(masterDocuments.tenant_id, tenantId)))
    .limit(1);

  if (!existing) {
    return NextResponse.json({ error: "Document not found" }, { status: 404 });
  }
  if (access.permissions.entityId && existing.entity_id && access.permissions.entityId !== existing.entity_id) {
    return NextResponse.json({ error: "RBAC: restricted to another branch/company." }, { status: 403 });
  }

  await db
    .delete(masterDocuments)
    .where(and(eq(masterDocuments.id, id), eq(masterDocuments.tenant_id, tenantId)));

  // Safely unlink disk file strictly inside VPS storage root
  if (existing.provider === "VPS_SERVER" && existing.storage_path) {
    const root = getVpsStorageRoot();
    const cleaned = existing.storage_path.replace(/^\/+/, "");
    const absFile = path.resolve(/*turbopackIgnore: true*/ root, ...cleaned.split("/"));
    if (absFile.startsWith(root + path.sep)) {
      await fs.unlink(absFile).catch(() => {});
    }
  }

  await appendTamperEvidentAuditLog({
    tenantId,
    entityId: existing.entity_id,
    actorUserId: user.id,
    actorEmail: user.email || "",
    action: "MASTER_DOC_REMOVED",
    resourceType: existing.master_kind === "LEDGER" ? "chart_of_accounts" : "party_profiles",
    resourceId: existing.master_id,
    summary: `Removed document "${existing.doc_label}" (${existing.file_name}) from ${existing.master_kind === "LEDGER" ? "Ledger" : "Party"}`,
    before: {
      documentId: existing.id,
      docLabel: existing.doc_label,
      fileName: existing.file_name,
      fileSize: existing.file_size,
      mimeType: existing.mime_type,
      uploadedBy: existing.uploaded_by,
      uploadedAt: existing.created_at,
    },
  });

  return NextResponse.json({ ok: true, deletedId: id });
}
