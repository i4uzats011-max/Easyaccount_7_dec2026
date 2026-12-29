"use client";

import { useEffect, useState } from "react";
import { Code2, Eye, EyeOff } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { authClient } from "@/lib/auth/client";
import {
  COMPLIANCE_SERVICE_CATALOG,
  DEFAULT_COMPLIANCE_PROFILE,
  type ComplianceServiceKey,
  type DashboardMode,
} from "@/lib/compliance-suite";

const SIGNUP_PRESETS: Array<{ label: string; mode: DashboardMode; services: ComplianceServiceKey[] }> = [
  { label: "ERP Only", mode: "FULL_ERP", services: ["erp", "gst", "audit"] },
  { label: "Non-ERP / CA Suite", mode: "COMPLIANCE_SUITE", services: ["gst", "itr", "tds", "audit", "roc", "cma", "sft", "xbrl"] },
  { label: "Both (ERP + CA Suite)", mode: "FULL_ERP", services: DEFAULT_COMPLIANCE_PROFILE.services },
  { label: "ITR Only", mode: "COMPLIANCE_SUITE", services: ["itr"] },
  { label: "GST Only", mode: "COMPLIANCE_SUITE", services: ["gst"] },
  { label: "Tax + TDS", mode: "COMPLIANCE_SUITE", services: ["gst", "itr", "tds"] },
];

export function AuthForm({ mode }: { mode: string }) {
  const isSignUp = mode === "sign-up";
  const isForgotMode = mode === "forgot-password";
  const isResetMode = mode === "reset-password";
  const router = useRouter();

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [confirmPassword, setConfirmPassword] = useState("");
  const [otp, setOtp] = useState("");
  const [resetToken, setResetToken] = useState("");
  const [recoveryStage, setRecoveryStage] = useState<
    "none" | "request-otp" | "verify-otp" | "token-reset"
  >(isForgotMode ? "request-otp" : isResetMode ? "token-reset" : "none");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [httpWarning, setHttpWarning] = useState(false);
  const [passcodeRequired, setPasscodeRequired] = useState<boolean>(false);
  const [passcodeVerified, setPasscodeVerified] = useState<boolean>(true);
  const [passcodeChecking, setPasscodeChecking] = useState<boolean>(true);
  const [accessCode, setAccessCode] = useState("");
  const [signupMode, setSignupMode] = useState<DashboardMode>("FULL_ERP");
  const [signupServices, setSignupServices] = useState<ComplianceServiceKey[]>(DEFAULT_COMPLIANCE_PROFILE.services);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const tokenParam = new URLSearchParams(window.location.search).get("token");
    if (!tokenParam) return;
    const id = window.setTimeout(() => {
      setResetToken(tokenParam);
      setRecoveryStage("token-reset");
    }, 0);
    return () => window.clearTimeout(id);
  }, []);

  const handleRequestResetOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setError("Please enter your registered work email.");
      return;
    }
    setLoading(true);
    try {
      const res = await fetch("/api/auth/email-otp/request-password-reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: trimmedEmail }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.message || data?.error?.message || `Failed to send OTP (HTTP ${res.status}).`);
        return;
      }
      setNotice(
        `If ${trimmedEmail} has an account, a 6-digit reset OTP has been sent to your email. Check Inbox & Spam.`
      );
      setRecoveryStage("verify-otp");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error while requesting OTP.");
    } finally {
      setLoading(false);
    }
  };

  const handleResetWithOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const trimmedEmail = email.trim();
    const trimmedOtp = otp.trim();
    if (!trimmedEmail || !trimmedOtp) {
      setError("Email and 6-digit OTP are required.");
      return;
    }
    if (password.length < 8) {
      setError("New password must be at least 8 characters.");
      return;
    }
    if (password !== confirmPassword) {
      setError("New password and confirm password do not match.");
      return;
    }
    setLoading(true);
    try {
      const res = await fetch("/api/auth/email-otp/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: trimmedEmail,
          otp: trimmedOtp,
          password,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.message || data?.error?.message || `Invalid or expired OTP (HTTP ${res.status}).`);
        return;
      }
      setNotice("Password reset successfully! Please sign in with your new password.");
      setPassword("");
      setConfirmPassword("");
      setOtp("");
      setRecoveryStage("none");
      if (isForgotMode || isResetMode) {
        router.push("/auth/sign-in");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error while resetting password.");
    } finally {
      setLoading(false);
    }
  };

  const handleResetWithToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!resetToken.trim()) {
      setError("Missing password reset token. Use Email OTP reset instead.");
      return;
    }
    if (password.length < 8) {
      setError("New password must be at least 8 characters.");
      return;
    }
    if (password !== confirmPassword) {
      setError("New password and confirm password do not match.");
      return;
    }
    setLoading(true);
    try {
      const res = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          newPassword: password,
          token: resetToken.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.message || data?.error?.message || `Reset failed (HTTP ${res.status}).`);
        return;
      }
      setNotice("Password updated! Sign in with your new password.");
      setPassword("");
      setConfirmPassword("");
      setResetToken("");
      setRecoveryStage("none");
      router.push("/auth/sign-in");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error while resetting password.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (
      typeof window !== "undefined" &&
      window.location.protocol === "http:" &&
      window.location.hostname !== "localhost" &&
      window.location.hostname !== "127.0.0.1"
    ) {
      const id = window.setTimeout(() => {
        setHttpWarning(true);
      }, 0);
      return () => window.clearTimeout(id);
    }
  }, []);

  useEffect(() => {
    let active = true;
    fetch("/api/auth/verify-passcode", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => {
        if (!active) return;
        const req = Boolean(d?.required);
        setPasscodeRequired(req);
        setPasscodeVerified(req ? Boolean(d?.verified) : true);
      })
      .catch(() => {
        if (!active) return;
        setPasscodeRequired(false);
        setPasscodeVerified(true);
      })
      .finally(() => {
        if (active) setPasscodeChecking(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleVerifyPasscode(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const trimmed = accessCode.trim();
    if (!trimmed) {
      setError("Please enter the authorization code.");
      return;
    }
    setLoading(true);
    try {
      const res = await fetch("/api/auth/verify-passcode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: trimmed }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.verified) {
        setError(data?.error || "Invalid authorization code.");
        return;
      }
      setPasscodeVerified(true);
      setAccessCode("");
      setNotice("Access code verified. You can now sign in or create an account.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to verify access code.");
    } finally {
      setLoading(false);
    }
  }

  async function handleGoogleSignIn() {
    if (passcodeRequired && !passcodeVerified) {
      setError("Verify the authorization code first.");
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const res = await authClient.signIn.social({
        provider: "google",
        callbackURL: "/",
      });
      if (res?.error) {
        setError(res.error.message ?? "Google sign-in failed");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Google sign-in error");
    } finally {
      setLoading(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (passcodeRequired && !passcodeVerified) {
        setError("Verify the authorization code first.");
        return;
      }
      if (isSignUp) {
        try {
          window.localStorage.setItem(
            "ea_pending_signup_profile",
            JSON.stringify({ mode: signupMode, services: signupServices })
          );
        } catch {
          // ignore storage unavailability
        }
        const res = await authClient.signUp.email({
          email,
          password,
          name: name || email.split("@")[0],
        });
        if (res.error) {
          setError(res.error.message ?? "Sign up failed");
          return;
        }
      } else {
        const res = await authClient.signIn.email({ email, password });
        if (res.error) {
          setError(res.error.message ?? "Invalid email or password");
          return;
        }
      }
      window.location.assign("/");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication error");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-950 px-4">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/90 p-8 shadow-2xl">
        <div className="mb-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-300 whitespace-nowrap">
              SAP FI/CO • Managed Neon Auth
            </div>
            <Link
              href="/developer"
              title="Direct Developer Portal Login (PostgreSQL Credentials)"
              className="inline-flex items-center gap-1 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-2.5 py-1 text-[11px] font-semibold text-indigo-300 hover:bg-indigo-500/25 transition whitespace-nowrap"
            >
              <Code2 className="h-3.5 w-3.5" /> Dev Login
            </Link>
          </div>
          <h1 className="mt-3 text-2xl font-semibold text-white">
            {isSignUp ? "Create Enterprise Account" : "Sign in to EasyAccount ERP"}
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            {isSignUp
              ? "Sign up with Google or Email. Each user owns isolated tenants, unlimited companies, and BYOS cloud drives."
              : "Access your multi-company ledgers, GST returns, and cloud vouchers."}
          </p>
        </div>

        {httpWarning && (
          <div className="mb-4 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs text-sky-200">
            Plain HTTP IP Mode Active: Email Sign-Up / Sign-In works directly here; enable HTTPS
            (Certbot SSL on your domain) when ready for Google OAuth &amp; production encryption.
          </div>
        )}

        {recoveryStage === "none" ? (
          passcodeChecking ? (
            <div className="py-8 text-center text-xs text-slate-400">Checking security gate...</div>
          ) : passcodeRequired && !passcodeVerified ? (
            <form onSubmit={handleVerifyPasscode} className="space-y-4">
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200">
                Private Access Mode: Enter the 4-digit authorization code (OTP) to unlock Sign In &amp; Account Creation.
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Authorization Access Code (OTP)
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  required
                  maxLength={12}
                  value={accessCode}
                  onChange={(e) => setAccessCode(e.target.value)}
                  placeholder="••••"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-center font-mono text-lg tracking-[0.5em] text-white focus:border-emerald-500 focus:outline-none"
                />
              </div>
              {error && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {error}
                </div>
              )}
              <button
                type="submit"
                disabled={loading}
                className="w-full rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 transition"
              >
                {loading ? "Verifying..." : "Verify Access Code →"}
              </button>
            </form>
          ) : (
          <>
            {passcodeRequired && passcodeVerified && (
              <div className="mb-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-[11px] font-medium text-emerald-300">
                Authorized session unlocked (valid 15 min)
              </div>
            )}
            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={loading}
              className="mb-4 w-full rounded-lg border border-slate-700 bg-white px-4 py-2.5 text-sm font-semibold text-slate-900 hover:bg-slate-100 disabled:opacity-50 transition flex items-center justify-center gap-2"
            >
              <span>Continue with Google</span>
            </button>

            <div className="relative my-4 flex items-center">
              <div className="flex-grow border-t border-slate-800" />
              <span className="mx-3 text-[11px] uppercase text-slate-500">or with work email</span>
              <div className="flex-grow border-t border-slate-800" />
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              {isSignUp && (
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Full Name
                  </label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Full Name"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Work Email
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="ram@company.com"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="block text-xs font-medium text-slate-300">
                    Password
                  </label>
                  {!isSignUp && (
                    <button
                      type="button"
                      onClick={() => {
                        setError(null);
                        setNotice(null);
                        setRecoveryStage("request-otp");
                      }}
                      className="text-xs font-medium text-emerald-400 hover:underline"
                    >
                      Forgot / Reset Password?
                    </button>
                  )}
                </div>
                <div className="relative">
                  <input
                    type={showPassword ? "text" : "password"}
                    required
                    minLength={8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Minimum 8 characters"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 pr-10 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 p-1"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              {isSignUp && (
                <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3 space-y-2">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-slate-200">Account Type: ERP, Non-ERP, or Both</span>
                    <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">
                      {signupMode === "COMPLIANCE_SUITE" ? "Non-ERP / CA" : "ERP"} • {signupServices.length}/9
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {SIGNUP_PRESETS.map((p) => {
                      const active =
                        signupMode === p.mode &&
                        signupServices.length === p.services.length &&
                        p.services.every((k) => signupServices.includes(k));
                      return (
                        <button
                          key={p.label}
                          type="button"
                          onClick={() => {
                            setSignupMode(p.mode);
                            setSignupServices([...p.services]);
                          }}
                          className={`rounded-md border px-2 py-1 text-[10px] font-semibold transition ${
                            active
                              ? "border-emerald-400 bg-emerald-500/20 text-emerald-200"
                              : "border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500"
                          }`}
                        >
                          {p.label}
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {COMPLIANCE_SERVICE_CATALOG.map((svc) => {
                      const on = signupServices.includes(svc.key);
                      return (
                        <button
                          key={svc.key}
                          type="button"
                          onClick={() => {
                            const next = on
                              ? signupServices.filter((k) => k !== svc.key)
                              : [...signupServices, svc.key];
                            if (next.length === 0) return;
                            setSignupServices(next);
                            setSignupMode(next.includes("erp") ? "FULL_ERP" : "COMPLIANCE_SUITE");
                          }}
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold transition ${
                            on
                              ? "border-indigo-400/60 bg-indigo-500/20 text-indigo-200"
                              : "border-slate-800 bg-slate-900 text-slate-500 line-through"
                          }`}
                        >
                          {svc.shortLabel}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {notice && (
                <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
                  {notice}
                </div>
              )}

              {error && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 transition"
              >
                {loading ? "Authenticating..." : isSignUp ? "Create Account" : "Sign In"}
              </button>
            </form>
          </>
          )
        ) : recoveryStage === "request-otp" ? (
          <form onSubmit={handleRequestResetOtp} className="space-y-4">
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-300">
              Reset Password via Neon Auth Email OTP. Enter your registered login email (e.g.{" "}
              <span className="font-mono text-emerald-300">you@company.com</span>).
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Registered Work Email
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@company.com"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
              />
            </div>

            {notice && (
              <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
                {notice}
              </div>
            )}

            {error && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 transition"
            >
              {loading ? "Sending OTP..." : "Send 6-Digit Reset OTP"}
            </button>

            <div className="flex items-center justify-between text-xs text-slate-400">
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setRecoveryStage("verify-otp");
                }}
                className="text-emerald-400 hover:underline"
              >
                Already have an OTP?
              </button>
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setNotice(null);
                  setRecoveryStage("none");
                }}
                className="hover:text-slate-200"
              >
                Back to Sign In
              </button>
            </div>
          </form>
        ) : recoveryStage === "verify-otp" ? (
          <form onSubmit={handleResetWithOtp} className="space-y-4">
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-300">
              Enter the 6-digit OTP sent to <span className="font-mono text-emerald-300">{email || "your email"}</span> and choose a new password.
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Work Email
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                6-Digit Email OTP
              </label>
              <input
                type="text"
                inputMode="numeric"
                required
                value={otp}
                onChange={(e) => setOtp(e.target.value)}
                placeholder="123456"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm tracking-widest text-white focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                New Password (min 8 characters)
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimum 8 characters"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Confirm New Password
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter new password"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
              />
            </div>

            {notice && (
              <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
                {notice}
              </div>
            )}

            {error && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 transition"
            >
              {loading ? "Resetting Password..." : "Verify OTP & Update Password"}
            </button>

            <div className="flex items-center justify-between text-xs text-slate-400">
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setRecoveryStage("request-otp");
                }}
                className="text-emerald-400 hover:underline"
              >
                Resend OTP
              </button>
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setNotice(null);
                  setRecoveryStage("none");
                }}
                className="hover:text-slate-200"
              >
                Back to Sign In
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleResetWithToken} className="space-y-4">
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-300">
              Complete Password Reset with token or switch to Email OTP reset.
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Reset Token
              </label>
              <input
                type="text"
                required
                value={resetToken}
                onChange={(e) => setResetToken(e.target.value)}
                placeholder="Paste reset token"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                New Password (min 8 characters)
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimum 8 characters"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Confirm New Password
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter new password"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
              />
            </div>

            {error && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 transition"
            >
              {loading ? "Updating Password..." : "Set New Password"}
            </button>

            <div className="flex items-center justify-between text-xs text-slate-400">
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setRecoveryStage("request-otp");
                }}
                className="text-emerald-400 hover:underline"
              >
                Use Email OTP instead
              </button>
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setRecoveryStage("none");
                }}
                className="hover:text-slate-200"
              >
                Back to Sign In
              </button>
            </div>
          </form>
        )}

        <div className="mt-5 space-y-2 text-center text-xs text-slate-400">
          <div>
            {isSignUp ? (
              <>
                Already have an account?{" "}
                <Link href="/auth/sign-in" className="text-emerald-400 hover:underline">
                  Sign in
                </Link>
              </>
            ) : (
              <>
                New enterprise user?{" "}
                <Link href="/auth/sign-up" className="text-emerald-400 hover:underline">
                  Create account
                </Link>
              </>
            )}
          </div>
          <div className="flex items-center justify-center gap-3 text-[11px] text-slate-500">
            <Link href="/developer" className="hover:text-slate-300 hover:underline">
              Developer Portal (dev_easyaccount)
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
