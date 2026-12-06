import "server-only";
import { createNeonAuth } from "@neon/auth/next/server";

export const auth = createNeonAuth({
  baseUrl: process.env.NEON_AUTH_BASE_URL!,
  cookies: {
    secret: process.env.NEON_AUTH_COOKIE_SECRET!,
  },
});

export async function requireSessionUser() {
  const { data: session, error } = await auth.getSession();
  if (error || !session?.user) {
    return null;
  }
  return session.user;
}
