"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Loader2, Pencil, Trash2 } from "lucide-react";
import { useI18n } from "@/hooks/use-i18n";
import { confirmAction } from "@/lib/confirm-action";
import { calendarDay, todayInput } from "@/lib/date-range";
import { apiError, formatDate } from "@/lib/materials-api";
import { listProducts } from "@/lib/production-api";
import { deleteAddedStock, listAddedStock, saveAddedStock, type AddedStock } from "@/lib/added-stock-api";
import type { Product } from "@/types/production";
import { InventorySubnav } from "@/components/layout/inventory-subnav";
import { ProductSearchSelect } from "@/components/products/product-search-select";
import { FamilyToggle } from "@/components/products/family-toggle";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export default function AddStockPage() {
  const { t } = useI18n();
  const [products, setProducts] = useState<Product[]>([]);
  const [entries, setEntries] = useState<AddedStock[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [date, setDate] = useState(todayInput());
  const [productId, setProductId] = useState("");
  const [family, setFamily] = useState("hub");
  const [quantity, setQuantity] = useState("1");
  const [notes, setNotes] = useState("");

  const loadEntries = useCallback(async () => setEntries(await listAddedStock()), []);

  useEffect(() => {
    (async () => {
      try {
        const [productData] = await Promise.all([listProducts(), loadEntries()]);
        setProducts(productData);
      } catch (err) {
        toast.error(apiError(err, t("addStock.failed")));
      } finally {
        setLoading(false);
      }
    })();
  }, [loadEntries, t]);

  function reset() {
    setEditingId(null);
    setProductId("");
    setQuantity("1");
    setNotes("");
    setDate(todayInput());
  }

  function startEdit(entry: AddedStock) {
    setEditingId(entry._id);
    setProductId(entry.product?._id || "");
    setFamily(products.find((p) => p._id === entry.product?._id)?.family || "hub");
    setQuantity(String(entry.quantity));
    setNotes(entry.notes || "");
    setDate(calendarDay(entry.movementDate) || todayInput());
    document.getElementById("add-stock-form")?.scrollIntoView({ behavior: "smooth" });
  }

  function chooseFamily(next: string) {
    setFamily(next);
    setProductId("");
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!productId) return toast.error(t("claims.addProduct"));
    if (!(Number(quantity) >= 1)) return toast.error(t("corr.needQty"));
    setSaving(true);
    try {
      await saveAddedStock({ product: productId, quantity: Number(quantity), date, notes }, editingId);
      toast.success(t("addStock.saved"));
      reset();
      await loadEntries();
    } catch (err) {
      toast.error(apiError(err, t("addStock.failed")));
    } finally {
      setSaving(false);
    }
  }

  async function onDelete(entry: AddedStock) {
    if (!(await confirmAction({ title: t("addStock.confirmDelete") }))) return;
    try {
      await deleteAddedStock(entry._id);
      if (editingId === entry._id) reset();
      toast.success(t("addStock.deleted"));
      await loadEntries();
    } catch (err) {
      toast.error(apiError(err, t("addStock.failed")));
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <InventorySubnav />

      <Card id="add-stock-form" className={editingId ? "ring-2 ring-primary/50" : undefined}>
        <CardHeader>
          <CardTitle className="text-nameplate text-sm">
            {editingId ? t("addStock.edit") : t("addStock.title")}
          </CardTitle>
          <CardDescription>{t("addStock.desc")}</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={onSubmit} className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="col-span-full">
              <FamilyToggle products={products} value={family} onChange={chooseFamily} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>{t("claims.product")}</Label>
              <ProductSearchSelect
                products={products.filter((p) => p.family === family)}
                value={productId}
                onChange={setProductId}
                placeholder={t("claims.select")}
                emptyLabel={t("claims.select")}
                showWeight
                showFamily={false}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>{t("claims.quantity")}</Label>
              <Input type="number" min={1} step={1} value={quantity} onChange={(e) => setQuantity(e.target.value)} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>{t("claims.date")}</Label>
              <Input type="date" min="2027-01-01" value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>{t("addStock.note")}</Label>
              <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>
            <div className="col-span-full flex gap-2">
              <Button type="submit" disabled={saving || loading} className="gap-2">
                {saving ? <Loader2 className="size-4 animate-spin" /> : null}
                {editingId ? t("addStock.update") : t("addStock.title")}
              </Button>
              {editingId ? (
                <Button type="button" variant="outline" onClick={reset}>
                  {t("cus.cancel")}
                </Button>
              ) : null}
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-nameplate text-sm">{t("addStock.list")}</CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <Loader2 className="size-4 animate-spin" />
          ) : entries.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("addStock.none")}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("claims.date")}</TableHead>
                  <TableHead>{t("claims.product")}</TableHead>
                  <TableHead className="text-right">{t("claims.quantity")}</TableHead>
                  <TableHead>{t("addStock.note")}</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {entries.map((entry) => (
                  <TableRow key={entry._id}>
                    <TableCell>{formatDate(calendarDay(entry.movementDate) || entry.movementDate)}</TableCell>
                    <TableCell className="whitespace-normal">{entry.product?.name || "—"}</TableCell>
                    <TableCell className="text-right">{entry.quantity}</TableCell>
                    <TableCell className="whitespace-normal">{entry.notes || "—"}</TableCell>
                    <TableCell className="text-right">
                      <Button type="button" variant="ghost" size="icon-sm" aria-label={t("addStock.edit")} onClick={() => startEdit(entry)}>
                        <Pencil className="size-4" />
                      </Button>
                      <Button type="button" variant="ghost" size="icon-sm" aria-label={t("addStock.confirmDelete")} onClick={() => onDelete(entry)}>
                        <Trash2 className="size-4" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
