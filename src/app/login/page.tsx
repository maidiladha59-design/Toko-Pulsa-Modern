"use client";

import Link from "next/link";
import Image from "next/image";
import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { useToast } from "@/components/ToastProvider";
import Button from "@/components/ui/Button";
import Input from "@/components/ui/Input";
import LoadingSkeleton from "@/components/ui/LoadingSkeleton";
import { humanizeError } from "@/lib/utils";
import Icon from "@/components/icons/Icon";

function LoginForm() {
  const supabase = createClient();
  const router = useRouter();
  const toast = useToast();
  const searchParams = useSearchParams();

  const rawRedirectTo = searchParams.get("redirectTo") || searchParams.get("next");
  const redirectTo =
    rawRedirectTo &&
    rawRedirectTo.startsWith("/") &&
    !rawRedirectTo.startsWith("//")
      ? rawRedirectTo
      : "/dashboard";

  const resetSuccess = searchParams.get("reset") === "success";
  const reason = searchParams.get("reason");
  const authError = searchParams.get("error");

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (loading) return;

    setLoading(true);
    setError(null);

    const { data: authData, error: signInError } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });

    if (signInError) {
      setLoading(false);
      const humanized = humanizeError(signInError.message);
      const msg =
        humanized === "Terjadi kesalahan. Silakan coba lagi."
          ? "Email atau password tidak sesuai."
          : humanized;
      setError(msg);
      toast.show(msg, "error");
      return;
    }

    const { data: profile } = await supabase
      .from("profiles")
      .select("account_status, blocked_reason")
      .eq("id", authData.user.id)
      .maybeSingle();

    if (profile?.account_status === "BLOCKED") {
      const blockedReason = profile.blocked_reason
        ? `?reason=${encodeURIComponent(profile.blocked_reason)}`
        : "";
      await supabase.auth.signOut();
      setLoading(false);
      router.replace(`/akun-diblokir${blockedReason}`);
      router.refresh();
      return;
    }

    setLoading(false);
    toast.show("Berhasil masuk ke akun.", "success");
    void fetch("/api/notifications/login-event", { method: "POST" }).catch(() => {});
    router.push(redirectTo);
    router.refresh();
  }

  return (
    <div className="mx-auto w-full max-w-4xl animate-page-in pb-6">
      <div className="grid overflow-hidden rounded-3xl border border-app-border bg-app-surface shadow-sm md:grid-cols-2">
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
                  Solusi Digital &amp; PPOB
                </p>
              </div>
            </div>

            <p className="mt-8 text-xs font-bold uppercase tracking-widest text-[color:var(--hero-accent)]">
              Selamat Datang Kembali
            </p>
            <h1 className="mt-2 text-3xl font-black leading-tight tracking-tight text-[color:var(--hero-text)]">
              Kelola transaksi digital dalam satu akun.
            </h1>
            <p className="mt-3 text-sm leading-6 text-[color:var(--hero-text-muted)]">
              Masuk untuk memantau pesanan, produk digital, saldo wallet, dan riwayat pembayaran Anda.
            </p>
          </div>

          <div className="mt-8 rounded-2xl border border-[color:var(--hero-chip-border)] bg-[color:var(--hero-chip-bg)] p-5">
            <p className="inline-flex items-center gap-2 text-sm font-bold text-[color:var(--hero-accent)]">
              <Icon name="shield" size={16} /> Akses Aman
            </p>
            <ol className="mt-3 space-y-2.5 text-xs leading-5 text-[color:var(--hero-text-muted)]">
              <li className="flex items-start gap-2.5">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[color:var(--hero-chip-border)] text-[11px] font-bold text-[color:var(--hero-text)]">
                  1
                </span>
                <span>Gunakan email yang sudah terdaftar dan terverifikasi.</span>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[color:var(--hero-chip-border)] text-[11px] font-bold text-[color:var(--hero-text)]">
                  2
                </span>
                <span>Jangan pernah membagikan password atau PIN transaksi kepada siapa pun.</span>
              </li>
            </ol>
          </div>
        </aside>

        <div className="p-6 sm:p-8">
          <div className="mb-6 grid grid-cols-2 gap-1 rounded-xl border border-app-border bg-app-inset p-1 text-sm font-bold">
            <Link
              href="/login"
              aria-current="page"
              className="flex min-h-[40px] items-center justify-center rounded-lg bg-app-surface text-app-text shadow-sm"
            >
              Masuk
            </Link>
            <Link
              href="/register"
              className="flex min-h-[40px] items-center justify-center rounded-lg text-app-muted transition hover:text-app-text"
            >
              Daftar
            </Link>
          </div>

          <div className="mb-6">
            <p className="text-xs font-bold uppercase tracking-widest text-app-kicker">
              AIDIL STORE
            </p>
            <h2 className="mt-1.5 text-2xl font-black tracking-tight text-app-text">
              Masuk ke akun
            </h2>
            <p className="mt-1 text-sm leading-6 text-app-muted">
              Masukkan email dan password Anda untuk melanjutkan.
            </p>
          </div>

          {resetSuccess && (
            <div
              role="status"
              className="mb-4 rounded-xl border border-success-500/30 bg-success-500/10 px-4 py-3 text-sm font-medium text-success-700 dark:text-success-300"
            >
              Password berhasil diubah. Silakan masuk dengan password baru.
            </div>
          )}

          {reason === "inactive" && (
            <div
              role="status"
              className="mb-4 rounded-xl border border-warning-500/30 bg-warning-500/10 px-4 py-3 text-sm font-medium text-warning-800 dark:text-warning-300"
            >
              Sesi Anda berakhir karena tidak aktif selama 7 hari. Silakan masuk kembali.
            </div>
          )}

          {authError === "auth_callback_failed" && (
            <div
              role="alert"
              className="mb-4 rounded-xl border border-danger-500/30 bg-danger-500/10 px-4 py-3 text-sm font-medium text-danger-600 dark:text-danger-400"
            >
              Tautan verifikasi tidak valid atau sudah kedaluwarsa. Silakan masuk kembali.
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <Input
              label="Email"
              type="email"
              required
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (error) setError(null);
              }}
              autoComplete="email"
              placeholder="nama@email.com"
            />

            <div>
              <div className="mb-2 flex items-center justify-between gap-2">
                <label htmlFor="login-password" className="text-sm font-bold text-app-text">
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
                  id="login-password"
                  type={showPassword ? "text" : "password"}
                  required
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (error) setError(null);
                  }}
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
                  <svg
                    viewBox="0 0 24 24"
                    className="h-5 w-5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    aria-hidden
                  >
                    {showPassword ? (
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
                </button>
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-xl border border-danger-500/30 bg-danger-500/10 px-4 py-3 text-sm font-medium text-danger-600 dark:text-danger-400"
              >
                {error}
              </div>
            )}

            <Button type="submit" loading={loading} className="min-h-[44px] w-full">
              Masuk
            </Button>
          </form>

          <div className="mt-6 border-t border-app-border pt-5 text-center">
            <p className="text-sm text-app-muted">
              Belum punya akun?{" "}
              <Link href="/register" className="font-bold text-app-kicker hover:underline">
                Buat akun baru
              </Link>
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto w-full max-w-4xl">
          <LoadingSkeleton rows={5} />
        </div>
      }
    >
      <LoginForm />
    </Suspense>
  );
}