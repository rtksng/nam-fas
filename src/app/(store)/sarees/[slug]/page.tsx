import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";

import { ProductCard } from "@/components/store/product-card";
import { Rail, RailItem } from "@/components/store/product-rail";
import { ProductView } from "@/components/store/product/product-view";
import { RecentlyViewed } from "@/components/store/product/recently-viewed";
import { PageContainer, SectionHeading } from "@/components/store/section-heading";
import { eyebrow, pageEnd, productSection } from "@/components/store/ui";
import { NotFoundError } from "@/lib/errors";
import { storeUrl } from "@/lib/store/base-url";
import { formatPrice } from "@/lib/store/format";
import { cn } from "@/lib/utils";
import { publicProductsQuerySchema, publicSlugSchema } from "@/modules/catalog/catalog.schemas";
import { getPublicProduct, getPublicShop, listPublicProducts } from "@/modules/catalog/catalog.service";
import type { PublicProductDto, PublicShopDto } from "@/modules/catalog/catalog.types";

/** The product, or null for an unknown, malformed or no longer shown address. */
async function findProduct(slug: string): Promise<PublicProductDto | null> {
  const parsed = publicSlugSchema.safeParse(slug);
  if (!parsed.success) return null;
  try {
    return await getPublicProduct(parsed.data);
  } catch (error) {
    if (error instanceof NotFoundError) return null;
    throw error;
  }
}

export async function generateMetadata({ params }: PageProps<"/sarees/[slug]">): Promise<Metadata> {
  await connection();
  const product = await findProduct((await params).slug);
  if (!product) return { title: "Page not found", robots: { index: false, follow: false } };
  const description =
    product.shortDescription ??
    `${product.name}: ${[product.attributes.fabric, product.attributes.sareeType].filter(Boolean).join(" ") || "saree"} for ${formatPrice(product.price)}.`;
  return {
    title: product.name,
    description,
    alternates: { canonical: `/sarees/${product.slug}` },
    openGraph: {
      type: "website",
      title: product.name,
      description,
      images: product.images
        .slice(0, 4)
        .map((image) => ({ url: image.url, width: image.width, height: image.height, alt: image.altText })),
    },
  };
}

/** Search engines read the product, its price and stock from this (schema.org Product). */
function productJsonLd(product: PublicProductDto, shop: PublicShopDto) {
  const availability = product.variants.some((variant) => variant.stockStatus !== "SOLD_OUT")
    ? product.variants.every((variant) => variant.stockStatus === "FEW_LEFT" || variant.stockStatus === "SOLD_OUT")
      ? "https://schema.org/LimitedAvailability"
      : "https://schema.org/InStock"
    : "https://schema.org/OutOfStock";
  const prices = product.variants.map((variant) => variant.price);
  const low = Math.min(...prices);
  const high = Math.max(...prices);
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.name,
    description: product.shortDescription ?? product.description ?? undefined,
    image: product.images.map((image) => storeUrl(image.url)),
    category: product.category.name,
    material: product.attributes.fabric ?? undefined,
    color: product.attributes.color ?? undefined,
    brand: { "@type": "Brand", name: shop.name },
    offers:
      low === high
        ? {
            "@type": "Offer",
            priceCurrency: "INR",
            price: (low / 100).toFixed(2),
            availability,
            url: storeUrl(`/sarees/${product.slug}`),
          }
        : {
            "@type": "AggregateOffer",
            priceCurrency: "INR",
            lowPrice: (low / 100).toFixed(2),
            highPrice: (high / 100).toFixed(2),
            offerCount: product.variants.length,
            availability,
          },
  };
}

type Row = { label: string; value: string };

function rows(entries: { label: string; value: string | null }[]): Row[] {
  return entries.filter((row): row is Row => Boolean(row.value));
}

function lengthText(cm: number | null): string | null {
  return cm ? `${(cm / 100).toFixed(2).replace(/\.?0+$/, "")} metres` : null;
}

/** The few facts a buyer decides by, beside the buttons. */
function keyFacts(product: PublicProductDto): Row[] {
  const a = product.attributes;
  return rows([
    { label: "Fabric", value: a.fabric },
    { label: "Style", value: a.sareeType },
    { label: "Length", value: lengthText(a.lengthCm) },
    { label: "Blouse piece", value: a.hasBlousePiece ? "Included" : "Not included" },
  ]);
}

/** The full details, grouped the way a textile is described: the weave, the border and pallu, size, care. */
function detailGroups(product: PublicProductDto): { title: string; rows: Row[] }[] {
  const a = product.attributes;
  return [
    {
      title: "The weave",
      rows: rows([
        { label: "Fabric", value: a.fabric },
        { label: "Style", value: a.sareeType },
        { label: "Made on", value: a.weavingType },
        { label: "Work", value: a.workType },
        { label: "Design", value: a.design },
        { label: "Pattern", value: a.pattern },
        { label: "Colour", value: a.color },
      ]),
    },
    {
      title: "Border and pallu",
      rows: rows([
        { label: "Border", value: a.borderType },
        { label: "Pallu", value: a.palluDesign },
      ]),
    },
    {
      title: "Size",
      rows: rows([
        { label: "Length", value: lengthText(a.lengthCm) },
        { label: "Width", value: a.widthCm ? `${a.widthCm} cm` : null },
        { label: "Blouse piece", value: a.hasBlousePiece ? (a.blousePieceDetails ?? "Included") : "Not included" },
      ]),
    },
    {
      title: "Care and origin",
      rows: rows([
        { label: "Care", value: a.washCare },
        { label: "Made in", value: a.countryOfOrigin },
        ...product.specs.map((spec) => ({ label: spec.label, value: spec.value })),
      ]),
    },
  ].filter((group) => group.rows.length > 0);
}

/** A saree's page. */
export default async function ProductPage({ params }: PageProps<"/sarees/[slug]">) {
  await connection();
  const product = await findProduct((await params).slug);
  if (!product) notFound();
  const [shop, sameCategory] = await Promise.all([
    getPublicShop(),
    listPublicProducts(publicProductsQuerySchema.parse({ category: product.category.slug })),
  ]);
  const related = sameCategory.data.filter((entry) => entry.slug !== product.slug).slice(0, 10);
  const jsonLd = JSON.stringify(productJsonLd(product, shop)).replace(/</g, "\\u003c");
  const [lead, ...rest] = (product.description ?? "").split(/\n{2,}/).filter(Boolean);
  const promises = [
    shop.delivery.charge === 0
      ? "Free delivery across India."
      : shop.delivery.freeFrom !== null
        ? `Free delivery on orders over ${formatPrice(shop.delivery.freeFrom)}.`
        : null,
    shop.cod.enabled ? "Cash on delivery available." : null,
    shop.returns.windowDays > 0 ? `Returns within ${shop.returns.windowDays} days of delivery.` : null,
  ].filter((line): line is string => line !== null);

  return (
    <div className={cn("flex flex-col", pageEnd)}>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} />
      <PageContainer wide className="flex flex-col gap-6 pt-6">
        <nav aria-label="Breadcrumb" className="text-xs text-muted-foreground">
          <ol className="flex flex-wrap items-center gap-1.5">
            <li>
              <Link href="/" className="inline-flex min-h-6 items-center hover:text-store-ink hover:underline">
                Home
              </Link>
            </li>
            <li aria-hidden="true">/</li>
            <li>
              <Link
                href={`/category/${product.category.slug}`}
                className="inline-flex min-h-6 items-center hover:text-store-ink hover:underline"
              >
                {product.category.name}
              </Link>
            </li>
            <li aria-hidden="true">/</li>
            <li aria-current="page" className="text-store-ink">
              {product.name}
            </li>
          </ol>
        </nav>
        <ProductView
          product={product}
          whatsapp={shop.whatsapp}
          shopName={shop.name}
          facts={keyFacts(product)}
          promises={promises}
        />
      </PageContainer>

      <section className={productSection}>
        <PageContainer wide className="grid gap-14 lg:grid-cols-12 lg:gap-16">
          <div className="flex flex-col gap-6 lg:col-span-5">
            <p className={eyebrow}>The details</p>
            {lead ? (
              <p className="font-heading text-[1.65rem] leading-snug text-store-ink sm:text-3xl">{lead}</p>
            ) : null}
            {rest.map((paragraph) => (
              <p key={paragraph.slice(0, 32)} className="text-[0.95rem] leading-relaxed text-store-ink-soft">
                {paragraph}
              </p>
            ))}
            {product.attributes.occasions.length > 0 ? (
              <div className="flex flex-col gap-3 pt-2">
                <p className="text-xs text-muted-foreground">Wear it to</p>
                <ul className="flex flex-wrap gap-2">
                  {product.attributes.occasions.map((occasion) => (
                    <li key={occasion}>
                      <Link
                        href={`/sarees?occasion=${encodeURIComponent(occasion)}`}
                        className="inline-flex h-8 items-center border border-store-hairline px-3 text-xs text-store-ink transition-colors hover:border-store-ink"
                      >
                        {occasion}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
          <div className="grid gap-x-12 gap-y-12 sm:grid-cols-2 lg:col-span-6 lg:col-start-7">
            {detailGroups(product).map((group) => (
              <div key={group.title} className="flex flex-col gap-4">
                <h2 className="font-sans text-[0.7rem] font-medium tracking-[0.2em] text-store-brass-ink uppercase">
                  {group.title}
                </h2>
                <dl className="flex flex-col border-t border-store-hairline">
                  {group.rows.map((row) => (
                    <div key={row.label} className="flex flex-col gap-1 border-b border-store-hairline py-3">
                      <dt className="text-xs text-muted-foreground">{row.label}</dt>
                      <dd className="text-[0.9rem] leading-relaxed text-store-ink">{row.value}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}
            <div className="flex flex-col gap-4 sm:col-span-2">
              <h2 className="font-sans text-[0.7rem] font-medium tracking-[0.2em] text-store-brass-ink uppercase">
                Delivery and returns
              </h2>
              <p className="border-t border-store-hairline pt-4 text-[0.9rem] leading-relaxed text-store-ink-soft">
                {shop.delivery.charge === 0
                  ? "Delivery is free across India. "
                  : shop.delivery.freeFrom !== null
                    ? `Free delivery on orders over ${formatPrice(shop.delivery.freeFrom)}, ${formatPrice(shop.delivery.charge)} below that. `
                    : `Delivery across India for ${formatPrice(shop.delivery.charge)}. `}
                {shop.cod.enabled ? "Cash on delivery is available. " : ""}
                {shop.returns.windowDays > 0
                  ? `Not quite right? Ask for a return within ${shop.returns.windowDays} days of delivery. `
                  : ""}
                <Link href="/returns" className="text-store-ink underline underline-offset-4">
                  How returns work
                </Link>
              </p>
            </div>
          </div>
        </PageContainer>
      </section>

      {related.length > 0 ? (
        <section className={productSection}>
          <PageContainer wide className="flex flex-col gap-10">
            <SectionHeading
              eyebrow={product.category.name}
              title="You may also like"
              href={`/category/${product.category.slug}`}
              linkLabel={`More ${product.category.name.toLowerCase()}`}
            />
            <Rail label={`More ${product.category.name}`}>
              {related.map((entry) => (
                <RailItem key={entry.slug}>
                  <ProductCard product={entry} />
                </RailItem>
              ))}
            </Rail>
          </PageContainer>
        </section>
      ) : null}
      <PageContainer wide>
        <RecentlyViewed currentSlug={product.slug} />
      </PageContainer>
    </div>
  );
}
