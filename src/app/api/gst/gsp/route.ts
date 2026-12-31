import { NextResponse } from "next/server";
import crypto from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, entities, voucherAttachments, vouchers } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";
import { requireSessionUser } from "@/lib/auth/server";
import { saveFileToVpsStorage } from "@/lib/byos";
import { decryptSecret } from "@/lib/crypto";
import {
  getCachedUdyamProfile,
  recordGstinStatusSnapshot,
  saveCachedUdyamProfile,
} from "@/lib/gstin-status-history";
import { buildNicEwayBillPayload, callGstinApi } from "@/lib/gst";
import { runWithGstApiContext } from "@/lib/gst-api-usage";
import {
  getVerifiedStaticPortalCacheMap,
  persistGstinProfileToCacheDb,
  persistLedgerSnapshotToHubDb,
  persistPortalReturnRowsToDb,
  persistVoucherEinvoiceOrEwbToDb,
} from "@/lib/gst-portal-persist";
import {
  buildNicEinvoiceV11Payload,
  extractEinvoiceFromResponse,
  extractEwbFromResponse,
  isValidNicTransporterId,
  isValidNicVehicleNo,
  parseNicGspError,
  resolveNicStateCode,
  sanitizeNicDocNo,
  sanitizeNicVehicleNo,
  todayDmyIst as nicTodayDmyIst,
  toDmyDateIst,
  validateEinvoicePreflight,
  validateEwayPreflight,
} from "@/lib/nic-eway-einvoice";
import { calculatePinToPinDistance } from "@/lib/pincode-distance";
import { extractPincodeFromText, isValidIndianPincode, normalizePincode } from "@/lib/pincode-utils";
import { checkPeriodAgainstMinGst } from "@/lib/gst-reg-date";
import { resolveEntityGstRegistrationDate } from "@/lib/gst-reg-date-server";
import { logSystemErrorSafe } from "@/lib/system-error-log";

function currentGstRetPeriod(): string {
  const now = new Date(Date.now() + 330 * 60_000);
  return `${String(now.getUTCMonth() + 1).padStart(2, "0")}${now.getUTCFullYear()}`;
}

function currentIndianFy(): string {
  const now = new Date(Date.now() + 330 * 60_000);
  const yr = now.getUTCMonth() >= 3 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
  return `${yr}-${String((yr + 1) % 100).padStart(2, "0")}`;
}

function todayDmyIst(): string {
  const ist = new Date(Date.now() + 5.5 * 3600 * 1000);
  return `${String(ist.getUTCDate()).padStart(2, "0")}/${String(ist.getUTCMonth() + 1).padStart(2, "0")}/${ist.getUTCFullYear()}`;
}

function extractGspPdfBase64(data: unknown): string {
  if (!data || typeof data !== "object") return "";
  const rec = data as Record<string, unknown>;
  const inner = rec.data && typeof rec.data === "object" ? (rec.data as Record<string, unknown>) : null;
  const raw = String(
    rec.pdf_base64 ?? rec.pdfBase64 ?? rec.pdf ?? inner?.pdf_base64 ?? inner?.pdfBase64 ?? inner?.pdf ?? ""
  ).trim();
  return raw.replace(/^data:application\/pdf;base64,/i, "").trim();
}

async function persistOfficialEwbPdfToDb(params: {
  tenantId: string;
  entityId: string;
  voucherId: string;
  ewayBillNo: string;
  printType: "regular" | "detailed";
  pdfBase64: string;
  actorUserId: string;
  actorEmail: string;
  restrictedEntityId?: string | null;
}): Promise<{ id: string; url: string; fileName: string; fileSize: number } | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(params.voucherId)) {
    return null;
  }
  const cleanB64 = params.pdfBase64.replace(/^data:application\/pdf;base64,/i, "").trim();
  if (!cleanB64) return null;
  const bytes = Buffer.from(cleanB64, "base64");
  if (bytes.length < 64 || bytes.length > 15 * 1024 * 1024) return null;
  // Require valid PDF header (%PDF) so we never save HTML/JSON error text as an official E-Way Bill PDF
  if (bytes.subarray(0, 4).toString("ascii") !== "%PDF") return null;

  const [vch] = await db
    .select({
      id: vouchers.id,
      tenant_id: vouchers.tenant_id,
      entity_id: vouchers.entity_id,
      voucher_number: vouchers.voucher_number,
      party_name: vouchers.party_name,
    })
    .from(vouchers)
    .where(and(eq(vouchers.id, params.voucherId), eq(vouchers.tenant_id, params.tenantId)))
    .limit(1);
  if (!vch) return null;
  if (params.restrictedEntityId && params.restrictedEntityId !== vch.entity_id) return null;

  const safeEwb = params.ewayBillNo.replace(/[^0-9A-Za-z_-]/g, "") || "EWB";
  const fileName = `Official_NIC_EWB_${safeEwb}_${params.printType}.pdf`;
  const stored = await saveFileToVpsStorage({
    tenantId: vch.tenant_id,
    entityId: vch.entity_id,
    voucherId: vch.id,
    fileName,
    bytes,
  });

  const [existing] = await db
    .select({ id: voucherAttachments.id })
    .from(voucherAttachments)
    .where(
      and(
        eq(voucherAttachments.voucher_id, vch.id),
        eq(voucherAttachments.tenant_id, vch.tenant_id),
        eq(voucherAttachments.provider, "VPS_SERVER"),
        eq(voucherAttachments.file_name, fileName)
      )
    )
    .limit(1);

  let attId = existing?.id || crypto.randomUUID();
  const webViewLink = `/api/byos/file/${attId}`;
  if (existing) {
    await db
      .update(voucherAttachments)
      .set({
        file_id: stored.fileId,
        mime_type: "application/pdf",
        file_size: bytes.length,
        folder_path: stored.relativePath,
        web_view_link: webViewLink,
        verified: true,
        link_source: "SYSTEM",
        created_at: new Date(),
      })
      .where(eq(voucherAttachments.id, attId));
  } else {
    await db.insert(voucherAttachments).values({
      id: attId,
      tenant_id: vch.tenant_id,
      entity_id: vch.entity_id,
      voucher_id: vch.id,
      provider: "VPS_SERVER",
      file_id: stored.fileId,
      file_name: fileName,
      mime_type: "application/pdf",
      file_size: bytes.length,
      folder_path: stored.relativePath,
      web_view_link: webViewLink,
      verified: true,
      link_source: "SYSTEM",
    });
  }

  await appendTamperEvidentAuditLog({
    tenantId: vch.tenant_id,
    entityId: vch.entity_id,
    actorUserId: params.actorUserId,
    actorEmail: params.actorEmail,
    action: "OFFICIAL_EWB_PDF_SAVED",
    resourceType: "voucher_attachments",
    resourceId: vch.id,
    voucherNumber: vch.voucher_number,
    partyName: vch.party_name,
    summary: `Saved official NIC portal E-Way Bill PDF (${fileName}, ${bytes.length} bytes) in VPS storage & DB`,
    after: {
      attachmentId: attId,
      ewayBillNo: safeEwb,
      printType: params.printType,
      fileName,
      fileSize: bytes.length,
      url: webViewLink,
    },
  });

  return { id: attId, url: webViewLink, fileName, fileSize: bytes.length };
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body.action !== "string") {
    return NextResponse.json({ error: "action is required" }, { status: 400 });
  }

  // Load persisted entity GST & E-Way Bill credentials automatically when entityId is supplied
  let savedGstin = "";
  let savedEwayUser = "";
  let savedEwayPass = "";
  let savedEwayApiKey = "";
  let savedGstPortalUsername = "";
  let savedEntityPincode = "";
  let savedEntityAddress = "";
  let savedEntityName = "";
  let savedEntityBranch = "";
  const isMutatingGspAction =
    /(file|save|cancel|generate|from_irn|reconcile_start|offset|evc|reset|disconnect|update_part|update_vehicle|update_transporter|multivehicle|extend|reject|close|verify_otp|request_otp|add_entries|create|submit|apply|transfer)/i.test(
      body.action
    );
  const testMode = body.testMode !== false; // true = sandbox test mode; pass false explicitly for live GSTN portal

  let loadedAuthorizedEntity = false;
  let loadedEntityId = "";
  let loadedTenantId = "";
  let loadedRestrictedEntityId: string | null = null;
  let loadedEntityFlags: Record<string, unknown> = {};
  if (typeof body.entityId === "string" && body.entityId) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.entityId)) {
      return NextResponse.json({ error: "Valid entityId UUID required" }, { status: 400 });
    }
    const [ent] = await db
      .select()
      .from(entities)
      .where(eq(entities.id, body.entityId))
      .limit(1);
    if (!ent) {
      return NextResponse.json({ error: "Requested entity not found" }, { status: 404 });
    }
    const access = await ensureTenantAccess(ent.tenant_id, user.id, user.email);
    if (!access) {
      return NextResponse.json({ error: "Forbidden: no access to requested entity" }, { status: 403 });
    }
    if (access.permissions.entityId && access.permissions.entityId !== ent.id) {
      return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
    }
    if (isMutatingGspAction && !access.permissions.canPost && access.role !== "MASTER_ADMIN") {
      return NextResponse.json(
        { error: "RBAC: posting authority required for GST/E-Way Portal filing or cancellation actions" },
        { status: 403 }
      );
    }
    loadedAuthorizedEntity = true;
    loadedEntityId = ent.id;
    loadedTenantId = ent.tenant_id;
    loadedRestrictedEntityId = access.permissions.entityId || null;
    savedGstin = ent.gstin ?? "";
    savedEwayUser = ent.eway_username ?? "";
    savedEwayPass = decryptSecret(ent.eway_password_enc);
    savedEwayApiKey = decryptSecret(ent.eway_api_key_enc);
    try {
      const parsedFlags = JSON.parse(ent.feature_flags || "{}") as Record<string, unknown>;
      loadedEntityFlags = parsedFlags && typeof parsedFlags === "object" ? parsedFlags : {};
      if (typeof parsedFlags.gstPortalUsername === "string") {
        savedGstPortalUsername = parsedFlags.gstPortalUsername.trim();
      }
    } catch {
      loadedEntityFlags = {};
      savedGstPortalUsername = "";
    }
    savedEntityPincode = normalizePincode(ent.pincode || extractPincodeFromText(ent.address) || extractPincodeFromText(ent.branch_name));
    savedEntityAddress = ent.address || ent.branch_name || "";
    savedEntityName = ent.name || "";
    savedEntityBranch = ent.branch_name || "";
  }
  if (!testMode && !loadedAuthorizedEntity) {
    return NextResponse.json(
      { error: "Valid authorized entityId is required for live GSTN / E-Way portal actions." },
      { status: 400 }
    );
  }

  const rawBodyGstin = String(
    body.gstin ?? (body.supplyType === "I" ? body.toGstin : body.fromGstin) ?? ""
  ).trim().toUpperCase();
  const cleanSavedGstin = savedGstin.trim().toUpperCase();
  const effectiveGstin = /^[0-9A-Z]{15}$/.test(rawBodyGstin)
    ? rawBodyGstin
    : /^[0-9A-Z]{15}$/.test(cleanSavedGstin)
      ? cleanSavedGstin
      : rawBodyGstin || cleanSavedGstin || (testMode ? "00AAAAA0000A1ZT" : "");
  const effectiveUser = String(body.gstinUsername ?? (savedEwayUser || (testMode ? "nic_api_user" : "")));
  const effectivePass = String(body.password ?? (savedEwayPass || (testMode ? "nic_api_pass" : "")));
  const effectiveApiKey =
    typeof body.ewayApiKey === "string" && body.ewayApiKey.trim()
      ? body.ewayApiKey.trim()
      : savedEwayApiKey || undefined;
  const usedSavedCredentials = Boolean(savedEwayUser || savedEwayPass || savedEwayApiKey);

  // Enforce GST Registration Date (and GST / GSTR-2B launch dates) before any period-based portal fetch
  const guardReturnPeriod = async (returnKind: string, retPeriod: string): Promise<NextResponse | null> => {
    const cleanP = String(retPeriod || "").trim();
    if (!/^(0[1-9]|1[0-2])\d{4}$/.test(cleanP)) return null;
    const { regDateIso } = await resolveEntityGstRegistrationDate({
      entityId: loadedAuthorizedEntity ? loadedEntityId : null,
      gstin: effectiveGstin,
      existingFlags: loadedAuthorizedEntity ? loadedEntityFlags : null,
      allowLookup: !testMode && loadedAuthorizedEntity && /^[0-9A-Z]{15}$/.test(effectiveGstin),
    });
    const chk = checkPeriodAgainstMinGst(cleanP, returnKind, regDateIso);
    if (!chk.allowed) {
      return NextResponse.json(
        {
          action: body.action,
          retPeriod: cleanP,
          gstin: effectiveGstin,
          error: chk.reason,
          skippedBeforeRegDate: true,
          gstRegistrationDate: regDateIso || undefined,
          minAllowedPeriod: chk.minMmYyyy,
          regDateSource: chk.source,
        },
        { status: 400 }
      );
    }
    return null;
  };

  const guardStaticReturnCache = async (
    returnKind: "GSTR1" | "GSTR2B" | "GSTR3B",
    retPeriod: string
  ): Promise<NextResponse | null> => {
    if (testMode || !/^(0[1-9]|1[0-2])\d{4}$/.test(retPeriod)) return null;
    const pMm = Number(retPeriod.slice(0, 2));
    const pYy = Number(retPeriod.slice(2, 6));
    const istNow = new Date(Date.now() + 5.5 * 3600 * 1000);
    const todayIso = `${istNow.getUTCFullYear()}-${String(istNow.getUTCMonth() + 1).padStart(2, "0")}-${String(istNow.getUTCDate()).padStart(2, "0")}`;
    if (returnKind === "GSTR2B") {
      const nextY = pMm === 12 ? pYy + 1 : pYy;
      const nextM = pMm === 12 ? 1 : pMm + 1;
      const genIso = `${nextY}-${String(nextM).padStart(2, "0")}-14`;
      if (todayIso < genIso) {
        return NextResponse.json({
          ok: true,
          action: body.action,
          retPeriod,
          gstin: effectiveGstin,
          testMode,
          apiCallSkipped: true,
          notGeneratedYet: true,
          message: `GSTR-2B for ${retPeriod} is not generated yet (available from 14/${String(nextM).padStart(2, "0")}/${nextY}) — API call blocked to save credits.`,
          dbSaved: { persisted: false, cached: false, skipped: true, returnType: returnKind, retPeriod },
          status: 200,
        });
      }
    }
    if (returnKind === "GSTR3B") {
      const lastDay = new Date(Date.UTC(pYy, pMm, 0)).getUTCDate();
      const monthEndIso = `${pYy}-${String(pMm).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
      if (todayIso <= monthEndIso) {
        return NextResponse.json({
          ok: true,
          action: body.action,
          retPeriod,
          gstin: effectiveGstin,
          testMode,
          apiCallSkipped: true,
          notGeneratedYet: true,
          message: `GSTR-3B for ${retPeriod} opens after ${String(lastDay).padStart(2, "0")}/${String(pMm).padStart(2, "0")}/${pYy} — API call blocked to save credits.`,
          dbSaved: { persisted: false, cached: false, skipped: true, returnType: returnKind, retPeriod },
          status: 200,
        });
      }
    }
    if (body.forceRefetch !== true && loadedAuthorizedEntity && loadedTenantId && loadedEntityId) {
      const cacheMap = await getVerifiedStaticPortalCacheMap(loadedTenantId, loadedEntityId);
      if (cacheMap[returnKind].includes(retPeriod)) {
        return NextResponse.json({
          ok: true,
          action: body.action,
          retPeriod,
          gstin: effectiveGstin,
          testMode,
          cached: true,
          apiCallSkipped: true,
          message: `✓ ${returnKind} Processed — No new data found (SHA-256 intact, API call skipped)`,
          dbSaved: { persisted: true, cached: true, returnType: returnKind, retPeriod },
          status: 200,
        });
      }
    }
    return null;
  };

  const executeGspSwitch = async (): Promise<NextResponse> => {
  switch (body.action) {
    case "ewaybill_generate": {
      const isInward = body.supplyType === "I";
      const subSupplyTypeStr = String(body.subSupplyType ?? "1");
      const allowedDocTypes = new Set(["INV", "CHL", "BIL", "BOE", "CNT", "OTH"]);
      const rawDocType = String(body.docType ?? "INV").trim().toUpperCase();
      const docType = (allowedDocTypes.has(rawDocType) ? rawDocType : "INV") as
        | "INV"
        | "CHL"
        | "BIL"
        | "BOE"
        | "CNT"
        | "OTH";
      const isBoeDoc = docType === "BOE" || subSupplyTypeStr === "2";
      const rawDocNoCandidate = isBoeDoc
        ? String(body.boeNo ?? body.docNo ?? (testMode ? `BOE-${Date.now().toString().slice(-6)}` : ""))
        : String(body.docNo ?? (testMode ? `INV-${Date.now().toString().slice(-5)}` : ""));
      const rawDocDateCandidate = isBoeDoc
        ? String(body.boeDate ?? body.docDate ?? nicTodayDmyIst())
        : String(body.docDate ?? nicTodayDmyIst());
      const docNo = sanitizeNicDocNo(rawDocNoCandidate);
      const docDate = toDmyDateIst(rawDocDateCandidate);

      const rawFromPin =
        normalizePincode(body.fromPincode as string | number | undefined) ||
        extractPincodeFromText(typeof body.fromAddr1 === "string" ? body.fromAddr1 : "") ||
        (!isInward ? savedEntityPincode : "");
      const rawToPin =
        normalizePincode(body.toPincode as string | number | undefined) ||
        extractPincodeFromText(typeof body.toAddr1 === "string" ? body.toAddr1 : "") ||
        (isInward ? savedEntityPincode : "");

      const fromPinValid = isValidIndianPincode(rawFromPin);
      const toPinValid = isValidIndianPincode(rawToPin);

      let calculatedDistance: Awaited<ReturnType<typeof calculatePinToPinDistance>> | null = null;
      if (fromPinValid && toPinValid) {
        calculatedDistance = await calculatePinToPinDistance(rawFromPin, rawToPin, {
          bypassCache: Boolean(body.recalculateDistance),
        });
      }

      const requestedDist = Number(body.transDistance);
      let resolvedDistance =
        Number.isFinite(requestedDist) && requestedDist > 0 && !body.recalculateDistance
          ? Math.min(4000, Math.round(requestedDist))
          : calculatedDistance?.ok
            ? Math.min(4000, calculatedDistance.distanceKm)
            : 0;

      const effectiveFromGstin = String(body.fromGstin ?? (isInward ? "URP" : effectiveGstin)).trim().toUpperCase();
      const effectiveToGstin = String(body.toGstin ?? (isInward ? effectiveGstin : "URP")).trim().toUpperCase();
      const resolvedFromState = resolveNicStateCode({
        explicitCode: body.fromStateCode as number | string | undefined,
        gstin: effectiveFromGstin,
        pincode: rawFromPin,
        isImportOrigin: subSupplyTypeStr === "2" || docType === "BOE",
      });
      const resolvedToState = resolveNicStateCode({
        explicitCode: body.toStateCode as number | string | undefined,
        gstin: effectiveToGstin,
        pincode: rawToPin,
        isForeign: subSupplyTypeStr === "3" && (!effectiveToGstin || effectiveToGstin === "URP"),
      });
      const resolvedActFromState =
        resolveNicStateCode({
          explicitCode: body.actFromStateCode as number | string | undefined,
          pincode: rawFromPin,
          gstin: effectiveFromGstin,
        }) || resolvedFromState;
      const resolvedActToState =
        resolveNicStateCode({
          explicitCode: body.actToStateCode as number | string | undefined,
          pincode: rawToPin,
          gstin: effectiveToGstin,
        }) || resolvedToState;
      const resolvedFromAddr1 =
        typeof body.fromAddr1 === "string" && body.fromAddr1.trim()
          ? body.fromAddr1
          : !isInward && savedEntityAddress
            ? savedEntityAddress
            : "";
      const resolvedToAddr1 =
        typeof body.toAddr1 === "string" && body.toAddr1.trim()
          ? body.toAddr1
          : isInward && savedEntityAddress
            ? savedEntityAddress
            : "";
      const resolvedFromPlace =
        (typeof body.fromPlace === "string" && body.fromPlace.trim()) ||
        calculatedDistance?.fromPlace ||
        (!isInward ? savedEntityBranch : "") ||
        "";
      const resolvedToPlace =
        (typeof body.toPlace === "string" && body.toPlace.trim()) ||
        calculatedDistance?.toPlace ||
        (isInward ? savedEntityBranch : "") ||
        "";
      const rawModeStr = String(body.transMode ?? "").trim();
      const isModeNotApplicable = rawModeStr === "" || rawModeStr === "0" || rawModeStr.toUpperCase() === "NA";
      const resolvedTransMode = (["1", "2", "3", "4"].includes(rawModeStr)
        ? rawModeStr
        : "1") as "1" | "2" | "3" | "4";
      const cleanTransId = String(body.transporterId ?? "").trim().toUpperCase();
      const partAOnlyRequested = Boolean(body.partAOnly === true || (isModeNotApplicable && body.transMode !== undefined));
      const rawVeh = sanitizeNicVehicleNo(
        String(body.vehicleNo ?? (testMode && !cleanTransId && !partAOnlyRequested ? "MH01AB1234" : ""))
      );
      const cleanTransName = String(body.transporterName ?? "").trim();
      const cleanTransDocNo = String(body.transDocNo ?? "").trim();
      const cleanTransDocDate = cleanTransDocNo && body.transDocDate ? String(body.transDocDate) : undefined;
      const isPartAOnlyWithTransId = Boolean(
        partAOnlyRequested ||
          (cleanTransId && !rawVeh && (!cleanTransDocNo || resolvedTransMode === "1"))
      );
      const cleanVeh = isPartAOnlyWithTransId ? "" : rawVeh;
      const rawSubSupplyDesc = typeof body.subSupplyDesc === "string" ? body.subSupplyDesc.trim() : undefined;

      if (!testMode && partAOnlyRequested && (!cleanTransId || !isValidNicTransporterId(cleanTransId))) {
        return NextResponse.json(
          {
            error: "Enter a valid 15-char Transporter ID / GSTIN to generate an E-Way Bill without Vehicle No. (Part-A Only).",
          },
          { status: 400 }
        );
      }

      if (!testMode && (!effectiveGstin || !effectiveUser || !effectivePass)) {
        return NextResponse.json(
          {
            error: "Save your NIC / GSP E-Way Bill API Username & Password once to generate live E-Way Bills.",
            needsCredentials: true,
          },
          { status: 400 }
        );
      }

      const makePayload = (dist: number) =>
        buildNicEwayBillPayload({
          supplyType: isInward ? "I" : "O",
          subSupplyType: subSupplyTypeStr,
          subSupplyDesc: rawSubSupplyDesc,
          docType,
          docNo: docNo || `INV-${Date.now().toString().slice(-5)}`,
          docDate,
          fromGstin: effectiveFromGstin || effectiveGstin,
          fromTrdName: String(body.fromTrdName ?? (!isInward && savedEntityName ? savedEntityName : "Sender Enterprise")),
          fromAddr1: resolvedFromAddr1 || undefined,
          fromAddr2: typeof body.fromAddr2 === "string" ? body.fromAddr2 : undefined,
          fromPlace: resolvedFromPlace || undefined,
          fromPincode: fromPinValid ? Number(rawFromPin) : undefined,
          fromStateCode: resolvedFromState,
          actFromStateCode: resolvedActFromState,
          toGstin: effectiveToGstin || effectiveGstin,
          toTrdName: String(body.toTrdName ?? (isInward && savedEntityName ? savedEntityName : "Recipient Enterprise")),
          toAddr1: resolvedToAddr1 || undefined,
          toAddr2: typeof body.toAddr2 === "string" ? body.toAddr2 : undefined,
          toPlace: resolvedToPlace || undefined,
          toPincode: toPinValid ? Number(rawToPin) : undefined,
          toStateCode: resolvedToState,
          actToStateCode: resolvedActToState,
          transactionType: ([1, 2, 3, 4].includes(Number(body.transactionType))
            ? Number(body.transactionType)
            : 1) as 1 | 2 | 3 | 4,
          transMode: isPartAOnlyWithTransId ? "" : resolvedTransMode,
          partAOnly: isPartAOnlyWithTransId,
          transDistance: dist,
          transporterId: cleanTransId || undefined,
          transporterName: cleanTransName || undefined,
          transDocNo: isPartAOnlyWithTransId ? undefined : cleanTransDocNo || undefined,
          transDocDate: isPartAOnlyWithTransId ? undefined : cleanTransDocDate,
          vehicleNo: cleanVeh,
          ...(cleanVeh ? { vehicleType: body.vehicleType === "O" ? "O" : "R" } : {}),
          salesHeadName: typeof body.salesHeadName === "string" ? body.salesHeadName : undefined,
          itemName: String(body.itemName ?? "Industrial Goods"),
          hsnCode: body.hsnCode !== undefined ? String(body.hsnCode) : undefined,
          quantity: Number(body.quantity ?? 1),
          unit: String(body.unit ?? "NOS"),
          taxableAmount: body.taxableAmount !== undefined ? Number(body.taxableAmount) : testMode ? 60000 : 0,
          gstRate: Number(body.gstRate ?? 18),
          totalValue: body.totalValue !== undefined ? Number(body.totalValue) : undefined,
          cgstValue: body.cgstValue !== undefined ? Number(body.cgstValue) : undefined,
          sgstValue: body.sgstValue !== undefined ? Number(body.sgstValue) : undefined,
          igstValue: body.igstValue !== undefined ? Number(body.igstValue) : undefined,
          cessValue: body.cessValue !== undefined ? Number(body.cessValue) : undefined,
          otherValue: body.otherValue !== undefined ? Number(body.otherValue) : undefined,
          totInvValue: body.totInvValue !== undefined ? Number(body.totInvValue) : undefined,
          itemList: Array.isArray(body.itemList) ? body.itemList : undefined,
        });

      let nicPayload = makePayload(resolvedDistance);

      const preflight = validateEwayPreflight({
        supplyType: isInward ? "I" : "O",
        subSupplyType: subSupplyTypeStr,
        subSupplyDesc: rawSubSupplyDesc,
        docType,
        docNo: nicPayload.docNo,
        docDate: nicPayload.docDate,
        fromGstin: nicPayload.fromGstin,
        fromAddr1: nicPayload.fromAddr1,
        fromPlace: nicPayload.fromPlace,
        fromPincode: nicPayload.fromPincode,
        fromStateCode: nicPayload.actFromStateCode || nicPayload.fromStateCode,
        toGstin: nicPayload.toGstin,
        toAddr1: nicPayload.toAddr1,
        toPlace: nicPayload.toPlace,
        toPincode: nicPayload.toPincode,
        toStateCode: nicPayload.actToStateCode || nicPayload.toStateCode,
        transMode: isPartAOnlyWithTransId ? "" : resolvedTransMode,
        partAOnly: isPartAOnlyWithTransId,
        transDistance: Number(nicPayload.transDistance) || 0,
        vehicleNo: nicPayload.vehicleNo,
        transporterId: cleanTransId,
        transDocNo: cleanTransDocNo,
        items: nicPayload.itemList,
      });

      if (!testMode && !preflight.ok) {
        return NextResponse.json(
          {
            error: `Pre-flight check blocked E-Way Bill submission: ${preflight.errors.join(" • ")}`,
            preflightErrors: preflight.errors,
            preflightWarnings: preflight.warnings,
            nicPayload,
          },
          { status: 400 }
        );
      }

      let res = await callGstinApi(
        "/v1/ewaybill",
        "POST",
        {
          gstin: effectiveGstin,
          gstin_username: effectiveUser,
          password: effectivePass,
          payload: nicPayload,
          test_mode: testMode,
        },
        effectiveApiKey
      );

      let parsedErr = parseNicGspError(res.data, res.status);
      // 1-Shot Auto-Recovery A: NIC PIN-to-PIN distance variance retry
      if ((!res.ok || parsedErr.isDistanceMismatch) && parsedErr.isDistanceMismatch) {
        const retryKm =
          parsedErr.suggestedDistanceKm ??
          (calculatedDistance?.ok && resolvedDistance !== calculatedDistance.distanceKm
            ? calculatedDistance.distanceKm
            : 0);
        if (Number.isFinite(retryKm) && retryKm !== resolvedDistance) {
          resolvedDistance = retryKm;
          nicPayload = makePayload(retryKm);
          res = await callGstinApi(
            "/v1/ewaybill",
            "POST",
            {
              gstin: effectiveGstin,
              gstin_username: effectiveUser,
              password: effectivePass,
              payload: nicPayload,
              test_mode: testMode,
            },
            effectiveApiKey
          );
          parsedErr = parseNicGspError(res.data, res.status);
        }
      }

      let extracted = extractEwbFromResponse(res.data);
      let recoveredFromDuplicate = false;

      // 1-Shot Auto-Recovery B: Duplicate Doc / already-generated EWB → lookup and return real existing EWB
      const gspRec = (res.data && typeof res.data === "object" ? res.data : {}) as Record<string, unknown>;
      const gspFailedLogical = gspRec.success === false;
      if (!testMode && !extracted.ewayBillNo && (parsedErr.isDuplicateDoc || gspRec.already_existed === true) && nicPayload.docNo) {
        const lookRes = await callGstinApi(
          "/v1/ewaybill/lookup",
          "POST",
          {
            gstin: effectiveGstin,
            gstin_username: effectiveUser,
            password: effectivePass,
            doc_type: docType,
            doc_no: nicPayload.docNo,
            doc_date: nicPayload.docDate,
            test_mode: false,
          },
          effectiveApiKey
        );
        const lookExtracted = extractEwbFromResponse(lookRes.data);
        if (lookRes.ok && lookExtracted.ewayBillNo) {
          extracted = lookExtracted;
          recoveredFromDuplicate = true;
          res = { ok: true, status: 200, data: lookRes.data };
        }
      }

      const finalOk = res.ok && !gspFailedLogical;
      let savedOfficialPdf: { id: string; url: string; fileName: string; fileSize: number } | null = null;
      if (
        !testMode &&
        finalOk &&
        extracted.ewayBillNo &&
        loadedAuthorizedEntity &&
        typeof body.voucherId === "string" &&
        body.voucherId
      ) {
        try {
          const pdfRes = await callGstinApi(
            "/v1/ewaybill/pdf",
            "POST",
            {
              gstin: effectiveGstin,
              gstin_username: effectiveUser,
              password: effectivePass,
              ewaybill_no: extracted.ewayBillNo,
              print_type: "detailed",
              format: "base64",
              test_mode: false,
            },
            effectiveApiKey
          );
          const autoB64 = extractGspPdfBase64(pdfRes.data);
          if (pdfRes.ok && autoB64) {
            savedOfficialPdf = await persistOfficialEwbPdfToDb({
              tenantId: loadedTenantId,
              entityId: loadedEntityId,
              voucherId: body.voucherId,
              ewayBillNo: extracted.ewayBillNo,
              printType: "detailed",
              pdfBase64: autoB64,
              actorUserId: user.id,
              actorEmail: user.email || "",
              restrictedEntityId: loadedRestrictedEntityId,
            });
          }
        } catch {
          // Best-effort auto-archive; never fail E-Way Bill generation if portal PDF endpoint lags
        }
      }

      const responseKeysHint = !extracted.ewayBillNo ? `keys=[${Object.keys(gspRec).slice(0, 8).join(",")}]` : "";
      const fallbackMsg =
        !finalOk
          ? parsedErr.message || `GSP E-Way Bill API error (${res.status})`
          : !extracted.ewayBillNo
            ? parsedErr.message || `GSP returned HTTP ${res.status} without an E-Way Bill number (${responseKeysHint})`
            : undefined;

      return NextResponse.json(
        {
          action: body.action,
          usedSavedCredentials,
          calculatedDistance,
          resolvedDistanceKm: resolvedDistance,
          ewayBillNo: extracted.ewayBillNo || undefined,
          ewayDate: extracted.ewayDate || undefined,
          ewayValidUntil: extracted.ewayValidUntil || undefined,
          ewayQrPayload: extracted.ewayQrPayload || undefined,
          officialPdfSaved: Boolean(savedOfficialPdf),
          savedAttachmentId: savedOfficialPdf?.id,
          savedFileUrl: savedOfficialPdf?.url,
          savedFileName: savedOfficialPdf?.fileName,
          partAOnly: isPartAOnlyWithTransId,
          recoveredFromDuplicate,
          preflightWarnings: preflight.warnings,
          needsCredentials: !finalOk && parsedErr.needsCredentials,
          nicPayload,
          gspResponse: res.data,
          status: finalOk ? 200 : res.status >= 400 ? res.status : 400,
          error: fallbackMsg,
        },
        { status: finalOk ? 200 : res.status >= 400 ? res.status : 400 }
      );
    }

    case "ewaybill_cancel": {
      const ewaybillNo = String(body.ewaybillNo ?? body.ewbNo ?? "").replace(/\s+/g, "").trim();
      const cancelReasonCode = ["1", "2", "3", "4"].includes(String(body.cancelReasonCode ?? "3"))
        ? String(body.cancelReasonCode ?? "3")
        : "3";
      const cancelRemark = String(body.cancelRemark ?? "").trim() || "Cancelled by taxpayer";
      if (!testMode && (!effectiveUser || !effectivePass)) {
        return NextResponse.json({ error: "Save NIC API credentials first.", needsCredentials: true }, { status: 400 });
      }
      if (!testMode && !/^\d{12}$/.test(ewaybillNo)) {
        return NextResponse.json({ error: "Valid 12-digit E-Way Bill number is required." }, { status: 400 });
      }
      const res = await callGstinApi(
        "/v1/ewaybill/cancel",
        "POST",
        {
          gstin: effectiveGstin,
          gstin_username: effectiveUser,
          password: effectivePass,
          ewaybill_no: ewaybillNo,
          cancel_reason_code: cancelReasonCode,
          cancel_remark: cancelRemark,
          test_mode: testMode,
        },
        effectiveApiKey
      );
      const rec = (res.data && typeof res.data === "object" ? res.data : {}) as Record<string, unknown>;
      const logicalFail = rec.success === false;
      const errInfo = parseNicGspError(res.data, res.status);
      const okFinal = res.ok && !logicalFail;
      return NextResponse.json(
        {
          action: body.action,
          usedSavedCredentials,
          ewayBillNo: String(rec.ewaybill_no ?? rec.ewayBillNo ?? ewaybillNo).trim(),
          cancelDate: String(rec.cancel_date ?? rec.cancelDate ?? "").trim() || undefined,
          gspResponse: res.data,
          status: okFinal ? 200 : res.status >= 400 ? res.status : 400,
          needsCredentials: !okFinal && errInfo.needsCredentials,
          error: !okFinal ? errInfo.message || "E-Way Bill cancellation failed" : undefined,
        },
        { status: okFinal || testMode ? 200 : res.status >= 400 ? res.status : 400 }
      );
    }

    case "ewaybill_validate": {
      const res = await callGstinApi(
        "/v1/ewaybill/validate",
        "POST",
        {
          gstin: effectiveGstin,
          payload: body.payload ?? {},
          test_mode: testMode,
        },
        effectiveApiKey
      );
      return NextResponse.json(
        { action: body.action, usedSavedCredentials, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "ewaybill_details":
    case "ewaybill_lookup": {
      const ep = body.action === "ewaybill_lookup" ? "/v1/ewaybill/lookup" : "/v1/ewaybill/details";
      if (!testMode && (!effectiveUser || !effectivePass)) {
        return NextResponse.json({ error: "Save NIC API credentials first.", needsCredentials: true }, { status: 400 });
      }
      const reqBody =
        body.action === "ewaybill_lookup"
          ? {
              gstin: effectiveGstin,
              gstin_username: effectiveUser,
              password: effectivePass,
              doc_type: String(body.docType ?? "INV"),
              doc_no: String(body.docNo ?? ""),
              doc_date: toDmyDateIst(String(body.docDate ?? todayDmyIst())),
              test_mode: testMode,
            }
          : {
              gstin: effectiveGstin,
              gstin_username: effectiveUser,
              password: effectivePass,
              ewaybill_no: String(body.ewaybillNo ?? "").replace(/\s+/g, "").trim(),
              test_mode: testMode,
            };
      const res = await callGstinApi(ep, "POST", reqBody, effectiveApiKey);
      const rec = (res.data && typeof res.data === "object" ? res.data : {}) as Record<string, unknown>;
      const logicalFail = rec.success === false;
      const errInfo = parseNicGspError(res.data, res.status);
      const extracted = extractEwbFromResponse(res.data);
      const okFinal = res.ok && !logicalFail;
      return NextResponse.json(
        {
          action: body.action,
          usedSavedCredentials,
          ewayBillNo: extracted.ewayBillNo || undefined,
          ewayDate: extracted.ewayDate || undefined,
          ewayValidUntil: extracted.ewayValidUntil || undefined,
          ewayQrPayload: extracted.ewayQrPayload || undefined,
          needsCredentials: !okFinal && errInfo.needsCredentials,
          error: !okFinal ? errInfo.message || "Failed to fetch E-Way Bill details" : undefined,
          gspResponse: res.data,
          status: okFinal ? 200 : res.status >= 400 ? res.status : 400,
        },
        { status: okFinal || testMode ? 200 : res.status >= 400 ? res.status : 400 }
      );
    }

    case "ewaybill_update_vehicle": {
      const ewaybillNo = String(body.ewaybillNo ?? body.ewbNo ?? "").trim();
      const vehicleNo = sanitizeNicVehicleNo(String(body.vehicleNo ?? (testMode ? "DL01GC1234" : "")));
      const fromPlace = String(body.fromPlace ?? (testMode ? "Delhi" : savedEntityBranch || "")).trim();
      const fromState = resolveNicStateCode({
        explicitCode: body.fromState as number | string | undefined,
        gstin: effectiveGstin,
        pincode: savedEntityPincode,
      }) || (testMode ? 7 : 0);
      if (!testMode && (!effectiveUser || !effectivePass)) {
        return NextResponse.json({ error: "Save NIC API credentials first.", needsCredentials: true }, { status: 400 });
      }
      if (!testMode && (!ewaybillNo || !isValidNicVehicleNo(vehicleNo) || !fromPlace || fromState <= 0)) {
        return NextResponse.json(
          { error: "Live Part-B vehicle update requires E-Way Bill No., valid Vehicle No., From Place, and From State." },
          { status: 400 }
        );
      }
      const res = await callGstinApi(
        "/v1/ewaybill/update-vehicle",
        "POST",
        {
          gstin: effectiveGstin,
          gstin_username: effectiveUser,
          password: effectivePass,
          ewaybill_no: ewaybillNo,
          vehicle_no: vehicleNo,
          from_place: fromPlace,
          from_state: fromState,
          reason_code: String(body.reasonCode ?? "1"),
          reason_remark: String(body.reasonRemark ?? "Vehicle updated during transit"),
          trans_mode: String(body.transMode ?? "1"),
          test_mode: testMode,
        },
        effectiveApiKey
      );
      const errInfo = parseNicGspError(res.data, res.status);
      const rec = (res.data && typeof res.data === "object" ? res.data : {}) as Record<string, unknown>;
      const inner = rec.data && typeof rec.data === "object" ? (rec.data as Record<string, unknown>) : rec;
      const validUpto = String(inner.valid_upto ?? inner.validUpto ?? inner.vehUpdDate ?? "").trim();
      return NextResponse.json(
        {
          action: body.action,
          usedSavedCredentials,
          ewayBillNo: ewaybillNo,
          vehicleNo,
          ewayValidUntil: validUpto || undefined,
          gspResponse: res.data,
          status: res.status,
          needsCredentials: !res.ok && errInfo.needsCredentials,
          error: !res.ok ? errInfo.message : undefined,
        },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "einvoice_cancel": {
      const irn = String(body.irn ?? "").trim();
      if (!testMode && (!effectiveUser || !effectivePass)) {
        return NextResponse.json({ error: "Save NIC IRP API credentials first.", needsCredentials: true }, { status: 400 });
      }
      if (!testMode && irn.length < 32) {
        return NextResponse.json({ error: "Valid 64-character IRN hash is required for live cancellation." }, { status: 400 });
      }
      const res = await callGstinApi(
        "/v1/einvoice/cancel",
        "POST",
        {
          gstin: effectiveGstin,
          einv_username: effectiveUser,
          gstin_username: effectiveUser,
          password: effectivePass,
          irn,
          cancel_reason_code: String(body.cancelReasonCode ?? "1"),
          cancel_remark: String(body.cancelRemark ?? "Data entry correction"),
          test_mode: testMode,
        },
        effectiveApiKey
      );
      const errInfo = parseNicGspError(res.data, res.status);
      return NextResponse.json(
        {
          action: body.action,
          usedSavedCredentials,
          gspResponse: res.data,
          status: res.status,
          needsCredentials: !res.ok && errInfo.needsCredentials,
          error: !res.ok ? errInfo.message : undefined,
        },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "ewaybill_multivehicle_initiate": {
      const ewaybillNo = String(body.ewaybillNo ?? body.ewbNo ?? "").trim();
      const fromPlace = String(body.fromPlace ?? (testMode ? "Mumbai" : "")).trim();
      const fromState = Number(body.fromState ?? (testMode ? 27 : 0));
      const toPlace = String(body.toPlace ?? (testMode ? "Delhi" : "")).trim();
      const toState = Number(body.toState ?? (testMode ? 7 : 0));
      if (!testMode && (!ewaybillNo || !fromPlace || fromState <= 0 || !toPlace || toState <= 0)) {
        return NextResponse.json(
          { error: "ewaybillNo, fromPlace, fromState, toPlace, and toState are required in live mode." },
          { status: 400 }
        );
      }
      const res = await callGstinApi(
        "/v1/ewaybill/multi-vehicle/initiate",
        "POST",
        {
          gstin: effectiveGstin,
          gstin_username: effectiveUser,
          password: effectivePass,
          ewaybill_no: ewaybillNo,
          from_place: fromPlace,
          from_state: fromState,
          to_place: toPlace,
          to_state: toState,
          reason_code: String(body.reasonCode ?? "1"),
          reason_remark: String(body.reasonRemark ?? "Multi-vehicle split shipment"),
          trans_mode: String(body.transMode ?? "1"),
          total_quantity: Number(body.totalQuantity ?? (testMode ? 100 : 0)),
          unit_code: String(body.unitCode ?? "NOS"),
          test_mode: testMode,
        },
        effectiveApiKey
      );
      const errInfo = parseNicGspError(res.data, res.status);
      return NextResponse.json(
        {
          action: body.action,
          usedSavedCredentials,
          gspResponse: res.data,
          status: res.status,
          needsCredentials: !res.ok && errInfo.needsCredentials,
          error: !res.ok ? errInfo.message : undefined,
        },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "ewaybill_multivehicle_add": {
      const ewaybillNo = String(body.ewaybillNo ?? body.ewbNo ?? "").trim();
      const vehicleNo = sanitizeNicVehicleNo(String(body.vehicleNo ?? (testMode ? "MH01XY9999" : "")));
      const transDocNo = String(body.transDocNo ?? (testMode ? "LR-101" : "")).trim();
      if (!testMode && (!ewaybillNo || !isValidNicVehicleNo(vehicleNo))) {
        return NextResponse.json(
          { error: "ewaybillNo and valid vehicleNo are required in live mode." },
          { status: 400 }
        );
      }
      const res = await callGstinApi(
        "/v1/ewaybill/multi-vehicle/add",
        "POST",
        {
          gstin: effectiveGstin,
          gstin_username: effectiveUser,
          password: effectivePass,
          ewaybill_no: ewaybillNo,
          group_no: String(body.groupNo ?? "1"),
          vehicle_no: vehicleNo,
          trans_doc_no: transDocNo,
          trans_doc_date: toDmyDateIst(String(body.transDocDate ?? todayDmyIst())),
          quantity: Number(body.quantity ?? (testMode ? 50 : 0)),
          test_mode: testMode,
        },
        effectiveApiKey
      );
      const errInfo = parseNicGspError(res.data, res.status);
      return NextResponse.json(
        {
          action: body.action,
          usedSavedCredentials,
          gspResponse: res.data,
          status: res.status,
          needsCredentials: !res.ok && errInfo.needsCredentials,
          error: !res.ok ? errInfo.message : undefined,
        },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "ewaybill_multivehicle_change": {
      const ewaybillNo = String(body.ewaybillNo ?? "").trim();
      const oldVehicleNo = String(body.oldVehicleNo ?? (testMode ? "MH01AB1234" : "")).trim();
      const newVehicleNo = String(body.newVehicleNo ?? (testMode ? "MH01XY9999" : "")).trim();
      const fromPlace = String(body.fromPlace ?? (testMode ? "Pune" : "")).trim();
      const fromStateRaw = body.fromState ?? (testMode ? 27 : undefined);
      const fromState = Number(fromStateRaw);
      if (!testMode && (!ewaybillNo || !oldVehicleNo || !newVehicleNo || !fromPlace || !Number.isFinite(fromState) || fromState <= 0)) {
        return NextResponse.json(
          { error: "ewaybillNo, oldVehicleNo, newVehicleNo, fromPlace, and valid fromState are required in live mode." },
          { status: 400 }
        );
      }
      const res = await callGstinApi(
        "/v1/ewaybill/multi-vehicle/change",
        "POST",
        {
          gstin: effectiveGstin,
          gstin_username: effectiveUser,
          password: effectivePass,
          ewaybill_no: ewaybillNo,
          group_no: String(body.groupNo ?? "1"),
          old_vehicle_no: oldVehicleNo,
          new_vehicle_no: newVehicleNo,
          from_place: fromPlace,
          from_state: Number.isFinite(fromState) ? fromState : 0,
          reason_code: String(body.reasonCode ?? "1"),
          reason_remark: String(body.reasonRemark ?? "Vehicle breakdown / transshipment"),
          test_mode: testMode,
        },
        effectiveApiKey
      );
      return NextResponse.json(
        { action: body.action, usedSavedCredentials, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "gst_connect_request_otp": {
      const gstUsername = String(
        body.gstUsername ?? body.gstinUsername ?? (savedGstPortalUsername || "")
      ).trim();
      if (!gstUsername) {
        return NextResponse.json(
          { error: "Enter your services.gst.gov.in login username first (note: this is different from your E-Way Bill _API_ username)." },
          { status: 400 }
        );
      }
      // Permanently save GST Portal Username per entity so user never has to re-type it
      if (loadedAuthorizedEntity && loadedEntityId && gstUsername && gstUsername !== savedGstPortalUsername) {
        const mergedFlags = { ...loadedEntityFlags, gstPortalUsername: gstUsername };
        await db
          .update(entities)
          .set({ feature_flags: JSON.stringify(mergedFlags) })
          .where(eq(entities.id, loadedEntityId));
        savedGstPortalUsername = gstUsername;
      }
      let res = await callGstinApi(
        "/v1/gst/filing/connections",
        "POST",
        { gstin: effectiveGstin, gst_username: gstUsername, test_mode: testMode },
        effectiveApiKey
      );
      if (res.status === 404) {
        res = await callGstinApi(
          `/v1/filing/connections/${effectiveGstin}`,
          "POST",
          { gstin: effectiveGstin, gst_username: gstUsername, test_mode: testMode },
          effectiveApiKey
        );
      }
      if (!res.ok) {
        const rawText = JSON.stringify(res.data || "");
        if (/expiry\s*duration|api\s*access\s*is\s*not\s*available|auth4033/i.test(rawText)) {
          return NextResponse.json(
            {
              action: body.action,
              gstin: effectiveGstin,
              savedGstPortalUsername: gstUsername,
              testMode,
              error:
                "GST Portal API Access duration error: On services.gst.gov.in → View Profile → Manage API Access → set Enable API Request = YES and Session Duration = 30 days (NOT 6 hours — 6h is <= token expiry duration), click Confirm, then click Connect OTP again.",
              gspResponse: res.data,
              status: res.status,
            },
            { status: res.status }
          );
        }
      }
      return NextResponse.json(
        { action: body.action, gstin: effectiveGstin, savedGstPortalUsername: gstUsername, testMode, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "gst_connect_verify_otp": {
      const otp = String(body.otp ?? "").trim();
      if (!otp) return NextResponse.json({ error: "OTP is required" }, { status: 400 });
      const res = await callGstinApi(
        `/v1/gst/filing/connections/${effectiveGstin}/verify`,
        "POST",
        { otp, test_mode: testMode },
        effectiveApiKey
      );
      if (!res.ok && /expiry\s*duration|api\s*access\s*is\s*not\s*available|auth4033/i.test(JSON.stringify(res.data || ""))) {
        return NextResponse.json(
          {
            action: body.action,
            gstin: effectiveGstin,
            testMode,
            error:
              "GST Portal API Access duration error: On services.gst.gov.in → View Profile → Manage API Access → set Enable API Request = YES and Session Duration = 30 days (NOT 6 hours), click Confirm, then reconnect OTP.",
            gspResponse: res.data,
            status: res.status,
          },
          { status: res.status }
        );
      }
      return NextResponse.json(
        { action: body.action, gstin: effectiveGstin, testMode, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "gst_connect_disconnect": {
      const res = await callGstinApi(`/v1/gst/filing/connections/${effectiveGstin}`, "DELETE", undefined, effectiveApiKey);
      return NextResponse.json(
        { action: body.action, gstin: effectiveGstin, gspResponse: res.data, status: res.status },
        { status: res.ok ? 200 : res.status }
      );
    }

    case "gstr1_fetch_all": {
      const retPeriod = String(body.retPeriod ?? body.returnPeriod ?? currentGstRetPeriod());
      const blocked = await guardReturnPeriod("GSTR1", retPeriod);
      if (blocked) return blocked;
      const staticSkip = await guardStaticReturnCache("GSTR1", retPeriod);
      if (staticSkip) return staticSkip;
      const coreTables = ["b2b", "cdnr", "b2cs", "exp"];
      // Verified against live GSP API: valid names are "hsnsum" (not "hsn") and "dociss" (not "doc_issue").
      const extraTables = ["b2ba", "b2cl", "cdnur", "nil", "hsnsum", "dociss", "at", "txp"];
      const tables = [...coreTables, ...extraTables];
      const results = await Promise.all(
        tables.map((t) =>
          callGstinApi(
            "/v1/gstr1/fetch",
            "POST",
            { gstin: effectiveGstin, ret_period: retPeriod, table: t, test_mode: testMode },
            effectiveApiKey
          )
        )
      );
      const anyOk = results.some((r) => r.ok);
      if (!anyOk && !testMode) {
        const firstErr = results.find((r) => !r.ok);
        return NextResponse.json(
          { action: body.action, retPeriod, gstin: effectiveGstin, testMode, gspResponse: firstErr?.data ?? {}, status: firstErr?.status ?? 502 },
          { status: firstErr?.status && firstErr.status >= 400 ? firstErr.status : 502 }
        );
      }
      const merged: Record<string, unknown> = { gstin: effectiveGstin, fp: retPeriod };
      const tableStatus: Record<string, string> = {};
      tables.forEach((t, i) => {
        const r = results[i];
        const canonicalKey = t === "hsnsum" ? "hsn" : t === "dociss" ? "doc_issue" : t;
        if (!r.ok) {
          tableStatus[canonicalKey] = `HTTP_${r.status}`;
          return;
        }
        tableStatus[canonicalKey] = "OK";
        const d = (r.data as Record<string, unknown>) ?? {};
        const inner = (d.data as Record<string, unknown>) ?? d;
        merged[canonicalKey] =
          inner[canonicalKey] ??
          inner[t] ??
          (["hsnsum", "dociss", "nil"].includes(t) ? inner : []);
      });
      merged._tableStatus = tableStatus;
      return NextResponse.json({ action: body.action, retPeriod, gstin: effectiveGstin, testMode, tableStatus, gspResponse: merged, status: 200 });
    }

    case "gstr1_fetch_extras": {
      // Credit-saving backfill: fetches ONLY GSTR-1 Table 12 (hsnsum), Table 13 (dociss), and Table 8 (nil)
      // without re-fetching b2b/cdnr/b2cs/exp or touching existing invoice rows in gst_portal_records.
      const retPeriod = String(body.retPeriod ?? body.returnPeriod ?? currentGstRetPeriod());
      const blocked = await guardReturnPeriod("GSTR1", retPeriod);
      if (blocked) return blocked;
      const tables = ["hsnsum", "dociss", "nil"];
      const results = await Promise.all(
        tables.map((t) =>
          callGstinApi(
            "/v1/gstr1/fetch",
            "POST",
            { gstin: effectiveGstin, ret_period: retPeriod, table: t, test_mode: testMode },
            effectiveApiKey
          )
        )
      );
      const merged: Record<string, unknown> = { gstin: effectiveGstin, fp: retPeriod };
      const tableStatus: Record<string, string> = {};
      tables.forEach((t, i) => {
        const r = results[i];
        const canonicalKey = t === "hsnsum" ? "hsn" : t === "dociss" ? "doc_issue" : t;
        if (!r.ok) {
          tableStatus[canonicalKey] = `HTTP_${r.status}`;
          return;
        }
        tableStatus[canonicalKey] = "OK";
        const d = (r.data as Record<string, unknown>) ?? {};
        const inner = (d.data as Record<string, unknown>) ?? d;
        merged[canonicalKey] = inner[canonicalKey] ?? inner[t] ?? inner;
      });
      merged._tableStatus = tableStatus;
      const anyOk = results.some((r) => r.ok);
      if (!anyOk && !testMode) {
        const firstErr = results.find((r) => !r.ok);
        return NextResponse.json(
          { action: body.action, retPeriod, gstin: effectiveGstin, testMode, tableStatus, gspResponse: firstErr?.data ?? {}, status: firstErr?.status ?? 502 },
          { status: firstErr?.status && firstErr.status >= 400 ? firstErr.status : 502 }
        );
      }
      return NextResponse.json({ action: body.action, retPeriod, gstin: effectiveGstin, testMode, tableStatus, gspResponse: merged, status: 200 });
    }

    case "gstin_returns_history":
    case "gstr1_fetch": {
      const fy = String(body.fy ?? currentIndianFy());
      const retPeriod = String(body.retPeriod ?? body.returnPeriod ?? currentGstRetPeriod());
      const table = typeof body.table === "string" ? body.table.trim().toLowerCase() : "";
      if (body.action === "gstr1_fetch" && table) {
        const blocked = await guardReturnPeriod("GSTR1", retPeriod);
        if (blocked) return blocked;
        const gspTable = table === "hsn" ? "hsnsum" : table === "doc_issue" ? "dociss" : table;
        const res = await callGstinApi(
          "/v1/gstr1/fetch",
          "POST",
          {
            table: gspTable,
            gstin: effectiveGstin,
            ret_period: retPeriod,
            ...(body.sec ? { sec: String(body.sec) } : {}),
            test_mode: testMode,
          },
          effectiveApiKey
        );
        return NextResponse.json(
          { action: body.action, gstin: effectiveGstin, retPeriod, table: gspTable, testMode, gspResponse: res.data, status: res.status },
          { status: res.ok || testMode ? 200 : res.status }
        );
      }
      const [retRes, compRes, prefRes] = await Promise.all([
        callGstinApi(`/v1/gstin/${effectiveGstin}/returns?fy=${encodeURIComponent(fy)}`, "GET", undefined, effectiveApiKey),
        callGstinApi(`/v1/gstin/${effectiveGstin}/compliance`, "GET", undefined, effectiveApiKey),
        callGstinApi(`/v1/gstin/${effectiveGstin}/filing-preference`, "GET", undefined, effectiveApiKey),
      ]);
      return NextResponse.json(
        {
          action: body.action,
          gstin: effectiveGstin,
          fy,
          gspResponse: retRes.data,
          returnsHistory: retRes.data,
          complianceSummary: compRes.data,
          filingPreference: prefRes.data,
          status: retRes.ok ? 200 : retRes.status,
        },
        { status: retRes.ok || testMode ? 200 : retRes.status }
      );
    }

    case "gstr2a_fetch": {
      const retPeriod = String(body.retPeriod ?? body.returnPeriod ?? currentGstRetPeriod());
      const blocked = await guardReturnPeriod("GSTR2A", retPeriod);
      if (blocked) return blocked;
      const table = String(body.table ?? "b2b").toLowerCase();
      const res = await callGstinApi(
        "/v1/gstr2a/fetch",
        "POST",
        { gstin: effectiveGstin, ret_period: retPeriod, table, test_mode: testMode },
        effectiveApiKey
      );
      return NextResponse.json(
        { action: body.action, retPeriod, table, gstin: effectiveGstin, testMode, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "gstr2a_fetch_all": {
      const retPeriod = String(body.retPeriod ?? body.returnPeriod ?? currentGstRetPeriod());
      const blocked = await guardReturnPeriod("GSTR2A", retPeriod);
      if (blocked) return blocked;
      // Verified against live GSP API: valid GSTR-2A tables are b2b, b2ba, cdn, cdna, impg, impgsez, tcs, tds, ecom, ecoma, isd (no "isda" or "tdsa").
      // Note: "amdhist" REQUIRES a 6-char ICEGATE "portcode" (otherwise GSP returns HTTP 400 MISSING_FIELD).
      const optPortCode = String(body.portcode ?? body.portCode ?? "").trim().toUpperCase();
      const tables = [
        "b2b", "b2ba", "cdn", "cdna", "isd", "impg", "impgsez", "tds", "tcs", "ecom", "ecoma",
        ...(optPortCode.length >= 5 ? ["amdhist"] : []),
      ];
      const results = await Promise.all(
        tables.map((t) =>
          callGstinApi(
            "/v1/gstr2a/fetch",
            "POST",
            t === "amdhist"
              ? { gstin: effectiveGstin, ret_period: retPeriod, table: t, portcode: optPortCode, test_mode: testMode }
              : { gstin: effectiveGstin, ret_period: retPeriod, table: t, test_mode: testMode },
            effectiveApiKey
          )
        )
      );
      const anyOk = results.some((r) => r.ok);
      if (!anyOk && !testMode) {
        const firstErr = results.find((r) => !r.ok);
        return NextResponse.json(
          { action: body.action, retPeriod, gstin: effectiveGstin, testMode, gspResponse: firstErr?.data ?? {}, status: firstErr?.status ?? 502 },
          { status: firstErr?.status && firstErr.status >= 400 ? firstErr.status : 502 }
        );
      }
      const merged: Record<string, unknown> = { gstin: effectiveGstin, fp: retPeriod };
      const tableStatus: Record<string, string> = {};
      tables.forEach((t, i) => {
        const r = results[i];
        if (!r.ok) {
          tableStatus[t] = `HTTP_${r.status}`;
          return;
        }
        tableStatus[t] = "OK";
        const d = (r.data as Record<string, unknown>) ?? {};
        const inner = (d.data as Record<string, unknown>) ?? d;
        merged[t] = inner[t] ?? (Array.isArray(inner) ? inner : []);
        merged[`_${t}_raw`] = r.data;
      });
      merged._tableStatus = tableStatus;
      return NextResponse.json({
        action: body.action,
        retPeriod,
        gstin: effectiveGstin,
        testMode,
        tableStatus,
        gspResponse: merged,
        status: anyOk || testMode ? 200 : results[0].status,
      });
    }

    case "gstr2b_fetch":
    case "gstr2b_generate":
    case "gstr2b_generate_status": {
      const retPeriod = String(body.retPeriod ?? body.returnPeriod ?? currentGstRetPeriod());
      if (body.action === "gstr2b_fetch" || body.action === "gstr2b_generate") {
        const blocked = await guardReturnPeriod("GSTR2B", retPeriod);
        if (blocked) return blocked;
      }
      if (body.action === "gstr2b_fetch") {
        const staticSkip = await guardStaticReturnCache("GSTR2B", retPeriod);
        if (staticSkip) return staticSkip;
      }
      const ep =
        body.action === "gstr2b_generate"
          ? "/v1/gstr2b/generate"
          : body.action === "gstr2b_generate_status"
            ? "/v1/gstr2b/generate/status"
            : "/v1/gstr2b/fetch";
      const reqBody: Record<string, unknown> = {
        gstin: effectiveGstin,
        ret_period: retPeriod,
        test_mode: testMode,
      };
      if (body.intTranId) reqBody.int_tran_id = String(body.intTranId);
      const res = await callGstinApi(ep, "POST", reqBody, effectiveApiKey);
      return NextResponse.json(
        { action: body.action, retPeriod, gstin: effectiveGstin, testMode, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "gstr3b_fetch": {
      const retPeriod = String(body.retPeriod ?? body.returnPeriod ?? currentGstRetPeriod());
      const blocked = await guardReturnPeriod("GSTR3B", retPeriod);
      if (blocked) return blocked;
      const allowed3b = new Set(["summary", "auto_liability", "system_interest", "opening_balance"]);
      const rawTable = String(body.table ?? "summary").toLowerCase();
      const table = allowed3b.has(rawTable) ? rawTable : "summary";
      if (table === "summary") {
        const staticSkip = await guardStaticReturnCache("GSTR3B", retPeriod);
        if (staticSkip) return staticSkip;
      }
      const res = await callGstinApi(
        "/v1/gstr3b/fetch",
        "POST",
        {
          table,
          gstin: effectiveGstin,
          ret_period: retPeriod,
          ...(body.frdt ? { frdt: String(body.frdt) } : {}),
          ...(body.todt ? { todt: String(body.todt) } : {}),
          test_mode: testMode,
        },
        effectiveApiKey
      );
      return NextResponse.json(
        { action: body.action, retPeriod, table, gstin: effectiveGstin, testMode, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "gstr3b_save":
    case "gstr3b_offset":
    case "gstr3b_evc_otp": {
      const retPeriod = String(body.retPeriod ?? body.returnPeriod ?? currentGstRetPeriod());
      const ep =
        body.action === "gstr3b_offset"
          ? "/v1/gstr3b/offset"
          : body.action === "gstr3b_evc_otp"
            ? "/v1/gstr3b/evc-otp"
            : "/v1/gstr3b/save";
      const reqBody: Record<string, unknown> = {
        gstin: effectiveGstin,
        ret_period: retPeriod,
        pan: String(body.pan ?? effectiveGstin.slice(2, 12)),
        payload: body.payload ?? {},
        test_mode: testMode,
      };
      const res = await callGstinApi(ep, "POST", reqBody, effectiveApiKey);
      return NextResponse.json(
        { action: body.action, retPeriod, gstin: effectiveGstin, testMode, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "gstr3b_ledgers":
    case "gst_ledgers_fetch": {
      // Official gstinapi.in v1.2.0: live Electronic Cash & Credit Ledger balances via /v1/gstr3b/ledgers
      const fy = String(body.fy ?? currentIndianFy());
      const retPeriod = String(body.retPeriod ?? body.returnPeriod ?? currentGstRetPeriod());
      const [ledgRes, compRes, retRes, connRes] = await Promise.all([
        callGstinApi(
          "/v1/gstr3b/ledgers",
          "POST",
          { gstin: effectiveGstin, ret_period: retPeriod, test_mode: testMode },
          effectiveApiKey
        ),
        callGstinApi(`/v1/gstin/${effectiveGstin}/compliance`, "GET", undefined, effectiveApiKey),
        callGstinApi(`/v1/gstin/${effectiveGstin}/returns?fy=${encodeURIComponent(fy)}`, "GET", undefined, effectiveApiKey),
        callGstinApi("/v1/gst/filing/connections", "GET", undefined, effectiveApiKey),
      ]);
      return NextResponse.json(
        {
          action: body.action,
          gstin: effectiveGstin,
          fy,
          retPeriod,
          testMode,
          ledgersSupported: true,
          liabilityNoticesNote:
            "Electronic Cash & Credit Ledger balances are pulled live via POST /v1/gstr3b/ledgers (requires 6h GST Portal OTP session in Live mode). Full Electronic Liability Ledger statement & DRC/ASMT Notices are not in gstinapi.in v1.2.0; use direct GSTN GSP credentials or upload Portal JSON.",
          gspResponse: {
            cashAndCreditLedgers: ledgRes.data,
            ledgersHttpStatus: ledgRes.status,
            compliance: compRes.data,
            returns: retRes.data,
            connections: connRes.data,
          },
          status: ledgRes.ok ? 200 : ledgRes.status,
        },
        { status: 200 }
      );
    }

    case "gstr1_save":
    case "gstr1_file":
    case "gstr3b_file": {
      const endpoint =
        body.action === "gstr1_save"
          ? "/v1/gstr1/save"
          : body.action === "gstr1_file"
            ? "/v1/gstr1/file"
            : "/v1/gstr3b/file";
      const retPeriod = String(body.retPeriod ?? body.returnPeriod ?? currentGstRetPeriod());
      const reqBody: Record<string, unknown> = {
        gstin: effectiveGstin,
        gstin_username: effectiveUser,
        ret_period: retPeriod,
        pan: String(body.pan ?? effectiveGstin.slice(2, 12)),
        payload: body.payload ?? {},
        ...(body.iffMode ? { mode: "IFF" } : {}),
        ...(body.evcOtp ? { evc_otp: String(body.evcOtp) } : {}),
        ...(body.checksum ? { summary: { chksum: String(body.checksum) } } : {}),
        test_mode: testMode,
      };
      const res = await callGstinApi(endpoint, "POST", reqBody, effectiveApiKey);
      return NextResponse.json(
        { action: body.action, retPeriod, testMode, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "filing_connections": {
      const res = await callGstinApi("/v1/gst/filing/connections", "GET", undefined, effectiveApiKey);
      return NextResponse.json(
        { action: body.action, gspResponse: res.data, status: res.status },
        { status: res.ok ? 200 : res.status }
      );
    }

    case "ewaybill_extend": {
      const ewaybillNo = String(body.ewaybillNo ?? body.ewbNo ?? "").replace(/\s+/g, "").trim();
      const consignmentStatus = body.consignmentStatus === "T" ? "T" : "M";
      const vehicleNo = sanitizeNicVehicleNo(String(body.vehicleNo ?? (testMode && consignmentStatus === "M" ? "MH01GC1234" : "")));
      const fromPlace = String(body.fromPlace ?? (testMode ? "Mumbai" : savedEntityBranch || "")).trim();
      const rawFromPin = normalizePincode((body.fromPincode as string | number | undefined) ?? savedEntityPincode);
      const fromPinInt = isValidIndianPincode(rawFromPin) ? Number(rawFromPin) : testMode ? 400001 : 0;
      const fromState = resolveNicStateCode({
        explicitCode: body.fromState as number | string | undefined,
        gstin: effectiveGstin,
        pincode: rawFromPin,
      }) || (testMode ? 27 : 0);
      const reasonCodeRaw = Number(body.extensionReasonCode ?? body.extnReasonCode ?? 4);
      const extensionReasonCode = [1, 2, 4, 5, 99].includes(reasonCodeRaw) ? reasonCodeRaw : 99;
      const extensionRemark = String(body.extensionRemark ?? body.extnRemarks ?? "").trim() || "Transit delay extension";
      const transitType = ["R", "W", "O"].includes(String(body.transitType || "").toUpperCase())
        ? String(body.transitType).toUpperCase()
        : "R";

      if (!testMode && (!effectiveUser || !effectivePass)) {
        return NextResponse.json({ error: "Save NIC API credentials first.", needsCredentials: true }, { status: 400 });
      }
      if (!testMode && (!/^\d{12}$/.test(ewaybillNo) || !fromPlace || fromState <= 0 || fromPinInt <= 0)) {
        return NextResponse.json(
          { error: "12-digit E-Way Bill No., current From Place, 6-digit From PIN, and From State are required to extend validity." },
          { status: 400 }
        );
      }
      if (!testMode && consignmentStatus === "M" && !vehicleNo) {
        return NextResponse.json(
          { error: "Vehicle No. is required when consignment status is In Movement (M). Switch to In Transit (T) if parked at warehouse." },
          { status: 400 }
        );
      }
      const reqPayload: Record<string, unknown> = {
        gstin: effectiveGstin,
        gstin_username: effectiveUser,
        password: effectivePass,
        ewaybill_no: ewaybillNo,
        from_place: fromPlace,
        from_state: fromState,
        from_pincode: fromPinInt,
        remaining_distance: Math.max(0, Math.min(4000, Math.round(Number(body.remainingDistance ?? (testMode ? 180 : 0))))),
        trans_mode: String(body.transMode ?? "1"),
        extension_reason_code: extensionReasonCode,
        extension_remark: extensionRemark,
        consignment_status: consignmentStatus,
        ...(consignmentStatus === "M" && vehicleNo ? { vehicle_no: vehicleNo } : {}),
        ...(consignmentStatus === "T" ? { transit_type: transitType } : {}),
        ...(body.addressLine1 ? { address_line1: String(body.addressLine1).trim().slice(0, 120) } : {}),
        ...(body.addressLine2 ? { address_line2: String(body.addressLine2).trim().slice(0, 120) } : {}),
        ...(body.transDocNo ? { trans_doc_no: String(body.transDocNo).trim() } : {}),
        ...(body.transDocNo && body.transDocDate ? { trans_doc_date: toDmyDateIst(String(body.transDocDate)) } : {}),
        test_mode: testMode,
      };
      const res = await callGstinApi("/v1/ewaybill/extend-validity", "POST", reqPayload, effectiveApiKey);
      const rec = (res.data && typeof res.data === "object" ? res.data : {}) as Record<string, unknown>;
      const logicalFail = rec.success === false;
      const errInfo = parseNicGspError(res.data, res.status);
      const extracted = extractEwbFromResponse(res.data);
      const okFinal = res.ok && !logicalFail;
      return NextResponse.json(
        {
          action: body.action,
          usedSavedCredentials,
          ewayBillNo: extracted.ewayBillNo || ewaybillNo,
          ewayValidUntil: extracted.ewayValidUntil || String(rec.valid_upto ?? rec.validUpto ?? "").trim() || undefined,
          gspResponse: res.data,
          status: okFinal ? 200 : res.status >= 400 ? res.status : 400,
          needsCredentials: !okFinal && errInfo.needsCredentials,
          error: !okFinal ? errInfo.message || "E-Way Bill validity extension failed" : undefined,
        },
        { status: okFinal || testMode ? 200 : res.status >= 400 ? res.status : 400 }
      );
    }

    case "einvoice_generate": {
      if (!testMode && (!effectiveGstin || !effectiveUser || !effectivePass)) {
        return NextResponse.json(
          {
            error: "Save your NIC IRP / GSP API Username & Password once to generate live E-Invoice IRNs.",
            needsCredentials: true,
          },
          { status: 400 }
        );
      }
      const rawSupTyp = String(body.supTyp ?? (body.supplyType === "EXP" ? "EXPWOP" : "B2B")).trim().toUpperCase();
      const allowedSupTyps = new Set(["B2B", "SEZWP", "SEZWOP", "EXPWP", "EXPWOP", "DEXP"]);
      const supTyp = (allowedSupTyps.has(rawSupTyp) ? rawSupTyp : "B2B") as
        | "B2B"
        | "SEZWP"
        | "SEZWOP"
        | "EXPWP"
        | "EXPWOP"
        | "DEXP";
      const rawDocTyp = String(body.docType ?? "INV").trim().toUpperCase();
      const docType = (rawDocTyp === "CRN" || rawDocTyp === "DBN" ? rawDocTyp : "INV") as "INV" | "CRN" | "DBN";

      const rawTaxable = Number(body.taxableAmount ?? body.taxableValue ?? (testMode ? 10000 : 0));
      const rawRate = Number(body.gstRate ?? 18);
      const incomingItems = Array.isArray(body.itemList)
        ? (body.itemList as Array<Record<string, unknown>>)
        : [];
      if (incomingItems.length === 0 && (!Number.isFinite(rawTaxable) || rawTaxable <= 0)) {
        return NextResponse.json({ error: "taxableAmount must be a positive finite number." }, { status: 400 });
      }
      if (!Number.isFinite(rawRate) || rawRate < 0 || rawRate > 100) {
        return NextResponse.json({ error: "gstRate must be between 0 and 100." }, { status: 400 });
      }

      const eInvFromPin =
        normalizePincode(body.fromPincode as string | number | undefined) || savedEntityPincode || "";
      const eInvToPin = normalizePincode(body.toPincode as string | number | undefined) || "";
      const builtItems =
        incomingItems.length > 0
          ? incomingItems.map((it) => {
              const rate = Number(
                it.gstRate ??
                  it.GstRt ??
                  (Number(it.igstRate || 0) ||
                    Number(it.cgstRate || 0) + Number(it.sgstRate || 0))
              );
              return {
                name: String(it.name ?? it.productName ?? it.PrdDesc ?? "Goods / Services"),
                desc: String(it.desc ?? it.productDesc ?? it.PrdDesc ?? it.productName ?? it.name ?? "Goods / Services"),
                isService: typeof it.isService === "boolean" ? it.isService : it.IsServc === "Y" ? true : undefined,
                hsnCode: String(it.hsnCode ?? it.HsnCd ?? ""),
                quantity: Number(it.quantity ?? it.Qty ?? 1) || 1,
                unit: String(it.unit ?? it.qtyUnit ?? it.Unit ?? "NOS"),
                unitPrice: it.unitPrice !== undefined ? Number(it.unitPrice) : undefined,
                discount: it.discount !== undefined ? Number(it.discount) : undefined,
                taxableAmount: Number(it.taxableAmount ?? it.AssAmt ?? 0),
                gstRate: Number.isFinite(rate) ? rate : rawRate,
                cessRate: Number(it.cessRate ?? it.CesRt ?? 0),
                cessAmount: it.cessAmount !== undefined ? Number(it.cessAmount) : undefined,
              };
            })
          : [
              {
                name: String(body.itemName ?? "Goods / Services"),
                hsnCode: String(body.hsnCode ?? ""),
                quantity: Number(body.quantity ?? 1) || 1,
                unit: String(body.unit ?? "NOS"),
                taxableAmount: rawTaxable,
                gstRate: rawRate,
              },
            ];

      const eInvPayload = buildNicEinvoiceV11Payload({
        supTyp,
        isRcm: Boolean(body.isRcm),
        igstOnIntra: Boolean(body.igstOnIntra),
        docType,
        docNo: String(body.docNo ?? (testMode ? `INV-${Date.now().toString().slice(-5)}` : "")),
        docDate: String(body.docDate ?? todayDmyIst()),
        sellerGstin: effectiveGstin,
        sellerName: String(body.fromTrdName ?? (savedEntityName || "Seller Business")),
        sellerAddr1: String(body.fromAddr1 ?? (savedEntityAddress || "")),
        sellerAddr2: typeof body.fromAddr2 === "string" ? body.fromAddr2 : undefined,
        sellerPlace: String(body.fromPlace ?? (savedEntityBranch || "")),
        sellerPincode: eInvFromPin,
        sellerStateCode: body.fromStateCode as number | string | undefined,
        buyerGstin: String(body.toGstin ?? (testMode ? effectiveGstin : "")),
        buyerName: String(body.toTrdName ?? "Buyer Business"),
        buyerAddr1: String(body.toAddr1 ?? ""),
        buyerAddr2: typeof body.toAddr2 === "string" ? body.toAddr2 : undefined,
        buyerPlace: String(body.toPlace ?? ""),
        buyerPincode: eInvToPin,
        buyerStateCode: body.toStateCode as number | string | undefined,
        buyerPos: body.buyerPos as number | string | undefined,
        items: builtItems,
        otherCharges: body.otherCharges !== undefined ? Number(body.otherCharges) : undefined,
        roundOff: body.roundOff !== undefined ? Number(body.roundOff) : undefined,
        totInvValueOverride: body.totInvValue !== undefined ? Number(body.totInvValue) : undefined,
        totInvValFc: body.totInvValFc !== undefined ? Number(body.totInvValFc) : undefined,
        dispatchFrom:
          body.dispatchFrom && typeof body.dispatchFrom === "object"
            ? (body.dispatchFrom as {
                name: string;
                addr1: string;
                addr2?: string;
                place: string;
                pincode: string | number;
                stateCode?: number | string;
              })
            : undefined,
        shipTo:
          body.shipTo && typeof body.shipTo === "object"
            ? (body.shipTo as {
                gstin?: string;
                name: string;
                addr1: string;
                addr2?: string;
                place: string;
                pincode: string | number;
                stateCode?: number | string;
              })
            : undefined,
        expDtls:
          body.expDtls && typeof body.expDtls === "object"
            ? (body.expDtls as {
                shipBNo?: string;
                shipBDt?: string;
                port?: string;
                refClm?: "Y" | "N";
                forCur?: string;
                cntCode?: string;
                expDuty?: number;
              })
            : undefined,
        refDtls:
          body.refDtls && typeof body.refDtls === "object"
            ? (body.refDtls as {
                invRm?: string;
                precDocInvNo?: string;
                precDocInvDt?: string;
                poRefNo?: string;
                poRefDt?: string;
              })
            : undefined,
        ewbDetails:
          body.vehicleNo || body.transporterId
            ? (() => {
                const ewbTransId = typeof body.transporterId === "string" ? body.transporterId.trim().toUpperCase() : "";
                const ewbVeh = typeof body.vehicleNo === "string" ? sanitizeNicVehicleNo(body.vehicleNo) : "";
                const ewbDocNo = typeof body.transDocNo === "string" ? body.transDocNo.trim() : "";
                const ewbMode = typeof body.transMode === "string" ? body.transMode : "";
                const ewbPartAOnly = Boolean(
                  body.partAOnly === true || (ewbTransId && !ewbVeh && (!ewbDocNo || !ewbMode || ewbMode === "1"))
                );
                return {
                  transId: ewbTransId || undefined,
                  transName: typeof body.transporterName === "string" ? body.transporterName : undefined,
                  transMode: ewbPartAOnly ? "" : ewbMode || "1",
                  partAOnly: ewbPartAOnly,
                  distance: Number(body.transDistance ?? 0),
                  transDocNo: ewbPartAOnly ? undefined : ewbDocNo || undefined,
                  transDocDt: !ewbPartAOnly && ewbDocNo && typeof body.transDocDate === "string" ? body.transDocDate : undefined,
                  vehNo: ewbPartAOnly ? undefined : ewbVeh || undefined,
                  vehType: body.vehicleType === "O" ? "O" : "R",
                };
              })()
            : undefined,
      });

      const preflight = validateEinvoicePreflight(eInvPayload);
      if (!testMode && !preflight.ok) {
        return NextResponse.json(
          {
            error: `Pre-flight check blocked E-Invoice IRN: ${preflight.errors.join(" • ")}`,
            preflightErrors: preflight.errors,
            preflightWarnings: preflight.warnings,
            eInvPayload,
          },
          { status: 400 }
        );
      }

      let res = await callGstinApi(
        "/v1/einvoice",
        "POST",
        {
          gstin: effectiveGstin,
          einv_username: effectiveUser,
          gstin_username: effectiveUser,
          password: effectivePass,
          payload: eInvPayload,
          test_mode: testMode,
        },
        effectiveApiKey
      );
      const parsedErr = parseNicGspError(res.data, res.status);
      let extracted = extractEinvoiceFromResponse(res.data);
      let recoveredFromDuplicate = false;

      // 1-Shot Auto-Recovery: Duplicate IRN / already generated → fetch existing IRN + Signed QR
      const docDtls = eInvPayload.DocDtls as { Typ: string; No: string; Dt: string };
      if (!testMode && !extracted.irn && parsedErr.isDuplicateDoc && docDtls.No) {
        const lookRes = await callGstinApi(
          "/v1/einvoice/by-document",
          "POST",
          {
            gstin: effectiveGstin,
            einv_username: effectiveUser,
            password: effectivePass,
            doc_type: docDtls.Typ,
            doc_no: docDtls.No,
            doc_date: docDtls.Dt,
            test_mode: false,
          },
          effectiveApiKey
        );
        const lookExtracted = extractEinvoiceFromResponse(lookRes.data);
        if (lookRes.ok && lookExtracted.irn) {
          extracted = lookExtracted;
          recoveredFromDuplicate = true;
          res = { ok: true, status: 200, data: lookRes.data };
        }
      }

      const irnNo =
        extracted.irn ||
        (testMode ? `IRN${crypto.randomUUID().replace(/-/g, "").slice(0, 24).toUpperCase()}` : "");

      return NextResponse.json(
        {
          action: body.action,
          usedSavedCredentials,
          irnNo: irnNo || undefined,
          ackNo: extracted.ackNo || (testMode ? `ACK-${Date.now().toString().slice(-10)}` : ""),
          ackDt: extracted.ackDt || (testMode ? new Date().toISOString() : ""),
          signedQr: extracted.signedQr || undefined,
          signedInvoice: extracted.signedInvoice || undefined,
          ewbNo: extracted.ewbNo || undefined,
          ewbDt: extracted.ewbDt || undefined,
          ewbValidTill: extracted.ewbValidTill || undefined,
          recoveredFromDuplicate,
          preflightWarnings: preflight.warnings,
          needsCredentials: !res.ok && parsedErr.needsCredentials,
          error: !res.ok ? parsedErr.message || `GSP E-Invoice API error (${res.status})` : undefined,
          eInvPayload,
          gspResponse: res.data,
          status: res.ok ? 200 : res.status,
        },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "ewaybill_agent_scan": {
      return NextResponse.json({
        action: body.action,
        usedSavedCredentials,
        agentRecommendations: [
          {
            task: "GENERATION_QUEUE",
            rule: "Rule 138 CGST",
            recommendation: "Generate E-Way Bills directly on active Sales/Delivery Challans > Rs 50,000.",
          },
          {
            task: "VALIDITY_EXTENSION",
            rule: "8-Hour Expiry Window",
            recommendation: "Extend validity (100km/day or 200km/day) only within 8 hours before or after expiry using Part-B vehicle update.",
          },
          {
            task: "TIMELY_CANCELLATION",
            rule: "24-Hour Cancel Window",
            recommendation: "Auto-flag unshipped E-Way Bills for cancellation within 24 hours of generation before portal lock.",
          },
        ],
      });
    }

    case "gstr1a_fetch_all": {
      const retPeriod = String(body.retPeriod ?? body.returnPeriod ?? currentGstRetPeriod());
      const blocked = await guardReturnPeriod("GSTR1A", retPeriod);
      if (blocked) return blocked;
      const tables = ["b2b", "b2ba", "b2cl", "b2cs", "cdnr", "cdnur", "exp", "nil", "hsnsum", "dociss", "at", "txp"];
      const results = await Promise.all(
        tables.map((t) =>
          callGstinApi(
            "/v1/gstr1a/fetch",
            "POST",
            { gstin: effectiveGstin, ret_period: retPeriod, table: t, test_mode: testMode },
            effectiveApiKey
          )
        )
      );
      const anyOk = results.some((r) => r.ok);
      if (!anyOk && !testMode) {
        const firstErr = results.find((r) => !r.ok);
        return NextResponse.json(
          { action: body.action, retPeriod, gstin: effectiveGstin, testMode, gspResponse: firstErr?.data ?? {}, status: firstErr?.status ?? 502 },
          { status: firstErr?.status && firstErr.status >= 400 ? firstErr.status : 502 }
        );
      }
      const merged: Record<string, unknown> = { gstin: effectiveGstin, fp: retPeriod };
      const tableStatus: Record<string, string> = {};
      tables.forEach((t, i) => {
        const r = results[i];
        const canonicalKey = t === "hsnsum" ? "hsn" : t === "dociss" ? "doc_issue" : t;
        if (!r.ok) {
          tableStatus[canonicalKey] = `HTTP_${r.status}`;
          return;
        }
        tableStatus[canonicalKey] = "OK";
        const d = (r.data as Record<string, unknown>) ?? {};
        const inner = (d.data as Record<string, unknown>) ?? d;
        merged[canonicalKey] =
          inner[canonicalKey] ??
          inner[t] ??
          (["hsnsum", "dociss", "nil"].includes(t) ? inner : []);
      });
      merged._tableStatus = tableStatus;
      return NextResponse.json({ action: body.action, retPeriod, gstin: effectiveGstin, testMode, tableStatus, gspResponse: merged, status: 200 });
    }

    case "gstr1a_fetch":
    case "gstr1a_save":
    case "gstr1a_file": {
      const retPeriod = String(body.retPeriod ?? body.returnPeriod ?? currentGstRetPeriod());
      if (body.action === "gstr1a_fetch") {
        const blocked = await guardReturnPeriod("GSTR1A", retPeriod);
        if (blocked) return blocked;
      }
      const ep =
        body.action === "gstr1a_fetch"
          ? "/v1/gstr1a/fetch"
          : body.action === "gstr1a_save"
            ? "/v1/gstr1a/save"
            : "/v1/gstr1a/file";
      const reqBody: Record<string, unknown> =
        body.action === "gstr1a_fetch"
          ? { table: String(body.table ?? "b2b"), gstin: effectiveGstin, ret_period: retPeriod, test_mode: testMode }
          : body.action === "gstr1a_save"
            ? {
                gstin: effectiveGstin,
                ret_period: retPeriod,
                pan: String(body.pan ?? effectiveGstin.slice(2, 12)),
                payload: body.payload ?? {},
                ...(body.refId ? { ref_id: String(body.refId) } : {}),
                ...(body.stage ? { stage: String(body.stage) } : {}),
                test_mode: testMode,
              }
            : {
                gstin: effectiveGstin,
                ret_period: retPeriod,
                pan: String(body.pan ?? effectiveGstin.slice(2, 12)),
                evc_otp: String(body.evcOtp ?? ""),
                summary: body.summary ?? {},
                test_mode: testMode,
              };
      const res = await callGstinApi(ep, "POST", reqBody, effectiveApiKey);
      return NextResponse.json(
        { action: body.action, gstin: effectiveGstin, retPeriod, testMode, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "ims_fetch":
    case "ims_save":
    case "ims_reset": {
      const retPeriod = String(body.retPeriod ?? body.returnPeriod ?? currentGstRetPeriod());
      if (body.action === "ims_fetch") {
        const blocked = await guardReturnPeriod(String(body.rtnTyp ?? "GSTR2B"), retPeriod);
        if (blocked) return blocked;
      }
      const ep =
        body.action === "ims_fetch" ? "/v1/ims/fetch" : body.action === "ims_save" ? "/v1/ims/save" : "/v1/ims/reset";
      const reqBody: Record<string, unknown> =
        body.action === "ims_fetch"
          ? {
              endpoint: String(body.endpoint ?? "invoices"),
              gstin: effectiveGstin,
              section: String(body.section ?? "B2B"),
              ...(body.status ? { status: String(body.status) } : {}),
              ...(body.goodsType ? { goodsType: String(body.goodsType) } : {}),
              retperiod: retPeriod,
              rtn_typ: String(body.rtnTyp ?? "GSTR2B"),
              ...(body.intTranId ? { int_tran_id: String(body.intTranId) } : {}),
              test_mode: testMode,
            }
          : {
              gstin: effectiveGstin,
              ret_period: retPeriod,
              invdata: body.invdata ?? [],
              ...(body.rtin ? { rtin: String(body.rtin) } : {}),
              test_mode: testMode,
            };
      const res = await callGstinApi(ep, "POST", reqBody, effectiveApiKey);
      return NextResponse.json(
        { action: body.action, gstin: effectiveGstin, retPeriod, testMode, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "gst_reconcile_start": {
      const retPeriod = String(body.retPeriod ?? body.returnPeriod ?? currentGstRetPeriod());
      const res = await callGstinApi(
        "/v1/gst/reconcile",
        "POST",
        {
          gstin: effectiveGstin,
          ret_period: retPeriod,
          invoices: Array.isArray(body.invoices) ? body.invoices : [],
          refresh_2b: Boolean(body.refresh2b),
          test_mode: testMode,
        },
        effectiveApiKey
      );
      return NextResponse.json(
        { action: body.action, gstin: effectiveGstin, retPeriod, testMode, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "gst_reconcile_results": {
      const jobId = String(body.jobId ?? "").trim();
      if (!jobId) return NextResponse.json({ error: "jobId is required" }, { status: 400 });
      const res = await callGstinApi(`/v1/gst/reconcile/${encodeURIComponent(jobId)}/results`, "GET", undefined, effectiveApiKey);
      return NextResponse.json(
        { action: body.action, jobId, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "gstin_complete_profile": {
      const g = String(body.gstin ?? effectiveGstin).trim().toUpperCase();
      const res = await callGstinApi(`/v1/gstin/${encodeURIComponent(g)}/complete`, "GET", undefined, effectiveApiKey);
      return NextResponse.json(
        { action: body.action, gstin: g, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "pan_gstins": {
      const pan = String(body.pan ?? effectiveGstin.slice(2, 12)).trim().toUpperCase();
      const res = await callGstinApi(`/v1/pan/${encodeURIComponent(pan)}/gstins`, "GET", undefined, effectiveApiKey);
      return NextResponse.json(
        { action: body.action, pan, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "udyam_verify": {
      const regNo = String(body.regNo ?? "").trim().toUpperCase().replace(/\s+/g, "");
      if (!regNo) return NextResponse.json({ error: "Udyam Registration No. required (e.g. UDYAM-DL-01-0012345)" }, { status: 400 });
      const formatValid = /^UDYAM-[A-Z]{2}-\d{2}-\d{7}$/.test(regNo);
      if (!formatValid) {
        return NextResponse.json(
          {
            ok: false,
            formatValid: false,
            regNo,
            error: "Invalid Udyam format. Expected: UDYAM-XX-00-0000000 (e.g. UDYAM-DL-01-0012345).",
          },
          { status: 400 }
        );
      }

      // Global DB Cache first -> ₹0 repeat API cost across all users & tenants!
      if (!body.forceRefresh) {
        const cached = await getCachedUdyamProfile(regNo);
        if (cached && String(cached.enterprise_name || "").trim()) {
          return NextResponse.json({
            ok: true,
            formatValid: true,
            source: "DB_CACHE",
            action: body.action,
            regNo,
            enterpriseName: String(cached.enterprise_name || ""),
            enterpriseType: String(cached.enterprise_type || ""),
            activityType: String(cached.activity_type || ""),
            organizationType: String(cached.organization_type || ""),
            address: String(cached.address || ""),
            state: String(cached.state || ""),
            pincode: String(cached.pincode || ""),
            email: String(cached.email || ""),
            dateOfReg: String(cached.date_of_reg || ""),
            enterpriseTypeHistory: Array.isArray(cached.type_history) ? cached.type_history : [],
            status: "Verified (Cached)",
          });
        }
      }

      const res = await callGstinApi(`/v1/udyam/${encodeURIComponent(regNo)}`, "GET", undefined, effectiveApiKey);
      const rawObj = (res.data && typeof res.data === "object" ? res.data : {}) as Record<string, unknown>;
      const inner = (rawObj.data && typeof rawObj.data === "object" ? rawObj.data : rawObj) as Record<string, unknown>;
      const profile = (inner.profile && typeof inner.profile === "object" ? inner.profile : {}) as Record<string, unknown>;
      const offAddr = (inner.official_address && typeof inner.official_address === "object" ? inner.official_address : {}) as Record<string, unknown>;
      const branches = Array.isArray(inner.branch_details) ? (inner.branch_details as Array<Record<string, unknown>>) : [];
      const pick = (...vals: unknown[]) =>
        String(vals.find((v) => v !== undefined && v !== null && String(v).trim() !== "") ?? "").trim();

      const rawType = pick(
        profile.enterprise_type,
        inner.enterprise_type,
        inner.enterpriseType,
        inner.classification
      );
      const normType = /micro/i.test(rawType)
        ? "Micro"
        : /small/i.test(rawType)
          ? "Small"
          : /medium/i.test(rawType)
            ? "Medium"
            : "";
      const rawAct = pick(
        profile.major_activity,
        inner.major_activity,
        inner.majorActivity,
        inner.activity_type,
        inner.activityType
      );
      const normAct = /manufactur/i.test(rawAct)
        ? "Manufacturing"
        : /trad/i.test(rawAct)
          ? "Traders"
          : /servic/i.test(rawAct)
            ? "Services"
            : "";
      const enterpriseName = pick(
        profile.enterprise_name,
        inner.name_of_enterprise,
        inner.enterprise_name,
        inner.enterpriseName,
        inner.name,
        inner.legal_name
      );
      const organizationType = pick(profile.organization_type, inner.organization_type);
      const addressParts = [
        offAddr.flat,
        offAddr.premises,
        offAddr.block,
        offAddr.road,
        offAddr.village,
        offAddr.city,
        offAddr.district,
      ]
        .map((x) => String(x || "").trim())
        .filter(Boolean);
      const fullAddress = Array.from(new Set(addressParts)).join(", ");
      const stateName = pick(offAddr.state, branches[0]?.state, inner.state, inner.state_name, inner.stateName);
      const pincode = pick(offAddr.pincode, branches[0]?.pincode).replace(/\D/g, "").slice(0, 6);
      const email = pick(offAddr.email);
      const dateOfReg = pick(inner.date_of_reg);
      const typeHistory = Array.isArray(inner.enterprise_type_history) ? inner.enterprise_type_history : [];
      const foundOk = Boolean(res.ok && rawObj.found !== false && (enterpriseName || normType));

      if (foundOk) {
        await saveCachedUdyamProfile({
          regNo,
          enterpriseName,
          enterpriseType: normType,
          activityType: normAct,
          organizationType,
          address: fullAddress,
          state: stateName,
          pincode,
          email,
          dateOfReg,
          typeHistory,
          rawPayload: res.data,
        });
      }

      return NextResponse.json(
        {
          ok: foundOk || testMode,
          formatValid: true,
          source: "GSTIN_API_KEY",
          action: body.action,
          regNo,
          enterpriseName,
          enterpriseType: normType,
          activityType: normAct,
          organizationType,
          address: fullAddress,
          state: stateName,
          pincode,
          email,
          dateOfReg,
          enterpriseTypeHistory: typeHistory,
          branches,
          status: foundOk ? "Verified" : "Not Found",
          verifiedAt: new Date().toISOString(),
          gspResponse: res.data,
          error: !foundOk && !testMode ? String(rawObj.error || rawObj.message || "Udyam record not found on portal.") : undefined,
        },
        { status: foundOk || testMode ? 200 : res.status >= 400 ? res.status : 404 }
      );
    }

    case "company_cin_verify": {
      const cin = String(body.cin ?? "").trim().toUpperCase();
      if (!cin) return NextResponse.json({ error: "CIN required" }, { status: 400 });
      const res = await callGstinApi(`/v1/company/${encodeURIComponent(cin)}`, "GET", undefined, effectiveApiKey);
      return NextResponse.json(
        { action: body.action, cin, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "company_search": {
      const name = String(body.name ?? "").trim();
      if (!name) return NextResponse.json({ error: "Company name required" }, { status: 400 });
      const res = await callGstinApi(`/v1/company/search?name=${encodeURIComponent(name)}&limit=10`, "GET", undefined, effectiveApiKey);
      return NextResponse.json(
        { action: body.action, name, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "hsn_lookup": {
      const code = String(body.code ?? "").trim();
      if (!code) return NextResponse.json({ error: "HSN/SAC code required" }, { status: 400 });
      const res = await callGstinApi(`/v1/hsn/${encodeURIComponent(code)}`, "GET", undefined, effectiveApiKey);
      return NextResponse.json(
        { action: body.action, code, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "hsn_search": {
      const q = String(body.q ?? "").trim();
      if (!q) return NextResponse.json({ error: "Search query required" }, { status: 400 });
      const res = await callGstinApi(`/v1/hsn/search?q=${encodeURIComponent(q)}&limit=15`, "GET", undefined, effectiveApiKey);
      return NextResponse.json(
        { action: body.action, q, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "api_stats": {
      const res = await callGstinApi("/v1/gstin/stats/me", "GET", undefined, effectiveApiKey);
      return NextResponse.json(
        { action: body.action, gspResponse: res.data, status: res.status },
        { status: res.ok ? 200 : res.status }
      );
    }

    case "einvoice_details":
    case "einvoice_by_document": {
      const ep = body.action === "einvoice_details" ? "/v1/einvoice/details" : "/v1/einvoice/by-document";
      const reqBody =
        body.action === "einvoice_details"
          ? { gstin: effectiveGstin, einv_username: effectiveUser, password: effectivePass, irn: String(body.irn ?? ""), test_mode: testMode }
          : {
              gstin: effectiveGstin,
              einv_username: effectiveUser,
              password: effectivePass,
              doc_type: String(body.docType ?? "INV"),
              doc_no: String(body.docNo ?? ""),
              doc_date: String(body.docDate ?? ""),
              test_mode: testMode,
            };
      const res = await callGstinApi(ep, "POST", reqBody, effectiveApiKey);
      const norm = extractEinvoiceFromResponse(res.data);
      return NextResponse.json(
        {
          action: body.action,
          usedSavedCredentials,
          irnNo: norm.irn || undefined,
          ackNo: norm.ackNo || undefined,
          ackDt: norm.ackDt || undefined,
          signedQr: norm.signedQr || undefined,
          ewbNo: norm.ewbNo || undefined,
          gspResponse: res.data,
          status: res.status,
        },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "ewaybill_from_irn": {
      const irn = String(body.irn ?? "").trim();
      const transId = String(body.transId ?? body.transporterId ?? "").trim().toUpperCase();
      const rawVeh = sanitizeNicVehicleNo(String(body.vehicleNo ?? ""));
      const transDocNo = String(body.transDocNo ?? "").trim();
      const rawMode = String(body.transMode ?? "");
      const isPartAOnly = Boolean(
        body.partAOnly === true || (transId && !rawVeh && (!transDocNo || !rawMode || rawMode === "1"))
      );
      const vehicleNo = isPartAOnly ? "" : rawVeh;
      if (!testMode && (!effectiveUser || !effectivePass)) {
        return NextResponse.json({ error: "Save NIC IRP API credentials first.", needsCredentials: true }, { status: 400 });
      }
      if (!testMode && irn.length < 32) {
        return NextResponse.json({ error: "Valid 64-character IRN is required to generate E-Way Bill from IRN." }, { status: 400 });
      }
      if (!testMode && isPartAOnly && (!transId || !isValidNicTransporterId(transId))) {
        return NextResponse.json({ error: "Valid 15-char Transporter ID / GSTIN is required for Part-A Only E-Way Bill from IRN." }, { status: 400 });
      }
      if (!testMode && !vehicleNo && !transId) {
        return NextResponse.json({ error: "Provide Vehicle No. or Transporter ID to generate E-Way Bill from IRN." }, { status: 400 });
      }
      const res = await callGstinApi(
        "/v1/ewaybill/from-irn",
        "POST",
        {
          gstin: effectiveGstin,
          einv_username: effectiveUser,
          password: effectivePass,
          irn,
          distance: Math.max(0, Math.min(4000, Math.round(Number(body.distance ?? body.transDistance ?? 0)))),
          ...(!isPartAOnly ? { trans_mode: rawMode || "1" } : {}),
          ...(vehicleNo ? { vehicle_no: vehicleNo } : {}),
          ...(transId ? { trans_id: transId } : {}),
          ...(body.transName ? { trans_name: String(body.transName).trim() } : {}),
          ...(!isPartAOnly && transDocNo ? { trans_doc_no: transDocNo } : {}),
          ...(!isPartAOnly && transDocNo && body.transDocDate ? { trans_doc_dt: toDmyDateIst(String(body.transDocDate)) } : {}),
          test_mode: testMode,
        },
        effectiveApiKey
      );
      const errInfo = parseNicGspError(res.data, res.status);
      const extracted = extractEwbFromResponse(res.data);
      let savedOfficialPdf: { id: string; url: string; fileName: string; fileSize: number } | null = null;
      if (
        !testMode &&
        res.ok &&
        extracted.ewayBillNo &&
        loadedAuthorizedEntity &&
        typeof body.voucherId === "string" &&
        body.voucherId
      ) {
        try {
          const pdfRes = await callGstinApi(
            "/v1/ewaybill/pdf",
            "POST",
            {
              gstin: effectiveGstin,
              gstin_username: effectiveUser,
              password: effectivePass,
              ewaybill_no: extracted.ewayBillNo,
              print_type: "detailed",
              format: "base64",
              test_mode: false,
            },
            effectiveApiKey
          );
          const autoB64 = extractGspPdfBase64(pdfRes.data);
          if (pdfRes.ok && autoB64) {
            savedOfficialPdf = await persistOfficialEwbPdfToDb({
              tenantId: loadedTenantId,
              entityId: loadedEntityId,
              voucherId: body.voucherId,
              ewayBillNo: extracted.ewayBillNo,
              printType: "detailed",
              pdfBase64: autoB64,
              actorUserId: user.id,
              actorEmail: user.email || "",
              restrictedEntityId: loadedRestrictedEntityId,
            });
          }
        } catch {
          // Best-effort auto-archive
        }
      }
      return NextResponse.json(
        {
          action: body.action,
          usedSavedCredentials,
          ewayBillNo: extracted.ewayBillNo || undefined,
          ewayDate: extracted.ewayDate || undefined,
          ewayValidUntil: extracted.ewayValidUntil || undefined,
          ewayQrPayload: extracted.ewayQrPayload || undefined,
          officialPdfSaved: Boolean(savedOfficialPdf),
          savedAttachmentId: savedOfficialPdf?.id,
          savedFileUrl: savedOfficialPdf?.url,
          savedFileName: savedOfficialPdf?.fileName,
          needsCredentials: !res.ok && errInfo.needsCredentials,
          error: !res.ok ? errInfo.message : undefined,
          gspResponse: res.data,
          status: res.status,
        },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "ewaybill_pdf": {
      const ewaybillNo = String(body.ewaybillNo ?? body.ewbNo ?? "").replace(/\s+/g, "").trim();
      const printType = body.printType === "regular" ? "regular" : "detailed";
      if (!testMode && (!effectiveUser || !effectivePass)) {
        return NextResponse.json({ error: "Save NIC API credentials first.", needsCredentials: true }, { status: 400 });
      }
      if (!testMode && !/^\d{12}$/.test(ewaybillNo)) {
        return NextResponse.json({ error: "Valid 12-digit E-Way Bill number is required to download the official NIC PDF." }, { status: 400 });
      }
      const res = await callGstinApi(
        "/v1/ewaybill/pdf",
        "POST",
        {
          gstin: effectiveGstin,
          gstin_username: effectiveUser,
          password: effectivePass,
          ewaybill_no: ewaybillNo,
          print_type: printType,
          format: "base64",
          test_mode: testMode,
        },
        effectiveApiKey
      );
      const rec = (res.data && typeof res.data === "object" ? res.data : {}) as Record<string, unknown>;
      const logicalFail = rec.success === false;
      const errInfo = parseNicGspError(res.data, res.status);
      const pdfBase64 = extractGspPdfBase64(res.data);
      const okFinal = res.ok && !logicalFail && Boolean(pdfBase64);
      const resolvedEwbNo = String(rec.ewaybill_no ?? ewaybillNo).trim();
      let savedOfficialPdf: { id: string; url: string; fileName: string; fileSize: number } | null = null;
      if (
        okFinal &&
        loadedAuthorizedEntity &&
        typeof body.voucherId === "string" &&
        body.voucherId
      ) {
        try {
          savedOfficialPdf = await persistOfficialEwbPdfToDb({
            tenantId: loadedTenantId,
            entityId: loadedEntityId,
            voucherId: body.voucherId,
            ewayBillNo: resolvedEwbNo,
            printType,
            pdfBase64,
            actorUserId: user.id,
            actorEmail: user.email || "",
            restrictedEntityId: loadedRestrictedEntityId,
          });
        } catch {
          // Return the PDF even if VPS disk archiving fails
        }
      }
      return NextResponse.json(
        {
          action: body.action,
          usedSavedCredentials,
          ewayBillNo: resolvedEwbNo,
          printType,
          contentType: String(rec.content_type ?? "application/pdf"),
          pdfBase64: pdfBase64 || undefined,
          officialPdfSaved: Boolean(savedOfficialPdf),
          savedAttachmentId: savedOfficialPdf?.id,
          savedFileUrl: savedOfficialPdf?.url,
          savedFileName: savedOfficialPdf?.fileName,
          needsCredentials: !okFinal && errInfo.needsCredentials,
          error: !okFinal ? errInfo.message || "Official NIC E-Way Bill PDF unavailable from GSP portal." : undefined,
          status: okFinal ? 200 : res.status >= 400 ? res.status : 400,
        },
        { status: okFinal || testMode ? 200 : res.status >= 400 ? res.status : 400 }
      );
    }

    case "ewaybill_reject":
    case "ewaybill_close":
    case "ewaybill_update_transporter":
    case "ewaybill_consolidated":
    case "ewaybill_other_party_list":
    case "ewaybill_transporter_list": {
      const mapEp: Record<string, string> = {
        ewaybill_reject: "/v1/ewaybill/reject",
        ewaybill_close: "/v1/ewaybill/close",
        ewaybill_update_transporter: "/v1/ewaybill/update-transporter",
        ewaybill_consolidated: "/v1/ewaybill/consolidated",
        ewaybill_other_party_list: "/v1/ewaybill/other-party/list",
        ewaybill_transporter_list: "/v1/ewaybill/transporter/list",
      };
      const reqBody: Record<string, unknown> = {
        gstin: effectiveGstin,
        gstin_username: effectiveUser,
        password: effectivePass,
        test_mode: testMode,
      };
      if (body.ewaybillNo) reqBody.ewaybill_no = String(body.ewaybillNo);
      if (body.transporterId) reqBody.transporter_id = String(body.transporterId);
      if (body.closureDate) reqBody.closure_date = String(body.closureDate);
      if (body.remarks) reqBody.remarks = String(body.remarks);
      if (body.date) reqBody.date = String(body.date);
      if (Array.isArray(body.ewaybillNos)) reqBody.ewaybill_nos = body.ewaybillNos;
      if (body.fromPlace) reqBody.from_place = String(body.fromPlace);
      if (body.fromState) reqBody.from_state = Number(body.fromState);
      if (body.transMode) reqBody.trans_mode = String(body.transMode);
      if (body.vehicleNo) reqBody.vehicle_no = String(body.vehicleNo);
      const res = await callGstinApi(mapEp[body.action], "POST", reqBody, effectiveApiKey);
      return NextResponse.json(
        { action: body.action, usedSavedCredentials, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "watchlists_list": {
      const res = await callGstinApi("/v1/watchlists", "GET", undefined, effectiveApiKey);
      return NextResponse.json({ action: body.action, gspResponse: res.data, status: res.status }, { status: res.ok ? 200 : res.status });
    }

    case "watchlists_create": {
      const res = await callGstinApi(
        "/v1/watchlists",
        "POST",
        { name: String(body.name ?? "Vendor GST Compliance Watch"), frequency: String(body.frequency ?? "weekly") },
        effectiveApiKey
      );
      return NextResponse.json({ action: body.action, gspResponse: res.data, status: res.status }, { status: res.ok ? 200 : res.status });
    }

    case "watchlists_add_entries": {
      const wlId = String(body.watchlistId ?? "").trim();
      if (!wlId) return NextResponse.json({ error: "watchlistId required" }, { status: 400 });
      const res = await callGstinApi(
        `/v1/watchlists/${encodeURIComponent(wlId)}/entries`,
        "POST",
        { gstins: Array.isArray(body.gstins) ? body.gstins : [] },
        effectiveApiKey
      );
      return NextResponse.json({ action: body.action, gspResponse: res.data, status: res.status }, { status: res.ok ? 200 : res.status });
    }

    case "watchlists_events": {
      const wlId = String(body.watchlistId ?? "").trim();
      if (!wlId) return NextResponse.json({ error: "watchlistId required" }, { status: 400 });
      const res = await callGstinApi(`/v1/watchlists/${encodeURIComponent(wlId)}/events`, "GET", undefined, effectiveApiKey);
      return NextResponse.json({ action: body.action, gspResponse: res.data, status: res.status }, { status: res.ok ? 200 : res.status });
    }

    case "webhooks_list": {
      const res = await callGstinApi("/v1/webhooks", "GET", undefined, effectiveApiKey);
      return NextResponse.json({ action: body.action, gspResponse: res.data, status: res.status }, { status: res.ok ? 200 : res.status });
    }

    case "webhooks_create": {
      const url = String(body.url ?? "").trim();
      if (!url) return NextResponse.json({ error: "Webhook url required" }, { status: 400 });
      const res = await callGstinApi("/v1/webhooks", "POST", { url }, effectiveApiKey);
      return NextResponse.json({ action: body.action, gspResponse: res.data, status: res.status }, { status: res.ok ? 200 : res.status });
    }

    case "gst_liability_ledger_fetch":
    case "gst_reversal_ledger_fetch":
    case "gst_rcm_ledger_fetch":
    case "gst_notices_fetch":
    case "gst_challan_create":
    case "gst_challan_status":
    case "gst_pmt09_transfer":
    case "gst_drc03_submit":
    case "gst_refund_apply":
    case "gst_refund_status": {
      const retPeriod = String(body.retPeriod ?? body.returnPeriod ?? currentGstRetPeriod());
      const epMap: Record<string, { path: string; method: "GET" | "POST"; label: string; portalPath: string }> = {
        gst_liability_ledger_fetch: {
          path: "/v1/gst/ledgers/liability",
          method: "POST",
          label: "Electronic Liability Register (PMT-01)",
          portalPath: "Services → Ledgers → Electronic Liability Register",
        },
        gst_reversal_ledger_fetch: {
          path: "/v1/gst/ledgers/reversal",
          method: "POST",
          label: "Electronic Credit Reversal & Reclaim Statement (Table 4B2 / 4D1)",
          portalPath: "Services → Ledgers → Electronic Credit Reversal and Re-claimed Statement",
        },
        gst_rcm_ledger_fetch: {
          path: "/v1/gst/ledgers/rcm",
          method: "POST",
          label: "RCM Liability & ITC Statement (Sec 9(3) / 9(4))",
          portalPath: "Services → Ledgers → RCM Liability/ITC Statement",
        },
        gst_notices_fetch: {
          path: "/v1/gst/notices",
          method: "POST",
          label: "GST Notices & Orders (ASMT-10 / DRC-01 / DRC-01B / DRC-01C / DRC-07)",
          portalPath: "Services → User Services → View Notices and Orders",
        },
        gst_challan_create: {
          path: "/v1/gst/challan/create",
          method: "POST",
          label: "Generate Payment Challan (PMT-06)",
          portalPath: "Services → Payments → Create Challan",
        },
        gst_challan_status: {
          path: "/v1/gst/challan/status",
          method: "POST",
          label: "Check CPIN / CIN Challan Status",
          portalPath: "Services → Payments → Challan History",
        },
        gst_pmt09_transfer: {
          path: "/v1/gst/pmt09/transfer",
          method: "POST",
          label: "Cash Ledger Head Transfer (PMT-09)",
          portalPath: "Services → Ledgers → Electronic Cash Ledger → File GST PMT-09",
        },
        gst_drc03_submit: {
          path: "/v1/gst/drc03/submit",
          method: "POST",
          label: "Voluntary / Notice Payment (DRC-03)",
          portalPath: "Services → User Services → My Applications → DRC-03",
        },
        gst_refund_apply: {
          path: "/v1/gst/refunds/apply",
          method: "POST",
          label: "Submit Refund Application (RFD-01)",
          portalPath: "Services → Refunds → Application for Refund (RFD-01)",
        },
        gst_refund_status: {
          path: "/v1/gst/refunds/status",
          method: "POST",
          label: "Track Refund Application Status (ARN)",
          portalPath: "Services → Refunds → Track Application Status",
        },
      };
      const meta = epMap[body.action];
      const reqPayload: Record<string, unknown> = {
        gstin: effectiveGstin,
        ret_period: retPeriod,
        test_mode: testMode,
        ...(body.arn ? { arn: String(body.arn).trim().toUpperCase() } : {}),
        ...(body.cpin ? { cpin: String(body.cpin).trim() } : {}),
        ...(body.payload && typeof body.payload === "object" ? { payload: body.payload } : {}),
        ...(body.fromDate ? { from_date: String(body.fromDate) } : {}),
        ...(body.toDate ? { to_date: String(body.toDate) } : {}),
      };
      const res = await callGstinApi(meta.path, meta.method, reqPayload, effectiveApiKey);
      const unsupportedOnProvider = res.status === 404 || res.status === 405 || res.status === 501;
      return NextResponse.json(
        {
          action: body.action,
          label: meta.label,
          gstin: effectiveGstin,
          retPeriod,
          testMode,
          providerUnsupported: unsupportedOnProvider,
          portalUrl: "https://services.gst.gov.in/services/login",
          portalPath: meta.portalPath,
          note: unsupportedOnProvider
            ? `${meta.label} endpoint (${meta.path}) is not currently active on gstinapi.in v1.2.0. Never fabricated — use the official JSON draft export + GST Portal (${meta.portalPath}) or configure a direct GSTN GSP.`
            : res.ok
              ? `Live response received for ${meta.label}.`
              : `GSP returned HTTP ${res.status} for ${meta.label}.`,
          gspResponse: res.data,
          status: res.status,
        },
        { status: res.ok ? 200 : unsupportedOnProvider ? 200 : res.status }
      );
    }

    default:
      return NextResponse.json({ error: `Unsupported GSP action: ${body.action}` }, { status: 400 });
  }
  };

  try {
    const ctxRetPeriod = String(body.retPeriod ?? body.returnPeriod ?? "").trim();
    const response = await runWithGstApiContext(
      {
        tenantId: loadedTenantId || null,
        entityId: loadedEntityId || null,
        userId: user.id,
        userEmail: user.email || "",
        action: String(body.action || ""),
        targetRef: effectiveGstin || "",
        gstin: effectiveGstin || "",
        retPeriod: ctxRetPeriod,
        isTestMode: testMode,
        sourceRoute: "api/gst/gsp",
      },
      () => executeGspSwitch()
    );
    if (!response.ok) {
      try {
        const cloneJson = (await response.clone().json().catch(() => null)) as Record<string, unknown> | null;
        const errMsg =
          (typeof cloneJson?.error === "string" && cloneJson.error) ||
          (typeof cloneJson?.note === "string" && cloneJson.note) ||
          `GSP action ${body.action} failed with HTTP ${response.status}`;
        void logSystemErrorSafe({
          tenantId: loadedTenantId || null,
          source: `api/gst/gsp:${body.action}`,
          message: errMsg,
          httpStatus: response.status,
          errorCode: cloneJson?.skippedBeforeRegDate ? "PRE_REG_DATE_BLOCKED" : undefined,
          context: {
            action: body.action,
            retPeriod: body.retPeriod ?? body.returnPeriod,
            testMode,
          },
        });
      } catch {
        // Non-blocking error telemetry
      }
      return response;
    }

    // Automatic VPS PostgreSQL persistence for EVERY successful LIVE GST Portal API call
    if (!testMode && loadedAuthorizedEntity && loadedTenantId && loadedEntityId) {
      try {
        const resJson = (await response.clone().json().catch(() => null)) as Record<string, unknown> | null;
        if (resJson && !resJson.apiCallSkipped && !resJson.cached) {
          const act = String(body.action || "");
          const rp = String(resJson.retPeriod ?? ctxRetPeriod ?? currentGstRetPeriod());
          let dbSaved: Record<string, unknown> | null = null;

          const tblLower = String(body.table || "").trim().toLowerCase();
          const isGstr1SummaryOnly = ["hsn", "hsnsum", "doc_issue", "dociss", "nil"].includes(tblLower);
          if (act === "gstr1_fetch_extras" || (act === "gstr1_fetch" && isGstr1SummaryOnly)) {
            dbSaved = {
              persisted: true,
              summarySaved: true,
              table: "gst_portal_api_snapshots",
              returnType: "GSTR1",
              retPeriod: rp,
            };
          } else if (act === "gstr1_fetch_all" || (act === "gstr1_fetch" && body.table)) {
            const p = await persistPortalReturnRowsToDb({
              tenantId: loadedTenantId,
              entityId: loadedEntityId,
              returnType: "GSTR1",
              retPeriod: rp,
              payload: resJson.gspResponse,
              replaceMode: act === "gstr1_fetch_all" ? "PERIOD" : "SECTIONS",
              onlySections: body.table ? [String(body.table).toUpperCase()] : undefined,
            });
            dbSaved = { ...p, table: "gst_portal_records", returnType: "GSTR1", retPeriod: rp };
          } else if (act === "gstr1a_fetch_all" || act === "gstr1a_fetch") {
            const p = await persistPortalReturnRowsToDb({
              tenantId: loadedTenantId,
              entityId: loadedEntityId,
              returnType: "GSTR1A",
              retPeriod: rp,
              payload: resJson.gspResponse,
              replaceMode: act === "gstr1a_fetch_all" ? "PERIOD" : "SECTIONS",
              onlySections: body.table ? [String(body.table).toUpperCase()] : undefined,
            });
            dbSaved = { ...p, table: "gst_portal_records", returnType: "GSTR1A", retPeriod: rp };
          } else if (act === "gstr2a_fetch_all" || act === "gstr2a_fetch") {
            const p = await persistPortalReturnRowsToDb({
              tenantId: loadedTenantId,
              entityId: loadedEntityId,
              returnType: "GSTR2A",
              retPeriod: rp,
              payload: resJson.gspResponse,
              replaceMode: act === "gstr2a_fetch_all" ? "PERIOD" : "SECTIONS",
              onlySections: body.table ? [String(body.table).toUpperCase()] : undefined,
            });
            dbSaved = { ...p, table: "gst_portal_records", returnType: "GSTR2A", retPeriod: rp };
          } else if (act === "gstr2b_fetch" || act === "gstr2b_generate") {
            const p = await persistPortalReturnRowsToDb({
              tenantId: loadedTenantId,
              entityId: loadedEntityId,
              returnType: "GSTR2B",
              retPeriod: rp,
              payload: resJson.gspResponse,
              replaceMode: "PERIOD",
            });
            dbSaved = { ...p, table: "gst_portal_records", returnType: "GSTR2B", retPeriod: rp };
          } else if (act === "ims_fetch") {
            const p = await persistPortalReturnRowsToDb({
              tenantId: loadedTenantId,
              entityId: loadedEntityId,
              returnType: "IMS",
              retPeriod: rp,
              payload: resJson.gspResponse,
              replaceMode: "SECTIONS",
              onlySections: [String(body.section || "B2B").toUpperCase()],
            });
            dbSaved = { ...p, table: "gst_portal_records", returnType: "IMS", retPeriod: rp };
          } else if (act === "gstr3b_fetch") {
            dbSaved = {
              persisted: Boolean(resJson.gspResponse && typeof resJson.gspResponse === "object"),
              table: "gst_portal_api_snapshots",
              returnType: "GSTR3B",
              retPeriod: rp,
              summarySaved: true,
            };
          } else if (act === "gstr3b_ledgers" || act === "gst_ledgers_fetch") {
            const okHub = await persistLedgerSnapshotToHubDb({
              tenantId: loadedTenantId,
              entityId: loadedEntityId,
              retPeriod: rp,
              gspResponse: resJson.gspResponse,
            });
            dbSaved = { persisted: okHub, table: "ml_model_registry:gst_portal_hub", retPeriod: rp };
          } else if (act === "gstin_complete_profile") {
            const okProf = await persistGstinProfileToCacheDb(String(resJson.gstin || effectiveGstin), resJson.gspResponse);
            dbSaved = { persisted: okProf, table: "gstin_directory_cache" };
          } else if (
            act === "ewaybill_generate" ||
            act === "ewaybill_details" ||
            act === "ewaybill_lookup" ||
            act === "ewaybill_from_irn" ||
            act === "ewaybill_extend" ||
            act === "ewaybill_update_vehicle" ||
            act === "ewaybill_cancel"
          ) {
            const okVch = await persistVoucherEinvoiceOrEwbToDb({
              tenantId: loadedTenantId,
              entityId: loadedEntityId,
              voucherId: typeof body.voucherId === "string" ? body.voucherId : undefined,
              ewayBillNo: typeof resJson.ewayBillNo === "string" ? resJson.ewayBillNo : undefined,
              ewayDate: typeof resJson.ewayDate === "string" ? resJson.ewayDate : undefined,
              ewayValidUntil:
                act === "ewaybill_cancel"
                  ? `CANCELLED${typeof resJson.cancelDate === "string" && resJson.cancelDate ? ` (${resJson.cancelDate})` : ""}`
                  : typeof resJson.ewayValidUntil === "string"
                    ? resJson.ewayValidUntil
                    : undefined,
              ewayQrPayload: typeof resJson.ewayQrPayload === "string" ? resJson.ewayQrPayload : undefined,
              ...(act === "ewaybill_update_vehicle"
                ? {
                    vehicleNo: typeof resJson.vehicleNo === "string" ? resJson.vehicleNo : undefined,
                    ewayPartBUpdated: true,
                  }
                : {}),
            });
            dbSaved = { persisted: true, voucherUpdated: okVch, table: "gst_portal_api_snapshots" };
          } else if (act === "einvoice_cancel") {
            const okVch = await persistVoucherEinvoiceOrEwbToDb({
              tenantId: loadedTenantId,
              entityId: loadedEntityId,
              voucherId: typeof body.voucherId === "string" ? body.voucherId : undefined,
              irnStatus: "CNL",
            });
            dbSaved = { persisted: true, voucherUpdated: okVch, table: "gst_portal_api_snapshots" };
          } else if (act === "einvoice_generate" || act === "einvoice_details" || act === "einvoice_by_document") {
            const extractedEinv = extractEinvoiceFromResponse(resJson.gspResponse);
            const okVch = await persistVoucherEinvoiceOrEwbToDb({
              tenantId: loadedTenantId,
              entityId: loadedEntityId,
              voucherId: typeof body.voucherId === "string" ? body.voucherId : undefined,
              irnNo: typeof resJson.irnNo === "string" ? resJson.irnNo : extractedEinv.irn || undefined,
              irnAckNo: typeof resJson.ackNo === "string" ? resJson.ackNo : extractedEinv.ackNo || undefined,
              irnAckDate: typeof resJson.ackDt === "string" ? resJson.ackDt : extractedEinv.ackDt || undefined,
              irnSignedQr: typeof resJson.signedQr === "string" ? resJson.signedQr : extractedEinv.signedQr || undefined,
              irnStatus: "ACT",
              ewayBillNo: typeof resJson.ewbNo === "string" ? resJson.ewbNo : extractedEinv.ewbNo || undefined,
              ewayDate: extractedEinv.ewbDt || undefined,
              ewayValidUntil: extractedEinv.ewbValidTill || undefined,
            });
            dbSaved = { persisted: true, voucherUpdated: okVch, table: "gst_portal_api_snapshots" };
          } else {
            dbSaved = { persisted: true, table: "gst_portal_api_snapshots" };
          }

          return NextResponse.json({ ...resJson, dbSaved }, { status: response.status });
        }
      } catch (persistErr) {
        console.warn("[api/gst/gsp] auto-persist warning:", persistErr instanceof Error ? persistErr.message : persistErr);
      }
    }
    return response;
  } catch (err) {
    await logSystemErrorSafe({
      tenantId: loadedTenantId || null,
      source: `api/gst/gsp:${body.action}`,
      message: err,
      httpStatus: 500,
      context: { action: body.action, testMode },
    });
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Unexpected GSP server failure" },
      { status: 500 }
    );
  }
}
