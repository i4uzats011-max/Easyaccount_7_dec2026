import "server-only";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const globalForS3 = globalThis as unknown as { __neonS3?: S3Client };

export function getS3Client(): S3Client {
  if (!globalForS3.__neonS3) {
    globalForS3.__neonS3 = new S3Client({
      forcePathStyle: true,
    });
  }
  return globalForS3.__neonS3;
}

export const ASSETS_BUCKET = "assets";
export const UPLOADS_BUCKET = "uploads";

export async function uploadSystemAsset(
  key: string,
  body: string | Buffer | Uint8Array,
  contentType = "application/json",
  bucket = ASSETS_BUCKET
) {
  const s3 = getS3Client();
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
    })
  );
  const viewUrl = await getSignedUrl(
    s3,
    new GetObjectCommand({ Bucket: bucket, Key: key }),
    { expiresIn: 3600 }
  );
  return { bucket, key, viewUrl };
}

export async function listBucketKeys(prefix = "", bucket = ASSETS_BUCKET) {
  const s3 = getS3Client();
  const res = await s3.send(
    new ListObjectsV2Command({
      Bucket: bucket,
      Prefix: prefix,
      MaxKeys: 50,
    })
  );
  return (res.Contents ?? []).map((item) => ({
    key: item.Key ?? "",
    size: item.Size ?? 0,
    lastModified: item.LastModified?.toISOString() ?? null,
  }));
}

export async function presignSystemAsset(key: string, bucket = ASSETS_BUCKET) {
  const s3 = getS3Client();
  return getSignedUrl(
    s3,
    new GetObjectCommand({ Bucket: bucket, Key: key }),
    { expiresIn: 3600 }
  );
}
