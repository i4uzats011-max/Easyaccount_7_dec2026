import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { promisify } from "node:util";
import { NextResponse } from "next/server";
import { and, eq, ne } from "drizzle-orm";
import { db, godowns, inventoryItems, inventoryMovements, voucherInventoryLines } from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { parseTallyXmlModel } from "@/lib/tally-xml-importer";

const gunzip = promisify(zlib.gunzip);

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const form = await request.formData().catch(() => null);
  if (!form) {
    return NextResponse.json({ error: "multipart/form-data required" }, { status: 400 });
  }

  const tenantId = String(form.get("tenantId") ?? "");
  const entityId = String(form.get("entityId") ?? "");
  const mode = String(form.get("mode") ?? "dry_run") === "import" ? "import" : "dry_run";
  const mergeGodownsToOne = String(form.get("mergeGodownsToOne") ?? "true") !== "false";
  const file = form.get("file");

  if (!tenantId || !entityId || !(file instanceof File)) {
    return NextResponse.json({ error: "tenantId, entityId, and XML file required" }, { status: 400 });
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

    const summary = await parseTallyXmlModel(tmpPath, {
      dryRun: mode === "dry_run",
      tenantId,
      entityId,
      createdBy: user.email || "bulk-xml-ui",
    });

    if (mode === "import" && mergeGodownsToOne) {
      await db.transaction(async (tx) => {
        const existingMain = await tx
          .select()
          .from(godowns)
          .where(
            and(
              eq(godowns.tenant_id, tenantId),
              eq(godowns.entity_id, entityId),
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
                entity_id: entityId,
                name: "Main Location",
                parent_godown_name: "Primary",
              })
              .returning()
          )[0];

        await tx
          .update(inventoryItems)
          .set({ default_godown_id: mainGd.id })
          .where(and(eq(inventoryItems.tenant_id, tenantId), eq(inventoryItems.entity_id, entityId)));
        await tx
          .update(voucherInventoryLines)
          .set({ godown_name: "Main Location" })
          .where(
            and(
              eq(voucherInventoryLines.tenant_id, tenantId),
              eq(voucherInventoryLines.entity_id, entityId)
            )
          );
        await tx
          .update(inventoryMovements)
          .set({ godown_name: "Main Location" })
          .where(
            and(eq(inventoryMovements.tenant_id, tenantId), eq(inventoryMovements.entity_id, entityId))
          );
        await tx
          .delete(godowns)
          .where(
            and(
              eq(godowns.tenant_id, tenantId),
              eq(godowns.entity_id, entityId),
              ne(godowns.id, mainGd.id)
            )
          );
      });
    }

    return NextResponse.json({
      ok: true,
      mode,
      mergedGodownsToOne: mode === "import" && mergeGodownsToOne,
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
