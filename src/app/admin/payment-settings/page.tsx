"use client";

import { createClient } from "@/lib/supabase/client";
import { useEffect, useState } from "react";
import Button from "@/components/ui/Button";
import { Card, CardTitle, CardDescription } from "@/components/ui/Card";
import Badge from "@/components/ui/Badge";
import Input from "@/components/ui/Input";
import Select from "@/components/ui/Select";
import LoadingSkeleton from "@/components/ui/LoadingSkeleton";
import { useToast } from "@/components/ToastProvider";
import { ACTIVE_PAYMENT_METHODS } from "@/lib/payment-methods";

type PaymentMethod = { id: string; method: string; account_number: string; account_name: string; instructions: string | null; is_active: boolean };
type TopupMethod = { provider_method: string; label: string; description: string | null; payment_type: "QRIS" | "VA" | "EWALLET"; is_active: boolean; sort_order: number };
type TopupFormState = { provider_method: string; label: string; description: string; payment_type: "QRIS" | "VA" | "EWALLET"; sort_order: number };

const DEFAULT_METHOD = ACTIVE_PAYMENT_METHODS.find((method) => method.code === "qris") || ACTIVE_PAYMENT_METHODS[0];
const initialTopForm: TopupFormState = {
  provider_method: DEFAULT_METHOD.code,
  label: DEFAULT_METHOD.label,
  description: DEFAULT_METHOD.description,
  payment_type: DEFAULT_METHOD.payment_type,
  sort_order: DEFAULT_METHOD.sort_order,
};

export default function AdminPaymentSettingsPage() {
  const supabase = createClient();
  const toast = useToast();
  const [methods, setMethods] = useState<PaymentMethod[]>([]);
  const [topups, setTopups] = useState<TopupMethod[]>([]);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState({ method: "", account_number: "", account_name: "", instructions: "" });
  const [edit, setEdit] = useState<string | null>(null);
  const [topForm, setTopForm] = useState<TopupFormState>(initialTopForm);

  async function load() {
    setLoading(true);
    const [{ data: manual }, { data: automatic }] = await Promise.all([
      supabase.from("payment_settings").select("*").order("updated_at", { ascending: false }),
      supabase.from("topup_payment_methods").select("*").in("provider_method", ACTIVE_PAYMENT_METHODS.map((method) => method.code)).order("sort_order"),
    ]);
    setMethods((manual || []) as PaymentMethod[]);
    setTopups((automatic || []) as TopupMethod[]);
    setLoading(false);
  }

  useEffect(() => { load(); }, []);

  async function saveManual(event: React.FormEvent) {
    event.preventDefault();
    const payload = { ...form, is_active: true, updated_at: new Date().toISOString() };
    const query = edit
      ? supabase.from("payment_settings").update(payload).eq("id", edit)
      : supabase.from("payment_settings").insert(payload);
    const { error } = await query;
    if (error) { toast.show(error.message, "error"); return; }
    toast.show(edit ? "Metode diperbarui." : "Metode ditambahkan.", "success");
    setEdit(null);
    setForm({ method: "", account_number: "", account_name: "", instructions: "" });
    load();
  }

  async function toggle(method: PaymentMethod) {
    const { error } = await supabase.from("payment_settings").update({ is_active: !method.is_active, updated_at: new Date().toISOString() }).eq("id", method.id);
    if (error) toast.show(error.message, "error");
    else load();
  }

  async function saveTopup() {
    const { error } = await supabase.from("topup_payment_methods").upsert({ ...topForm, is_active: true, updated_at: new Date().toISOString() }, { onConflict: "provider_method" });
    if (error) { toast.show(error.message, "error"); return; }
    toast.show("Metode Top Up disimpan.", "success");
    load();
  }

  async function toggleTopup(method: TopupMethod) {
    const { error } = await supabase.from("topup_payment_methods").update({ is_active: !method.is_active, updated_at: new Date().toISOString() }).eq("provider_method", method.provider_method);
    if (error) toast.show(error.message, "error");
    else load();
  }

  return (
    <div className="space-y-5">
      <div>
        <p className="text-xs font-black uppercase tracking-widest text-app-kicker">Pembayaran</p>
        <h1 className="mt-2 text-2xl font-black text-app-text sm:text-3xl">Metode Pembayaran</h1>
        <p className="mt-1 text-sm text-app-muted">Admin dapat menambah/edit metode manual dan mengatur metode gateway Top Up yang didukung.</p>
      </div>

      <Card>
        <CardTitle>Metode manual / informasi pembayaran</CardTitle>
        <CardDescription>Tampilkan nomor akun dan instruksi transfer di halaman pembayaran pelanggan.</CardDescription>
        <form onSubmit={saveManual} className="mt-4 grid gap-3 sm:grid-cols-2">
          <Input label="Nama metode" required placeholder="Transfer Bank Mandiri" value={form.method} onChange={(event) => setForm({ ...form, method: event.target.value })} className="bg-app-inset" />
          <Input label="Nomor akun" required placeholder="1234567890" value={form.account_number} onChange={(event) => setForm({ ...form, account_number: event.target.value })} className="bg-app-inset" />
          <Input label="Nama pemilik" required placeholder="PT AIDIL STORE" value={form.account_name} onChange={(event) => setForm({ ...form, account_name: event.target.value })} className="bg-app-inset" />
          <Input label="Instruksi" placeholder="Contoh: transfer sesuai nominal persis" value={form.instructions} onChange={(event) => setForm({ ...form, instructions: event.target.value })} className="bg-app-inset" />
          <div className="flex gap-2 sm:col-span-2">
            <Button type="submit">{edit ? "Simpan Perubahan" : "Tambah Metode"}</Button>
            {edit && <Button type="button" variant="outline" onClick={() => { setEdit(null); setForm({ method: "", account_number: "", account_name: "", instructions: "" }); }}>Batal</Button>}
          </div>
        </form>
        <div className="mt-4 space-y-3">
          {methods.map((method) => (
            <div key={method.id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-app-border bg-app-inset p-4">
              <div>
                <p className="font-black text-app-text">{method.method} — {method.account_number}</p>
                <p className="mt-0.5 text-xs text-app-muted">a.n {method.account_name}</p>
                <Badge tone={method.is_active ? "success" : "neutral"} className="mt-2">{method.is_active ? "Aktif" : "Nonaktif"}</Badge>
              </div>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" onClick={() => { setEdit(method.id); setForm({ method: method.method, account_number: method.account_number, account_name: method.account_name, instructions: method.instructions || "" }); }}>Edit</Button>
                <Button size="sm" variant={method.is_active ? "destructive" : "secondary"} onClick={() => toggle(method)}>{method.is_active ? "Nonaktifkan" : "Aktifkan"}</Button>
              </div>
            </div>
          ))}
        </div>
      </Card>

      <Card>
        <CardTitle>Metode Top Up otomatis (Midtrans)</CardTitle>
        <CardDescription>Hanya metode aktif di akun Midtrans yang dapat ditampilkan. Admin dapat mengubah label, deskripsi, urutan, dan status.</CardDescription>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <Select
            label="Kode provider"
            value={topForm.provider_method}
            onChange={(event) => {
              const selected = ACTIVE_PAYMENT_METHODS.find((method) => method.code === event.target.value) || DEFAULT_METHOD;
              setTopForm({ provider_method: selected.code, label: selected.label, description: selected.description, payment_type: selected.payment_type, sort_order: selected.sort_order });
            }}
            className="bg-app-inset"
          >
            {ACTIVE_PAYMENT_METHODS.map((method) => <option key={method.code} value={method.code}>{method.label}</option>)}
          </Select>
          <Input label="Label" value={topForm.label} onChange={(event) => setTopForm({ ...topForm, label: event.target.value })} className="bg-app-inset" />
          <Input label="Deskripsi" value={topForm.description} onChange={(event) => setTopForm({ ...topForm, description: event.target.value })} className="bg-app-inset" />
          <Input label="Urutan" type="number" value={topForm.sort_order} onChange={(event) => setTopForm({ ...topForm, sort_order: Number(event.target.value) })} className="bg-app-inset" />
          <div className="flex items-end sm:col-span-2"><Button onClick={saveTopup}>Tambah / Simpan Metode Top Up</Button></div>
        </div>
        <div className="mt-4 space-y-3">
          {loading ? <LoadingSkeleton rows={4} /> : topups.map((method) => (
            <div key={method.provider_method} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-app-border bg-app-inset p-4">
              <div>
                <p className="flex flex-wrap items-center gap-2 font-black text-app-text">{method.label}<Badge tone={method.payment_type === "QRIS" ? "gold" : "neutral"} className="px-2 py-0.5">{method.provider_method}</Badge></p>
                <p className="mt-0.5 text-xs text-app-muted">{method.description || "-"}</p>
                <Badge tone={method.is_active ? "success" : "neutral"} className="mt-2">{method.is_active ? "Aktif" : "Nonaktif"}</Badge>
              </div>
              <Button size="sm" variant={method.is_active ? "destructive" : "secondary"} onClick={() => toggleTopup(method)}>{method.is_active ? "Nonaktifkan" : "Aktifkan"}</Button>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
