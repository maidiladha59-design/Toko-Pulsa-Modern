"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { useToast } from "@/components/ToastProvider";
import Button from "@/components/ui/Button";
import Icon from "@/components/icons/Icon";
import Input from "@/components/ui/Input";
import {
  RESET_CODE_COOLDOWN_SECONDS,
  friendlyPasswordResetError,
  isEmailEnumerationError,
  readResetCooldown,
  startResetCooldown,
} from "@/lib/password-reset";

const CODE_LENGTH = 6;

export default function VerifikasiKodeResetForm() {
  const supabase = createClient();
  const router = useRouter();
  const toast = useToast();
  const searchParams = useSearchParams();
  const email = useMemo(
    () => (searchParams.get("email") || "").trim(),
    [searchParams]
  );
  const hasEmail = email.includes("@");

  const [code, setCode] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(() =>
    hasEmail ? readResetCooldown(email) : 0
  );

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setInterval(() => {
      setCooldown((seconds) => (seconds <= 1 ? 0 : seconds - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldown]);

  async function handleVerify(e: React.FormEvent) {
    e.preventDefault();
    if (verifying || !hasEmail) return;

    if (code.length !== CODE_LENGTH) {
      setError(`Masukkan kode verifikasi ${CODE_LENGTH} digit.`);
      return;
    }

    setVerifying(true);
    setError(null);
    setInfo(null);

    try {
      const { error: verifyError } = await supabase.auth.verifyOtp({
        email,
        token: code,
        type: "recovery",
      });

      if (verifyError) {
        const message = friendlyPasswordResetError(verifyError.message);
        setError(message);
        toast.show(message, "error");
        return;
      }

      setInfo("Kode benar. Mengarahkan ke form password baru...");
      router.replace("/reset-password");
    } catch {
      const message = friendlyPasswordResetError("network");
      setError(message);
      toast.show(message, "error");
    } finally {
      setVerifying(false);
    }
  }

  async function handleResend() {
    if (resending || cooldown > 0 || !hasEmail) return;

    setResending(true);
    setError(null);
    setInfo(null);

    try {
      // Sama seperti permintaan awal: tanpa redirectTo agar Supabase
      // mengirim kode OTP, bukan link halaman reset.
      const { error: resendError } =
        await supabase.auth.resetPasswordForEmail(email);

      if (resendError && !isEmailEnumerationError(resendError.message)) {
        const message = friendlyPasswordResetError(resendError.message);
        setError(message);
        toast.show(message, "error");
        return;
      }

      startResetCooldown(email);
      setCooldown(RESET_CODE_COOLDOWN_SECONDS);
      setInfo("Kode verifikasi baru sudah dikirim ke email Anda.");
    } catch {
      const message = friendlyPasswordResetError("network");
      setError(message);
      toast.show(message, "error");
    } finally {
      setResending(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-md animate-page-in pb-6">
      <div className="overflow-hidden rounded-3xl border border-app-border bg-app-surface shadow-sm">
        <div className="app-hero p-6 sm:p-8">
          <Image
            src="/aidil-logo.png"
            alt="AIDIL STORE"
            width={48}
            height={48}
            priority
            className="h-12 w-12 rounded-xl object-cover shadow-sm"
          />
          <p className="mt-5 text-xs font-bold uppercase tracking-widest text-[color:var(--hero-accent)]">
            AIDIL STORE
          </p>
          <h1 className="mt-1.5 text-2xl font-black tracking-tight text-[color:var(--hero-text)]">
            Verifikasi kode reset
          </h1>
          <p className="mt-2 text-sm leading-6 text-[color:var(--hero-text-muted)]">
            Masukkan kode verifikasi 6 digit yang telah dikirim ke email Anda.
          </p>
        </div>

        <div className="p-6 sm:p-8">
          {!hasEmail ? (
            <div className="text-center" role="alert">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-app-inset text-app-kicker">
                <Icon name="warning" size={24} />
              </div>
              <h2 className="mt-4 text-lg font-black text-app-text">
                Email verifikasi tidak ditemukan
              </h2>
              <p className="mt-2 text-sm leading-6 text-app-muted">
                Mulai lagi dari halaman Lupa Password agar kode dikirim ke
                email yang benar.
              </p>
              <Link
                href="/lupa-password"
                className="btn-gold mt-5 inline-flex min-h-[44px] w-full items-center justify-center rounded-xl px-5 py-2.5 text-sm font-bold transition"
              >
                Minta Kode Verifikasi
              </Link>
            </div>
          ) : (
            <>
              <form onSubmit={handleVerify} className="space-y-4">
                <div className="rounded-2xl border border-app-border bg-app-inset px-4 py-3 text-sm text-app-muted">
                  Kode dikirim ke{" "}
                  <span className="font-bold text-app-text break-all">{email}</span>.{" "}
                  <Link
                    href="/lupa-password"
                    className="font-bold text-app-kicker hover:underline"
                  >
                    Ubah email
                  </Link>
                </div>

                <Input
                  label="Kode verifikasi"
                  type="text"
                  required
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={CODE_LENGTH}
                  pattern="[0-9]*"
                  autoFocus
                  value={code}
                  onChange={(e) => {
                    setCode(
                      e.target.value
                        .replace(/\D/g, "")
                        .slice(0, CODE_LENGTH)
                    );
                    if (error) setError(null);
                  }}
                  placeholder="000000"
                  className="text-center text-2xl font-black tracking-[0.4em] tabular-nums"
                  hint={`Masukkan ${CODE_LENGTH} digit angka dari email.`}
                />

                {error && (
                  <div
                    role="alert"
                    className="rounded-xl border border-danger-500/30 bg-danger-500/10 px-4 py-3 text-sm font-medium text-danger-600 dark:text-danger-400"
                  >
                    {error}
                  </div>
                )}

                {info && (
                  <div
                    role="status"
                    className="rounded-xl border border-success-500/30 bg-success-500/10 px-4 py-3 text-sm font-medium text-success-700 dark:text-success-300"
                  >
                    {info}
                  </div>
                )}

                <Button
                  type="submit"
                  loading={verifying}
                  disabled={verifying || code.length !== CODE_LENGTH}
                  className="min-h-[44px] w-full"
                >
                  Verifikasi
                </Button>
              </form>

              <div className="mt-4 border-t border-app-border pt-4">
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-[44px] w-full"
                  loading={resending}
                  disabled={cooldown > 0 || resending}
                  onClick={() => void handleResend()}
                >
                  {cooldown > 0
                    ? `Kirim Ulang Kode (${cooldown} dtk)`
                    : "Kirim Ulang Kode"}
                </Button>
                <p className="mt-2 text-center text-xs leading-5 text-app-subtle">
                  Belum menerima kode? Cek folder spam atau kirim ulang setelah
                  jeda waktu selesai.
                </p>
              </div>

              <div className="mt-4 border-t border-app-border pt-4 text-center">
                <Link
                  href="/login"
                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 text-sm font-bold text-app-kicker hover:underline"
                >
                  <Icon name="arrow_left" size={16} /> Kembali ke Masuk
                </Link>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}