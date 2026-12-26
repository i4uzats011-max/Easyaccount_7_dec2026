import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { promisify } from "node:util";
import { NextResponse } from "next/server";
import { and, eq, ne } from "drizzle-orm";
import {
  db,
  entities,
  entityGstRegistrations,
  godowns,
  inventoryItems,
  inventoryMovements,
  voucherInventoryLines,
} from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { detectEntityConstitutionFromPan, extractPanFromGstin, getGstStateName, verifyGstinChecksum } from "@/lib/gstin-utils";
import { parseTallyXmlModel } from "@/lib/tally-xml-importer";

const gunzip = promisify(zlib.gunzip);
const ALLOWED_ROLES = new Set([
  "STANDALONE",
  "PARENT_HOLDING",
  "SUBSIDIARY",
  "MAIN_BRANCH",
  "BRANCH",
]);

function deriveCompanyCode(rawName: string): string {
  const letters = rawName.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return (letters.slice(0, 6) || "XMLCO") + String(Math.floor(10 + Math.random() * 89));
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const form = await request.formData().catch(() => null);
  if (!form) {
    return NextResponse.json({ error: "multipart/form-data required" }, { status: 400 });
  }

  const tenantId = String(form.get("tenantId") ?? "");
  const rawEntityId = String(form.get("entityId") ?? "");
  const autoCreateEntity =
    String(form.get("autoCreateEntity") ?? "false") === "true" ||
    rawEntityId === "__AUTO_CREATE__";
  const requestedRole = String(form.get("entityRole") ?? "").toUpperCase();
  const entityRole = ALLOWED_ROLES.has(requestedRole) ? requestedRole : "";
  const parentEntityIdRaw = String(form.get("parentEntityId") ?? "").trim();
  const companyNameOverride = String(form.get("companyNameOverride") ?? "").trim();
  const companyCodeOverride = String(form.get("companyCodeOverride") ?? "").trim().toUpperCase();
  const mode = String(form.get("mode") ?? "dry_run") === "import" ? "import" : "dry_run";
  const mergeGodownsToOne = String(form.get("mergeGodownsToOne") ?? "true") !== "false";
  const syncProfileFromXml = String(form.get("syncProfileFromXml") ?? "true") !== "false";
  const file = form.get("file");

  if (!tenantId || (!autoCreateEntity && !rawEntityId) || !(file instanceof File)) {
    return NextResponse.json(
      { error: "tenantId, entityId (or autoCreateEntity), and XML file required" },
      { status: 400 }
    );
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access || (mode === "import" && !access.permissions.canCreate)) {
    return NextResponse.json({ error: "Permission denied" }, { status: 403 });
  }

  await ensureErpSchemaReady();

  const tmpName = `tally-upload-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.xml`;
  const tmpPath = path.join(/*turbopackIgnore: true*/ os.tmpdir(), tmpName);

  try {
    const rawBuf = Buffer.from(await file.arrayBuffer());
    const xmlBuf = file.name.toLowerCase().endsWith(".gz") ? await gunzip(rawBuf) : rawBuf;
    await fs.writeFile(tmpPath, xmlBuf);

    let effectiveEntityId = rawEntityId === "__AUTO_CREATE__" ? "" : rawEntityId;
    let createdEntity: typeof entities.$inferSelect | null = null;

    if (mode === "dry_run") {
      const summary = await parseTallyXmlModel(tmpPath, {
        dryRun: true,
        tenantId,
        entityId: effectiveEntityId || "00000000-0000-0000-0000-000000000000",
        createdBy: user.email || "bulk-xml-ui",
      });
      return NextResponse.json({
        ok: true,
        mode,
        autoCreateEntity,
        summary,
      });
    }

    if (autoCreateEntity) {
      const probe = await parseTallyXmlModel(tmpPath, {
        dryRun: true,
        tenantId,
        entityId: "00000000-0000-0000-0000-000000000000",
        createdBy: user.email || "bulk-xml-ui",
      });
      const cleanName =
        companyNameOverride || probe.companyName || file.name.replace(/\.(xml|gz)+$/i, "").trim() || "Imported Company";
      const cleanGstin = (probe.companyGstin || "").trim().toUpperCase();
      const gstValid = verifyGstinChecksum(cleanGstin);
      const stateCode = (probe.companyStateCode || (gstValid ? cleanGstin.slice(0, 2) : "07")).padStart(2, "0");
      const panNumber = (probe.companyPan || (gstValid ? extractPanFromGstin(cleanGstin) : "")).toUpperCase();
      const panInfo = detectEntityConstitutionFromPan(panNumber);
      const defaultFlags = JSON.stringify({
        gst: Boolean(cleanGstin),
        ewayBill: Boolean(cleanGstin),
        tds: false,
        tcs: false,
        incomeTax: false,
        manufacturing: false,
        bom: false,
        jobWork: false,
        batchTracking: false,
        payroll: false,
        editLog: panInfo.mandatoryEditLog,
        legalConstitution: panInfo.constitution,
      });

      const validParentId =
        parentEntityIdRaw && parentEntityIdRaw !== "__NONE__" && parentEntityIdRaw !== "__AUTO_CREATE__"
          ? parentEntityIdRaw
          : null;
      if (validParentId) {
        const [parentExists] = await db
          .select({ id: entities.id })
          .from(entities)
          .where(and(eq(entities.tenant_id, tenantId), eq(entities.id, validParentId)))
          .limit(1);
        if (!parentExists) {
          return NextResponse.json({ error: "Selected parent company not found in this organization." }, { status: 400 });
        }
      }

      const [newEnt] = await db
        .insert(entities)
        .values({
          tenant_id: tenantId,
          parent_entity_id: validParentId,
          entity_role: entityRole || (validParentId ? "SUBSIDIARY" : "STANDALONE"),
          company_code: companyCodeOverride || deriveCompanyCode(cleanName),
          name: cleanName,
          pan_number: panNumber,
          is_gst_registered: Boolean(cleanGstin),
          gstin: cleanGstin,
          state_code: stateCode,
          branch_name: entityRole === "BRANCH" ? cleanName : "Head Office",
          feature_flags: defaultFlags,
        })
        .returning();
      createdEntity = newEnt;
      effectiveEntityId = newEnt.id;

      if (gstValid) {
        await db.insert(entityGstRegistrations).values({
          tenant_id: tenantId,
          entity_id: newEnt.id,
          label: `${getGstStateName(stateCode) || "Primary"} Registration`,
          state_name: getGstStateName(stateCode) || "India",
          state_code: stateCode,
          address_type: "Primary",
          registration_type: "Regular",
          gstin: cleanGstin,
          periodicity_gstr1: "Monthly",
          eway_applicable: true,
          eway_threshold_limit: "50000.00",
          is_primary: true,
          status: "Active",
        });
      }
    } else {
      const [existingEnt] = await db
        .select()
        .from(entities)
        .where(and(eq(entities.tenant_id, tenantId), eq(entities.id, effectiveEntityId)))
        .limit(1);
      if (!existingEnt) {
        return NextResponse.json({ error: "Target company not found" }, { status: 404 });
      }
      if (entityRole) {
        const validParentId =
          parentEntityIdRaw && parentEntityIdRaw !== "__NONE__" && parentEntityIdRaw !== effectiveEntityId
            ? parentEntityIdRaw
            : null;
        await db
          .update(entities)
          .set({
            entity_role: entityRole,
            parent_entity_id: entityRole === "PARENT_HOLDING" || entityRole === "STANDALONE" ? null : validParentId,
          })
          .where(and(eq(entities.tenant_id, tenantId), eq(entities.id, effectiveEntityId)));
      }
    }

    const summary = await parseTallyXmlModel(tmpPath, {
      dryRun: false,
      tenantId,
      entityId: effectiveEntityId,
      createdBy: user.email || "bulk-xml-ui",
    });

    if (mode === "import" && !autoCreateEntity && syncProfileFromXml) {
      const xmlGstin = (summary.companyGstin || "").trim().toUpperCase();
      const gstValid = verifyGstinChecksum(xmlGstin);
      const xmlState = (summary.companyStateCode || (gstValid ? xmlGstin.slice(0, 2) : "")).padStart(2, "0");
      const xmlPan = (summary.companyPan || (gstValid ? extractPanFromGstin(xmlGstin) : "")).toUpperCase();
      const profileUpdate: Partial<typeof entities.$inferInsert> = {};
      if (companyNameOverride) profileUpdate.name = companyNameOverride;
      else if (summary.companyName) profileUpdate.name = summary.companyName;
      if (xmlGstin) {
        profileUpdate.is_gst_registered = true;
        profileUpdate.gstin = xmlGstin;
      }
      if (xmlPan) profileUpdate.pan_number = xmlPan;
      if (xmlState && xmlState !== "00") profileUpdate.state_code = xmlState;
      if (summary.dateRange?.minDate) profileUpdate.books_beginning_from = summary.dateRange.minDate;
      if (Object.keys(profileUpdate).length > 0) {
        await db
          .update(entities)
          .set(profileUpdate)
          .where(and(eq(entities.tenant_id, tenantId), eq(entities.id, effectiveEntityId)));
      }
      if (gstValid) {
        const existingReg = await db
          .select({ id: entityGstRegistrations.id })
          .from(entityGstRegistrations)
          .where(
            and(
              eq(entityGstRegistrations.tenant_id, tenantId),
              eq(entityGstRegistrations.entity_id, effectiveEntityId),
              eq(entityGstRegistrations.gstin, xmlGstin)
            )
          )
          .limit(1);
        if (existingReg.length === 0) {
          await db
            .update(entityGstRegistrations)
            .set({ is_primary: false })
            .where(
              and(
                eq(entityGstRegistrations.tenant_id, tenantId),
                eq(entityGstRegistrations.entity_id, effectiveEntityId)
              )
            );
          await db.insert(entityGstRegistrations).values({
            tenant_id: tenantId,
            entity_id: effectiveEntityId,
            label: `${getGstStateName(xmlState) || "Primary"} Registration`,
            state_name: getGstStateName(xmlState) || "India",
            state_code: xmlState || "07",
            address_type: "Primary",
            registration_type: "Regular",
            gstin: xmlGstin,
            periodicity_gstr1: "Monthly",
            eway_applicable: true,
            eway_threshold_limit: "50000.00",
            is_primary: true,
            status: "Active",
          });
        }
      }
    }

    if (mode === "import" && mergeGodownsToOne) {
      await db.transaction(async (tx) => {
        const existingMain = await tx
          .select()
          .from(godowns)
          .where(
            and(
              eq(godowns.tenant_id, tenantId),
              eq(godowns.entity_id, effectiveEntityId),
              eq(godowns.name, "Main Location")
            )
          )
          .limit(1);
        const mainGd =
          existingMain[0] ??
          (
            await tx
              .insert(godowns)
              .values({
                tenant_id: tenantId,
                entity_id: effectiveEntityId,
                name: "Main Location",
                parent_godown_name: "Primary",
              })
              .returning()
          )[0];

        await tx
          .update(inventoryItems)
          .set({ default_godown_id: mainGd.id })
          .where(and(eq(inventoryItems.tenant_id, tenantId), eq(inventoryItems.entity_id, effectiveEntityId)));
        await tx
          .update(voucherInventoryLines)
          .set({ godown_name: "Main Location" })
          .where(
            and(
              eq(voucherInventoryLines.tenant_id, tenantId),
              eq(voucherInventoryLines.entity_id, effectiveEntityId)
            )
          );
        await tx
          .update(inventoryMovements)
          .set({ godown_name: "Main Location" })
          .where(
            and(eq(inventoryMovements.tenant_id, tenantId), eq(inventoryMovements.entity_id, effectiveEntityId))
          );
        await tx
          .delete(godowns)
          .where(
            and(
              eq(godowns.tenant_id, tenantId),
              eq(godowns.entity_id, effectiveEntityId),
              ne(godowns.id, mainGd.id)
            )
          );
      });
    }

    return NextResponse.json({
      ok: true,
      mode,
      entityId: effectiveEntityId,
      createdEntity,
      mergedGodownsToOne: mergeGodownsToOne,
      summary,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "XML processing failed" },
      { status: 500 }
    );
  } finally {
    await fs.unlink(tmpPath).catch(() => {});
  }
}
