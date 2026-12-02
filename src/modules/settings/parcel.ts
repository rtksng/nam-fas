/**
 * The shop's usual parcel (client-safe): what one packed saree weighs and the box it goes in. The admin
 * sets it in Settings → Parcels; the shipment form starts from it, so the weight and size sent to the
 * courier match the packaging the shop really uses (couriers bill by the box size when it counts for
 * more than the weight, so a box that is too big costs money on every order).
 *
 * Stored as columns of the single business_settings row; `business_settings_parcel_chk` in the database
 * holds the same limits as {@link PARCEL_LIMITS}.
 */

export interface ParcelDefaults {
  /** One packed saree, packaging included (grams). */
  parcelWeightGrams: number;
  /** The box or courier bag for one saree (cm). */
  parcelLengthCm: number;
  parcelWidthCm: number;
  parcelHeightCm: number;
}

/** Limits of each value: the Zod schema and the database check use these exact numbers. */
export const PARCEL_LIMITS = {
  parcelWeightGrams: { min: 50, max: 5_000 },
  parcelLengthCm: { min: 5, max: 150 },
  parcelWidthCm: { min: 5, max: 150 },
  parcelHeightCm: { min: 1, max: 100 },
} as const;

/** What the shipment form used before this setting existed; also the database column defaults. */
export const DEFAULT_PARCEL: ParcelDefaults = {
  parcelWeightGrams: 500,
  parcelLengthCm: 35,
  parcelWidthCm: 25,
  parcelHeightCm: 5,
};

/** Each saree after the first adds this much height to the parcel. */
export const EXTRA_HEIGHT_PER_SAREE_CM = 3;

/** The parcel's values out of the business settings (or any object holding them). */
export function parcelDefaultsFrom(settings: ParcelDefaults): ParcelDefaults {
  return {
    parcelWeightGrams: settings.parcelWeightGrams,
    parcelLengthCm: settings.parcelLengthCm,
    parcelWidthCm: settings.parcelWidthCm,
    parcelHeightCm: settings.parcelHeightCm,
  };
}

/**
 * The parcel for an order of `units` sarees: the weight of each, the same box footprint, and a little more
 * height for each saree after the first. Capped at what a shipment may declare (50 kg, 300 cm).
 */
export function parcelFor(
  units: number,
  parcel: ParcelDefaults = DEFAULT_PARCEL,
): { weightGrams: number; lengthCm: number; widthCm: number; heightCm: number } {
  const count = Math.max(1, Math.floor(units));
  return {
    weightGrams: Math.min(50_000, parcel.parcelWeightGrams * count),
    lengthCm: parcel.parcelLengthCm,
    widthCm: parcel.parcelWidthCm,
    heightCm: Math.min(300, parcel.parcelHeightCm + EXTRA_HEIGHT_PER_SAREE_CM * (count - 1)),
  };
}

/** Couriers in India bill whole half-kilos: 0.61 kg is billed as 1 kg. */
const SLAB_KG = 0.5;

/**
 * What a courier bills a parcel as: the higher of its weight and its box size (length × width × height ÷
 * the divisor; most use 5000, Delhivery 4000 for surface), rounded up to the next half kilo.
 */
export function billedWeight(
  parcel: { weightGrams: number; lengthCm: number; widthCm: number; heightCm: number },
  divisor: number,
): { boxKg: number; billedKg: number } {
  const boxKg = (parcel.lengthCm * parcel.widthCm * parcel.heightCm) / divisor;
  const heavier = Math.max(parcel.weightGrams / 1000, boxKg);
  // A tiny tolerance so 0.5000000001 (floating point) stays in the 0.5 kg band.
  const billedKg = Math.max(SLAB_KG, Math.ceil(heavier / SLAB_KG - 1e-9) * SLAB_KG);
  return { boxKg: Math.round(boxKg * 100) / 100, billedKg };
}
