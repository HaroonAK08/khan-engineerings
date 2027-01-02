"use client";

import { useI18n } from "@/hooks/use-i18n";
import type { Product } from "@/types/production";
import { Button } from "@/components/ui/button";

/** Hub / Drum buttons. "Other" only shows if such products exist, so they stay reachable. */
export function FamilyToggle({
  products,
  value,
  onChange,
}: {
  products: Product[];
  value: string;
  onChange: (family: "hub" | "drum" | "other") => void;
}) {
  const { t } = useI18n();
  const families = ["hub", "drum", "other"] as const;

  return (
    <div className="flex gap-2">
      {families
        .filter((f) => f !== "other" || products.some((p) => p.family === "other"))
        .map((f) => (
          <Button
            key={f}
            type="button"
            variant={value === f ? "default" : "outline"}
            aria-pressed={value === f}
            className="min-w-28"
            onClick={() => onChange(f)}
          >
            {t(`prod.${f}`)}
          </Button>
        ))}
    </div>
  );
}
