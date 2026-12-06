import "server-only";
import { createNeonAuth } from "@neon/auth/next/server";

const authBaseUrl =
  process.env.NEON_AUTH_BASE_URL || "https://placeholder-auth.neon.tech/neondb/auth";
const authCookieSecret =
  process.env.NEON_AUTH_COOKIE_SECRET || "build-placeholder-secret-min-32-chars-ok";

export const auth = createNeonAuth({
  baseUrl: authBaseUrl,
  cookies: {
    secret: authCookieSecret,
  },
});

export async function requireSessionUser() {
  const { data: session, error } = await auth.getSession();
  if (error || !session?.user) {
    return null;
  }
  return session.user;
}
