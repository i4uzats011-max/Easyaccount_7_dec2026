import { NextResponse, connection } from "next/server";
import { eq } from "drizzle-orm";
import { db, masterDocuments } from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { readFileFromVpsStorage } from "@/lib/byos";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: "Invalid document id" }, { status: 400 });
  }
  await ensureErpSchemaReady();

  const [doc] = await db
    .select()
    .from(masterDocuments)
    .where(eq(masterDocuments.id, id))
    .limit(1);

  if (!doc || doc.provider !== "VPS_SERVER") {
    return NextResponse.json({ error: "Document not found on VPS storage" }, { status: 404 });
  }

  const access = await ensureTenantAccess(doc.tenant_id, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (access.permissions.entityId && doc.entity_id && access.permissions.entityId !== doc.entity_id) {
    return NextResponse.json({ error: "RBAC: restricted to another branch/company." }, { status: 403 });
  }

  const bytes = await readFileFromVpsStorage(doc.storage_path);
  if (!bytes) {
    return NextResponse.json({ error: "File missing on VPS disk" }, { status: 404 });
  }

  const url = new URL(request.url);
  const forceDownload = url.searchParams.get("download") === "1";
  const rawMime = (doc.mime_type || "application/octet-stream").toLowerCase().trim();
  const safeInline =
    !forceDownload && /^(application\/pdf|image\/(png|jpe?g|webp|gif)|text\/plain)$/.test(rawMime);
  const safeFileName = doc.file_name.replace(/[\r\n"\\]/g, "_");

  return new NextResponse(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "Content-Type": safeInline ? rawMime : "application/octet-stream",
      "Content-Disposition": `${safeInline ? "inline" : "attachment"}; filename="${safeFileName}"`,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox",
      "Cache-Control": "private, max-age=3600",
    },
  });
}
