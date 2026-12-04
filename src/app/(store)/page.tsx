import { ArrowRight, MessageCircle } from "lucide-react";
import Link from "next/link";
import { connection } from "next/server";

import { Hero } from "@/components/store/home/hero";
import { type OccasionEntry, OccasionGuide } from "@/components/store/home/occasion-guide";
import { type WeaveEntry, WeaveIndex } from "@/components/store/home/weave-index";
import { Price } from "@/components/store/price";
import { ProductCard } from "@/components/store/product-card";
import { Rail, RailItem } from "@/components/store/product-rail";
import { PageContainer, SectionHeading } from "@/components/store/section-heading";
import { StoreImage } from "@/components/store/store-image";
import { buttonOnDark, buttonPrimary, eyebrow, eyebrowOnDark, sectionSpace, textLink } from "@/components/store/ui";
import { whatsappHref } from "@/lib/store/format";
import { groupOccasions, shortCollectionName, weaveLine } from "@/lib/store/weaves";
import {
  getPublicFilters,
  getPublicShop,
  listPublicCategories,
  listPublicHomeBanners,
  listPublicProducts,
} from "@/modules/catalog/catalog.service";
import { publicProductsQuerySchema } from "@/modules/catalog/catalog.schemas";
import type { PublicProductCardDto } from "@/modules/catalog/catalog.types";

const products = (query: Record<string, unknown>) => listPublicProducts(publicProductsQuerySchema.parse(query));

/**
 * The sections share one rhythm (ui.ts: 80 px apart on phones, 112 px from 640 px), whichever of them
 * the shop has. A plain section right after another plain one drops its top space (the first one's
 * bottom space is the gap). Coloured bands keep their space inside and meet edge to edge; a band that
 * ends the page keeps the same gap above the footer.
 */
const plainSection = `store-plain ${sectionSpace} [.store-plain+&]:pt-0`;
const bandSection = `${sectionSpace} last:mb-20 sm:last:mb-28`;

/** A line for each occasion (the shop's own words); others get a plain one. */
const OCCASION_NOTES: Record<string, string> = {
  haldi: "Sunny yellows and easy cottons that do not mind a splash of turmeric.",
  mehendi: "Greens, florals and light silks for a long afternoon of henna and songs.",
  sangeet: "Georgettes and a little shimmer, made to move when you dance.",
  cocktail: "Sleek drapes and a quiet shine for the evening.",
  wedding: "Heirloom silks with real zari, for the vows and the photographs after.",
  reception: "Jewel tones and a soft sheen for the evening after the wedding.",
  festive: "Silks and brocades for Diwali, Durga Puja and every festival in between.",
  puja: "Graceful, traditional drapes for the prayer room and the temple.",
  party: "Organzas, georgettes and a touch of sparkle.",
  office: "Crisp cottons and linens that stay neat from the first meeting to the last.",
  casual: "Light handlooms for weekends, errands and easy days.",
};

function occasionNote(name: string): string {
  return OCCASION_NOTES[name.toLowerCase()] ?? `Sarees chosen for ${name.toLowerCase()} days.`;
}

/** Up to `count` sarees that have a photo. */
function withPhotos(list: PublicProductCardDto[], count: number): PublicProductCardDto[] {
  return list.filter((product) => product.image).slice(0, count);
}

/** The shop's home page. */
export default async function HomePage() {
  await connection();
  const [shop, banners, categories, filters, newest, featured, everyday] = await Promise.all([
    getPublicShop(),
    listPublicHomeBanners(),
    listPublicCategories(),
    getPublicFilters({}),
    products({}),
    products({ featured: "1", sort: "price_desc" }),
    products({ occasion: ["Office", "Casual"] }),
  ]);

  const grouped = groupOccasions(filters.occasions);
  const occasionList = [
    ...grouped.weddingWeek.map((entry) => ({ ...entry, group: "The wedding week" })),
    ...grouped.celebrations.map((entry) => ({ ...entry, group: "Every celebration" })),
  ].slice(0, 10);
  const occasionPicks = await Promise.all(
    occasionList.map((entry) => products({ occasion: entry.value, sort: "price_desc" })),
  );
  const occasions: OccasionEntry[] = occasionList
    .map((entry, index) => ({
      name: entry.value,
      group: entry.group,
      count: entry.count,
      note: occasionNote(entry.value),
      href: `/sarees?occasion=${encodeURIComponent(entry.value)}`,
      picks: withPhotos(occasionPicks[index]?.data ?? [], 3),
    }))
    .filter((entry) => entry.picks.length > 0);

  const weaves: WeaveEntry[] = categories
    .filter((category) => category.productCount > 0)
    .map((category) => ({
      href: `/category/${category.slug}`,
      name: shortCollectionName(category.name),
      line: weaveLine(category.name),
      count: category.productCount,
      imageUrl: category.imageUrl,
    }));

  const heirlooms = withPhotos(featured.data, 6);
  const everydayPicks = withPhotos(everyday.data, 4);
  const everydayLead = everydayPicks[0] ?? null;
  const empty = newest.data.length === 0;

  return (
    <div className="flex flex-col">
      {banners.length > 0 ? (
        <>
          <h1 className="sr-only">{shop.name}: sarees online</h1>
          <Hero banners={banners} />
        </>
      ) : (
        <section className="border-b border-store-hairline">
          <PageContainer wide className="flex flex-col items-start gap-6 py-20 sm:py-28">
            <p className={eyebrow}>{shop.name}</p>
            <h1 className="max-w-[16ch] text-5xl leading-[1.02] sm:text-7xl">
              Sarees from the hand loom, chosen one by one
            </h1>
            <p className="max-w-md text-base leading-relaxed text-store-ink-soft">
              Silks for the days you will remember, cottons and linens for every other day, delivered across India.
            </p>
            <Link href="/sarees" className={buttonPrimary}>
              Shop all sarees
              <ArrowRight className="size-4" aria-hidden="true" />
            </Link>
          </PageContainer>
        </section>
      )}

      {empty ? (
        <PageContainer className={plainSection}>
          <p className="border border-dashed border-store-hairline p-10 text-center text-muted-foreground">
            New sarees are on their way. Please look in again soon.
          </p>
        </PageContainer>
      ) : null}

      {weaves.length > 0 ? (
        <section className={plainSection}>
          <PageContainer wide className="flex flex-col gap-12">
            <SectionHeading
              eyebrow="The collections"
              title="Woven across India"
              description="From the temple borders of Kanchipuram to the brocades of Varanasi: every saree here comes from a weaving town with its own way of working."
              href="/sarees"
              linkLabel="All sarees"
            />
            <WeaveIndex entries={weaves} />
          </PageContainer>
        </section>
      ) : null}

      {newest.data.length > 0 ? (
        <section className={plainSection}>
          <PageContainer wide className="flex flex-col gap-10">
            <SectionHeading
              eyebrow="New in"
              title="Just off the loom"
              href="/sarees?sort=newest"
              linkLabel="See everything new"
            />
            <Rail label="New in">
              {newest.data.slice(0, 12).map((product, index) => (
                <RailItem key={product.slug}>
                  <ProductCard product={product} preload={index < 2} />
                </RailItem>
              ))}
            </Rail>
          </PageContainer>
        </section>
      ) : null}

      {occasions.length > 0 ? (
        <section className={`bg-store-paper-deep ${bandSection}`}>
          <PageContainer wide className="flex flex-col gap-12">
            <SectionHeading eyebrow="Dress the occasion" title="From the first haldi to the last reception" />
            <OccasionGuide entries={occasions} />
          </PageContainer>
        </section>
      ) : null}

      {heirlooms.length > 0 ? (
        <section className={`store-on-dark bg-store-ink text-store-paper ${bandSection}`}>
          <PageContainer wide className="grid gap-12 lg:grid-cols-12 lg:gap-16">
            <div className="flex flex-col items-start gap-6 lg:col-span-4 lg:pt-6">
              <p className={eyebrowOnDark}>The heirloom edit</p>
              <h2 className="text-[2.6rem] leading-[1.03] text-store-paper sm:text-6xl">Made to be handed down</h2>
              <p className="max-w-sm text-[0.95rem] leading-relaxed text-store-paper/70">
                Kanjivarams with real zari, Banarasis that take weeks on the loom, bridal silks that outlive the
                occasion. Our finest pieces, chosen one at a time.
              </p>
              <Link href="/sarees?featured=1" className={buttonOnDark}>
                Explore the edit
                <ArrowRight className="size-4" aria-hidden="true" />
              </Link>
            </div>
            <div className="min-w-0 lg:col-span-8">
              {/* Wide screens: three pieces, set off against each other; phones and tablets: a row to swipe. */}
              <ul className="hidden grid-cols-3 gap-8 lg:grid">
                {heirlooms.slice(0, 3).map((product, index) => (
                  <li key={product.slug} className={index === 1 ? "pt-20" : index === 2 ? "pt-10" : undefined}>
                    <ProductCard product={product} tone="dark" sizes="20vw" />
                  </li>
                ))}
              </ul>
              <div className="lg:hidden">
                <Rail label="The heirloom edit" tone="dark">
                  {heirlooms.map((product) => (
                    <li key={product.slug} className="w-[62%] shrink-0 snap-start sm:w-[40%]">
                      <ProductCard product={product} tone="dark" sizes="(min-width: 640px) 40vw, 62vw" />
                    </li>
                  ))}
                </Rail>
              </div>
            </div>
          </PageContainer>
        </section>
      ) : null}

      {everydayLead?.image ? (
        <section className={plainSection}>
          <PageContainer wide className="grid items-center gap-12 lg:grid-cols-12 lg:gap-16">
            <Link
              href="/sarees?occasion=Office&occasion=Casual"
              className="group relative block aspect-[4/5] min-w-0 overflow-hidden bg-store-paper-deep lg:col-span-6"
              aria-label="Everyday sarees"
            >
              <StoreImage
                src={everydayLead.image.url}
                alt=""
                sizes="(min-width: 1024px) 45vw, 100vw"
                className="object-[50%_22%] transition-transform duration-1000 ease-out group-hover:scale-[1.02]"
              />
            </Link>
            <div className="flex min-w-0 flex-col gap-8 lg:col-span-5 lg:col-start-8">
              <div className="flex flex-col gap-4">
                <p className={eyebrow}>Every day</p>
                <h2 className="text-[2.6rem] leading-[1.03] sm:text-[3.4rem]">
                  For the other three hundred and sixty days
                </h2>
                <p className="max-w-md text-[0.95rem] leading-relaxed text-store-ink-soft">
                  Handloom cottons, linens and light silks that breathe in the heat, wash without fuss and still look
                  considered at work.
                </p>
              </div>
              <ul className="border-t border-store-hairline">
                {everydayPicks.map((product) => (
                  <li key={product.slug} className="border-b border-store-hairline">
                    <Link href={`/sarees/${product.slug}`} className="group flex items-center gap-5 py-4">
                      <span className="relative block aspect-[2/3] w-14 shrink-0 overflow-hidden bg-store-paper-deep">
                        {product.image ? (
                          <StoreImage src={product.image.url} alt="" sizes="56px" className="object-[50%_20%]" />
                        ) : null}
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col gap-1">
                        <span className="text-[0.9rem] text-store-ink underline-offset-4 group-hover:underline">
                          {product.name}
                        </span>
                        <Price
                          price={product.price}
                          priceMax={product.priceMax}
                          mrp={product.mrp}
                          discountPercent={product.discountPercent}
                        />
                      </span>
                      <ArrowRight
                        className="size-4 shrink-0 text-store-ink-soft transition-transform group-hover:translate-x-0.5"
                        aria-hidden="true"
                      />
                    </Link>
                  </li>
                ))}
              </ul>
              <Link href="/sarees?occasion=Office&occasion=Casual" className={textLink}>
                All everyday sarees
                <ArrowRight className="size-3.5" aria-hidden="true" />
              </Link>
            </div>
          </PageContainer>
        </section>
      ) : null}

      {shop.whatsapp ? (
        <section className="border-t border-store-hairline">
          <PageContainer wide className={`grid gap-8 lg:grid-cols-12 lg:items-end ${sectionSpace}`}>
            <div className="flex flex-col gap-4 lg:col-span-7">
              <p className={eyebrow}>A second opinion</p>
              <p className="font-heading text-3xl leading-snug text-store-ink sm:text-[2.6rem]">
                Not sure which one? Send us a message: we will share more photos, a video of the drape, and help you
                choose a blouse.
              </p>
            </div>
            <div className="lg:col-span-4 lg:col-start-9 lg:justify-self-end">
              <a
                href={whatsappHref(shop.whatsapp, `Hello ${shop.name}, I have a question about a saree.`)}
                target="_blank"
                rel="noopener noreferrer"
                className={buttonPrimary}
              >
                <MessageCircle className="size-4" aria-hidden="true" />
                Talk to us on WhatsApp
              </a>
            </div>
          </PageContainer>
        </section>
      ) : null}
    </div>
  );
}
