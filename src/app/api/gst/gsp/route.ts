import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db, entities } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { decryptSecret } from "@/lib/crypto";
import { buildNicEwayBillPayload, callGstinApi } from "@/lib/gst";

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
  if (typeof body.entityId === "string" && body.entityId) {
    const [ent] = await db
      .select()
      .from(entities)
      .where(eq(entities.id, body.entityId))
      .limit(1);
    if (ent) {
      const access = await ensureTenantAccess(ent.tenant_id, user.id, user.email);
      if (access) {
        savedGstin = ent.gstin ?? "";
        savedEwayUser = ent.eway_username ?? "";
        savedEwayPass = decryptSecret(ent.eway_password_enc);
        savedEwayApiKey = decryptSecret(ent.eway_api_key_enc);
      }
    }
  }

  const effectiveGstin = String(body.gstin ?? body.fromGstin ?? (savedGstin || "00AAAAA0000A1ZT"));
  const effectiveUser = String(body.gstinUsername ?? (savedEwayUser || "nic_api_user"));
  const effectivePass = String(body.password ?? (savedEwayPass || "nic_api_pass"));
  const effectiveApiKey =
    typeof body.ewayApiKey === "string" && body.ewayApiKey.trim()
      ? body.ewayApiKey.trim()
      : savedEwayApiKey || undefined;
  const usedSavedCredentials = Boolean(savedEwayUser || savedEwayPass || savedEwayApiKey);

  const testMode = body.testMode !== false; // default safe sandbox test_mode: true unless explicitly false

  switch (body.action) {
    case "ewaybill_generate": {
      const nicPayload = buildNicEwayBillPayload({
        supplyType: body.supplyType === "I" ? "I" : "O",
        subSupplyType: String(body.subSupplyType ?? "1"),
        docType: (body.docType as "INV" | "CHL" | "BIL" | "BOE") ?? "INV",
        docNo: String(body.docNo ?? `INV-${Date.now().toString().slice(-5)}`),
        docDate: String(body.docDate ?? "06/12/2026"),
        fromGstin: String(body.fromGstin ?? effectiveGstin),
        fromTrdName: String(body.fromTrdName ?? "Sender Enterprise"),
        fromAddr1: typeof body.fromAddr1 === "string" ? body.fromAddr1 : undefined,
        fromAddr2: typeof body.fromAddr2 === "string" ? body.fromAddr2 : undefined,
        fromPlace: typeof body.fromPlace === "string" ? body.fromPlace : undefined,
        fromPincode: body.fromPincode ? Number(body.fromPincode) : undefined,
        fromStateCode: Number(body.fromStateCode ?? 27),
        actFromStateCode: body.actFromStateCode ? Number(body.actFromStateCode) : undefined,
        toGstin: String(body.toGstin ?? effectiveGstin),
        toTrdName: String(body.toTrdName ?? "Recipient Enterprise"),
        toAddr1: typeof body.toAddr1 === "string" ? body.toAddr1 : undefined,
        toAddr2: typeof body.toAddr2 === "string" ? body.toAddr2 : undefined,
        toPlace: typeof body.toPlace === "string" ? body.toPlace : undefined,
        toPincode: body.toPincode ? Number(body.toPincode) : undefined,
        toStateCode: Number(body.toStateCode ?? 7),
        actToStateCode: body.actToStateCode ? Number(body.actToStateCode) : undefined,
        transactionType: ([1, 2, 3, 4].includes(Number(body.transactionType))
          ? Number(body.transactionType)
          : 1) as 1 | 2 | 3 | 4,
        transMode: (body.transMode as "1" | "2" | "3" | "4") ?? "1",
        transDistance: Number(body.transDistance ?? 120),
        vehicleNo: String(body.vehicleNo ?? "MH01AB1234"),
        itemName: String(body.itemName ?? "Industrial Goods"),
        hsnCode: Number(body.hsnCode ?? 8471),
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

      const res = await callGstinApi(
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

      return NextResponse.json(
        {
          action: body.action,
          usedSavedCredentials,
          nicPayload,
          gspResponse: res.data,
          status: res.status,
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
        { status: res.ok ? 200 : res.status }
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
        { status: res.ok ? 200 : res.status }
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
        { status: res.ok ? 200 : res.status }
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
        { status: res.ok ? 200 : res.status }
      );
    }

    case "gstr2a_fetch":
    case "gstr2b_fetch": {
      const endpoint = body.action === "gstr2a_fetch" ? "/v1/gstr2a/fetch" : "/v1/gstr2b/fetch";
      const retPeriod = String(body.retPeriod ?? body.returnPeriod ?? "122026");
      const reqBody: Record<string, unknown> = {
        gstin: effectiveGstin,
        ret_period: retPeriod,
        test_mode: testMode,
      };
      if (body.action === "gstr2a_fetch") {
        reqBody.table = String(body.table ?? "b2b").toLowerCase();
      }
      const res = await callGstinApi(endpoint, "POST", reqBody, effectiveApiKey);
      return NextResponse.json(
        { action: body.action, gspResponse: res.data, status: res.status },
        { status: res.ok ? 200 : res.status }
      );
    }

    case "gstr1_save":
    case "gstr3b_save": {
      const endpoint = body.action === "gstr1_save" ? "/v1/gstr1/save" : "/v1/gstr3b/save";
      const retPeriod = String(body.retPeriod ?? body.returnPeriod ?? "122026");
      const reqBody: Record<string, unknown> = {
        gstin: effectiveGstin,
        ret_period: retPeriod,
        payload: body.payload ?? {},
        test_mode: testMode,
      };
      if (body.action === "gstr1_save") {
        reqBody.pan = String(body.pan ?? effectiveGstin.slice(2, 12));
      }
      const res = await callGstinApi(endpoint, "POST", reqBody, effectiveApiKey);
      return NextResponse.json(
        { action: body.action, gspResponse: res.data, status: res.status },
        { status: res.ok ? 200 : res.status }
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
        { status: res.ok ? 200 : res.status }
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

    default:
      return NextResponse.json({ error: `Unsupported GSP action: ${body.action}` }, { status: 400 });
  }
}
