/**
 * Idempotent database seed: business settings defaults and the standard saree categories.
 * Run with `pnpm db:seed` (Prisma loads .env via prisma.config.ts). Safe to run repeatedly:
 * categories are only created when the catalogue has none, so archived categories never reappear.
 * The administrator is NOT created here — use `pnpm admin:init`.
 */
import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "../src/generated/prisma/client";

const CATEGORIES = [
  "Silk Sarees",
  "Cotton Sarees",
  "Banarasi Sarees",
  "Kanjivaram Sarees",
  "Chiffon Sarees",
  "Georgette Sarees",
  "Organza Sarees",
  "Linen Sarees",
  "Bridal Sarees",
  "Printed Sarees",
  "Handloom Sarees",
];

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is not set.");
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString, options: "-c TimeZone=UTC" }) });
  try {
    await prisma.businessSettings.upsert({
      where: { id: 1 },
      create: { id: 1, shopName: "My Saree Shop", invoicePrefix: "INV", timeZone: "Asia/Kolkata", currency: "INR" },
      update: {},
    });

    const existing = await prisma.category.count();
    if (existing === 0) {
      await prisma.category.createMany({
        data: CATEGORIES.map((name, index) => ({ name, slug: slugify(name), displayOrder: (index + 1) * 10 })),
        skipDuplicates: true,
      });
      console.log(`Seeded ${CATEGORIES.length} categories.`);
    } else {
      console.log(`Categories already exist (${existing}); skipping category seed.`);
    }
    console.log("Seed complete.");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
