"use client";

import Link from "next/link";
import Image from "next/image";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import Button from "@/components/ui/Button";
import Input from "@/components/ui/Input";
import LoadingSkeleton from "@/components/ui/LoadingSkeleton";
import { useToast } from "@/components/ToastProvider";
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

function VerifyForm() {
  const supabase = createClient();
  const router = useRouter();
  const params = useSearchParams();
  const toast = useToast();
  const email = (params.get("email") || "").trim().toLowerCase();

  const [token, setToken] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    if (loading) return;
    setError(null);

    if (!email) {
      setError("Email verifikasi tidak ditemukan. Silakan daftar kembali.");
      return;
    }
    if (!/^\d{6}$/.test(token)) {
      setError("Masukkan kode OTP 6 digit.");
      return;
    }
    if (password.length < 6) {
      setError("Password minimal 6 karakter.");
      return;
    }

    setLoading(true);
    const { error: otpError } = await supabase.auth.verifyOtp({
      email,
      token,
      type: "email",
    });
    if (otpError) {
      setLoading(false);
      setError("Kode OTP salah atau sudah kedaluwarsa.");
      return;
    }

    const { error: passError } = await supabase.auth.updateUser({ password });
    setLoading(false);
    if (passError) {
      setError(passError.message);
      return;
    }

    setDone(true);
    toast.show("Email berhasil diverifikasi.", "success");
    setTimeout(() => router.replace("/dashboard"), 900);
  }

  async function resend() {
    if (!email || resending) return;
    setResending(true);
    setError(null);
    const { error: resendError } = await supabase.auth.signInWithOtp({
      email,
      options: { shouldCreateUser: false },
    });
    setResending(false);
    if (resendError) setError(resendError.message);
    else toast.show("Kode OTP baru sudah dikirim ke email.", "success");
  }

  if (done) {
    return (
      <div className="mx-auto w-full max-w-md animate-page-in pb-6">
        <div className="rounded-3xl border border-app-border bg-app-surface p-6 text-center shadow-sm sm:p-8">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-success-500/10 text-success-600 dark:text-success-400">
            <Icon name="check_circle" size={28} />
          </div>
          <h1 className="mt-5 text-2xl font-black tracking-tight text-app-text">
            Email terverifikasi
          </h1>
          <p className="mt-2 text-sm leading-6 text-app-muted">
            Akun Anda sudah aktif. Mengarahkan ke dashboard...
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-md animate-page-in pb-6">
      <div className="overflow-hidden rounded-3xl border border-app-border bg-app-surface shadow-sm">
        <div className="app-hero p-6 sm:p-8">
          <Image
            src="/aidil-logo.png"
            width={48}
            height={48}
            priority
            className="h-12 w-12 rounded-xl object-cover shadow-sm"
            alt="AIDIL STORE"
          />
          <p className="mt-5 text-xs font-bold uppercase tracking-widest text-[color:var(--hero-accent)]">
            Verifikasi Email
          </p>
          <h1 className="mt-1.5 text-2xl font-black tracking-tight text-[color:var(--hero-text)]">
            Aktifkan akun Anda
          </h1>
          <p className="mt-2 text-sm leading-6 text-[color:var(--hero-text-muted)]">
            Masukkan kode OTP 6 digit yang dikirim ke email{" "}
            <span className="font-bold text-[color:var(--hero-text)] break-all">
              {email || "Anda"}
            </span>
            .
          </p>
        </div>

        <div className="p-6 sm:p-8">
          <form onSubmit={verify} className="space-y-4">
            <Input
              label="Kode OTP"
              required
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={token}
              onChange={(e) => {
                setToken(e.target.value.replace(/\D/g, "").slice(0, 6));
                if (error) setError(null);
              }}
              placeholder="000000"
              className="text-center text-2xl font-black tracking-[0.4em] tabular-nums"
              hint="Verifikasi menggunakan kode 6 digit, bukan tautan."
            />

            <div>
              <label htmlFor="verify-email-password" className="mb-2 block text-sm font-bold text-app-text">
                Buat Password
              </label>
              <div className="relative">
                <input
                  id="verify-email-password"
                  required
                  minLength={6}
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (error) setError(null);
                  }}
                  placeholder="Minimal 6 karakter"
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

            {error && (
              <div
                role="alert"
                className="rounded-xl border border-danger-500/30 bg-danger-500/10 px-4 py-3 text-sm font-medium text-danger-600 dark:text-danger-400"
              >
                {error}
              </div>
            )}

            <Button type="submit" loading={loading} className="min-h-[44px] w-full">
              Verifikasi &amp; Aktifkan Akun
            </Button>
          </form>

          <div className="mt-4 border-t border-app-border pt-4">
            <Button
              type="button"
              variant="outline"
              loading={resending}
              disabled={resending || !email}
              onClick={resend}
              className="min-h-[44px] w-full"
            >
              {resending ? "Mengirim OTP..." : "Kirim ulang OTP"}
            </Button>
          </div>

          <div className="mt-4 border-t border-app-border pt-4 text-center">
            <Link
              href="/login"
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 text-sm font-bold text-app-kicker hover:underline"
            >
              <Icon name="arrow_left" size={16} /> Kembali ke Masuk
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function VerifyEmailPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto w-full max-w-md">
          <LoadingSkeleton rows={4} />
        </div>
      }
    >
      <VerifyForm />
    </Suspense>
  );
}