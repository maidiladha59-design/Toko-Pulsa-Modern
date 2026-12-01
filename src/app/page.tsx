import Link from "next/link";
import Image from "next/image";
import { Fragment, type ReactNode } from "react";
import { isFeatureEnabled } from "@/lib/features";
import { createClient } from "@/lib/supabase/server";
import { formatRupiah } from "@/lib/utils";
import HomeBannerCarousel from "@/components/HomeBannerCarousel";
import FavoriteButton from "@/components/FavoriteButton";
import RankingHomeCard from "@/components/RankingHomeCard";
import BusinessIdentityCard from "@/components/BusinessIdentityCard";
import RatingPrompt from "@/components/RatingPrompt";
import RatingBadge from "@/components/RatingBadge";
import { Card } from "@/components/ui/Card";
import EmptyState from "@/components/ui/EmptyState";
import HomeServiceMenu from "@/components/HomeServiceMenu";
import HeroUser from "@/components/HeroUser";
import HeroQuickMenu from "@/components/HeroQuickMenu";
import InfoTicker from "@/components/InfoTicker";
import { getInfoTicker, tickerShouldRender } from "@/lib/site-settings";
import { resolveAvatarUrl } from "@/lib/avatar";
import Icon from "@/components/icons/Icon";
import ProductImage from "@/components/ProductImage";
import StarRating from "@/components/icons/StarRating";
import GreetingText from "@/components/profile/GreetingText";
import { getSetting } from "@/lib/settings";
import {
  HOME_SETTINGS_KEY,
  DEFAULT_HOME_SETTINGS,
  visibleHomeBanners,
  visibleHomeServices,
  orderedHomeSections,
  type HomeSectionId,
} from "@/lib/home-settings";
import { THEME_SETTINGS_KEY, DEFAULT_THEME_SETTINGS } from "@/lib/theme-settings";
import { PAGES_SETTINGS_KEY, DEFAULT_PAGES_SETTINGS, whatsappHref } from "@/lib/pages-settings";

export default async function Home() {
  const s = createClient();

  const account = (async () => {
    const { data: { user } } = await s.auth.getUser();
    if (!user) return null;
    const [{ data: profile }, { count: unread }, { data: kyc, error: kycError }, { data: wallet }, { data: rank }] = await Promise.all([
      s.from("profiles").select("full_name,avatar_id").eq("id", user.id).maybeSingle(),
      s.from("notifications").select("id", { count: "exact", head: true }).eq("user_id", user.id).eq("is_read", false),
      s.from("kyc_verifications").select("status").eq("user_id", user.id).maybeSingle(),
      s.from("wallets").select("balance").eq("user_id", user.id).maybeSingle(),
      s.from("user_rankings").select("successful_transactions").eq("user_id", user.id).maybeSingle(),
    ]);
    const url = profile?.avatar_id ? await resolveAvatarUrl(s, profile.avatar_id) : null;
    return {
      name: String(profile?.full_name || "").trim() || String(user.email || "").split("@")[0] || "Pengguna",
      avatarId: profile?.avatar_id || null,
      avatarUrl: url,
      unread: Number(unread || 0),
      kycStatus: kycError ? null : (kyc?.status ?? "UNVERIFIED"),
      balance: Number(wallet?.balance ?? 0),
      transactions: Number(rank?.successful_transactions ?? 0),
      accountId: String(user.id),
    };
  })();

  const [
    scanOn,
    accountData,
    { data: products },
    ticker,
    { data: testimonials },
    { data: missions },
    { data: media },
    home,
    theme,
    pages,
  ] = await Promise.all([
    isFeatureEnabled("scan_qris"),
    account,
    s.from("products")
      .select("id,name,slug,price,thumbnail_url,product_type,categories(slug)")
      .eq("is_active", true)
      .order("created_at", { ascending: false })
      .limit(8),
    getInfoTicker(),
    s.from("testimonials")
      .select("id,display_name,message,rating")
      .eq("is_approved", true)
      .order("created_at", { ascending: false })
      .limit(6),
    s.from("missions")
      .select("id,title,description,reward_amount,image_url,target_count,target_method")
      .eq("is_active", true)
      .order("created_at", { ascending: false })
      .limit(3),
    s.from("category_media").select("category_key,title,icon_url"),
    getSetting(HOME_SETTINGS_KEY, DEFAULT_HOME_SETTINGS),
    getSetting(THEME_SETTINGS_KEY, DEFAULT_THEME_SETTINGS),
    getSetting(PAGES_SETTINGS_KEY, DEFAULT_PAGES_SETTINGS),
  ]);

  const productIds = (products || []).map((p: any) => String(p.id));
  const [{ data: productImages }, { data: ppobBrands }, { data: brandMedia }] = productIds.length
    ? await Promise.all([
        s.from("product_images").select("product_id,image_url").in("product_id", productIds),
        s.from("ppob_services").select("product_id,brand").in("product_id", productIds),
        s.from("brand_media").select("brand_key,logo_url"),
      ])
    : [{ data: [] }, { data: [] }, { data: [] }];

  const imageByProduct = new Map<string, string>((productImages || []).map((row: any) => [String(row.product_id), String(row.image_url || "")]));
  const brandByProduct = new Map<string, string>((ppobBrands || []).map((row: any) => [String(row.product_id), String(row.brand || "").trim().toLowerCase()]));
  const brandLogoByKey = new Map<string, string>((brandMedia || []).map((row: any) => [String(row.brand_key), String(row.logo_url || "")]));
  const categoryImageByKey = new Map<string, string>((media || []).map((row: any) => [String(row.category_key), String(row.icon_url || "")]));

  const productImage = (p: any) => {
    const category = Array.isArray(p.categories) ? p.categories[0] : p.categories;
    const brand = brandByProduct.get(String(p.id));
    return (
      imageByProduct.get(String(p.id)) ||
      p.thumbnail_url ||
      (brand ? brandLogoByKey.get(brand) : null) ||
      categoryImageByKey.get(String(category?.slug || "").toLowerCase()) ||
      null
    );
  };

  const banners = visibleHomeBanners(home).map((banner) => ({
    id: banner.id,
    imageUrl: banner.imageUrl,
    alt: banner.alt,
    href: banner.href,
  }));
  const serviceItems = visibleHomeServices(home);
  const heroTitle = (pages.labels.heroTitle.trim() || home.hero.title).trim();
  const guestCta = pages.labels.guestCta.trim() || "Masuk / Daftar";
  const contactItems = [
    ...(pages.contact.whatsapp1.trim() ? [{ label: `WA 1: ${pages.contact.whatsapp1.trim()}`, href: whatsappHref(pages.contact.whatsapp1) }] : []),
    ...(pages.contact.whatsapp2.trim() ? [{ label: `WA 2: ${pages.contact.whatsapp2.trim()}`, href: whatsappHref(pages.contact.whatsapp2) }] : []),
    ...(pages.contact.email.trim() ? [{ label: pages.contact.email.trim(), href: `mailto:${pages.contact.email.trim()}` }] : []),
  ];

  const heroHighlight = home.hero.highlight.trim();
  const highlightAtEnd = Boolean(heroHighlight) && heroTitle.toLowerCase().endsWith(heroHighlight.toLowerCase());
  const heroHeading = highlightAtEnd ? (
    <>
      {heroTitle.slice(0, heroTitle.length - heroHighlight.length)}
      <span style={{ color: "var(--hero-accent)" }}>{heroHighlight}</span>
    </>
  ) : (
    heroTitle
  );

  const brandName = theme.identity.shopName || "AIDIL STORE";
  const brandLogo = theme.identity.logoLight || "/aidil-logo.png";

  const sectionNodes: Record<HomeSectionId, ReactNode> = {
    hero: (
      <section className="app-hero rounded-[2rem] p-5 sm:p-6">
        {accountData ? (
          <HeroUser
            name={accountData.name}
            showBalance={home.hero.showBalance}
            showLevel={home.hero.showLevel}
            showAccountId={home.hero.showAccountId}
            avatarId={accountData.avatarId}
            avatarUrl={accountData.avatarUrl}
            kycStatus={accountData.kycStatus}
            balance={accountData.balance}
            transactions={accountData.transactions}
            accountId={accountData.accountId}
          />
        ) : (
          <Link
            href="/login"
            className="flex w-full min-w-0 max-w-full items-center gap-3 rounded-2xl py-1 text-left transition hover:opacity-90"
          >
            <Image src={brandLogo} width={56} height={56} className="h-14 w-14 shrink-0 rounded-2xl bg-white p-1" alt={brandName} />
            <span className="min-w-0 flex-1">
              <GreetingText guest className="block text-xs font-semibold text-[color:var(--hero-text-muted)]" />
              <span
                className="mt-1.5 inline-flex min-h-[36px] items-center rounded-xl px-3.5 py-1.5 text-[13px] font-bold leading-5"
                style={{ backgroundColor: "var(--hero-accent)", color: "var(--hero-bg-from)" }}
              >
                {guestCta}
              </span>
            </span>
          </Link>
        )}

        <h1 className="mt-5 text-2xl font-bold leading-tight tracking-tight sm:text-4xl">{heroHeading}</h1>
        {home.hero.description ? (
          <p className="mt-2 max-w-2xl text-sm leading-6" style={{ color: "var(--hero-text-muted)" }}>
            {home.hero.description}
          </p>
        ) : null}

        <div className="mt-5 border-t pt-3" style={{ borderColor: "var(--hero-divider)" }}>
          <HeroQuickMenu unread={accountData?.unread ?? 0} />
        </div>

        {tickerShouldRender(ticker) && (
          <div className="mt-3 border-t pt-1" style={{ borderColor: "var(--hero-divider)" }}>
            <InfoTicker settings={ticker} />
          </div>
        )}
      </section>
    ),
    rating: (
      <div className="flex justify-center">
        <RatingBadge />
      </div>
    ),
    banner: banners.length > 0 ? (
      <section>
        <HomeBannerCarousel banners={banners} />
      </section>
    ) : null,
    ranking: (
      <section>
        <RankingHomeCard />
      </section>
    ),
    scan: scanOn ? (
      <section>
        <Link
          href="/scan-qris"
          className="flex min-h-[68px] items-center gap-3 rounded-2xl border border-app-border bg-app-surface p-4 shadow-sm transition hover:border-gold-400/50"
        >
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-app-accent-soft text-app-kicker">
            <Icon name="qris" size={20} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-bold text-app-text">Scan QRIS</span>
            <span className="mt-0.5 block text-xs leading-5 text-app-muted">
              Pindai QRIS tujuan dan lihat detail merchant sebelum melanjutkan.
            </span>
          </span>
          <span className="text-app-kicker">
            <Icon name="chevron_right" size={16} />
          </span>
        </Link>
      </section>
    ) : null,
    services: serviceItems.length > 0 ? <HomeServiceMenu items={serviceItems} media={media || []} /> : null,
    products: (
      <Card>
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-[10px] font-black uppercase tracking-widest text-app-kicker">Katalog</p>
            <h2 className="mt-0.5 text-lg font-black text-app-text">Produk pilihan</h2>
          </div>
          <Link
            href="/profile#favorit"
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-2.5 text-[13px] font-bold text-app-kicker transition hover:bg-app-accent-soft"
          >
            <Icon name="heart" size={14} />
            Favorit saya
          </Link>
        </div>

        {(products || []).length > 0 ? (
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {(products || []).slice(0, 8).map((p: any) => (
              <Link
                href={`/products/${p.slug}`}
                key={p.id}
                className="group relative flex flex-col overflow-hidden rounded-2xl border border-app-border bg-app-surface transition hover:border-gold-400/60 hover:shadow-md"
              >
                <FavoriteButton productId={p.id} />
                <div className="aspect-square bg-app-inset">
                  <ProductImage
                    src={productImage(p)}
                    alt={p.name}
                    fill
                    sizes="(min-width: 640px) 25vw, 50vw"
                    className="h-full w-full"
                    iconSize={44}
                    imgClassName="transition duration-300 group-hover:scale-105"
                  />
                </div>
                <div className="flex flex-1 flex-col justify-between p-3">
                  <p className="line-clamp-2 break-words text-sm font-bold leading-5 text-app-text">{p.name}</p>
                  <p className="mt-2 font-black tabular-nums text-app-kicker">{formatRupiah(p.price)}</p>
                </div>
              </Link>
            ))}
          </div>
        ) : (
          <EmptyState
            icon="box"
            title="Belum ada produk aktif"
            description="Produk yang aktif akan tampil di sini secara otomatis."
            className="mt-4 py-8"
          />
        )}
      </Card>
    ),
    missions:
      missions && missions.length > 0 ? (
        <Card>
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-[10px] font-black uppercase tracking-widest text-app-kicker">Hadiah</p>
              <h2 className="mt-0.5 text-lg font-black text-app-text">Dapatkan bonus saldo</h2>
            </div>
            <Link
              href="/missions"
              className="inline-flex min-h-[36px] items-center rounded-xl px-2.5 text-[13px] font-bold text-app-kicker transition hover:bg-app-accent-soft"
            >
              Semua misi
            </Link>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            {missions.map((m: any) => (
              <Link
                href="/missions"
                key={m.id}
                className="rounded-2xl border border-app-border bg-app-inset p-4 transition hover:border-gold-400/50"
              >
                <div className="flex justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-black text-app-text">{m.title}</p>
                    <p className="mt-1 text-xs leading-5 text-app-muted">{m.description}</p>
                  </div>
                  <b className="shrink-0 tabular-nums text-app-kicker">+{formatRupiah(m.reward_amount)}</b>
                </div>
              </Link>
            ))}
          </div>
        </Card>
      ) : null,
    testimonials:
      testimonials && testimonials.length > 0 ? (
        <section id="testimoni" className="space-y-3">
          <div>
            <p className="text-[10px] font-black uppercase tracking-widest text-app-kicker">Testimoni</p>
            <h2 className="mt-0.5 text-lg font-black text-app-text">Cerita pelanggan</h2>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            {testimonials.map((t: any) => (
              <div key={t.id} className="rounded-2xl border border-app-border bg-app-surface p-4 shadow-sm">
                <StarRating value={t.rating} total={5} size={16} />
                <p className="mt-2 text-sm leading-6 text-app-text">&quot;{t.message}&quot;</p>
                <p className="mt-3 text-xs font-bold text-app-muted">— {t.display_name}</p>
              </div>
            ))}
          </div>
        </section>
      ) : null,
  };

  return (
    <div className="customer-shell">
      <div className="mx-auto w-full max-w-5xl animate-page-in space-y-6">
        {orderedHomeSections(home).map((section) => (
          <Fragment key={section}>{sectionNodes[section]}</Fragment>
        ))}

        <footer className="app-footer rounded-3xl border border-zinc-800">
          <div className="grid gap-6 sm:grid-cols-4">
            <div className="min-w-0">
              <b className="text-sm font-black text-white">Informasi</b>
              <div className="mt-2.5 grid gap-1.5 text-xs text-zinc-400">
                <Link href="/halaman/syarat-ketentuan" className="py-0.5 hover:text-gold-300">Ketentuan Layanan</Link>
                <Link href="/halaman/kebijakan-privasi" className="py-0.5 hover:text-gold-300">Kebijakan Privasi</Link>
                <Link href="/halaman/tentang-kami" className="py-0.5 hover:text-gold-300">Tentang Kami</Link>
                <Link href="/identitas-usaha" className="py-0.5 hover:text-gold-300">Identitas Usaha</Link>
                <Link href="/ulasan" className="py-0.5 hover:text-gold-300">Ulasan Pelanggan</Link>
                <Link href="/faq" className="py-0.5 hover:text-gold-300">F.A.Q</Link>
                <Link href="/prices" className="py-0.5 hover:text-gold-300">Daftar Harga</Link>
              </div>
            </div>

            <div className="min-w-0">
              <b className="text-sm font-black text-white">Akun</b>
              <div className="mt-2.5 grid gap-1.5 text-xs text-zinc-400">
                <Link href="/profile" className="py-0.5 hover:text-gold-300">Profil</Link>
                <Link href="/transactions" className="py-0.5 hover:text-gold-300">Transaksi</Link>
                <Link href="/referral" className="py-0.5 hover:text-gold-300">Undang Teman</Link>
                <Link href="/settings" className="py-0.5 hover:text-gold-300">Pengaturan</Link>
              </div>
            </div>

            <div className="min-w-0">
              <b className="text-sm font-black text-white">Bantuan</b>
              <div className="mt-2.5 grid gap-1.5 text-xs text-zinc-400">
                <Link href="/bantuan" className="py-0.5 hover:text-gold-300">Pusat Bantuan</Link>
                <Link href="/pengaduan-konsumen" className="py-0.5 hover:text-gold-300">Pengaduan Konsumen</Link>
                <Link href="/halaman/kontak" className="py-0.5 hover:text-gold-300">Kontak</Link>
              </div>
              {contactItems.length > 0 && (
                <div className="mt-2.5 grid gap-1 text-xs text-zinc-400">
                  {contactItems.map((item) =>
                    item.href ? (
                      <a key={item.label} href={item.href} className="break-words hover:text-gold-300">
                        {item.label}
                      </a>
                    ) : (
                      <span key={item.label} className="break-words">
                        {item.label}
                      </span>
                    )
                  )}
                </div>
              )}
              {pages.contact.hours.trim() ? <p className="mt-2 break-words text-xs text-zinc-400">{pages.contact.hours}</p> : null}
              {pages.contact.address.trim() ? <p className="mt-1 break-words text-xs text-zinc-400">{pages.contact.address}</p> : null}
            </div>

            <div className="min-w-0">
              <b className="text-sm font-black text-white">Pelaku Usaha</b>
              <div className="mt-2.5">
                <BusinessIdentityCard compact />
              </div>
            </div>
          </div>

          {(pages.footer.tagline.trim() || pages.footer.description.trim() || pages.footer.copyright.trim()) && (
            <div className="mt-5 border-t border-white/10 pt-4 text-xs text-zinc-400">
              {pages.footer.tagline.trim() ? <p className="break-words font-semibold text-white">{pages.footer.tagline}</p> : null}
              {pages.footer.description.trim() ? <p className="mt-1 break-words leading-5">{pages.footer.description}</p> : null}
              {pages.footer.copyright.trim() ? <p className="mt-2 break-words">{pages.footer.copyright}</p> : null}
            </div>
          )}
        </footer>
      </div>
      <RatingPrompt />
    </div>
  );
}