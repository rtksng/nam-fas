"use client";

import { Info } from "lucide-react";
import { useWatch, type Control } from "react-hook-form";

import { FormNumberField } from "@/components/forms/numeric-fields";
import { SectionCard } from "@/components/shared/section-card";
import { billedWeight, EXTRA_HEIGHT_PER_SAREE_CM, PARCEL_LIMITS } from "@/modules/settings/parcel";

import type { SettingsFormOutput, SettingsFormValues } from "./settings-form-model";

type SettingsControl = Control<SettingsFormValues, unknown, SettingsFormOutput>;

const range = (limits: { min: number; max: number }) => `${limits.min} – ${limits.max}`;
const kg = (value: number) => `${value.toLocaleString("en-IN", { maximumFractionDigits: 2 })} kg`;
const usable = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;

/**
 * Settings → Parcels: what one packed saree weighs and the box (or courier bag) it goes in. The shipment
 * form starts from these, and the line under them shows what a courier bills such a parcel as, so a box
 * that is too big is noticed before it costs money on every order.
 */
export function ParcelSection({ control }: { control: SettingsControl }) {
  const [weight, length, width, height] = useWatch({
    control,
    name: ["parcelWeightGrams", "parcelLengthCm", "parcelWidthCm", "parcelHeightCm"],
  });
  const parcel =
    usable(weight) && usable(length) && usable(width) && usable(height)
      ? { weightGrams: weight, lengthCm: length, widthCm: width, heightCm: height }
      : null;
  const usual = parcel ? billedWeight(parcel, 5000) : null;
  const surface = parcel ? billedWeight(parcel, 4000) : null;

  return (
    <SectionCard
      id="parcels"
      title="Parcels"
      description="The parcel you usually send one saree in. New shipments start with these values; you can change them on any parcel."
    >
      <div className="flex flex-col gap-5">
        <div className="grid grid-cols-1 gap-x-4 gap-y-5 sm:grid-cols-2 lg:grid-cols-4">
          <FormNumberField
            control={control}
            name="parcelWeightGrams"
            label="Weight of one packed saree"
            required
            suffix="g"
            requiredMessage="Enter the weight in grams, for example 600."
            placeholder={range(PARCEL_LIMITS.parcelWeightGrams)}
            description="With its packaging. Weigh one on a kitchen or parcel scale."
          />
          <FormNumberField
            control={control}
            name="parcelLengthCm"
            label="Box length"
            required
            suffix="cm"
            requiredMessage="Enter the length in cm."
            placeholder={range(PARCEL_LIMITS.parcelLengthCm)}
          />
          <FormNumberField
            control={control}
            name="parcelWidthCm"
            label="Box width"
            required
            suffix="cm"
            requiredMessage="Enter the width in cm."
            placeholder={range(PARCEL_LIMITS.parcelWidthCm)}
          />
          <FormNumberField
            control={control}
            name="parcelHeightCm"
            label="Box height"
            required
            suffix="cm"
            requiredMessage="Enter the height in cm."
            placeholder={range(PARCEL_LIMITS.parcelHeightCm)}
            description={`Each extra saree in an order adds its weight and ${EXTRA_HEIGHT_PER_SAREE_CM} cm.`}
          />
        </div>
        <div className="flex gap-3 rounded-lg border bg-muted/40 p-4 text-sm">
          <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <div className="flex flex-col gap-1.5">
            <p>
              Couriers bill the higher of the weight and the box size (length × width × height ÷ 5000; Delhivery divides
              by 4000 on its slower surface service), in half kilos.
            </p>
            {usual && surface ? (
              <p className="font-medium">
                This box counts as {kg(usual.boxKg)} ({kg(surface.boxKg)} on surface): one saree in it is billed as{" "}
                {kg(usual.billedKg)}
                {surface.billedKg !== usual.billedKg ? ` (${kg(surface.billedKg)} on surface)` : ""}.
              </p>
            ) : null}
            <p className="text-muted-foreground">
              A courier bag for everyday sarees (Delhivery bills bags by their weight up to 1 kg) or a slimmer box can
              cost less on every order: 30 × 20 × 4 cm stays within half a kilo (27 × 18 × 4 cm on surface).
            </p>
          </div>
        </div>
      </div>
    </SectionCard>
  );
}
