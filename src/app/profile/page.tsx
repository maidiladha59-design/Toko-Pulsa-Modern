"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { useToast } from "@/components/ToastProvider";
import { Card } from "@/components/ui/Card";
import Button from "@/components/ui/Button";
import Input from "@/components/ui/Input";
import EmptyState from "@/components/ui/EmptyState";
import LoadingSkeleton from "@/components/ui/LoadingSkeleton";
import AvatarPicker from "@/components/AvatarPicker";
import { resolveAvatarUrl } from "@/lib/avatar";
import Icon from "@/components/icons/Icon";
import AvatarRing from "@/components/profile/AvatarRing";
import KycChip from "@/components/profile/KycChip";
import { kycUiStatus } from "@/lib/labels";
import ProductImage from "@/components/ProductImage";
import { formatRupiah } from "@/lib/utils";
import { normalizeBrandKey, normalizeCategoryKey, resolveProductImage } from "@/lib/product-image";

async function loadFavoriteImages(s: ReturnType<typeof createClient>, rows: any[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const ids = rows.map((r: any) => r.product_id).filter(Boolean);
  if (!ids.length) return out;

  const [{ data: own }, { data: brandRows }, { data: logos }, { data: categoryRows }] = await Promise.all([
    s.from("product_images").select("product_id,image_url").in("product_id", ids),
    s.from("ppob_services").select("product_id,brand").in("product_id", ids),
    s.from("brand_media").select("brand_key,logo_url"),
    s.from("category_media").select("category_key,icon_url"),
  ]);

  const ownMap = new Map<string, string>();
  (own || []).forEach((r: any) => { if (r.product_id && r.image_url) ownMap.set(r.product_id, r.image_url); });
  const brandMap = new Map<string, string>();
  (brandRows || []).forEach((r: any) => { if (r.product_id && r.brand) brandMap.set(r.product_id, r.brand); });
  const logoMap = new Map<string, string>();
  (logos || []).forEach((r: any) => { if (r.brand_key && r.logo_url) logoMap.set(normalizeBrandKey(r.brand_key), r.logo_url); });
  const categoryMap = new Map<string, string>();
  (categoryRows || []).forEach((r: any) => { if (r.category_key && r.icon_url) categoryMap.set(normalizeCategoryKey(r.category_key), r.icon_url); });

  rows.forEach((r: any) => {
    const product = r.products || {};
    const brand = brandMap.get(r.product_id);
    const categoryKey = product.categories?.slug;
    const resolved = resolveProductImage(
      ownMap.get(r.product_id) || null,
      product.thumbnail_url || null,
      brand ? logoMap.get(normalizeBrandKey(brand)) || null : null,
      categoryKey ? categoryMap.get(normalizeCategoryKey(categoryKey)) || null : null
    );
    if (resolved.src) out[r.product_id] = resolved.src;
  });

  return out;
}

const CUSTOMER_MENU: Array<{ label: string; href: string; icon: string }> = [
  { label: "Transaksi", href: "/transactions", icon: "doc" },
  { label: "Transfer Saldo", href: "/transfer-uang", icon: "money_send" },
  { label: "QR Pribadi", href: "/transfer-uang/qr", icon: "qris" },
  { label: "Pemberitahuan", href: "/notifications", icon: "bell" },
  { label: "Produk Favorit", href: "#favorit", icon: "heart" },
  { label: "Verifikasi KYC", href: "/kyc", icon: "id_card" },
  { label: "Pengaturan", href: "/settings", icon: "settings" },
  { label: "Undang Teman", href: "/referral", icon: "gift" },
];

export default function Profile() {
  const s = createClient();
  const toast = useToast();
  const [p, setP] = useState<any>({});
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [kycStatus, setKycStatus] = useState<string | null>(null);
  const [f, setF] = useState<any[]>([]);
  const [fi, setFi] = useState<Record<string, string>>({});
  const [edit, setEdit] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const { data: { user } } = await s.auth.getUser();
        if (!user || !active) return;
        const [{ data }, { data: fv }, { data: kyc }] = await Promise.all([
          s.from("profiles").select("*").eq("id", user.id).single(),
          s.from("product_favorites").select("product_id,products(id,name,slug,price,thumbnail_url,categories(slug))").eq("user_id", user.id),
          s.from("kyc_verifications").select("status").eq("user_id", user.id).maybeSingle(),
        ]);
        if (!active) return;
        setP({ ...data, email: user.email });
        setKycStatus(kyc?.status ?? "UNVERIFIED");
        setAvatarUrl(await resolveAvatarUrl(s, data?.avatar_id));
        setF(fv || []);
        setFi(await loadFavoriteImages(s, fv || []));
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [s]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const { data: { user } } = await s.auth.getUser();
      if (!user) {
        toast.show("Sesi Anda berakhir. Silakan login ulang.", "error");
        return;
      }
      const { error } = await s.from("profiles").update({
        full_name: String(p.full_name || "").trim(),
        phone: String(p.phone || "").trim(),
        address: String(p.address || "").trim(),
        updated_at: new Date().toISOString(),
      }).eq("id", user.id);
      if (error) {
        toast.show(error.message, "error");
        return;
      }
      toast.show("Profil diperbarui.", "success");
      setEdit(false);
    } finally {
      setSaving(false);
    }
  }

  const kycUi = kycUiStatus(kycStatus);
  const isAdmin = p?.role === "ADMIN" || p?.role === "SUPER_ADMIN";

  if (loading) {
    return (
      <div className="customer-shell">
        <div className="mx-auto w-full max-w-[480px] space-y-5 lg:max-w-4xl">
          <LoadingSkeleton rows={5} />
        </div>
      </div>
    );
  }

  return (
    <div className="customer-shell">
      <div className="mx-auto w-full max-w-[480px] space-y-5 animate-page-in lg:max-w-4xl">
        <Card className="p-5 sm:p-6">
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3.5">
              <AvatarRing size={64} src={avatarUrl} name={p.full_name || "Pengguna"} status={kycUi ?? "unverified"} />
              <div className="min-w-0">
                <p className="text-xs font-black uppercase tracking-widest text-app-kicker">Profil</p>
                <h1 className="mt-1 line-clamp-2 break-words text-xl font-black leading-tight text-app-text sm:text-2xl">
                  {p.full_name || p.email?.split("@")[0] || "Pengguna"}
                </h1>
                <p className="mt-0.5 truncate text-sm text-app-muted">{p.phone || p.email || "-"}</p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button
                variant="outline"
                onClick={() => setPicker(true)}
                aria-label="Ganti foto profil"
                title="Ganti foto profil"
                className="h-11 w-11 p-0"
              >
                <Icon name="image" size={18} />
              </Button>
              <Button
                variant={edit ? "secondary" : "outline"}
                onClick={() => setEdit(!edit)}
                aria-label={edit ? "Tutup edit profil" : "Ubah profil"}
                aria-expanded={edit}
                className="h-11 w-11 p-0"
              >
                <Icon name={edit ? "close" : "edit"} size={18} />
              </Button>
            </div>
          </div>
        </Card>

        <AvatarPicker
          open={picker}
          onClose={() => setPicker(false)}
          currentAvatarId={p.avatar_id || null}
          kycStatus={kycUi ?? "unverified"}
          onSaved={({ avatar_id, image_url }) => {
            setP((prev: any) => ({ ...prev, avatar_id }));
            setAvatarUrl(image_url);
            window.dispatchEvent(new CustomEvent("aidil:avatar-updated", { detail: { image_url } }));
          }}
        />

        {edit && (
          <Card>
            <h2 className="text-base font-black text-app-text">Ubah Data Profil</h2>
            <form onSubmit={save} className="mt-4 space-y-3">
              <Input
                label="Nama Lengkap"
                value={p.full_name || ""}
                onChange={(e) => setP({ ...p, full_name: e.target.value })}
                placeholder="Masukkan nama lengkap"
                className="bg-app-inset"
              />
              <Input
                label="Nomor WhatsApp"
                inputMode="tel"
                value={p.phone || ""}
                onChange={(e) => setP({ ...p, phone: e.target.value })}
                placeholder="08xxxxxxxxxx"
                className="bg-app-inset"
              />
              <div>
                <label htmlFor="profile-address" className="mb-2 block text-sm font-bold text-app-text">Alamat</label>
                <textarea
                  id="profile-address"
                  rows={3}
                  value={p.address || ""}
                  onChange={(e) => setP({ ...p, address: e.target.value })}
                  placeholder="Alamat lengkap"
                  className="w-full rounded-xl border border-app-border bg-app-inset px-4 py-3 text-sm text-app-text outline-none transition placeholder:text-app-subtle focus:border-gold-400 focus:ring-4 focus:ring-gold-400/20"
                />
              </div>
              <div className="flex gap-2 pt-1">
                <Button type="button" variant="outline" onClick={() => setEdit(false)} className="min-h-[44px] flex-1">
                  Batal
                </Button>
                <Button type="submit" loading={saving} className="min-h-[44px] flex-1">
                  Simpan
                </Button>
              </div>
            </form>
          </Card>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <Card>
            <h2 className="text-base font-black text-app-text">Informasi Akun</h2>
            <dl className="mt-4 space-y-3 text-sm">
              <div>
                <dt className="text-xs font-bold text-app-subtle">Nama Lengkap</dt>
                <dd className="mt-0.5 font-bold text-app-text">{p.full_name || "-"}</dd>
              </div>
              <div>
                <dt className="text-xs font-bold text-app-subtle">Nama Pengguna</dt>
                <dd className="mt-0.5 font-bold text-app-text">{(p.email || "").split("@")[0] || "-"}</dd>
              </div>
              <div>
                <dt className="text-xs font-bold text-app-subtle">Email</dt>
                <dd className="mt-0.5 break-all font-bold text-app-text">{p.email || "-"}</dd>
              </div>
              <div>
                <dt className="text-xs font-bold text-app-subtle">Nomor WhatsApp</dt>
                <dd className="mt-0.5 font-bold text-app-text">{p.phone || "-"}</dd>
              </div>
              <div>
                <dt className="text-xs font-bold text-app-subtle">Alamat</dt>
                <dd className="mt-0.5 whitespace-pre-line font-bold text-app-text">{p.address || "-"}</dd>
              </div>
              <div>
                <dt className="text-xs font-bold text-app-subtle">Status KYC</dt>
                <dd className="mt-1">
                  {kycUi ? <KycChip status={kycUi} /> : <span className="text-sm text-app-muted">Belum ada data verifikasi</span>}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-bold text-app-subtle">Jenis Akun</dt>
                <dd className="mt-0.5 font-bold text-app-text">{p.account_type === "RESELLER" ? "Reseller" : "Pelanggan"}</dd>
              </div>
            </dl>
          </Card>

          <Card>
            <h2 className="text-base font-black text-app-text">Menu Cepat</h2>
            <nav aria-label="Menu akun" className="mt-3 grid gap-2">
              {CUSTOMER_MENU.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className="flex min-h-[44px] items-center justify-between gap-3 rounded-xl border border-app-border bg-app-inset px-3.5 py-2.5 text-sm font-bold text-app-text transition hover:border-gold-400/60 hover:text-app-kicker"
                >
                  <span className="flex items-center gap-2.5">
                    <Icon name={item.icon} size={16} className="text-app-kicker" />
                    {item.label}
                  </span>
                  <Icon name="chevron_right" size={16} className="text-app-subtle" />
                </Link>
              ))}
              {isAdmin && (
                <Link
                  href="/admin"
                  className="flex min-h-[44px] items-center justify-between gap-3 rounded-xl border border-gold-400/40 bg-app-accent-soft px-3.5 py-2.5 text-sm font-black text-app-kicker transition hover:brightness-95"
                >
                  <span className="flex items-center gap-2.5">
                    <Icon name="lock" size={16} />
                    Panel Admin
                  </span>
                  <Icon name="chevron_right" size={16} />
                </Link>
              )}
            </nav>
          </Card>
        </div>

        <Card id="favorit">
          <h2 className="inline-flex items-center gap-2 text-base font-black text-app-text">
            <Icon name="heart" size={18} className="text-app-kicker" />
            Produk Favorit
          </h2>
          {f.length > 0 ? (
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              {f.map((x: any) =>
                x.products ? (
                  <Link
                    href={`/products/${x.products.slug}`}
                    key={x.product_id}
                    className="min-w-0 rounded-2xl border border-app-border bg-app-inset p-2.5 text-sm font-bold text-app-text transition hover:border-gold-400/60"
                  >
                    <div className="aspect-square w-full overflow-hidden rounded-xl">
                      <ProductImage
                        src={fi[x.product_id] || null}
                        alt={x.products.name}
                        fill
                        sizes="(min-width: 640px) 25vw, 50vw"
                        className="h-full w-full"
                        iconSize={32}
                      />
                    </div>
                    <span className="mt-2 line-clamp-2 break-words text-xs font-bold leading-snug">{x.products.name}</span>
                    <p className="mt-1 text-xs font-black tabular-nums text-app-kicker">{formatRupiah(x.products.price)}</p>
                  </Link>
                ) : null
              )}
            </div>
          ) : (
            <EmptyState
              icon="heart"
              title="Belum ada produk favorit"
              description="Tandai produk pilihan Anda agar mudah ditemukan kembali di sini."
              className="mt-4 py-8"
            />
          )}
        </Card>
      </div>
    </div>
  );
}