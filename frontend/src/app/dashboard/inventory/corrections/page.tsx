"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Loader2, Trash2 } from "lucide-react";
import { useI18n } from "@/hooks/use-i18n";
import { api } from "@/lib/api";
import { confirmAction } from "@/lib/confirm-action";
import { getFinishedStock } from "@/lib/inventory-api";
import { calendarDay } from "@/lib/date-range";
import { apiError, formatDate, formatKg, formatMoney, withSameDayConfirm } from "@/lib/materials-api";
import {
  deleteBatch,
  listBatches,
  listProducts,
  produce,
  productId as productIdOf,
  productName,
} from "@/lib/production-api";
import { listCustomers, type Customer } from "@/lib/sales-api";
import type { MessageKey } from "@/lib/i18n/messages";
import type { Product, ProductionBatch } from "@/types/production";
import { InventorySubnav } from "@/components/layout/inventory-subnav";
import { PartySearchSelect } from "@/components/party/party-search-select";
import { ProductSearchSelect } from "@/components/products/product-search-select";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const YEAR_END = "2026-12-31";

type Kind = "made" | "returned" | "rework";

const KIND_LABEL: Record<Kind, MessageKey> = {
  returned: "corr.kindReturned",
  rework: "corr.kindRework",
  made: "corr.kindMade",
};

type Claim = {
  _id: string;
  claimDate: string;
  refundAmount?: number;
  customer?: { name: string };
  items: Array<{ quantity: number; disposition: string; product?: { _id: string; name: string } }>;
};

type SoldPrice = { fromParty: boolean; partyName: string; date: string; unitPrice: number; weightKg: number };

type Row = {
  id: string;
  date: string;
  kind: Kind;
  product: string;
  quantity: number;
  party: string;
  credit: number;
  /** Pieces this correction adds to the 2026 closing stock. */
  added: Array<{ productId: string; name: string; quantity: number }>;
};

type StockLine = { productId: string; name: string; quantity: number };

const selectClass = "h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm dark:bg-input/30";

function catalogPrice(product: Product | undefined, weightKg: number) {
  const rate = Number(product?.pricePerKg) || 0;
  if (weightKg > 0 && rate > 0) return Math.round(weightKg * rate * 100) / 100;
  return Number(product?.sellingPrice) || 0;
}

export default function PreviousYearCorrectionsPage() {
  const { t } = useI18n();
  const [products, setProducts] = useState<Product[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [sold, setSold] = useState<SoldPrice | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [closing, setClosing] = useState<StockLine[]>([]);
  const [search, setSearch] = useState("");
  /** Product being corrected from its row in the stock table. */
  const [rowProduct, setRowProduct] = useState<{ id: string; name: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [kind, setKind] = useState<Kind>("returned");
  const [date, setDate] = useState(YEAR_END);
  const [productId, setProductId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [party, setParty] = useState("");
  const [weight, setWeight] = useState("");
  const [recovered, setRecovered] = useState("");
  const [price, setPrice] = useState("");

  const isReturn = kind !== "made";
  const qty = Math.max(0, Math.round(Number(quantity) || 0));
  const fullKg = Math.round(qty * (Number(weight) || 0) * 1000) / 1000;
  const credit = Math.round(qty * (Number(price) || 0) * 100) / 100;

  const loadRows = useCallback(async () => {
    const [batches, claimsRes] = await Promise.all([
      listBatches({ previousYear: "true", all: true }),
      api.get<{ claims: Claim[] }>("/claims", { params: { previousYear: "true" } }),
    ]);
    const made: Row[] = batches.map((b: ProductionBatch) => ({
      id: b._id,
      date: b.productionDate,
      kind: "made",
      product: productName(b.outputs?.[0]?.product),
      quantity: b.outputs?.[0]?.quantity || 0,
      party: "—",
      credit: 0,
      added: [
        {
          productId: productIdOf(b.outputs?.[0]?.product),
          name: productName(b.outputs?.[0]?.product),
          quantity: b.outputs?.[0]?.quantity || 0,
        },
      ],
    }));
    const returns: Row[] = claimsRes.data.claims.map((c) => ({
      id: c._id,
      date: c.claimDate,
      kind: c.items[0]?.disposition === "rework" ? "rework" : "returned",
      product: c.items.map((i) => i.product?.name || "—").join(", "),
      quantity: c.items.reduce((s, i) => s + i.quantity, 0),
      party: c.customer?.name || "—",
      credit: c.refundAmount || 0,
      // Melted pieces became metal again, so they are not in finished stock.
      added: c.items
        .filter((i) => i.disposition === "returned")
        .map((i) => ({
          productId: i.product?._id || "",
          name: i.product?.name || "—",
          quantity: i.quantity,
        })),
    }));
    setRows([...made, ...returns].sort((a, b) => b.date.localeCompare(a.date)));
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const [productData, customerData, stock] = await Promise.all([
          listProducts(),
          listCustomers({ active: "true" }),
          getFinishedStock({ asOf: YEAR_END }),
          loadRows(),
        ]);
        setClosing(stock.items);
        setProducts(productData);
        setCustomers(customerData);
      } catch (err) {
        toast.error(apiError(err, t("corr.loadFailed")));
      } finally {
        setLoading(false);
      }
    })();
  }, [loadRows, t]);

  useEffect(() => {
    let cancelled = false;
    setSold(null);
    if (!party || !productId) return;
    api
      .get<{ price: SoldPrice | null }>("/claims/previous-year-price", {
        params: { customer: party, product: productId },
      })
      .then(({ data }) => {
        if (!cancelled) setSold(data.price);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [party, productId]);

  // Fill weight and price from the 2026 sale, else from the product.
  useEffect(() => {
    const product = products.find((p) => p._id === productId);
    const kg = sold?.weightKg || Number(product?.weightKg) || 0;
    const unit = sold?.unitPrice || catalogPrice(product, kg);
    setWeight(kg ? String(kg) : "");
    setPrice(unit ? String(unit) : "");
  }, [productId, products, sold]);

  useEffect(() => {
    setRecovered(fullKg ? String(fullKg) : "");
  }, [fullKg]);

  // 2026 closing stock per product (all warehouses), with corrections on top.
  const byProduct = new Map<string, { name: string; recorded: number; added: number }>();
  const lineFor = (id: string, name: string) => {
    const line = byProduct.get(id) || { name, recorded: 0, added: 0 };
    byProduct.set(id, line);
    return line;
  };
  for (const s of closing) lineFor(String(s.productId), s.name).recorded += s.quantity;
  for (const row of rows) {
    for (const a of row.added) lineFor(a.productId, a.name).added += a.quantity;
  }
  const term = search.trim().toLowerCase();
  const stockLines = [...byProduct.entries()]
    .map(([id, line]) => ({ id, ...line, total: line.recorded + line.added }))
    .filter((line) => !term || line.name.toLowerCase().includes(term))
    .sort((a, b) => a.name.localeCompare(b.name));
  const sum = (key: "recorded" | "added" | "total") => stockLines.reduce((s, line) => s + line[key], 0);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!productId) return toast.error(t("claims.addProduct"));
    if (qty <= 0) return toast.error(t("corr.needQty"));
    if (isReturn && !party) return toast.error(t("claims.selectParty"));
    if (!date || date > YEAR_END) return toast.error(t("corr.needDate"));
    if (kind === "rework" && !(Number(weight) > 0)) return toast.error(t("claims.reworkHint"));

    setSaving(true);
    try {
      const { cancelled } = await withSameDayConfirm<unknown>((confirmDuplicate) =>
        kind === "made"
          ? produce({ productId, quantity: qty, productionDate: date, previousYear: true, confirmDuplicate })
          : api.post("/claims", {
              customer: party,
              claimDate: date,
              previousYear: true,
              confirmDuplicate,
              items: [
                {
                  product: productId,
                  quantity: qty,
                  weightKg: Number(weight) || undefined,
                  recoveredKg: kind === "rework" ? Number(recovered) || 0 : undefined,
                  unitPrice: Number(price) || 0,
                  refundAmount: credit,
                  disposition: kind,
                },
              ],
            })
      );
      if (cancelled) return;
      toast.success(t("corr.saved"));
      setProductId("");
      setQuantity("1");
      setRowProduct(null);
      await loadRows();
    } catch (err) {
      toast.error(apiError(err, t("corr.saveFailed")));
    } finally {
      setSaving(false);
    }
  }

  function openRow(id: string, name: string) {
    setProductId(id);
    setQuantity("1");
    setRowProduct({ id, name });
  }

  function closeRow() {
    if (saving) return;
    setRowProduct(null);
    setProductId("");
  }

  async function onDelete(row: Row) {
    if (!(await confirmAction({ title: t("corr.confirmDelete") }))) return;
    try {
      if (row.kind === "made") await deleteBatch(row.id);
      else await api.delete(`/claims/${row.id}`);
      toast.success(t("corr.deleted"));
      await loadRows();
    } catch (err) {
      toast.error(apiError(err, t("corr.saveFailed")));
    }
  }

  const correctionForm = (inRow: boolean) => (
    <form onSubmit={onSubmit} className={`grid grid-cols-1 gap-3 md:grid-cols-2 ${inRow ? "" : "xl:grid-cols-4"}`}>
      <div className="flex flex-col gap-1.5 md:col-span-2">
        <Label>{t("corr.what")}</Label>
        <select className={selectClass} value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
          {(Object.keys(KIND_LABEL) as Kind[]).map((k) => (
            <option key={k} value={k}>
              {t(KIND_LABEL[k])}
            </option>
          ))}
        </select>
        <p className="text-xs text-muted-foreground">{t(`corr.hint.${kind}` as MessageKey)}</p>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label>{t("claims.date")}</Label>
        <Input type="date" max={YEAR_END} value={date} onChange={(e) => setDate(e.target.value)} />
      </div>
      {isReturn ? (
        <div className="flex flex-col gap-1.5">
          <Label>{t("claims.party")}</Label>
          <PartySearchSelect parties={customers} value={party} onChange={setParty} />
        </div>
      ) : null}
      {inRow ? null : (
        <div className="flex flex-col gap-1.5 md:col-span-2">
          <Label>{t("claims.product")}</Label>
          <ProductSearchSelect
            products={products}
            value={productId}
            onChange={setProductId}
            placeholder={t("claims.select")}
            emptyLabel={t("claims.select")}
            showWeight
            showFamily
          />
        </div>
      )}
      <div className="flex flex-col gap-1.5">
        <Label>{t("claims.quantity")}</Label>
        <Input type="number" min={1} step={1} value={quantity} onChange={(e) => setQuantity(e.target.value)} />
      </div>
      {isReturn ? (
        <>
          <div className="flex flex-col gap-1.5">
            <Label>{t("claims.weight")}</Label>
            <Input type="number" min={0} step={0.01} value={weight} onChange={(e) => setWeight(e.target.value)} />
          </div>
          {kind === "rework" ? (
            <div className="flex flex-col gap-1.5">
              <Label>{t("corr.recovered")}</Label>
              <Input type="number" min={0} step={0.01} value={recovered} onChange={(e) => setRecovered(e.target.value)} />
              <p className="text-xs text-muted-foreground">{formatKg(fullKg)}</p>
            </div>
          ) : null}
          <div className="flex flex-col gap-1.5">
            <Label>{t("claims.calcPrice")}</Label>
            <Input type="number" min={0} step={0.01} value={price} onChange={(e) => setPrice(e.target.value)} />
            <p className="text-xs text-muted-foreground">
              {t("claims.partyCredit")}: {formatMoney(credit)}
            </p>
            {sold ? (
              <p className={sold.fromParty ? "text-xs text-muted-foreground" : "text-xs font-bold text-destructive"}>
                {sold.fromParty
                  ? `${t("corr.priceParty")} (${formatDate(sold.date)})`
                  : `${t("corr.priceOther")} ${sold.partyName} (${formatDate(sold.date)})`}
              </p>
            ) : party && productId && !price ? (
              <p className="text-xs font-bold text-destructive">{t("corr.priceNone")}</p>
            ) : null}
          </div>
        </>
      ) : null}
      <div className="col-span-full">
        <Button type="submit" disabled={saving || loading} className="gap-2">
          {saving ? <Loader2 className="size-4 animate-spin" /> : null}
          {t("corr.save")}
        </Button>
      </div>
    </form>
  );

  return (
    <div className="flex flex-col gap-6">
      <InventorySubnav />

      <Card>
        <CardHeader>
          <CardTitle className="text-nameplate text-sm">{t("corr.title")}</CardTitle>
          <CardDescription>{t("corr.desc")}</CardDescription>
        </CardHeader>
        <CardContent>
          {correctionForm(false)}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-nameplate text-sm">{t("corr.stock")}</CardTitle>
          <CardDescription>{t("corr.stockDesc")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <Input placeholder={t("corr.search")} value={search} onChange={(e) => setSearch(e.target.value)} />
          {loading ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <Table containerClassName="max-h-[28rem] overflow-auto">
              <TableHeader className="sticky top-0 z-10 bg-card">
                <TableRow>
                  <TableHead>{t("claims.product")}</TableHead>
                  <TableHead className="text-right">{t("corr.recorded")}</TableHead>
                  <TableHead className="text-right">{t("corr.added")}</TableHead>
                  <TableHead className="text-right">{t("corr.total")}</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {stockLines.map((line) => (
                  <TableRow key={line.id}>
                    <TableCell>{line.name}</TableCell>
                    <TableCell className="text-right">{line.recorded}</TableCell>
                    <TableCell className="text-right">{line.added || "—"}</TableCell>
                    <TableCell className={line.total < 0 ? "text-right text-destructive" : "text-right"}>
                      {line.total}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button type="button" variant="outline" size="sm" onClick={() => openRow(line.id, line.name)}>
                        {t("corr.fix")}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
                <TableRow>
                  <TableCell>{t("corr.total")}</TableCell>
                  <TableCell className="text-right">{sum("recorded")}</TableCell>
                  <TableCell className="text-right">{sum("added")}</TableCell>
                  <TableCell className="text-right">{sum("total")}</TableCell>
                  <TableCell />
                </TableRow>
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-nameplate text-sm">{t("corr.list")}</CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <Loader2 className="size-4 animate-spin" />
          ) : rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("corr.none")}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("claims.date")}</TableHead>
                  <TableHead>{t("corr.what")}</TableHead>
                  <TableHead>{t("claims.product")}</TableHead>
                  <TableHead className="text-right">{t("claims.quantity")}</TableHead>
                  <TableHead>{t("claims.party")}</TableHead>
                  <TableHead className="text-right">{t("claims.partyCredit")}</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell>{formatDate(calendarDay(row.date) || row.date)}</TableCell>
                    <TableCell>{t(KIND_LABEL[row.kind])}</TableCell>
                    <TableCell>{row.product}</TableCell>
                    <TableCell className="text-right">{row.quantity}</TableCell>
                    <TableCell>{row.party}</TableCell>
                    <TableCell className="text-right">{row.credit ? formatMoney(row.credit) : "—"}</TableCell>
                    <TableCell className="text-right">
                      <Button type="button" variant="ghost" size="icon-sm" aria-label={t("corr.confirmDelete")} onClick={() => onDelete(row)}>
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

      <Dialog open={rowProduct !== null} onOpenChange={(open) => !open && closeRow()}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{rowProduct?.name}</DialogTitle>
            <DialogDescription>{t("corr.desc")}</DialogDescription>
          </DialogHeader>
          {rowProduct ? correctionForm(true) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
