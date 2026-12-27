import { NextResponse, connection } from "next/server";
import { eq } from "drizzle-orm";
import { db, voucherAttachments } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { readFileFromVpsStorage } from "@/lib/byos";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await context.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return NextResponse.json({ error: "Invalid attachment id" }, { status: 400 });
  }
  const [att] = await db
    .select()
    .from(voucherAttachments)
    .where(eq(voucherAttachments.id, id))
    .limit(1);

  if (!att || att.provider !== "VPS_SERVER") {
    return NextResponse.json({ error: "Attachment not found on VPS storage" }, { status: 404 });
  }

  const access = await ensureTenantAccess(att.tenant_id, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (access.permissions.entityId && access.permissions.entityId !== att.entity_id) {
    return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
  }

  const bytes = await readFileFromVpsStorage(att.folder_path);
  if (!bytes) {
    return NextResponse.json({ error: "File missing on VPS disk" }, { status: 404 });
  }

  const rawMime = (att.mime_type || "application/octet-stream").toLowerCase().trim();
  const safeInline = /^(application\/pdf|image\/(png|jpe?g|webp|gif)|text\/plain)$/.test(rawMime);
  const safeFileName = att.file_name.replace(/[\r\n"\\]/g, "_");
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
