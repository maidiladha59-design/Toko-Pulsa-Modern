"use client";

import { useState } from "react";
import { useToast } from "@/components/ToastProvider";
import Button from "@/components/ui/Button";
import Input from "@/components/ui/Input";
import { Card, CardTitle, CardDescription } from "@/components/ui/Card";
import { formatRupiah } from "@/lib/utils";
import Icon from "@/components/icons/Icon";

type BrandComparison = {
  brand: string;
  digiflazz_raw: number;
  digiflazz_active: number;
  digiflazz_inactive: number;
  skipped: number;
  db_total: number;
  db_active: number;
  db_inactive: number;
};

type SyncResult = {
  fetched: number;
  processed: number;
  created: number;
  updated: number;
  saved: number;
  skipped: number;
  skippedReasons: Record<string, number>;
  skippedSamples: Record<string, string[]>;
  fallbackCategory: { count: number; categories: string[] };
  marginPercent: number;
  activate: boolean;
  partial?: boolean;
  warnings?: string[];
  diagnostics?: Record<string, {
    cmd: string;
    source: string;
    fetched_at: string | null;
    raw_count: number;
    after_valid_count: number;
    after_duplicate_count: number;
    saved_count: number;
    buyer_inactive_count: number;
    seller_inactive_count: number;
    skipped_products?: Array<{
      sku: string;
      reason: string;
      brand: string | null;
      category: string | null;
      buyer_product_status: boolean | null;
      seller_product_status: boolean | null;
      detail?: string;
    }>;
  }>;
  database?: { total: number; active: number; inactive: number };
  brandComparison?: BrandComparison[];
};

const SKIP_LABELS: Record<string, string> = {
  invalid_data: "Data produk tidak lengkap (SKU / nama kosong)",
  duplicate_sku: "SKU sama muncul lebih dari sekali di respons provider",
  product_upsert_error: "Gagal menyimpan produk ke database",
  service_upsert_error: "Gagal menyimpan layanan PPOB ke database",
};

export default function AdminPPOBPage() {
  const toast = useToast();
  const [margin, setMargin] = useState("10");
  const [activate, setActivate] = useState(true);
  const [bypassCache, setBypassCache] = useState(true);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<SyncResult | null>(null);

  async function sync() {
    const value = Number(margin);
    if (!Number.isFinite(value) || value < 0 || value > 100) {
      toast.show("Margin harus 0–100%.", "error");
      return;
    }
    setLoading(true);
    setResult(null);
    try {
      const response = await fetch("/api/admin/ppob/pricelist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ marginPercent: value, activate, bypassCache }),
      });
      const data = await response.json();
      if (!response.ok) {
        const partial = data?.fetched != null ? ` (${data.processed ?? 0}/${data.fetched} SKU diproses sebelum gagal)` : "";
        throw new Error((data.message || "Sinkronisasi gagal.") + partial);
      }
      setResult(data);
      toast.show(`Sinkronisasi selesai: ${data.saved} SKU tersimpan (${data.created} baru, ${data.updated} diperbarui), ${data.skipped} dilewati.`, data.skipped > 0 || data.partial ? "error" : "success");
    } catch (error: any) {
      toast.show(error?.message || "Sinkronisasi gagal.", "error");
    } finally {
      setLoading(false);
    }
  }

  const skippedList = result ? Object.entries(result.skippedReasons || {}).filter(([, count]) => count > 0) : [];
  const skippedProducts = result
    ? Object.values(result.diagnostics || {}).flatMap((d) => d.skipped_products || [])
    : [];

  return (
    <div className="animate-page-in space-y-5">
      <div>
        <p className="text-xs font-black uppercase tracking-widest text-app-kicker">PPOB ENGINE</p>
        <h1 className="mt-2 text-2xl font-black text-app-text sm:text-3xl">Sinkronisasi PPOB</h1>
        <p className="mt-1 text-sm text-app-muted">Ambil pricelist provider, buat produk PPOB, simpan SKU provider, hitung harga jual berdasarkan margin, dan aktifkan layanan yang tersedia.</p>
      </div>

      <Card>
        <div className="grid gap-4 md:grid-cols-[1fr_1fr_auto] md:items-end">
          <Input label="Margin jual (%)" type="number" min="0" max="100" step="0.5" value={margin} onChange={(e) => setMargin(e.target.value)} className="bg-app-inset" />
          <div className="space-y-2">
            <label className="flex items-center gap-3 rounded-xl border border-app-border bg-app-inset p-3 text-sm font-bold text-app-text">
              <input type="checkbox" checked={activate} onChange={(e) => setActivate(e.target.checked)} className="h-4 w-4 accent-gold-400" />
              Aktifkan SKU yang aktif di provider
            </label>
            <label className="flex items-center gap-3 rounded-xl border border-app-border bg-app-inset p-3 text-xs font-bold text-app-text">
              <input type="checkbox" checked={bypassCache} onChange={(e) => setBypassCache(e.target.checked)} className="h-4 w-4 accent-gold-400" />
              Paksa ambil terbaru dari Digiflazz (abaikan cache 5 menit)
            </label>
          </div>
          <Button onClick={sync} loading={loading}>{loading ? "Sinkronisasi..." : <><Icon name="refresh" size={16} />Sync PPOB</>}</Button>
        </div>
        <div className="mt-5 grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl bg-app-accent-soft p-4">
            <p className="text-xs font-bold text-app-kicker">Contoh modal</p>
            <p className="mt-1 text-lg font-black text-app-text">{formatRupiah(10000)}</p>
          </div>
          <div className="rounded-xl bg-warning-500/10 p-4">
            <p className="text-xs font-bold text-warning-700 dark:text-warning-400">Margin {margin || 0}%</p>
            <p className="mt-1 text-lg font-black text-app-text">+{formatRupiah(Math.round(10000 * (Number(margin) || 0) / 100))}</p>
          </div>
          <div className="rounded-xl bg-success-500/10 p-4">
            <p className="text-xs font-bold text-success-700 dark:text-success-400">Harga jual contoh</p>
            <p className="mt-1 text-lg font-black text-app-text">{formatRupiah(10000 + Math.round(10000 * (Number(margin) || 0) / 100))}</p>
          </div>
        </div>
      </Card>

      {result && <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[['Digiflazz', result.fetched], ['Produk baru', result.created], ['Diperbarui', result.updated], ['Dilewati', result.skipped]].map(([label, value]) => (
          <Card key={String(label)}>
            <p className="text-xs font-bold text-app-subtle">{label}</p>
            <p className="mt-1 text-2xl font-black tabular-nums text-app-text">{value}</p>
          </Card>
        ))}
      </div>}

      {result?.warnings && result.warnings.length > 0 && (
        <div className="rounded-2xl border border-warning-500/40 bg-warning-500/10 p-4 text-sm text-warning-800 dark:text-warning-300">
          <p className="font-black">Peringatan Sinkronisasi</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {result.warnings.map((w, idx) => <li key={idx}>{w}</li>)}
          </ul>
        </div>
      )}

      {result && <Card>
        <CardTitle>Ringkasan &amp; Log Diagnostik</CardTitle>
        <CardDescription>
          {result.saved} dari {result.fetched} SKU dari Digiflazz berhasil disimpan ({result.created} baru, {result.updated} diperbarui), {result.skipped} dilewati.
          {result.database ? ` Total di database saat ini: ${result.database.total} (${result.database.active} aktif, ${result.database.inactive} nonaktif/gangguan).` : ""}
        </CardDescription>

        {result.diagnostics && (
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {Object.values(result.diagnostics).map((d) => (
              <div key={d.cmd} className="rounded-xl border border-app-border bg-app-inset p-3 text-xs space-y-1">
                <p className="font-black uppercase text-app-text">{d.cmd} (sumber: {d.source})</p>
                <p>Mentah Digiflazz: <b>{d.raw_count}</b> → Valid: <b>{d.after_valid_count}</b> → Unik SKU: <b>{d.after_duplicate_count}</b> → Tersimpan: <b>{d.saved_count}</b></p>
                <p>Status nonaktif di Digiflazz: buyer={d.buyer_inactive_count}, seller={d.seller_inactive_count}</p>
              </div>
            ))}
          </div>
        )}

        {skippedList.length > 0 && (
          <div className="mt-4 space-y-3">
            <p className="text-sm font-black text-app-text">SKU yang dilewati beserta alasannya</p>
            {skippedList.map(([reason, count]) => (
              <div key={reason} className="rounded-xl bg-app-inset p-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                  <span className="text-app-text">{SKIP_LABELS[reason] || reason}</span>
                  <b className="tabular-nums text-app-kicker">{count} SKU</b>
                </div>
                {result.skippedSamples?.[reason]?.length ? (
                  <p className="mt-1 break-words text-xs leading-5 text-app-subtle">Contoh: {result.skippedSamples[reason].join(", ")}</p>
                ) : null}
              </div>
            ))}
          </div>
        )}

        {skippedProducts.length > 0 && (
          <div className="mt-4 overflow-x-auto rounded-xl border border-app-border">
            <table className="w-full text-left text-xs">
              <thead className="bg-app-inset text-app-subtle">
                <tr>
                  <th className="p-2">SKU</th>
                  <th className="p-2">Brand</th>
                  <th className="p-2">Kategori</th>
                  <th className="p-2">Alasan</th>
                  <th className="p-2">Detail</th>
                </tr>
              </thead>
              <tbody>
                {skippedProducts.slice(0, 50).map((sp, i) => (
                  <tr key={`${sp.sku}-${i}`} className="border-t border-app-border">
                    <td className="p-2 font-mono">{sp.sku}</td>
                    <td className="p-2">{sp.brand || "-"}</td>
                    <td className="p-2">{sp.category || "-"}</td>
                    <td className="p-2">{sp.reason}</td>
                    <td className="p-2">{sp.detail || "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {result.fallbackCategory?.count > 0 && (
          <div className="mt-3 rounded-xl border border-warning-500/30 bg-warning-500/10 p-3 text-sm leading-6 text-warning-800 dark:text-warning-300">
            <b>{result.fallbackCategory.count} SKU</b> masuk kategori fallback <b>Tagihan Lainnya</b> karena kategorinya belum dikenali pemetaan{result.fallbackCategory.categories?.length ? <>: {result.fallbackCategory.categories.join(", ")}</> : null}.
          </div>
        )}
      </Card>}

      {result?.brandComparison && result.brandComparison.length > 0 && (
        <Card>
          <CardTitle>Laporan Per Brand (Digiflazz vs Database)</CardTitle>
          <CardDescription>Perbandingan jumlah produk dari Digiflazz dan yang tersimpan di database.</CardDescription>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-xs">
              <thead>
                <tr className="border-b border-app-border text-app-subtle">
                  <th className="py-2 pr-3">Brand</th>
                  <th className="py-2 px-3">Digiflazz (Total)</th>
                  <th className="py-2 px-3">Digiflazz (Aktif)</th>
                  <th className="py-2 px-3">Digiflazz (Gangguan)</th>
                  <th className="py-2 px-3">Dilewati</th>
                  <th className="py-2 px-3">Database (Total)</th>
                  <th className="py-2 px-3">DB Aktif</th>
                  <th className="py-2 pl-3">DB Nonaktif</th>
                </tr>
              </thead>
              <tbody>
                {result.brandComparison.map((row) => (
                  <tr key={row.brand} className="border-b border-app-border last:border-0">
                    <td className="py-2 pr-3 font-black text-app-text">{row.brand}</td>
                    <td className="py-2 px-3 tabular-nums">{row.digiflazz_raw}</td>
                    <td className="py-2 px-3 tabular-nums text-success-700 dark:text-success-400">{row.digiflazz_active}</td>
                    <td className="py-2 px-3 tabular-nums text-warning-700 dark:text-warning-400">{row.digiflazz_inactive}</td>
                    <td className="py-2 px-3 tabular-nums text-danger-600 dark:text-danger-400">{row.skipped}</td>
                    <td className="py-2 px-3 tabular-nums font-bold">{row.db_total}</td>
                    <td className="py-2 px-3 tabular-nums">{row.db_active}</td>
                    <td className="py-2 pl-3 tabular-nums">{row.db_inactive}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}