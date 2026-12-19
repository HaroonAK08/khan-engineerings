"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Loader2, Trash2 } from "lucide-react";
import { apiError, formatKg, formatMoney } from "@/lib/materials-api";
import {
  createWastageSale,
  deleteWastageSale,
  listBatches,
  listWastageSales,
  type WastageSale,
} from "@/lib/production-api";
import type { ProductionBatch } from "@/types/production";
import { todayInput } from "@/lib/date-range";
import { confirmAction } from "@/lib/confirm-action";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

function shortDate(value: string) {
  return new Date(value).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}
function productName(product: unknown) {
  if (!product) return "Unknown product";
  if (typeof product === "string") return product;
  return (product as { name?: string }).name || "Unknown product";
}

function batchProductLines(batch: ProductionBatch) {
  if (batch.outputs?.length) {
    return batch.outputs.map(
      (o) => `${productName(o.product)} × ${o.quantity}`,
    );
  }
  if (batch.product)
    return [`${productName(batch.product)} × ${batch.goodUnits || 0}`];
  return ["—"];
}

export default function WastageSoldPage() {
  const [sales, setSales] = useState<WastageSale[]>([]);
  const [batches, setBatches] = useState<ProductionBatch[]>([]);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [saleDate, setSaleDate] = useState(todayInput());
  const [quantity, setQuantity] = useState("");
  const [amount, setAmount] = useState("");
  const [pricePerKg, setPricePerKg] = useState("");
  const [lastPriceInput, setLastPriceInput] = useState<"amount" | "perKg">(
    "amount",
  );
  const [notes, setNotes] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [wastage, production] = await Promise.all([
        listWastageSales({
          dateFrom: dateFrom || undefined,
          dateTo: dateTo || undefined,
        }),
        listBatches({
          dateFrom: dateFrom || undefined,
          dateTo: dateTo || undefined,
          all: true,
        }),
      ]);
      setSales(wastage);
      setBatches(production);
    } catch (err) {
      toast.error(
        apiError(err, "Could not load wastage and production history."),
      );
    } finally {
      setLoading(false);
    }
  }, [dateFrom, dateTo]);

  useEffect(() => {
    void load();
  }, [load]);

  const totalQty = useMemo(
    () => sales.reduce((sum, row) => sum + row.quantityKg, 0),
    [sales],
  );
  const totalAmount = useMemo(
    () => sales.reduce((sum, row) => sum + row.amount, 0),
    [sales],
  );
  const activityRows = useMemo(() => {
    const map = new Map<
      string,
      { date: string; sales: WastageSale[]; batches: ProductionBatch[] }
    >();
    const saleDates = [
      ...new Set(sales.map((sale) => sale.saleDate.slice(0, 10))),
    ].sort();
    for (const sale of sales) {
      const key = sale.saleDate.slice(0, 10);
      const row = map.get(key) || {
        date: sale.saleDate,
        sales: [],
        batches: [],
      };
      row.sales.push(sale);
      map.set(key, row);
    }
    for (const batch of batches) {
      const productionDate = batch.productionDate.slice(0, 10);
      const ownerDate = saleDates
        .filter((saleDate) => saleDate < productionDate)
        .at(-1);
      if (!ownerDate) continue;
      const row = map.get(ownerDate);
      if (row) row.batches.push(batch);
    }
    return [...map.values()].sort((a, b) => b.date.localeCompare(a.date));
  }, [sales, batches]);

  const activityLines = useMemo(
    () =>
      activityRows.map((row) => ({
        key: row.date,
        date: row.date,
        wastage: row.sales.length
          ? row.sales
              .map(
                (sale) =>
                  `${formatKg(sale.quantityKg)} kg · ${formatMoney(sale.amount)}`,
              )
              .join("  |  ")
          : "—",
        products: row.batches.flatMap((batch) =>
          batchProductLines(batch).map(
            (product) => `${shortDate(batch.productionDate)} — ${product}`,
          ),
        ),
        isWastage: row.sales.length > 0,
      })),
    [activityRows],
  );

  async function save() {
    const qty = Number(quantity);
    const price = Number(amount);
    const rate = Number(pricePerKg);
    const hasAmount = Number.isFinite(price) && price >= 0 && amount !== "";
    const hasRate = Number.isFinite(rate) && rate >= 0 && pricePerKg !== "";
    if (
      !saleDate ||
      !Number.isFinite(qty) ||
      qty <= 0 ||
      (!hasAmount && !hasRate)
    ) {
      toast.error(
        "Enter a date, quantity greater than 0, and either price per kg or total amount.",
      );
      return;
    }
    setSaving(true);
    try {
      await createWastageSale({
        saleDate,
        quantityKg: qty,
        ...(hasAmount ? { amount: price } : { pricePerKg: rate }),
        notes: notes.trim() || undefined,
      });
      toast.success("Wastage sale recorded.");
      setQuantity("");
      setAmount("");
      setPricePerKg("");
      setLastPriceInput("amount");
      setNotes("");
      await load();
    } catch (err) {
      toast.error(apiError(err, "Could not record wastage sale."));
    } finally {
      setSaving(false);
    }
  }

  async function remove(row: WastageSale) {
    if (!(await confirmAction({ title: "Delete this wastage-sale record?" })))
      return;
    try {
      await deleteWastageSale(row._id);
      toast.success("Wastage sale deleted.");
      await load();
    } catch (err) {
      toast.error(apiError(err, "Could not delete wastage sale."));
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-nameplate text-xl">Wastage Sold</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Record wastage sold separately. It does not change stock, production
          cost, or any other totals.
        </p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle className="text-nameplate text-sm">
            Record wastage sold
          </CardTitle>
          <CardDescription>
            Only this wastage-sale register is affected.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="grid gap-1.5">
            <Label>Date</Label>
            <Input
              type="date"
              value={saleDate}
              onChange={(e) => setSaleDate(e.target.value)}
            />
          </div>
          <div className="grid gap-1.5">
            <Label>Quantity (kg)</Label>
            <Input
              type="number"
              min={0}
              step="0.001"
              value={quantity}
              onChange={(e) => {
                const next = e.target.value;
                setQuantity(next);
                const qty = Number(next);
                if (!Number.isFinite(qty) || qty <= 0) return;
                if (lastPriceInput === "perKg" && pricePerKg !== "") {
                  setAmount((qty * Number(pricePerKg)).toFixed(2));
                } else if (amount !== "") {
                  setPricePerKg((Number(amount) / qty).toFixed(2));
                }
              }}
            />
          </div>
          <div className="grid gap-1.5">
            <Label>Total amount</Label>
            <Input
              type="number"
              min={0}
              step="0.01"
              value={amount}
              onChange={(e) => {
                const next = e.target.value;
                setAmount(next);
                setLastPriceInput("amount");
                const qty = Number(quantity);
                const total = Number(next);
                if (Number.isFinite(qty) && qty > 0 && Number.isFinite(total)) {
                  setPricePerKg((total / qty).toFixed(2));
                }
              }}
              placeholder="Enter total amount"
            />
          </div>
          <div className="grid gap-1.5">
            <Label>Amount per kg</Label>
            <Input
              type="number"
              min={0}
              step="0.01"
              value={pricePerKg}
              onChange={(e) => {
                const next = e.target.value;
                setPricePerKg(next);
                setLastPriceInput("perKg");
                const qty = Number(quantity);
                const rate = Number(next);
                if (Number.isFinite(qty) && qty > 0 && Number.isFinite(rate)) {
                  setAmount((qty * rate).toFixed(2));
                }
              }}
              placeholder="Enter price per kg"
            />
          </div>
          <div className="grid gap-1.5">
            <Label>Notes</Label>
            <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
          <div className="flex items-end">
            <Button
              type="button"
              className="w-full"
              disabled={saving}
              onClick={() => void save()}
            >
              {saving ? <Loader2 className="size-4 animate-spin" /> : null}Save
            </Button>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardContent className="grid gap-3 p-4 sm:grid-cols-4">
          <div>
            <Label>From</Label>
            <Input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
            />
          </div>
          <div>
            <Label>To</Label>
            <Input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
            />
          </div>
          <div>
            <Label>Total quantity sold</Label>
            <p className="font-data mt-2 text-xl">{formatKg(totalQty)} kg</p>
          </div>
          <div>
            <Label>Total sale amount</Label>
            <p className="font-data mt-2 text-xl text-emerald-700 dark:text-emerald-400">
              {formatMoney(totalAmount)}
            </p>
          </div>
        </CardContent>
      </Card>
      {loading ? (
        <div className="flex justify-center py-16">
          <Loader2 className="size-7 animate-spin text-primary" />
        </div>
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle className="text-nameplate text-sm">
                Wastage sale history
              </CardTitle>
            </CardHeader>
            <CardContent className="px-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Quantity</TableHead>
                    <TableHead>Price / kg</TableHead>
                    <TableHead>Amount</TableHead>
                    <TableHead>Notes</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sales.length ? (
                    sales.map((row) => (
                      <TableRow key={row._id}>
                        <TableCell className="font-data">
                          {shortDate(row.saleDate)}
                        </TableCell>
                        <TableCell className="font-data">
                          {formatKg(row.quantityKg)} kg
                        </TableCell>
                        <TableCell className="font-data">
                          {formatMoney(row.pricePerKg)}
                        </TableCell>
                        <TableCell className="font-data font-semibold">
                          {formatMoney(row.amount)}
                        </TableCell>
                        <TableCell>{row.notes || "—"}</TableCell>
                        <TableCell className="text-end">
                          <Button
                            type="button"
                            size="icon-sm"
                            variant="destructive"
                            onClick={() => void remove(row)}
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))
                  ) : (
                    <TableRow>
                      <TableCell
                        colSpan={6}
                        className="py-10 text-center text-muted-foreground"
                      >
                        No wastage sales in this period.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
                <TableFooter>
                  <TableRow>
                    <TableCell className="font-semibold">Total</TableCell>
                    <TableCell className="font-data font-semibold">
                      {formatKg(totalQty)} kg
                    </TableCell>
                    <TableCell />
                    <TableCell className="font-data font-semibold">
                      {formatMoney(totalAmount)}
                    </TableCell>
                    <TableCell colSpan={2} />
                  </TableRow>
                </TableFooter>
              </Table>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="text-nameplate text-sm">
                Wastage and production by date
              </CardTitle>
              <CardDescription>
                One row per wastage period. Each product includes its actual
                manufacturing date, so you can distinguish the period owner from
                the production date.
              </CardDescription>
            </CardHeader>
            <CardContent className="px-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Wastage sold</TableHead>
                    <TableHead>Products manufactured</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {activityLines.length ? (
                    activityLines.map((line) => (
                      <Fragment key={line.key}>
                        <TableRow
                          className={
                            line.isWastage
                              ? "bg-emerald-100 hover:bg-emerald-100/90 dark:bg-emerald-900/40 dark:hover:bg-emerald-900/50"
                              : undefined
                          }
                        >
                          <TableCell className="font-data whitespace-nowrap align-middle">
                            {shortDate(line.date)}
                          </TableCell>
                          <TableCell className="font-data font-medium align-middle">
                            {line.wastage}
                          </TableCell>
                          <TableCell className="text-muted-foreground">
                            {line.products.length ? "See products below" : "—"}
                          </TableCell>
                        </TableRow>
                        {line.products.length ? (
                          <TableRow>
                            <TableCell
                              colSpan={3}
                              className="bg-background px-6 py-3"
                            >
                              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                                {line.products.map((product, productIndex) => (
                                  <div
                                    key={`${line.key}-${productIndex}-${product}`}
                                    className="rounded-md border border-border bg-card px-3 py-2 font-medium"
                                  >
                                    {product}
                                  </div>
                                ))}
                              </div>
                            </TableCell>
                          </TableRow>
                        ) : null}
                      </Fragment>
                    ))
                  ) : (
                    <TableRow>
                      <TableCell
                        colSpan={3}
                        className="py-10 text-center text-muted-foreground"
                      >
                        No wastage sales or production in this period.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
