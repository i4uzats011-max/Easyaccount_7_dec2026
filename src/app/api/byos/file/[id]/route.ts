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

  const bytes = await readFileFromVpsStorage(att.folder_path);
  if (!bytes) {
    return NextResponse.json({ error: "File missing on VPS disk" }, { status: 404 });
  }

  return new NextResponse(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "Content-Type": att.mime_type || "application/octet-stream",
      "Content-Disposition": `inline; filename="${att.file_name.replace(/"/g, "")}"`,
      "Cache-Control": "private, max-age=3600",
    },
  });
}
