import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { formatRupiah } from "@/lib/utils";
import Icon from "@/components/icons/Icon";
import ProductImage from "@/components/ProductImage";
import Badge from "@/components/ui/Badge";
import FavoriteButton from "@/components/FavoriteButton";

const TYPE_LABELS: Record<string, string> = {
  digital: "PRODUK DIGITAL",
  jasa: "LAYANAN JASA",
  ppob: "LAYANAN PPOB",
};

export default async function ProductDetailPage({ params }: { params: { slug: string } }) {
  const supabase = createClient();
  const { data: product } = await supabase
    .from("products")
    .select("id, name, description, price, thumbnail_url, product_type, stock, is_active, categories(name,slug)")
    .eq("slug", params.slug)
    .eq("is_active", true)
    .single();
  if (!product) notFound();

  const category = (product as any).categories?.name || "Produk Digital";
  const categorySlug = String((product as any).categories?.slug || "").toLowerCase();
  const typeLabel = TYPE_LABELS[String(product.product_type || "").toLowerCase()] || "PRODUK";
  const outOfStock = product.stock !== null && Number(product.stock) <= 0;

  const [{ data: productImage }, { data: ppob }, { data: brandMedia }, { data: categoryMedia }] = await Promise.all([
    supabase.from("product_images").select("image_url").eq("product_id", product.id).maybeSingle(),
    supabase.from("ppob_services").select("brand").eq("product_id", product.id).maybeSingle(),
    supabase.from("brand_media").select("brand_key,logo_url"),
    supabase.from("category_media").select("category_key,icon_url"),
  ]);

  const brandKey = String(ppob?.brand || "").trim().toLowerCase();
  const imageSrc =
    productImage?.image_url ||
    product.thumbnail_url ||
    (brandMedia || []).find((row) => row.brand_key === brandKey)?.logo_url ||
    (categoryMedia || []).find((row) => row.category_key === categorySlug)?.icon_url ||
    null;

  return (
    <div className="customer-shell">
      <div className="mx-auto w-full max-w-[480px] animate-page-in md:max-w-3xl">
        <Link
          href={product.product_type === "ppob" && categorySlug ? `/ppob/${categorySlug}` : "/"}
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl px-2 text-sm font-bold text-app-muted transition hover:bg-app-inset hover:text-app-kicker"
        >
          <Icon name="chevron_left" size={16} />
          {product.product_type === "ppob" ? `Kembali ke ${category}` : "Kembali ke toko"}
        </Link>

        <div className="mt-3 grid overflow-hidden rounded-3xl border border-app-border bg-app-surface shadow-sm md:grid-cols-2">
          <div className="relative aspect-square overflow-hidden bg-app-inset">
            <ProductImage
              src={imageSrc}
              alt={product.name}
              fill
              sizes="(min-width: 768px) 50vw, 100vw"
              className="h-full w-full"
              iconSize={72}
              priority
              imgClassName="transition duration-500 hover:scale-105"
            />
            <Badge tone="gold" className="absolute left-4 top-4 px-3 py-1 font-black">
              {typeLabel}
            </Badge>
            <FavoriteButton productId={product.id} />
          </div>

          <div className="flex flex-col justify-between p-6 sm:p-8">
            <div>
              <p className="text-xs font-black uppercase tracking-widest text-app-kicker">
                {category}{ppob?.brand ? ` · ${ppob.brand}` : ""}
              </p>
              <h1 className="mt-2 break-words text-2xl font-black tracking-tight text-app-text sm:text-3xl">
                {product.name}
              </h1>
              <p className="mt-4 text-3xl font-black tabular-nums text-app-kicker">
                {formatRupiah(product.price)}
              </p>
              {product.stock !== null && (
                <p className={`mt-2 text-sm font-bold ${outOfStock ? "text-danger-600 dark:text-danger-400" : "text-app-muted"}`}>
                  {outOfStock ? "Stok habis" : <>Stok tersisa: <span className="tabular-nums text-app-text">{product.stock}</span></>}
                </p>
              )}

              <div className="mt-5 rounded-2xl border border-app-border bg-app-inset p-4 text-sm leading-6 text-app-text">
                <span className="text-xs font-black uppercase tracking-wider text-app-subtle">Deskripsi</span>
                <p className="mt-2 whitespace-pre-line break-words text-app-muted">
                  {product.description || "Tidak ada deskripsi tambahan untuk produk ini."}
                </p>
              </div>
            </div>

            <div className="mt-6 grid gap-3 sm:grid-cols-2">
              {outOfStock ? (
                <span className="flex min-h-[44px] cursor-not-allowed items-center justify-center rounded-xl border border-app-border bg-app-inset px-5 py-3 text-center text-sm font-black text-app-subtle">
                  Stok Habis
                </span>
              ) : (
                <Link
                  href={`/checkout?product=${encodeURIComponent(product.id)}&qty=1`}
                  className="btn-gold flex min-h-[44px] items-center justify-center rounded-xl px-5 py-3 text-center text-sm font-black transition"
                >
                  Beli Sekarang
                </Link>
              )}
              <Link
                href="/wallet/topup"
                className="flex min-h-[44px] items-center justify-center rounded-xl border border-app-border bg-transparent px-5 py-3 text-center text-sm font-black text-app-text transition hover:border-gold-400/60 hover:text-app-kicker"
              >
                Top Up Saldo
              </Link>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}