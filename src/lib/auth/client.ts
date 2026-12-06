"use client";
import "@/lib/crypto-polyfill";
import { createAuthClient } from "@neon/auth/next";

export const authClient = createAuthClient();
