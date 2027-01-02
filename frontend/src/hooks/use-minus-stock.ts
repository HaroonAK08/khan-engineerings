"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { onDataChanged } from "@/lib/data-changed";
import { getFinishedStock } from "@/lib/inventory-api";

type Minus = { name: string; quantity: number };

/** Products whose finished stock is below zero, refreshed on navigation and writes. */
export function useMinusStock() {
  const pathname = usePathname();
  const [minus, setMinus] = useState<Minus[]>([]);
  const [version, setVersion] = useState(0);

  useEffect(() => onDataChanged(() => setVersion((v) => v + 1)), []);

  useEffect(() => {
    let cancelled = false;
    getFinishedStock()
      .then((stock) => {
        const totals = new Map<string, Minus>();
        for (const item of stock.items) {
          const row = totals.get(String(item.productId)) || { name: item.name, quantity: 0 };
          row.quantity += item.quantity;
          totals.set(String(item.productId), row);
        }
        if (!cancelled) {
          setMinus([...totals.values()].filter((r) => r.quantity < 0).sort((a, b) => a.quantity - b.quantity));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [pathname, version]);

  return minus;
}
