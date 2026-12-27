import "server-only";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export type ByosProvider = "GOOGLE_DRIVE" | "ONEDRIVE" | "DROPBOX";
export type AttachmentStorageProvider = ByosProvider | "VPS_SERVER" | "SHARE_URL";

export function getVpsStorageRoot(): string {
  const baseDir = process.env.VPS_STORAGE_DIR || path.join(/*turbopackIgnore: true*/ process.cwd(), "storage", "uploads");
  return path.resolve(/*turbopackIgnore: true*/ baseDir);
}

function sanitizeSegment(seg: string): string {
  return seg.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/\.+/g, ".").replace(/^\.+/, "").slice(0, 80) || "file";
}

export async function saveFileToVpsStorage(params: {
  tenantId: string;
  entityId: string;
  voucherId: string;
  fileName: string;
  bytes: Uint8Array;
}): Promise<{ fileId: string; relativePath: string }> {
  const root = getVpsStorageRoot();
  const safeTenant = sanitizeSegment(params.tenantId);
  const safeEntity = sanitizeSegment(params.entityId);
  const safeVoucher = sanitizeSegment(params.voucherId);
  const safeFile = sanitizeSegment(params.fileName);
  const fileId = `vps_${crypto.randomUUID().slice(0, 12)}`;
  const diskFileName = `${fileId}_${safeFile}`;
  const relativePath = path.posix.join(safeTenant, safeEntity, safeVoucher, diskFileName);
  const absDir = path.resolve(/*turbopackIgnore: true*/ root, safeTenant, safeEntity, safeVoucher);
  const absFile = path.resolve(/*turbopackIgnore: true*/ absDir, diskFileName);

  if (!absFile.startsWith(root + path.sep)) {
    throw new Error("Invalid VPS storage path");
  }
  await fs.mkdir(absDir, { recursive: true });
  await fs.writeFile(absFile, Buffer.from(params.bytes));
  return { fileId, relativePath };
}

export async function readFileFromVpsStorage(relativePath: string): Promise<Buffer | null> {
  const root = getVpsStorageRoot();
  const cleaned = relativePath.replace(/^\/+/, "");
  const absFile = path.resolve(/*turbopackIgnore: true*/ root, ...cleaned.split("/"));
  if (!absFile.startsWith(root + path.sep)) return null;
  try {
    return await fs.readFile(absFile);
  } catch {
    return null;
  }
}

export function getPublicOrigin(request: Request): string {
  const fwdHost = request.headers.get("x-forwarded-host") || request.headers.get("host");
  const fwdProto = request.headers.get("x-forwarded-proto");
  if (fwdHost) {
    const proto = fwdProto ? fwdProto.split(",")[0].trim() : fwdHost.includes("localhost") ? "http" : "https";
    return `${proto}://${fwdHost.split(",")[0].trim()}`;
  }
  return new URL(request.url).origin;
}

export interface ProviderOAuthConfig {
  provider: ByosProvider;
  label: string;
  configured: boolean;
  authorizeUrl: string;
  tokenUrl: string;
  scopes: string[];
  clientId?: string;
  clientSecret?: string;
}

export function getProviderOAuthConfig(provider: ByosProvider): ProviderOAuthConfig {
  if (provider === "GOOGLE_DRIVE") {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
    return {
      provider,
      label: "Google Drive",
      configured: Boolean(clientId && clientSecret),
      authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenUrl: "https://oauth2.googleapis.com/token",
      scopes: ["https://www.googleapis.com/auth/drive.file", "email"],
      clientId,
      clientSecret,
    };
  }
  if (provider === "ONEDRIVE") {
    const clientId = process.env.MICROSOFT_CLIENT_ID;
    const clientSecret = process.env.MICROSOFT_CLIENT_SECRET;
    return {
      provider,
      label: "Microsoft OneDrive",
      configured: Boolean(clientId && clientSecret),
      authorizeUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
      tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
      scopes: ["Files.ReadWrite", "offline_access", "User.Read"],
      clientId,
      clientSecret,
    };
  }
  const clientId = process.env.DROPBOX_APP_KEY;
  const clientSecret = process.env.DROPBOX_APP_SECRET;
  return {
    provider: "DROPBOX",
    label: "Dropbox",
    configured: Boolean(clientId && clientSecret),
    authorizeUrl: "https://www.dropbox.com/oauth2/authorize",
    tokenUrl: "https://api.dropboxapi.com/oauth2/token",
    scopes: ["files.content.write", "files.content.read", "account_info.read"],
    clientId,
    clientSecret,
  };
}

export function buildOAuthAuthorizeUrl(
  provider: ByosProvider,
  redirectUri: string,
  state: string
): string | null {
  const cfg = getProviderOAuthConfig(provider);
  if (!cfg.configured || !cfg.clientId) return null;

  const url = new URL(cfg.authorizeUrl);
  url.searchParams.set("client_id", cfg.clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("state", state);

  if (provider === "GOOGLE_DRIVE") {
    url.searchParams.set("scope", cfg.scopes.join(" "));
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent");
  } else if (provider === "ONEDRIVE") {
    url.searchParams.set("scope", cfg.scopes.join(" "));
  } else if (provider === "DROPBOX") {
    url.searchParams.set("token_access_type", "offline");
    url.searchParams.set("scope", cfg.scopes.join(" "));
  }
  return url.toString();
}

export async function uploadFileToCustomerCloud(params: {
  provider: ByosProvider;
  accessToken: string;
  folderPath: string;
  fileName: string;
  mimeType: string;
  bytes: Uint8Array;
}): Promise<{ fileId: string; webViewLink: string; verified: boolean }> {
  const { provider, accessToken, folderPath, fileName, mimeType, bytes } = params;

  if (provider === "GOOGLE_DRIVE") {
    // Multipart upload to Google Drive v3 API
    const boundary = `sap_byos_${Date.now()}`;
    const safeMime = (mimeType || "application/octet-stream").replace(/[\r\n]+/g, "").trim() || "application/octet-stream";
    const metadata = JSON.stringify({
      name: fileName.replace(/[\r\n]+/g, " ").trim() || "document",
      description: `Accounting folder: ${folderPath.replace(/[\r\n]+/g, " ")}`,
    });
    const prefix = Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: ${safeMime}\r\n\r\n`
    );
    const suffix = Buffer.from(`\r\n--${boundary}--`);
    const body = Buffer.concat([prefix, Buffer.from(bytes), suffix]);

    const res = await fetch(
      "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink",
      {
        method: "POST",
        signal: AbortSignal.timeout(30000),
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": `multipart/related; boundary=${boundary}`,
        },
        body,
      }
    );
    if (!res.ok) {
      throw new Error(`Google Drive upload failed (${res.status}): ${await res.text()}`);
    }
    const data = (await res.json().catch(() => null)) as { id?: string; webViewLink?: string } | null;
    if (!data?.id) throw new Error("Google Drive upload returned invalid JSON response");
    return {
      fileId: data.id,
      webViewLink: data.webViewLink ?? `https://drive.google.com/file/d/${data.id}/view`,
      verified: true,
    };
  }

  if (provider === "ONEDRIVE") {
    const safeSegments = `${folderPath}/${fileName}`
      .replace(/\\/g, "/")
      .split("/")
      .map((s) => s.replace(/[\r\n]+/g, "").trim())
      .filter((s) => s && s !== "." && s !== "..");
    const encodedPath = safeSegments.map(encodeURIComponent).join("/");
    const safeMime = (mimeType || "application/octet-stream").replace(/[\r\n]+/g, "").trim() || "application/octet-stream";
    const res = await fetch(
      `https://graph.microsoft.com/v1.0/me/drive/root:/${encodedPath}:/content`,
      {
        method: "PUT",
        signal: AbortSignal.timeout(30000),
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": safeMime,
        },
        body: Buffer.from(bytes),
      }
    );
    if (!res.ok) {
      throw new Error(`OneDrive upload failed (${res.status}): ${await res.text()}`);
    }
    const data = (await res.json().catch(() => null)) as { id?: string; webUrl?: string } | null;
    if (!data?.id) throw new Error("OneDrive upload returned invalid JSON response");
    return {
      fileId: data.id,
      webViewLink: data.webUrl ?? `https://onedrive.live.com/?id=${data.id}`,
      verified: true,
    };
  }

  // DROPBOX
  const safeDropboxSegments = `${folderPath}/${fileName}`
    .replace(/\\/g, "/")
    .split("/")
    .map((s) => s.replace(/[\r\n]+/g, "").trim())
    .filter((s) => s && s !== "." && s !== "..");
  const dropboxPath = `/${safeDropboxSegments.join("/")}`;
  const dropboxApiArg = JSON.stringify({
    path: dropboxPath,
    mode: "add",
    autorename: true,
  }).replace(/[\u007f-\uffff]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);
  const res = await fetch("https://content.dropboxapi.com/2/files/upload", {
    method: "POST",
    signal: AbortSignal.timeout(30000),
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/octet-stream",
      "Dropbox-API-Arg": dropboxApiArg,
    },
    body: Buffer.from(bytes),
  });
  if (!res.ok) {
    throw new Error(`Dropbox upload failed (${res.status}): ${await res.text()}`);
  }
  const data = (await res.json().catch(() => null)) as { id?: string; path_display?: string } | null;
  if (!data?.id) throw new Error("Dropbox upload returned invalid JSON response");
  return {
    fileId: data.id,
    webViewLink: `https://www.dropbox.com/home${data.path_display ?? dropboxPath}`,
    verified: true,
  };
}
