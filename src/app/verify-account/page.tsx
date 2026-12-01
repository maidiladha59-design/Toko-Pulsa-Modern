"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import Button from "@/components/ui/Button";
import Input from "@/components/ui/Input";
import LoadingSkeleton from "@/components/ui/LoadingSkeleton";
import Icon from "@/components/icons/Icon";
import { useToast } from "@/components/ToastProvider";

export default function VerifyAccount() {
  const s = createClient();
  const router = useRouter();
  const toast = useToast();

  const [checking, setChecking] = useState(true);
  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      const {
        data: { user },
      } = await s.auth.getUser();
      if (!active) return;
      if (!user) {
        router.replace("/login");
        return;
      }
      setEmail(user.email || "");
      const { data: p } = await s
        .from("profiles")
        .select("phone,phone_verified_at")
        .eq("id", user.id)
        .single();
      if (!active) return;
      if (p?.phone) setPhone(p.phone);
      if (p?.phone_verified_at) {
        router.replace("/dashboard");
        return;
      }
      setChecking(false);
    })();
    return () => {
      active = false;
    };
  }, [router, s]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);

    const p = phone.trim().replace(/\s+/g, "");
    if (!/^\+?[1-9][0-9]{8,14}$/.test(p.replace(/^0/, "+62"))) {
      const msg = "Nomor WhatsApp/telepon tidak valid. Gunakan format 08... atau +62...";
      setError(msg);
      toast.show(msg, "error");
      return;
    }

    setBusy(true);
    try {
      const normalized = p.startsWith("0") ? `+62${p.slice(1)}` : p;
      const { error: updateError } = await s.auth.updateUser({ phone: normalized });
      if (updateError) throw updateError;
      setPhone(normalized);
      setSent(true);
      toast.show("Kode OTP dikirim.", "success");
    } catch (e: any) {
      console.error("[verify-account] gagal mengirim OTP", e);
      const msg = "Kode OTP gagal dikirim. Coba lagi beberapa saat.";
      setError(msg);
      toast.show(msg, "error");
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    if (otp.length < 6 || busy) return;
    setError(null);
    setBusy(true);
    try {
      const {
        data: { user },
        error: userError,
      } = await s.auth.getUser();
      if (userError || !user) throw userError || new Error("Sesi tidak ditemukan.");
      const { error: verifyError } = await s.auth.verifyOtp({
        phone,
        token: otp,
        type: "phone_change",
      });
      if (verifyError) throw verifyError;
      await s
        .from("profiles")
        .update({
          phone,
          phone_verified_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("id", user.id);
      toast.show("Email dan nomor telepon berhasil diverifikasi.", "success");
      router.replace("/dashboard");
      router.refresh();
    } catch (e: any) {
      const msg = e?.message || "Kode OTP tidak valid.";
      setError(msg);
      toast.show(msg, "error");
    } finally {
      setBusy(false);
    }
  }

  if (checking) {
    return (
      <div className="mx-auto w-full max-w-md pb-6">
        <LoadingSkeleton rows={4} />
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
            Verifikasi Akun
          </p>
          <h1 className="mt-1.5 text-2xl font-black tracking-tight text-[color:var(--hero-text)]">
            Verifikasi nomor telepon
          </h1>
          <p className="mt-2 text-sm leading-6 text-[color:var(--hero-text-muted)]">
            Lengkapi verifikasi nomor WhatsApp atau telepon dengan kode OTP untuk keamanan akun.
          </p>
        </div>

        <div className="space-y-4 p-6 sm:p-8">
          <div className="rounded-2xl border border-app-border bg-app-inset px-4 py-3 text-sm text-app-muted">
            Email akun:{" "}
            <span className="font-bold text-app-text break-all">{email || "-"}</span>
          </div>

          {!sent ? (
            <form onSubmit={send} className="space-y-4">
              <Input
                label="Nomor WhatsApp / Telepon"
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value);
                  if (error) setError(null);
                }}
                inputMode="tel"
                placeholder="08xxxxxxxxxx"
                hint="Gunakan format 08... atau +62..."
                required
              />

              {error && (
                <div
                  role="alert"
                  className="rounded-xl border border-danger-500/30 bg-danger-500/10 px-4 py-3 text-sm font-medium text-danger-600 dark:text-danger-400"
                >
                  {error}
                </div>
              )}

              <Button type="submit" loading={busy} className="min-h-[44px] w-full">
                Kirim OTP
              </Button>
            </form>
          ) : (
            <form onSubmit={verify} className="space-y-4">
              <Input
                label="Kode OTP"
                value={otp}
                onChange={(e) => {
                  setOtp(e.target.value.replace(/\D/g, "").slice(0, 8));
                  if (error) setError(null);
                }}
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="Masukkan kode"
                className="text-center text-2xl font-black tracking-[0.4em] tabular-nums"
                hint={`Kode OTP dikirim ke ${phone}.`}
                required
              />

              {error && (
                <div
                  role="alert"
                  className="rounded-xl border border-danger-500/30 bg-danger-500/10 px-4 py-3 text-sm font-medium text-danger-600 dark:text-danger-400"
                >
                  {error}
                </div>
              )}

              <Button
                type="submit"
                loading={busy}
                disabled={busy || otp.length < 6}
                className="min-h-[44px] w-full"
              >
                Verifikasi Nomor
              </Button>

              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setSent(false);
                  setOtp("");
                  setError(null);
                }}
                className="min-h-[44px] w-full"
              >
                Ganti nomor / kirim ulang
              </Button>
            </form>
          )}

          <div className="border-t border-app-border pt-4 text-center">
            <Link
              href="/dashboard"
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 text-sm font-bold text-app-kicker hover:underline"
            >
              <Icon name="arrow_left" size={16} /> Kembali ke Dashboard
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}