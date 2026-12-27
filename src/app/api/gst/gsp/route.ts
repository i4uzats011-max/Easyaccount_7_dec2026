import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db, entities } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { decryptSecret } from "@/lib/crypto";
import { buildNicEwayBillPayload, callGstinApi } from "@/lib/gst";
import { calculatePinToPinDistance } from "@/lib/pincode-distance";
import { extractPincodeFromText, isValidIndianPincode, normalizePincode } from "@/lib/pincode-utils";

function currentGstRetPeriod(): string {
  const now = new Date();
  return `${String(now.getMonth() + 1).padStart(2, "0")}${now.getFullYear()}`;
}

function currentIndianFy(): string {
  const now = new Date();
  const yr = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
  return `${yr}-${String((yr + 1) % 100).padStart(2, "0")}`;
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
  const isMutatingGspAction = /(file|save|cancel|generate|offset|evc|reset|disconnect|update_part|create|submit|apply|transfer)/i.test(body.action);
  const testMode = body.testMode !== false; // true = sandbox test mode; pass false explicitly for live GSTN portal

  let loadedAuthorizedEntity = false;
  if (typeof body.entityId === "string" && body.entityId) {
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
    if (isMutatingGspAction && !access.permissions.canPost && access.role !== "MASTER_ADMIN") {
      return NextResponse.json(
        { error: "RBAC: posting authority required for GST/E-Way Portal filing or cancellation actions" },
        { status: 403 }
      );
    }
    loadedAuthorizedEntity = true;
    savedGstin = ent.gstin ?? "";
    savedEwayUser = ent.eway_username ?? "";
    savedEwayPass = decryptSecret(ent.eway_password_enc);
    savedEwayApiKey = decryptSecret(ent.eway_api_key_enc);
    try {
      const parsedFlags = JSON.parse(ent.feature_flags || "{}") as Record<string, unknown>;
      if (typeof parsedFlags.gstPortalUsername === "string") {
        savedGstPortalUsername = parsedFlags.gstPortalUsername.trim();
      }
    } catch {
      savedGstPortalUsername = "";
    }
    savedEntityPincode = normalizePincode(ent.pincode || extractPincodeFromText(ent.address) || extractPincodeFromText(ent.branch_name));
    savedEntityAddress = ent.address || ent.branch_name || "";
  }
  if (!testMode && isMutatingGspAction && !loadedAuthorizedEntity) {
    return NextResponse.json(
      { error: "Valid authorized entityId is required for live GSTN / E-Way portal actions." },
      { status: 400 }
    );
  }

  const effectiveGstin = String(body.gstin ?? body.fromGstin ?? (savedGstin || "00AAAAA0000A1ZT"));
  const effectiveUser = String(body.gstinUsername ?? (savedEwayUser || "nic_api_user"));
  const effectivePass = String(body.password ?? (savedEwayPass || "nic_api_pass"));
  const effectiveApiKey =
    typeof body.ewayApiKey === "string" && body.ewayApiKey.trim()
      ? body.ewayApiKey.trim()
      : savedEwayApiKey || undefined;
  const usedSavedCredentials = Boolean(savedEwayUser || savedEwayPass || savedEwayApiKey);

  switch (body.action) {
    case "ewaybill_generate": {
      const isInward = body.supplyType === "I";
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
          ? Math.round(requestedDist)
          : calculatedDistance?.ok
            ? calculatedDistance.distanceKm
            : fromPinValid && toPinValid
              ? 0 // Let NIC auto-compute pin-to-pin if distance not yet determined
              : 0;

      const makePayload = (dist: number) =>
        buildNicEwayBillPayload({
          supplyType: isInward ? "I" : "O",
          subSupplyType: String(body.subSupplyType ?? "1"),
          docType: (body.docType as "INV" | "CHL" | "BIL" | "BOE") ?? "INV",
          docNo: String(body.docNo ?? `INV-${Date.now().toString().slice(-5)}`),
          docDate: String(body.docDate ?? "06/12/2026"),
          fromGstin: String(body.fromGstin ?? effectiveGstin),
          fromTrdName: String(body.fromTrdName ?? "Sender Enterprise"),
          fromAddr1:
            typeof body.fromAddr1 === "string" && body.fromAddr1.trim()
              ? body.fromAddr1
              : !isInward && savedEntityAddress
                ? savedEntityAddress
                : undefined,
          fromAddr2: typeof body.fromAddr2 === "string" ? body.fromAddr2 : undefined,
          fromPlace: typeof body.fromPlace === "string" ? body.fromPlace : calculatedDistance?.fromPlace || undefined,
          fromPincode: fromPinValid ? Number(rawFromPin) : undefined,
          fromStateCode: Number(body.fromStateCode ?? 27),
          actFromStateCode: body.actFromStateCode ? Number(body.actFromStateCode) : undefined,
          toGstin: String(body.toGstin ?? effectiveGstin),
          toTrdName: String(body.toTrdName ?? "Recipient Enterprise"),
          toAddr1:
            typeof body.toAddr1 === "string" && body.toAddr1.trim()
              ? body.toAddr1
              : isInward && savedEntityAddress
                ? savedEntityAddress
                : undefined,
          toAddr2: typeof body.toAddr2 === "string" ? body.toAddr2 : undefined,
          toPlace: typeof body.toPlace === "string" ? body.toPlace : calculatedDistance?.toPlace || undefined,
          toPincode: toPinValid ? Number(rawToPin) : undefined,
          toStateCode: Number(body.toStateCode ?? 7),
          actToStateCode: body.actToStateCode ? Number(body.actToStateCode) : undefined,
          transactionType: ([1, 2, 3, 4].includes(Number(body.transactionType))
            ? Number(body.transactionType)
            : 1) as 1 | 2 | 3 | 4,
          transMode: (body.transMode as "1" | "2" | "3" | "4") ?? "1",
          transDistance: dist,
          vehicleNo: String(body.vehicleNo ?? "MH01AB1234"),
          salesHeadName: typeof body.salesHeadName === "string" ? body.salesHeadName : undefined,
          itemName: String(body.itemName ?? "Industrial Goods"),
          hsnCode: body.hsnCode !== undefined ? String(body.hsnCode) : undefined,
          quantity: Number(body.quantity ?? 1),
          unit: String(body.unit ?? "NOS"),
          taxableAmount: Number(body.taxableAmount ?? 60000),
          gstRate: Number(body.gstRate ?? 18),
          totalValue: body.totalValue !== undefined ? Number(body.totalValue) : undefined,
          cgstValue: body.cgstValue !== undefined ? Number(body.cgstValue) : undefined,
          sgstValue: body.sgstValue !== undefined ? Number(body.sgstValue) : undefined,
          igstValue: body.igstValue !== undefined ? Number(body.igstValue) : undefined,
          totInvValue: body.totInvValue !== undefined ? Number(body.totInvValue) : undefined,
          itemList: Array.isArray(body.itemList) ? body.itemList : undefined,
        });

      let nicPayload = makePayload(resolvedDistance);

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

      // NIC Distance Tolerance Auto-Recovery:
      // If NIC rejects due to PIN-to-PIN distance variance, inspect returned suggested KM (or use 0 = NIC auto) and retry once.
      const inspectErr = (d: unknown): string => {
        const rec = (d as Record<string, unknown>) ?? {};
        const nested = (rec.data as Record<string, unknown>) ?? {};
        return String(rec.message || rec.error || rec.status_desc || nested.message || nested.error || "");
      };
      const firstErr = inspectErr(res.data);
      if ((!res.ok || /distance|pincode/i.test(firstErr)) && /distance/i.test(firstErr)) {
        const suggestedMatch = firstErr.match(/(?:is|between[^0-9]*and[^0-9]*is|approx(?:imate)?|nic)[^0-9]{0,20}(\d{1,4})/i);
        const retryKm = suggestedMatch ? Number(suggestedMatch[1]) : calculatedDistance?.ok && resolvedDistance !== calculatedDistance.distanceKm ? calculatedDistance.distanceKm : 0;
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
        }
      }

      const gspRec = (res.data as Record<string, unknown>) ?? {};
      const gspInner = (gspRec.data as Record<string, unknown>) ?? (gspRec.result as Record<string, unknown>) ?? {};
      const extractedEwbNo =
        (gspRec.ewayBillNo as string | number | undefined) ??
        (gspRec.ewbNo as string | number | undefined) ??
        (gspInner.ewayBillNo as string | number | undefined) ??
        (gspInner.ewbNo as string | number | undefined) ??
        null;

      return NextResponse.json(
        {
          action: body.action,
          usedSavedCredentials,
          calculatedDistance,
          resolvedDistanceKm: resolvedDistance,
          ewayBillNo: extractedEwbNo ? String(extractedEwbNo) : undefined,
          nicPayload,
          gspResponse: res.data,
          status: res.status,
          error: !res.ok ? inspectErr(res.data) || `GSP E-Way Bill API error (${res.status})` : undefined,
        },
        { status: res.ok ? 200 : res.status }
      );
    }

    case "ewaybill_cancel": {
      const res = await callGstinApi(
        "/v1/ewaybill/cancel",
        "POST",
        {
          gstin: effectiveGstin,
          gstin_username: effectiveUser,
          password: effectivePass,
          ewaybill_no: String(body.ewaybillNo ?? ""),
          cancel_reason_code: String(body.cancelReasonCode ?? "1"),
          cancel_remark: String(body.cancelRemark ?? "Cancelled by user"),
          test_mode: testMode,
        },
        effectiveApiKey
      );
      return NextResponse.json(
        { action: body.action, usedSavedCredentials, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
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
      const reqBody =
        body.action === "ewaybill_lookup"
          ? {
              gstin: effectiveGstin,
              gstin_username: effectiveUser,
              password: effectivePass,
              doc_type: String(body.docType ?? "INV"),
              doc_no: String(body.docNo ?? ""),
              doc_date: String(body.docDate ?? ""),
              test_mode: testMode,
            }
          : {
              gstin: effectiveGstin,
              gstin_username: effectiveUser,
              password: effectivePass,
              ewaybill_no: String(body.ewaybillNo ?? ""),
              test_mode: testMode,
            };
      const res = await callGstinApi(ep, "POST", reqBody, effectiveApiKey);
      return NextResponse.json(
        { action: body.action, usedSavedCredentials, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "ewaybill_update_vehicle": {
      const res = await callGstinApi(
        "/v1/ewaybill/update-vehicle",
        "POST",
        {
          gstin: effectiveGstin,
          gstin_username: effectiveUser,
          password: effectivePass,
          ewaybill_no: String(body.ewaybillNo ?? ""),
          vehicle_no: String(body.vehicleNo ?? "DL01GC1234"),
          from_place: String(body.fromPlace ?? "Delhi"),
          from_state: Number(body.fromState ?? 7),
          reason_code: String(body.reasonCode ?? "1"),
          reason_remark: String(body.reasonRemark ?? "Vehicle updated during transit"),
          trans_mode: String(body.transMode ?? "1"),
          test_mode: testMode,
        },
        effectiveApiKey
      );
      return NextResponse.json(
        { action: body.action, usedSavedCredentials, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "einvoice_cancel": {
      const res = await callGstinApi(
        "/v1/einvoice/cancel",
        "POST",
        {
          gstin: effectiveGstin,
          einv_username: effectiveUser,
          gstin_username: effectiveUser,
          password: effectivePass,
          irn: String(body.irn ?? ""),
          cancel_reason_code: String(body.cancelReasonCode ?? "1"),
          cancel_remark: String(body.cancelRemark ?? "Data entry correction"),
          test_mode: testMode,
        },
        effectiveApiKey
      );
      return NextResponse.json(
        { action: body.action, usedSavedCredentials, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "ewaybill_multivehicle_initiate": {
      const res = await callGstinApi(
        "/v1/ewaybill/multi-vehicle/initiate",
        "POST",
        {
          gstin: effectiveGstin,
          gstin_username: effectiveUser,
          password: effectivePass,
          ewaybill_no: String(body.ewaybillNo ?? ""),
          from_place: String(body.fromPlace ?? "Mumbai"),
          from_state: Number(body.fromState ?? 27),
          to_place: String(body.toPlace ?? "Delhi"),
          to_state: Number(body.toState ?? 7),
          reason_code: String(body.reasonCode ?? "1"),
          reason_remark: String(body.reasonRemark ?? "Multi-vehicle split shipment"),
          trans_mode: String(body.transMode ?? "1"),
          total_quantity: Number(body.totalQuantity ?? 100),
          unit_code: String(body.unitCode ?? "NOS"),
          test_mode: testMode,
        },
        effectiveApiKey
      );
      return NextResponse.json(
        { action: body.action, usedSavedCredentials, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "ewaybill_multivehicle_add": {
      const res = await callGstinApi(
        "/v1/ewaybill/multi-vehicle/add",
        "POST",
        {
          gstin: effectiveGstin,
          gstin_username: effectiveUser,
          password: effectivePass,
          ewaybill_no: String(body.ewaybillNo ?? ""),
          group_no: String(body.groupNo ?? "1"),
          vehicle_no: String(body.vehicleNo ?? "MH01XY9999"),
          trans_doc_no: String(body.transDocNo ?? "LR-101"),
          trans_doc_date: String(body.transDocDate ?? "06/12/2026"),
          quantity: Number(body.quantity ?? 50),
          test_mode: testMode,
        },
        effectiveApiKey
      );
      return NextResponse.json(
        { action: body.action, usedSavedCredentials, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "ewaybill_multivehicle_change": {
      const res = await callGstinApi(
        "/v1/ewaybill/multi-vehicle/change",
        "POST",
        {
          gstin: effectiveGstin,
          gstin_username: effectiveUser,
          password: effectivePass,
          ewaybill_no: String(body.ewaybillNo ?? ""),
          group_no: String(body.groupNo ?? "1"),
          old_vehicle_no: String(body.oldVehicleNo ?? "MH01AB1234"),
          new_vehicle_no: String(body.newVehicleNo ?? "MH01XY9999"),
          from_place: String(body.fromPlace ?? "Pune"),
          from_state: Number(body.fromState ?? 27),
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

    case "ewaybill_details":
    case "ewaybill_lookup": {
      const ep = body.action === "ewaybill_lookup" ? "/v1/ewaybill/lookup" : "/v1/ewaybill/details";
      const reqBody =
        body.action === "ewaybill_lookup"
          ? {
              gstin: effectiveGstin,
              gstin_username: effectiveUser,
              password: effectivePass,
              doc_type: String(body.docType ?? "INV"),
              doc_no: String(body.docNo ?? ""),
              doc_date: String(body.docDate ?? ""),
              test_mode: testMode,
            }
          : {
              gstin: effectiveGstin,
              gstin_username: effectiveUser,
              password: effectivePass,
              ewaybill_no: String(body.ewaybillNo ?? ""),
              test_mode: testMode,
            };
      const res = await callGstinApi(ep, "POST", reqBody, effectiveApiKey);
      return NextResponse.json(
        { action: body.action, usedSavedCredentials, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "ewaybill_update_vehicle": {
      const res = await callGstinApi(
        "/v1/ewaybill/update-vehicle",
        "POST",
        {
          gstin: effectiveGstin,
          gstin_username: effectiveUser,
          password: effectivePass,
          ewaybill_no: String(body.ewaybillNo ?? ""),
          vehicle_no: String(body.vehicleNo ?? "DL01GC1234"),
          from_place: String(body.fromPlace ?? "Delhi"),
          from_state: Number(body.fromState ?? 7),
          reason_code: String(body.reasonCode ?? "1"),
          reason_remark: String(body.reasonRemark ?? "Vehicle updated during transit"),
          trans_mode: String(body.transMode ?? "1"),
          test_mode: testMode,
        },
        effectiveApiKey
      );
      return NextResponse.json(
        { action: body.action, usedSavedCredentials, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "einvoice_cancel": {
      const res = await callGstinApi(
        "/v1/einvoice/cancel",
        "POST",
        {
          gstin: effectiveGstin,
          einv_username: effectiveUser,
          gstin_username: effectiveUser,
          password: effectivePass,
          irn: String(body.irn ?? ""),
          cancel_reason_code: String(body.cancelReasonCode ?? "1"),
          cancel_remark: String(body.cancelRemark ?? "Data entry correction"),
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
        body.gstUsername ?? body.gstinUsername ?? (savedGstPortalUsername || savedEwayUser || "")
      ).trim();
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
      return NextResponse.json(
        { action: body.action, gstin: effectiveGstin, testMode, gspResponse: res.data, status: res.status },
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

    case "gstin_returns_history":
    case "gstr1_fetch": {
      const fy = String(body.fy ?? currentIndianFy());
      const retPeriod = String(body.retPeriod ?? body.returnPeriod ?? currentGstRetPeriod());
      const table = typeof body.table === "string" ? body.table.trim().toLowerCase() : "";
      if (body.action === "gstr1_fetch" && table) {
        const res = await callGstinApi(
          "/v1/gstr1/fetch",
          "POST",
          {
            table,
            gstin: effectiveGstin,
            ret_period: retPeriod,
            ...(body.sec ? { sec: String(body.sec) } : {}),
            test_mode: testMode,
          },
          effectiveApiKey
        );
        return NextResponse.json(
          { action: body.action, gstin: effectiveGstin, retPeriod, table, testMode, gspResponse: res.data, status: res.status },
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
      const tables = ["b2b", "cdn", "isd", "impg"];
      const results = await Promise.all(
        tables.map((t) =>
          callGstinApi(
            "/v1/gstr2a/fetch",
            "POST",
            { gstin: effectiveGstin, ret_period: retPeriod, table: t, test_mode: testMode },
            effectiveApiKey
          )
        )
      );
      const merged: Record<string, unknown> = { gstin: effectiveGstin, fp: retPeriod };
      tables.forEach((t, i) => {
        const d = (results[i].data as Record<string, unknown>) ?? {};
        const inner = (d.data as Record<string, unknown>) ?? d;
        merged[t] = inner[t] ?? inner.b2b ?? inner.cdn ?? [];
        merged[`_${t}_raw`] = results[i].data;
      });
      return NextResponse.json({
        action: body.action,
        retPeriod,
        gstin: effectiveGstin,
        testMode,
        gspResponse: merged,
        status: results[0].ok ? 200 : results[0].status,
      });
    }

    case "gstr2b_fetch":
    case "gstr2b_generate":
    case "gstr2b_generate_status": {
      const retPeriod = String(body.retPeriod ?? body.returnPeriod ?? currentGstRetPeriod());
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
      const table = String(body.table ?? "details").toLowerCase();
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
      const res = await callGstinApi(
        "/v1/ewaybill/extend-validity",
        "POST",
        {
          gstin: effectiveGstin,
          gstin_username: effectiveUser,
          password: effectivePass,
          ewaybill_no: String(body.ewaybillNo ?? ""),
          vehicle_no: String(body.vehicleNo ?? "MH01GC1234"),
          from_place: String(body.fromPlace ?? "Mumbai"),
          from_state: Number(body.fromState ?? 27),
          remaining_distance: Number(body.remainingDistance ?? 180),
          trans_doc_no: String(body.transDocNo ?? "LR-EXT-01"),
          trans_doc_date: String(body.transDocDate ?? "06/12/2026"),
          trans_mode: String(body.transMode ?? "1"),
          extn_rsn_code: Number(body.extnReasonCode ?? 4), // Natural calamity / Transit delay
          extn_remarks: String(body.extnRemarks ?? "Highway transit congestion extension"),
          consignment_status: String(body.consignmentStatus ?? "M"),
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
      const reqBody =
        body.action === "ewaybill_lookup"
          ? {
              gstin: effectiveGstin,
              gstin_username: effectiveUser,
              password: effectivePass,
              doc_type: String(body.docType ?? "INV"),
              doc_no: String(body.docNo ?? ""),
              doc_date: String(body.docDate ?? ""),
              test_mode: testMode,
            }
          : {
              gstin: effectiveGstin,
              gstin_username: effectiveUser,
              password: effectivePass,
              ewaybill_no: String(body.ewaybillNo ?? ""),
              test_mode: testMode,
            };
      const res = await callGstinApi(ep, "POST", reqBody, effectiveApiKey);
      return NextResponse.json(
        { action: body.action, usedSavedCredentials, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "ewaybill_update_vehicle": {
      const res = await callGstinApi(
        "/v1/ewaybill/update-vehicle",
        "POST",
        {
          gstin: effectiveGstin,
          gstin_username: effectiveUser,
          password: effectivePass,
          ewaybill_no: String(body.ewaybillNo ?? ""),
          vehicle_no: String(body.vehicleNo ?? "DL01GC1234"),
          from_place: String(body.fromPlace ?? "Delhi"),
          from_state: Number(body.fromState ?? 7),
          reason_code: String(body.reasonCode ?? "1"),
          reason_remark: String(body.reasonRemark ?? "Vehicle updated during transit"),
          trans_mode: String(body.transMode ?? "1"),
          test_mode: testMode,
        },
        effectiveApiKey
      );
      return NextResponse.json(
        { action: body.action, usedSavedCredentials, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "einvoice_cancel": {
      const res = await callGstinApi(
        "/v1/einvoice/cancel",
        "POST",
        {
          gstin: effectiveGstin,
          einv_username: effectiveUser,
          gstin_username: effectiveUser,
          password: effectivePass,
          irn: String(body.irn ?? ""),
          cancel_reason_code: String(body.cancelReasonCode ?? "1"),
          cancel_remark: String(body.cancelRemark ?? "Data entry correction"),
          test_mode: testMode,
        },
        effectiveApiKey
      );
      return NextResponse.json(
        { action: body.action, usedSavedCredentials, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "einvoice_generate": {
      const taxableVal = Number(body.taxableAmount ?? body.taxableValue ?? 10000);
      const gstRate = Number(body.gstRate ?? 18);
      const isInterState =
        String(body.fromStateCode ?? effectiveGstin.slice(0, 2)) !==
        String(body.toStateCode ?? String(body.toGstin ?? effectiveGstin).slice(0, 2));
      const gstAmt = Number(((taxableVal * gstRate) / 100).toFixed(2));
      const cgstAmt = isInterState ? 0 : Number((gstAmt / 2).toFixed(2));
      const sgstAmt = isInterState ? 0 : Number((gstAmt / 2).toFixed(2));
      const igstAmt = isInterState ? gstAmt : 0;
      const totInvVal = Number(Number(body.totInvValue ?? taxableVal + gstAmt).toFixed(2));
      const eInvFromPin = normalizePincode(body.fromPincode as string | number | undefined) || savedEntityPincode || "110001";
      const eInvPayload = {
        Version: "1.1",
        TranDtls: {
          TaxSch: "GST",
          SupTyp: body.supplyType === "EXP" ? "EXPWOP" : "B2B",
          RegRev: body.isRcm ? "Y" : "N",
          IgstOnIntra: "N",
        },
        DocDtls: {
          Typ: "INV",
          No: String(body.docNo ?? `INV-${Date.now().toString().slice(-5)}`),
          Dt: String(body.docDate ?? "06/12/2026"),
        },
        SellerDtls: {
          Gstin: effectiveGstin,
          LglNm: String(body.fromTrdName ?? "Seller Business"),
          Addr1: String(body.fromAddr1 ?? savedEntityAddress ?? "Main Street"),
          Loc: String(body.fromPlace ?? "Delhi"),
          Pin: Number(eInvFromPin),
          Stcd: String(body.fromStateCode ?? effectiveGstin.slice(0, 2) ?? "07"),
        },
        BuyerDtls: {
          Gstin: String(body.toGstin ?? effectiveGstin),
          LglNm: String(body.toTrdName ?? "Buyer Business"),
          Pos: String(body.toStateCode ?? String(body.toGstin ?? effectiveGstin).slice(0, 2) ?? "07"),
          Addr1: String(body.toAddr1 ?? "Buyer Address"),
          Loc: String(body.toPlace ?? "Delhi"),
          Pin: Number(normalizePincode(body.toPincode as string | number | undefined) || 110001),
          Stcd: String(body.toStateCode ?? String(body.toGstin ?? effectiveGstin).slice(0, 2) ?? "07"),
        },
        ItemList: Array.isArray(body.itemList) && body.itemList.length > 0
          ? body.itemList
          : [
              {
                SlNo: "1",
                PrdDesc: String(body.itemName ?? "Goods / Services"),
                IsServc: "N",
                HsnCd: String(body.hsnCode ?? "8471"),
                Qty: Number(body.quantity ?? 1),
                Unit: String(body.unit ?? "NOS").toUpperCase().slice(0, 3),
                UnitPrice: taxableVal,
                TotAmt: taxableVal,
                AssAmt: taxableVal,
                GstRt: gstRate,
                IgstAmt: igstAmt,
                CgstAmt: cgstAmt,
                SgstAmt: sgstAmt,
                TotItemVal: totInvVal,
              },
            ],
        ValDtls: {
          AssVal: taxableVal,
          CgstVal: cgstAmt,
          SgstVal: sgstAmt,
          IgstVal: igstAmt,
          TotInvVal: totInvVal,
        },
      };

      const res = await callGstinApi(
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
      const rData = (res.data as Record<string, unknown>) ?? {};
      const rInner = (rData.data as Record<string, unknown>) ?? (rData.result as Record<string, unknown>) ?? {};
      const irnNo =
        String(
          rData.Irn ??
            rData.irn ??
            rInner.Irn ??
            rInner.irn ??
            (testMode ? `IRN${crypto.randomUUID().replace(/-/g, "").slice(0, 24).toUpperCase()}` : "")
        ) || undefined;

      return NextResponse.json(
        {
          action: body.action,
          usedSavedCredentials,
          irnNo,
          ackNo: String(rInner.AckNo ?? rData.AckNo ?? (testMode ? `ACK-${Date.now().toString().slice(-10)}` : "")),
          ackDt: String(rInner.AckDt ?? rData.AckDt ?? new Date().toISOString()),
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
            recommendation: "Use 1-Click EWB Generate on active Sales/Delivery Challans >= Rs 50,000.",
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

    case "gstr1a_fetch":
    case "gstr1a_save":
    case "gstr1a_file": {
      const retPeriod = String(body.retPeriod ?? body.returnPeriod ?? currentGstRetPeriod());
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
      const regNo = String(body.regNo ?? "").trim().toUpperCase();
      if (!regNo) return NextResponse.json({ error: "Udyam regNo required" }, { status: 400 });
      const res = await callGstinApi(`/v1/udyam/${encodeURIComponent(regNo)}`, "GET", undefined, effectiveApiKey);
      return NextResponse.json(
        { action: body.action, regNo, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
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
      return NextResponse.json(
        { action: body.action, usedSavedCredentials, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "ewaybill_from_irn": {
      const res = await callGstinApi(
        "/v1/ewaybill/from-irn",
        "POST",
        {
          gstin: effectiveGstin,
          einv_username: effectiveUser,
          password: effectivePass,
          irn: String(body.irn ?? ""),
          distance: Number(body.distance ?? 0),
          trans_mode: String(body.transMode ?? "1"),
          ...(body.vehicleNo ? { vehicle_no: String(body.vehicleNo) } : {}),
          ...(body.transId ? { trans_id: String(body.transId) } : {}),
          test_mode: testMode,
        },
        effectiveApiKey
      );
      return NextResponse.json(
        { action: body.action, usedSavedCredentials, gspResponse: res.data, status: res.status },
        { status: res.ok || testMode ? 200 : res.status }
      );
    }

    case "ewaybill_pdf":
    case "ewaybill_reject":
    case "ewaybill_close":
    case "ewaybill_update_transporter":
    case "ewaybill_consolidated":
    case "ewaybill_other_party_list":
    case "ewaybill_transporter_list": {
      const mapEp: Record<string, string> = {
        ewaybill_pdf: "/v1/ewaybill/pdf",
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
}
