"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";
import { TriangleAlert } from "lucide-react";
import { useI18n } from "@/hooks/use-i18n";
import { getFinishedStock } from "@/lib/inventory-api";
import { VOICE_PRODUCE_PENDING_KEY } from "@/lib/voice/produce-bridge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

type Shortage = { productId: string; name: string; inStock: number; selling: number; short: number };

type CheckInput = {
  lines: Array<{ product: string; quantity: number }>;
  names: Array<{ _id: string; name: string }>;
  date: string;
  /** Pieces this builty already took from stock (when editing it). */
  alreadySold?: Array<{ product: string; quantity: number }>;
};

const addUp = (lines: Array<{ product: string; quantity: number }>) => {
  const map = new Map<string, number>();
  for (const l of lines) map.set(l.product, (map.get(l.product) || 0) + (Number(l.quantity) || 0));
  return map;
};

/**
 * Stops a sale that would put stock in minus until the user chooses to make the
 * pieces or to carry on anyway. `guard` resolves to whether to save the builty.
 */
export function useStockGuard() {
  const { t } = useI18n();
  const [shortages, setShortages] = useState<Shortage[] | null>(null);
  const pending = useRef<{ resolve: (go: boolean) => void; date: string } | null>(null);

  function finish(go: boolean) {
    const current = pending.current;
    pending.current = null;
    setShortages(null);
    current?.resolve(go);
  }

  async function guard({ lines, names, date, alreadySold = [] }: CheckInput) {
    const stock = await getFinishedStock();
    const have = addUp(stock.items.map((i) => ({ product: String(i.productId), quantity: i.quantity })));
    const back = addUp(alreadySold);
    const list: Shortage[] = [];
    for (const [productId, selling] of addUp(lines)) {
      const inStock = (have.get(productId) || 0) + (back.get(productId) || 0);
      const short = selling - Math.max(0, inStock);
      if (short <= 0) continue;
      const name = names.find((p) => p._id === productId)?.name || "—";
      list.push({ productId, name, inStock, selling, short });
    }
    if (list.length === 0) return true;
    return new Promise<boolean>((resolve) => {
      pending.current = { resolve, date };
      setShortages(list);
    });
  }

  /**
   * Opens the production screen, filled with the short pieces, in a new tab so
   * the builty being typed stays as it is. Saving it again re-checks the stock.
   */
  function openProduction() {
    if (!shortages || !pending.current) return;
    const { date } = pending.current;
    const items = shortages.map((row) => ({ productId: row.productId, quantity: row.short, productionDate: date }));
    // A new tab starts with a copy of sessionStorage, which the screen reads.
    sessionStorage.setItem(VOICE_PRODUCE_PENDING_KEY, JSON.stringify({ productionDate: date, items }));
    const tab = window.open("/dashboard/production/new", "_blank");
    if (tab) {
      sessionStorage.removeItem(VOICE_PRODUCE_PENDING_KEY);
      toast.info(t("stockGuard.saveAgain"));
    } else {
      window.location.assign("/dashboard/production/new");
    }
    finish(false);
  }

  const dialog = (
    <Dialog open={shortages !== null} onOpenChange={(open) => !open && finish(false)}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-destructive">
            <TriangleAlert className="size-5" />
            {t("stockGuard.title")}
          </DialogTitle>
          <DialogDescription>{t("stockGuard.desc")}</DialogDescription>
        </DialogHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("claims.product")}</TableHead>
              <TableHead className="text-right">{t("stockGuard.inStock")}</TableHead>
              <TableHead className="text-right">{t("stockGuard.selling")}</TableHead>
              <TableHead className="text-right">{t("stockGuard.short")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(shortages || []).map((row) => (
              <TableRow key={row.productId}>
                <TableCell className="whitespace-normal">{row.name}</TableCell>
                <TableCell className="text-right">{row.inStock}</TableCell>
                <TableCell className="text-right">{row.selling}</TableCell>
                <TableCell className="text-right text-destructive">{row.short}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="destructive" onClick={() => finish(true)}>
            {t("stockGuard.continue")}
          </Button>
          <Button type="button" onClick={openProduction}>
            {t("stockGuard.create")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );

  return { guard, dialog };
}
