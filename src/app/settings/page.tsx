"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import PushNotificationRegistrar from "@/components/PushNotificationRegistrar";
import ThemeToggle from "@/components/ThemeToggle";
import { useToast } from "@/components/ToastProvider";
import { Card } from "@/components/ui/Card";
import Button from "@/components/ui/Button";
import Input from "@/components/ui/Input";
import Select from "@/components/ui/Select";
import LoadingSkeleton from "@/components/ui/LoadingSkeleton";

const NOTIF_CATEGORIES: {
  key: "transactions" | "topup" | "kyc" | "security" | "promotions" | "announcements";
  label: string;
  desc: string;
}[] = [
  { key: "transactions", label: "Transaksi", desc: "Hasil pembelian/transaksi PPOB (berhasil, gagal, dsb)." },
  { key: "topup", label: "Top Up Saldo", desc: "Status top up saldo (berhasil, akan kedaluwarsa, dsb)." },
  { key: "kyc", label: "KYC", desc: "Status pengajuan verifikasi KYC." },
  { key: "security", label: "Keamanan", desc: "Login baru dan aktivitas keamanan akun." },
  { key: "promotions", label: "Promosi", desc: "Info promo dan diskon." },
  { key: "announcements", label: "Pengumuman", desc: "Pengumuman umum dari AIDIL STORE." },
];

export default function Settings() {
  const s = createClient();
  const toast = useToast();
  const [d, setD] = useState<any>({
    receipt_paper: "58mm",
    show_receipt_settings: true,
    login_otp_email: false,
    email_notifications: true,
  });
  const [pinSet, setPinSet] = useState(false);
  const [pin, setPin] = useState("");
  const [currentPin, setCurrentPin] = useState("");
  const [pinBusy, setPinBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [notifPrefs, setNotifPrefs] = useState<any>({
    transactions: true,
    topup: true,
    kyc: true,
    security: true,
    promotions: true,
    announcements: true,
  });

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const { data: { user } } = await s.auth.getUser();
        if (!user || !active) return;
        const [{ data: settings }, sec, { data: prefs }] = await Promise.all([
          s.from("user_app_settings").select("*").eq("user_id", user.id).maybeSingle(),
          fetch("/api/security/transaction-pin").then((r) => r.json()).catch(() => null),
          s.from("notification_preferences").select("*").eq("user_id", user.id).maybeSingle(),
        ]);
        if (!active) return;
        if (settings) setD(settings);
        if (sec) setPinSet(Boolean(sec.pin_set));
        if (prefs) setNotifPrefs(prefs);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [s]);

  async function save() {
    setSaving(true);
    try {
      const { data: { user } } = await s.auth.getUser();
      if (!user) {
        toast.show("Sesi login tidak ditemukan. Silakan login ulang.", "error");
        return;
      }
      const { theme_preference, ...settingsRow } = d;
      void theme_preference;
      const [{ error }, { error: notifError }] = await Promise.all([
        s.from("user_app_settings").upsert({
          ...settingsRow,
          user_id: user.id,
          updated_at: new Date().toISOString(),
        }),
        s.from("notification_preferences").upsert({
          ...notifPrefs,
          user_id: user.id,
          updated_at: new Date().toISOString(),
        }),
      ]);
      if (error || notifError) {
        toast.show(error?.message || notifError?.message || "Gagal menyimpan pengaturan.", "error");
        return;
      }
      toast.show("Pengaturan berhasil disimpan.", "success");
    } finally {
      setSaving(false);
    }
  }

  async function savePin(e: React.FormEvent) {
    e.preventDefault();
    if (!/^\d{6}$/.test(pin)) {
      toast.show("PIN transaksi harus 6 digit angka.", "error");
      return;
    }
    setPinBusy(true);
    try {
      const r = await fetch("/api/security/transaction-pin", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: pinSet ? "change" : "set",
          pin,
          current_pin: pinSet ? currentPin : undefined,
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        toast.show(j.message || "Gagal menyimpan PIN transaksi.", "error");
        return;
      }
      toast.show(j.message || "PIN transaksi tersimpan.", "success");
      setPinSet(true);
      setPin("");
      setCurrentPin("");
    } catch {
      toast.show("Koneksi bermasalah. Silakan coba lagi.", "error");
    } finally {
      setPinBusy(false);
    }
  }

  if (loading) {
    return (
      <div className="customer-shell">
        <div className="mx-auto w-full max-w-[480px] space-y-4 lg:max-w-2xl">
          <LoadingSkeleton rows={5} />
        </div>
      </div>
    );
  }

  return (
    <div className="customer-shell">
      <div className="mx-auto w-full max-w-[480px] space-y-5 animate-page-in lg:max-w-2xl">
        <div>
          <p className="text-xs font-black uppercase tracking-widest text-app-kicker">Pengaturan</p>
          <h1 className="mt-1 text-2xl font-black text-app-text sm:text-3xl">Pengaturan Akun</h1>
        </div>

        <Card>
          <h2 className="text-base font-black text-app-text">Tampilan</h2>
          <p className="mt-1 text-xs leading-5 text-app-subtle">
            Pilih tema aplikasi. Saat Anda masuk, pilihan ini tersimpan di akun dan terbawa ke perangkat lain.
          </p>
          <div className="mt-3">
            <ThemeToggle variant="block" />
          </div>
        </Card>

        <Card>
          <h2 className="text-base font-black text-app-text">PIN Transaksi</h2>
          <p className="mt-1 text-xs leading-5 text-app-subtle">
            PIN 6 digit digunakan saat pembayaran menggunakan saldo. PIN tidak disimpan sebagai teks biasa.
          </p>
          <form onSubmit={savePin} className="mt-4 space-y-3">
            {pinSet && (
              <Input
                type="password"
                inputMode="numeric"
                maxLength={6}
                value={currentPin}
                onChange={(e) => setCurrentPin(e.target.value.replace(/\D/g, ""))}
                placeholder="Masukkan PIN lama"
                label="PIN Lama"
                className="bg-app-inset"
              />
            )}
            <Input
              type="password"
              inputMode="numeric"
              maxLength={6}
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
              placeholder={pinSet ? "Masukkan PIN baru (6 digit)" : "Buat PIN baru (6 digit)"}
              label={pinSet ? "PIN Baru" : "PIN Transaksi"}
              className="bg-app-inset"
            />
            <Button type="submit" loading={pinBusy} className="min-h-[44px] w-full sm:w-auto">
              {pinBusy ? "Menyimpan..." : pinSet ? "Ubah PIN" : "Buat PIN"}
            </Button>
          </form>
        </Card>

        <Card className="space-y-3">
          <h2 className="text-base font-black text-app-text">Cetak Struk</h2>
          <Select
            label="Ukuran kertas"
            value={d.receipt_paper}
            onChange={(e) => setD({ ...d, receipt_paper: e.target.value })}
            className="bg-app-inset"
          >
            <option value="58mm">58mm</option>
            <option value="80mm">80mm</option>
          </Select>
          <Input
            label="Header struk"
            value={d.receipt_header || ""}
            onChange={(e) => setD({ ...d, receipt_header: e.target.value })}
            placeholder="Header (opsional)"
            className="bg-app-inset"
          />
          <Input
            label="Footer struk"
            value={d.receipt_footer || ""}
            onChange={(e) => setD({ ...d, receipt_footer: e.target.value })}
            placeholder="Footer (opsional)"
            className="bg-app-inset"
          />
          <label className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-xl border border-app-border bg-app-inset px-3.5 py-2.5 text-sm font-medium text-app-text">
            <input
              type="checkbox"
              className="h-4 w-4 shrink-0 accent-gold-400"
              checked={d.show_receipt_settings}
              onChange={(e) => setD({ ...d, show_receipt_settings: e.target.checked })}
            />
            Tampilkan pengaturan saat mencetak
          </label>
        </Card>

        <Card className="space-y-3">
          <h2 className="text-base font-black text-app-text">Keamanan &amp; Pemberitahuan</h2>
          <label className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-xl border border-app-border bg-app-inset px-3.5 py-2.5 text-sm font-medium text-app-text">
            <input
              type="checkbox"
              className="h-4 w-4 shrink-0 accent-gold-400"
              checked={d.login_otp_email}
              onChange={(e) => setD({ ...d, login_otp_email: e.target.checked })}
            />
            Kirim OTP login melalui Email
          </label>
          <label className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-xl border border-app-border bg-app-inset px-3.5 py-2.5 text-sm font-medium text-app-text">
            <input
              type="checkbox"
              className="h-4 w-4 shrink-0 accent-gold-400"
              checked={d.email_notifications}
              onChange={(e) => setD({ ...d, email_notifications: e.target.checked })}
            />
            Pemberitahuan masuk melalui Email
          </label>
        </Card>

        <Card className="space-y-4">
          <div>
            <h2 className="text-base font-black text-app-text">Notifikasi</h2>
            <p className="mt-1 text-xs leading-5 text-app-subtle">
              Atur notifikasi push di perangkat ini dan pilih jenis notifikasi yang ingin Anda terima.
            </p>
          </div>
          <PushNotificationRegistrar />
          <div className="space-y-2">
            {NOTIF_CATEGORIES.map((c) => (
              <label
                key={c.key}
                className="flex min-h-[48px] cursor-pointer items-start gap-3 rounded-xl border border-app-border bg-app-inset px-3.5 py-3 text-sm"
              >
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 shrink-0 accent-gold-400"
                  checked={notifPrefs[c.key] !== false}
                  onChange={(e) => setNotifPrefs({ ...notifPrefs, [c.key]: e.target.checked })}
                />
                <span className="min-w-0">
                  <span className="block font-bold text-app-text">{c.label}</span>
                  <span className="mt-0.5 block text-xs leading-4 text-app-subtle">{c.desc}</span>
                </span>
              </label>
            ))}
          </div>
        </Card>

        <Button onClick={save} loading={saving} className="min-h-[48px] w-full">
          {saving ? "Menyimpan..." : "Simpan Pengaturan"}
        </Button>
      </div>
    </div>
  );
}