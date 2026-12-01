"use client";

import Link from "next/link";
import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { humanizeError } from "@/lib/utils";
import ThemeToggle from "@/components/ThemeToggle";
import Button from "@/components/ui/Button";
import Input from "@/components/ui/Input";
import Icon from "@/components/icons/Icon";

function EyeIcon({ visible }: { visible: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-5 w-5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      aria-hidden
    >
      {visible ? (
        <>
          <path d="M3 3l18 18" strokeLinecap="round" />
          <path
            d="M10.6 6.2A9.9 9.9 0 0 1 12 6c5 0 9 4.5 9 6 0 .7-.6 1.9-1.7 3.1M6.4 8.1C4.1 9.7 3 11.4 3 12c0 1.5 4 6 9 6 1.6 0 3-.4 4.2-1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
        </>
      ) : (
        <>
          <path d="M3 12c0-1.5 4-6 9-6s9 4.5 9 6-4 6-9 6-9-4.5-9-6Z" strokeLinejoin="round" />
          <circle cx="12" cy="12" r="2.6" />
        </>
      )}
    </svg>
  );
}

export default function AdminLoginPage() {
  const supabase = createClient();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [remember, setRemember] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [step, setStep] = useState<"password" | "otp">("password");
  const [otp, setOtp] = useState("");
  const [otpLoading, setOtpLoading] = useState(false);
  const [otpError, setOtpError] = useState("");
  const [otpSentTo, setOtpSentTo] = useState("");
  const [resendAvailableAt, setResendAvailableAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const autoRequested = useRef(false);

  useEffect(() => {
    setRemember(localStorage.getItem("aidil_admin_remember") !== "0");
  }, []);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  // Kalau sudah pernah login password (sesi Supabase masih ada) tapi belum lolos OTP 2FA,
  // langsung lompat ke langkah OTP tanpa minta password lagi.
  useEffect(() => {
    (async () => {
      if (autoRequested.current) return;
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) return;
      const { data: profile } = await supabase
        .from("profiles")
        .select("role, account_status")
        .eq("id", user.id)
        .single();
      const isAdmin = profile?.role === "ADMIN" || profile?.role === "SUPER_ADMIN";
      if (!isAdmin) return;
      if (profile?.account_status === "BLOCKED") {
        await supabase.auth.signOut();
        return;
      }
      autoRequested.current = true;
      await requestOtp(user.email || "");
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function requestOtp(userEmail: string) {
    setOtpError("");
    setOtpLoading(true);
    try {
      const res = await fetch("/api/auth/admin/send-otp", { method: "POST" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setOtpError(json?.message || "Gagal mengirim OTP.");
        setStep("otp");
        setOtpSentTo(userEmail);
        return;
      }
      setStep("otp");
      setOtpSentTo(userEmail || json?.email || "");
      setResendAvailableAt(Date.now() + (json?.resendAfter || 60) * 1000);
    } catch {
      setOtpError("Gagal mengirim OTP. Periksa koneksi internet.");
      setStep("otp");
    } finally {
      setOtpLoading(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (loading) return;
    setLoading(true);
    setError("");
    try {
      const { error: loginError } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (loginError) {
        setError(humanizeError(loginError.message));
        return;
      }
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) {
        setError("Sesi login tidak ditemukan. Silakan coba lagi.");
        return;
      }
      const { data: profile, error: profileError } = await supabase
        .from("profiles")
        .select("role, account_status")
        .eq("id", user.id)
        .single();
      if (profileError) {
        console.error(profileError);
        await supabase.auth.signOut();
        setError(
          "Profil admin belum tersedia atau gagal dibaca. Pastikan data profile akun ini sudah dibuat."
        );
        return;
      }
      if (profile?.account_status === "BLOCKED") {
        await supabase.auth.signOut();
        setError("Akun ini sedang diblokir. Hubungi CS AIDIL STORE untuk peninjauan.");
        return;
      }
      const isAdmin = profile?.role === "ADMIN" || profile?.role === "SUPER_ADMIN";
      if (!isAdmin) {
        await supabase.auth.signOut();
        setError("Akun ini bukan akun admin.");
        return;
      }
      localStorage.setItem("aidil_admin_remember", remember ? "1" : "0");
      autoRequested.current = true;
      await requestOtp(user.email || email.trim());
    } catch (err) {
      console.error(err);
      setError("Terjadi kesalahan saat masuk. Periksa koneksi internet lalu coba lagi.");
    } finally {
      setLoading(false);
    }
  }

  async function submitOtp(e: React.FormEvent) {
    e.preventDefault();
    if (otpLoading) return;
    setOtpLoading(true);
    setOtpError("");
    try {
      const res = await fetch("/api/auth/admin/verify-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ otp }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setOtpError(json?.message || "Kode OTP salah.");
        return;
      }
      router.replace("/admin");
      router.refresh();
    } catch {
      setOtpError("Gagal memverifikasi OTP. Periksa koneksi internet.");
    } finally {
      setOtpLoading(false);
    }
  }

  const resendRemaining = resendAvailableAt
    ? Math.max(0, Math.ceil((resendAvailableAt - now) / 1000))
    : 0;

  if (step === "otp") {
    return (
      <main className="mx-auto flex min-h-[78vh] w-full max-w-md flex-col justify-center gap-3 py-6 animate-page-in">
        <div className="ml-auto">
          <ThemeToggle />
        </div>
        <div className="overflow-hidden rounded-3xl border border-app-border bg-app-surface shadow-sm">
          <div className="app-hero p-6 sm:p-8">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[color:var(--hero-chip-border)] bg-[color:var(--hero-chip-bg)] px-3 py-1 text-xs font-bold text-[color:var(--hero-accent)]">
              <Icon name="lock" size={14} /> Verifikasi 2 Langkah
            </span>
            <h1 className="mt-3 text-2xl font-black tracking-tight text-[color:var(--hero-text)]">
              Masukkan Kode OTP
            </h1>
            <p className="mt-2 text-sm leading-6 text-[color:var(--hero-text-muted)]">
              Kode 6 digit dikirim ke email admin
              {otpSentTo ? (
                <>
                  {" "}
                  <span className="font-bold text-[color:var(--hero-text)] break-all">
                    {otpSentTo}
                  </span>
                </>
              ) : null}
              . Berlaku 5 menit.
            </p>
          </div>

          <div className="p-6 sm:p-8">
            <form onSubmit={submitOtp} className="space-y-4">
              <Input
                label="Kode OTP"
                value={otp}
                onChange={(e) => {
                  setOtp(e.target.value.replace(/\D/g, "").slice(0, 6));
                  if (otpError) setOtpError("");
                }}
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="000000"
                required
                className="text-center text-2xl font-black tracking-[0.4em] tabular-nums"
              />

              {otpError && (
                <div
                  role="alert"
                  className="rounded-xl border border-danger-500/30 bg-danger-500/10 px-4 py-3 text-sm font-medium leading-5 text-danger-600 dark:text-danger-400"
                >
                  {otpError}
                </div>
              )}

              <Button
                type="submit"
                loading={otpLoading}
                disabled={otpLoading || otp.length !== 6}
                className="min-h-[44px] w-full"
              >
                Verifikasi &amp; Masuk
              </Button>
            </form>

            <div className="mt-4">
              <Button
                type="button"
                variant="outline"
                disabled={resendRemaining > 0 || otpLoading}
                onClick={() => void requestOtp(otpSentTo)}
                className="min-h-[44px] w-full"
              >
                {resendRemaining > 0
                  ? `Kirim ulang OTP (${resendRemaining} dtk)`
                  : "Kirim ulang OTP"}
              </Button>
            </div>

            <div className="mt-5 border-t border-app-border pt-4 text-center">
              <button
                type="button"
                onClick={async () => {
                  autoRequested.current = false;
                  await supabase.auth.signOut();
                  setStep("password");
                  setOtp("");
                  setOtpError("");
                }}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 text-sm font-bold text-app-muted transition hover:text-app-kicker"
              >
                <Icon name="arrow_left" size={16} /> Ganti akun / masuk ulang
              </button>
            </div>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto flex min-h-[78vh] w-full max-w-4xl flex-col justify-center gap-3 py-6 animate-page-in">
      <div className="ml-auto">
        <ThemeToggle />
      </div>
      <div className="grid w-full overflow-hidden rounded-3xl border border-app-border bg-app-surface shadow-sm md:grid-cols-2">
        <aside className="app-hero hidden flex-col justify-between p-8 md:flex">
          <div>
            <div className="flex items-center gap-3">
              <Image
                src="/aidil-logo.png"
                alt="AIDIL STORE"
                width={48}
                height={48}
                priority
                className="h-12 w-12 rounded-xl object-cover shadow-sm"
              />
              <div>
                <p className="text-sm font-black tracking-wide text-[color:var(--hero-text)]">
                  AIDIL STORE
                </p>
                <p className="text-xs font-medium text-[color:var(--hero-text-muted)]">
                  Panel Admin
                </p>
              </div>
            </div>

            <p className="mt-8 text-xs font-bold uppercase tracking-widest text-[color:var(--hero-accent)]">
              Administrasi
            </p>
            <h1 className="mt-2 text-3xl font-black leading-tight tracking-tight text-[color:var(--hero-text)]">
              Kelola toko dengan kontrol penuh.
            </h1>
            <p className="mt-3 text-sm leading-6 text-[color:var(--hero-text-muted)]">
              Pantau produk, pesanan, pengguna, saldo, rekonsiliasi, dan verifikasi dari satu dashboard.
            </p>
          </div>

          <div className="mt-8 grid grid-cols-2 gap-3 text-xs font-bold">
            <span className="inline-flex items-center gap-2 rounded-2xl border border-[color:var(--hero-chip-border)] bg-[color:var(--hero-chip-bg)] p-3.5 text-[color:var(--hero-text)]">
              <Icon name="box" size={16} /> Produk &amp; PPOB
            </span>
            <span className="inline-flex items-center gap-2 rounded-2xl border border-[color:var(--hero-chip-border)] bg-[color:var(--hero-chip-bg)] p-3.5 text-[color:var(--hero-text)]">
              <Icon name="wallet" size={16} /> Top Up &amp; Audit
            </span>
          </div>
        </aside>

        <div className="p-6 sm:p-8">
          <div className="mb-6 flex items-center gap-3 md:hidden">
            <Image
              src="/aidil-logo.png"
              alt="AIDIL STORE"
              width={44}
              height={44}
              className="h-11 w-11 rounded-xl object-cover"
            />
            <div>
              <p className="text-sm font-black text-app-text">AIDIL STORE</p>
              <p className="text-xs text-app-muted">Panel Admin</p>
            </div>
          </div>

          <div className="mb-6">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-app-accent-soft px-3 py-1 text-xs font-bold text-app-kicker">
              <Icon name="lock" size={14} /> Area Admin · 2 Langkah
            </span>
            <h2 className="mt-3 text-2xl font-black tracking-tight text-app-text">
              Masuk sebagai Admin
            </h2>
            <p className="mt-1 text-sm leading-6 text-app-muted">
              Setelah password terverifikasi, kode OTP 6 digit akan dikirim ke email admin Anda.
            </p>
          </div>

          <form onSubmit={submit} className="space-y-4">
            <Input
              label="Email Admin"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (error) setError("");
              }}
              type="email"
              required
              autoComplete="username"
              placeholder="admin@email.com"
            />

            <div>
              <div className="mb-2 flex items-center justify-between gap-2">
                <label htmlFor="admin-password" className="text-sm font-bold text-app-text">
                  Password
                </label>
                <Link
                  href="/lupa-password"
                  className="text-xs font-bold text-app-kicker hover:underline"
                >
                  Lupa password?
                </Link>
              </div>
              <div className="relative">
                <input
                  id="admin-password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (error) setError("");
                  }}
                  type={showPassword ? "text" : "password"}
                  required
                  autoComplete="current-password"
                  placeholder="Masukkan password"
                  className="w-full rounded-xl border border-app-border bg-app-surface px-4 py-3 pr-12 text-sm text-app-text outline-none transition placeholder:text-app-subtle focus:border-gold-400 focus:ring-4 focus:ring-gold-400/20"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? "Sembunyikan password" : "Lihat password"}
                  aria-pressed={showPassword}
                  className="absolute right-1.5 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-lg text-app-muted transition hover:bg-app-inset hover:text-app-text"
                >
                  <EyeIcon visible={showPassword} />
                </button>
              </div>
            </div>

            <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 text-sm text-app-muted">
              <input
                type="checkbox"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
                className="h-4 w-4 rounded border-app-border accent-gold-400"
              />
              <span>Ingat pilihan di perangkat ini</span>
            </label>

            {error && (
              <div
                role="alert"
                className="rounded-xl border border-danger-500/30 bg-danger-500/10 px-4 py-3 text-sm font-medium leading-5 text-danger-600 dark:text-danger-400"
              >
                {error}
              </div>
            )}

            <Button type="submit" loading={loading} className="min-h-[44px] w-full">
              {loading ? "Memeriksa akun..." : "Lanjut ke Verifikasi OTP"}
            </Button>
          </form>

          <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-app-border pt-4 text-sm">
            <Link
              href="/"
              className="inline-flex min-h-[44px] items-center gap-1.5 font-bold text-app-muted transition hover:text-app-kicker"
            >
              <Icon name="arrow_left" size={16} /> Kembali ke toko
            </Link>
            <Link
              href="/login"
              className="inline-flex min-h-[44px] items-center font-bold text-app-kicker hover:underline"
            >
              Masuk pengguna
            </Link>
          </div>
        </div>
      </div>
    </main>
  );
}