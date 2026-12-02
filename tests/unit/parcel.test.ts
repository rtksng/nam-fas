import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { defaultPackage } from "@/app/(admin)/admin/orders/[id]/_components/order-detail-rules";
import {
  billedWeight,
  DEFAULT_PARCEL,
  EXTRA_HEIGHT_PER_SAREE_CM,
  PARCEL_LIMITS,
  parcelDefaultsFrom,
  parcelFor,
} from "@/modules/settings/parcel";
import { updateSettingsSchema } from "@/modules/settings/settings.schemas";

const MIGRATIONS = path.resolve(import.meta.dirname, "../../prisma/migrations");
const migrationSql = readdirSync(MIGRATIONS, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => readFileSync(path.join(MIGRATIONS, entry.name, "migration.sql"), "utf8"))
  .join("\n");
const snake = (name: string) => name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

const SLIM = { parcelWeightGrams: 650, parcelLengthCm: 30, parcelWidthCm: 20, parcelHeightCm: 4 };

describe("the shop's usual parcel (Settings → Parcels)", () => {
  it("grows with each saree: its weight each, the same box, a little more height", () => {
    expect(parcelFor(1, SLIM)).toEqual({ weightGrams: 650, lengthCm: 30, widthCm: 20, heightCm: 4 });
    expect(parcelFor(3, SLIM)).toEqual({
      weightGrams: 1_950,
      lengthCm: 30,
      widthCm: 20,
      heightCm: 4 + 2 * EXTRA_HEIGHT_PER_SAREE_CM,
    });
    // At least one saree, whole sarees only, and never more than a shipment may declare.
    expect(parcelFor(0, SLIM).weightGrams).toBe(650);
    expect(parcelFor(2.7, SLIM).weightGrams).toBe(1_300);
    expect(parcelFor(1_000, SLIM)).toMatchObject({ weightGrams: 50_000, heightCm: 300 });
  });

  it("without the setting is what the shipment form always started with", () => {
    expect(parcelFor(1)).toEqual({ weightGrams: 500, lengthCm: 35, widthCm: 25, heightCm: 5 });
    expect(parcelFor(3)).toEqual({ weightGrams: 1_500, lengthCm: 35, widthCm: 25, heightCm: 11 });
  });

  it("fills the shipment form from the saved settings", () => {
    const settings = { ...SLIM, shopName: "Sundari Sarees", codFee: 3_900 };
    expect(parcelDefaultsFrom(settings)).toEqual(SLIM);
    expect(defaultPackage(2, parcelDefaultsFrom(settings))).toEqual({
      weightGrams: 1_300,
      lengthCm: 30,
      widthCm: 20,
      heightCm: 7,
    });
  });

  it("is billed by the higher of its weight and its box size, in half kilos", () => {
    const oldBox = { weightGrams: 500, lengthCm: 35, widthCm: 25, heightCm: 5 };
    // 35 × 25 × 5 cm counts as 0.88 kg (÷ 5000) or 1.09 kg (÷ 4000): billed as 1 kg or 1.5 kg.
    expect(billedWeight(oldBox, 5000)).toEqual({ boxKg: 0.88, billedKg: 1 });
    expect(billedWeight(oldBox, 4000)).toEqual({ boxKg: 1.09, billedKg: 1.5 });
    // A slim box stays in the half-kilo band; a heavy silk saree is billed by its weight.
    expect(billedWeight({ weightGrams: 450, lengthCm: 30, widthCm: 20, heightCm: 4 }, 5000)).toEqual({
      boxKg: 0.48,
      billedKg: 0.5,
    });
    expect(billedWeight({ weightGrams: 1_100, lengthCm: 30, widthCm: 20, heightCm: 4 }, 5000).billedKg).toBe(1.5);
    // Exactly half a kilo stays half a kilo, and nothing is billed below it.
    expect(billedWeight({ weightGrams: 500, lengthCm: 10, widthCm: 10, heightCm: 1 }, 5000).billedKg).toBe(0.5);
    expect(billedWeight({ weightGrams: 80, lengthCm: 10, widthCm: 10, heightCm: 1 }, 5000).billedKg).toBe(0.5);
  });

  it("keeps the database's defaults and limits in step with the code and the API", () => {
    for (const [field, value] of Object.entries(DEFAULT_PARCEL)) {
      expect(migrationSql, field).toContain(`ADD COLUMN "${snake(field)}" INTEGER NOT NULL DEFAULT ${value}`);
    }
    for (const [field, { min, max }] of Object.entries(PARCEL_LIMITS)) {
      expect(migrationSql, field).toContain(`${snake(field)} BETWEEN ${min} AND ${max}`);
      expect(updateSettingsSchema.safeParse({ [field]: min }).success, `${field} min`).toBe(true);
      expect(updateSettingsSchema.safeParse({ [field]: max }).success, `${field} max`).toBe(true);
      expect(updateSettingsSchema.safeParse({ [field]: min - 1 }).success, `${field} below`).toBe(false);
      expect(updateSettingsSchema.safeParse({ [field]: max + 1 }).success, `${field} above`).toBe(false);
      expect(updateSettingsSchema.safeParse({ [field]: min + 0.5 }).success, `${field} fraction`).toBe(false);
    }
  });
});
