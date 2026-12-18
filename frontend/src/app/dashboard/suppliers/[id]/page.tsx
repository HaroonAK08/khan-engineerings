"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { toast } from "sonner";
import { ArrowLeft, Loader2 } from "lucide-react";
import {
  apiError,
  createPurchase,
  formatMoney,
  getLedger,
  getSupplier,
  recordAdjustment,
  recordPayment,
  withSameDayConfirm,
} from "@/lib/materials-api";
import type { LedgerEntry, Supplier } from "@/types/materials";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SupplierHistoryCalendar } from "@/components/suppliers/supplier-history-calendar";
import { PartyPendingByMonth } from "@/components/party/party-pending-by-month";
import {
  LedgerKindToggle,
  type LedgerEntryKind,
} from "@/components/party/ledger-kind-toggle";
import { useI18n } from "@/hooks/use-i18n";
import { usePersistedDateRange } from "@/hooks/use-persisted-date-range";
import { todayInput } from "@/lib/date-range";
import { computePeriodPending, prefixPendingParty } from "@/lib/party-pending";

function isInternalNote(notes: string) {
  return /^sup-[a-z0-9-]+$/i.test(notes.trim());
}

function roundMoney(n: number) {
  return Math.round(n * 100) / 100;
}

export default function SupplierDetailPage() {
  const { t, isUrdu } = useI18n();
  const params = useParams();
  const id = String(params.id);
  const [supplier, setSupplier] = useState<Supplier | null>(null);
  const [balance, setBalance] = useState(0);
  const [stats, setStats] = useState({
    purchaseCount: 0,
    totalPurchases: 0,
    totalPaid: 0,
    totalDue: 0,
    totalDiscount: 0,
    discountedPurchases: 0,
  });
  const [entries, setEntries] = useState<LedgerEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const { dateFrom, dateTo, setDateFrom, setDateTo } = usePersistedDateRange();
  const periodPending = useMemo(
    () =>
      prefixPendingParty(
        computePeriodPending(entries, dateFrom, dateTo),
        supplier?.name || "",
        `/dashboard/suppliers/${id}`,
      ),
    [entries, dateFrom, dateTo, supplier?.name, id],
  );

  const [showPurchaseForm, setShowPurchaseForm] = useState(false);
  const [purchaseMaterial, setPurchaseMaterial] = useState<"scrap" | "daig">(
    "scrap",
  );
  const [purchaseQty, setPurchaseQty] = useState("");
  const [purchaseRate, setPurchaseRate] = useState("");
  const [purchaseDate, setPurchaseDate] = useState(todayInput());
  const [purchaseDiscount, setPurchaseDiscount] = useState("");
  const [purchaseDiscountBasis, setPurchaseDiscountBasis] = useState<
    "total" | "per_kg"
  >("total");
  const [purchaseDiscountType, setPurchaseDiscountType] = useState<
    "cash" | "advance"
  >("cash");
  const [purchaseNotes, setPurchaseNotes] = useState("");
  const [savingPurchase, setSavingPurchase] = useState(false);

  const [showPendingForm, setShowPendingForm] = useState(false);
  const [pendingAmount, setPendingAmount] = useState("");
  const [pendingDate, setPendingDate] = useState(todayInput());
  const [pendingNotes, setPendingNotes] = useState("");
  const [savingPending, setSavingPending] = useState(false);

  const [showPay, setShowPay] = useState(false);
  const [payKind, setPayKind] = useState<LedgerEntryKind>("payment");
  const [payAmount, setPayAmount] = useState("");
  const [payDate, setPayDate] = useState(todayInput());
  const [payNotes, setPayNotes] = useState("");
  const [savingPay, setSavingPay] = useState(false);

  const load = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!opts?.silent) setLoading(true);
      try {
        const [detail, ledger] = await Promise.all([
          getSupplier(id),
          getLedger(id),
        ]);
        setSupplier(detail.supplier);
        setEntries(ledger.entries);
        setBalance(detail.balance ?? ledger.balance);
        setStats({
          purchaseCount: detail.stats?.purchaseCount || 0,
          totalPurchases: detail.stats?.totalPurchases || 0,
          totalPaid: detail.stats?.totalPaid || 0,
          totalDue:
            detail.stats?.totalDue ??
            (detail.previousPending || 0) + (detail.stats?.totalPurchases || 0),
          totalDiscount: detail.stats?.totalDiscount || 0,
          discountedPurchases: detail.stats?.discountedPurchases || 0,
        });
      } catch (err) {
        toast.error(apiError(err, t("supplierDetail.loadFailed")));
      } finally {
        if (!opts?.silent) setLoading(false);
      }
    },
    [id, t],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const purchaseTotal = (() => {
    const qty = Math.round(Number(purchaseQty));
    const rate = Number(purchaseRate);
    if (
      !Number.isFinite(qty) ||
      qty <= 0 ||
      !Number.isFinite(rate) ||
      rate <= 0
    )
      return 0;
    return roundMoney(qty * rate);
  })();
  const purchaseDiscountValue =
    purchaseDiscountBasis === "per_kg"
      ? roundMoney(
          (Number(purchaseDiscount) || 0) *
            Math.round(Number(purchaseQty) || 0),
        )
      : roundMoney(Number(purchaseDiscount) || 0);
  const purchaseNetTotal = roundMoney(
    Math.max(0, purchaseTotal - purchaseDiscountValue),
  );

  async function onAddPurchase() {
    const qty = Math.round(Number(purchaseQty));
    const rate = Number(purchaseRate);
    if (!Number.isFinite(qty) || qty <= 0) {
      toast.error(t("purchases.enterQty"));
      return;
    }
    if (!Number.isFinite(rate) || rate <= 0) {
      toast.error(t("purchases.enterRate"));
      return;
    }
    if (!purchaseDate) {
      toast.error(t("supplierDetail.pickDate"));
      return;
    }
    setSavingPurchase(true);
    try {
      const total = roundMoney(qty * rate);
      const body = {
        supplier: id,
        materialType: purchaseMaterial,
        quantityKg: qty,
        ratePerKg: rate,
        totalAmount: total,
        discountAmount: purchaseDiscountValue,
        discountBasis: purchaseDiscountBasis,
        discountPerKg:
          purchaseDiscountBasis === "per_kg"
            ? Number(purchaseDiscount) || 0
            : 0,
        discountType:
          purchaseDiscountValue > 0 ? purchaseDiscountType : undefined,
        discountNotes:
          purchaseDiscountValue > 0
            ? `${purchaseDiscountType} payment discount`
            : undefined,
        purchaseDate,
        notes: purchaseNotes.trim() || undefined,
        freightAmount: 0,
        amountPaid: 0,
      };
      const { result: purchase, cancelled } = await withSameDayConfirm(
        (confirmDuplicate) => createPurchase({ ...body, confirmDuplicate }),
      );
      if (cancelled || !purchase) return;
      toast.success(t("purchases.saved"));
      setPurchaseQty("");
      setPurchaseRate("");
      setPurchaseDiscount("");
      setPurchaseDiscountBasis("total");
      setPurchaseNotes("");
      setPurchaseDate(todayInput());
      setShowPurchaseForm(false);
      await load({ silent: true });
    } catch (err) {
      toast.error(apiError(err, t("supplierDetail.purchaseFailed")));
    } finally {
      setSavingPurchase(false);
    }
  }

  async function onAddPreviousPending() {
    const amount = Number(pendingAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      toast.error(t("supplierDetail.enterAmount"));
      return;
    }
    if (!pendingDate) {
      toast.error(t("supplierDetail.pickDate"));
      return;
    }
    setSavingPending(true);
    try {
      await recordAdjustment(id, {
        amount,
        entryDate: pendingDate,
        notes: pendingNotes.trim() || "Previous pending",
      });
      toast.success(t("supplierDetail.previousPendingRecorded"));
      setPendingAmount("");
      setPendingNotes("");
      setPendingDate(todayInput());
      setShowPendingForm(false);
      await load({ silent: true });
    } catch (err) {
      toast.error(apiError(err, t("supplierDetail.previousPendingFailed")));
    } finally {
      setSavingPending(false);
    }
  }

  async function onPay() {
    const amount = Number(payAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      toast.error(t("supplierDetail.enterAmount"));
      return;
    }
    if (!payDate) {
      toast.error(t("supplierDetail.pickDate"));
      return;
    }
    setSavingPay(true);
    try {
      if (payKind === "previous_pending") {
        await recordAdjustment(id, {
          amount,
          entryDate: payDate,
          notes: payNotes.trim() || "Previous pending",
        });
        toast.success(t("supplierDetail.previousPendingRecorded"));
      } else {
        const body = {
          amount,
          entryDate: payDate,
          notes: payNotes.trim() || undefined,
        };
        const { cancelled } = await withSameDayConfirm((confirmDuplicate) =>
          recordPayment(id, { ...body, confirmDuplicate }),
        );
        if (cancelled) return;
        toast.success(t("supplierDetail.paymentRecorded"));
      }
      setPayAmount("");
      setPayNotes("");
      setPayDate(todayInput());
      setPayKind("payment");
      setShowPay(false);
      await load({ silent: true });
    } catch (err) {
      toast.error(
        apiError(
          err,
          payKind === "previous_pending"
            ? t("supplierDetail.previousPendingFailed")
            : t("supplierDetail.paymentFailed"),
        ),
      );
    } finally {
      setSavingPay(false);
    }
  }

  function actionButtonClass(active: boolean) {
    return active
      ? "h-auto min-h-11 whitespace-normal border-2 border-primary bg-card px-3 py-2 text-center font-semibold text-primary shadow-sm hover:bg-primary/10"
      : "h-auto min-h-11 whitespace-normal border border-transparent bg-primary px-3 py-2 text-center font-semibold text-primary-foreground shadow-sm hover:bg-primary/80";
  }

  function openSupplierAction(next: "pending" | "payment") {
    setShowPurchaseForm(false);
    if (next === "pending") {
      setShowPay(false);
      setShowPendingForm((open) => !open);
      return;
    }
    setShowPendingForm(false);
    if (!showPay) {
      setPayKind("payment");
      setPayAmount(balance > 0 ? String(balance) : "");
    }
    setShowPay((open) => !open);
  }

  if (loading) {
    return (
      <div className="flex justify-center py-20">
        <Loader2 className="size-6 animate-spin text-primary" />
      </div>
    );
  }

  if (!supplier) {
    return (
      <div className="flex flex-col items-center gap-3 py-20">
        <p className="text-sm text-muted-foreground">
          {t("supplierDetail.notFound")}
        </p>
        <Link
          href="/dashboard/suppliers"
          className="inline-flex h-8 items-center rounded-lg border border-border px-3 text-sm hover:bg-muted"
        >
          {t("supplierDetail.backToSuppliers")}
        </Link>
      </div>
    );
  }

  const displayName =
    isUrdu && supplier.nameUr?.trim() ? supplier.nameUr.trim() : supplier.name;
  const publicNotes =
    supplier.notes && !isInternalNote(supplier.notes) ? supplier.notes : "";

  return (
    <div className="flex w-full flex-col gap-6">
      <div>
        <Link
          href="/dashboard/suppliers"
          className="mb-3 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-3" />
          {t("supplierDetail.backToSuppliers")}
        </Link>
        <h1
          className="text-nameplate text-xl"
          dir={isUrdu && supplier.nameUr?.trim() ? "rtl" : undefined}
        >
          {displayName}
        </h1>
        {supplier.phone ? (
          <p className="font-data mt-1 text-sm text-muted-foreground">
            {supplier.phone}
          </p>
        ) : null}
        {publicNotes ? (
          <p className="mt-1 text-sm text-muted-foreground">{publicNotes}</p>
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          {
            label: t("supplierDetail.totalDue"),
            value: formatMoney(stats.totalDue),
            hint: "",
          },
          {
            label: t("supplierDetail.paid"),
            value: formatMoney(stats.totalPaid),
            hint: "",
          },
          {
            label:
              balance < 0
                ? t("supplierDetail.advance")
                : t("supplierDetail.paymentLeft"),
            value: formatMoney(Math.abs(balance)),
            hint: "",
          },
          {
            label: "Discount received",
            value: formatMoney(stats.totalDiscount),
            hint:
              stats.discountedPurchases > 0
                ? `Across ${stats.discountedPurchases} purchase${stats.discountedPurchases === 1 ? "" : "s"}`
                : "No discounts yet",
            discount: true,
          },
        ].map((s) => (
          <Card key={s.label} className="py-0">
            <CardContent className="p-4">
              <p className="font-data text-[10px] tracking-[0.12em] text-muted-foreground uppercase">
                {s.label}
              </p>
              <p
                className={`font-data mt-1 text-xl ${
                  "discount" in s && s.discount && stats.totalDiscount > 0
                    ? "text-emerald-700 dark:text-emerald-400"
                    : ""
                }`}
              >
                {s.value}
              </p>
              {s.hint ? (
                <p className="mt-0.5 text-xs text-muted-foreground">{s.hint}</p>
              ) : null}
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <Button
          type="button"
          className={actionButtonClass(showPendingForm)}
          onClick={() => openSupplierAction("pending")}
        >
          {t("supplierDetail.addPreviousPending")}
        </Button>
        <Button
          type="button"
          className={actionButtonClass(showPay)}
          onClick={() => openSupplierAction("payment")}
        >
          {t("supplierDetail.addPayment")}
        </Button>
      </div>

      {showPendingForm ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-nameplate text-sm">
              {t("supplierDetail.addPreviousPending")}
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="flex flex-col gap-1.5">
                <Label>{t("common.amount")}</Label>
                <Input
                  type="number"
                  step="0.01"
                  min={0}
                  value={pendingAmount}
                  onChange={(e) => setPendingAmount(e.target.value)}
                  placeholder="0"
                  autoFocus
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label>{t("common.date")}</Label>
                <Input
                  type="date"
                  value={pendingDate}
                  onChange={(e) => setPendingDate(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label>{t("common.notes")}</Label>
                <Input
                  value={pendingNotes}
                  onChange={(e) => setPendingNotes(e.target.value)}
                />
              </div>
            </div>
            <Button
              type="button"
              className="mt-3 gap-2"
              disabled={savingPending}
              onClick={() => void onAddPreviousPending()}
            >
              {savingPending ? (
                <Loader2 className="size-4 animate-spin" />
              ) : null}
              {t("common.save")}
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {showPay ? (
        <Card>
          <CardHeader>
            <div>
              <CardTitle className="text-nameplate text-sm">
                {t("supplierDetail.recordPayment")}
              </CardTitle>
              <p className="mt-1 text-sm text-muted-foreground">
                {t("supplierDetail.recordPaymentDesc")}
              </p>
            </div>
          </CardHeader>
          <CardContent className="pt-0">
            <div className="mb-3 flex flex-col gap-1.5">
              <Label>{t("supplierDetail.entryKind")}</Label>
              <LedgerKindToggle
                value={payKind}
                onChange={setPayKind}
                paymentLabel={t("supplierDetail.kindPayment")}
                pendingLabel={t("supplierDetail.kindPreviousPending")}
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="flex flex-col gap-1.5">
                <Label>{t("common.amount")}</Label>
                <Input
                  type="number"
                  step="0.01"
                  min={0}
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                  autoFocus
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label>{t("common.date")}</Label>
                <Input
                  type="date"
                  value={payDate}
                  onChange={(e) => setPayDate(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label>{t("common.notes")}</Label>
                <Input
                  value={payNotes}
                  onChange={(e) => setPayNotes(e.target.value)}
                />
              </div>
            </div>
            <Button
              type="button"
              className="mt-3 gap-2"
              disabled={savingPay}
              onClick={() => void onPay()}
            >
              {savingPay ? <Loader2 className="size-4 animate-spin" /> : null}
              {t("supplierDetail.submitPayment")}
            </Button>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="text-nameplate text-sm">
              {t("supplierDetail.addInventory")}
            </CardTitle>
            <p className="mt-1 text-sm text-muted-foreground">
              {t("supplierDetail.addInventoryDesc")}
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setShowPurchaseForm((v) => !v);
              setShowPendingForm(false);
              setShowPay(false);
            }}
          >
            {showPurchaseForm
              ? t("common.cancel")
              : t("supplierDetail.addInventory")}
          </Button>
        </CardHeader>
        {showPurchaseForm ? (
          <CardContent className="pt-0">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="flex flex-col gap-1.5">
                <Label>{t("purchases.material")}</Label>
                <select
                  className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                  value={purchaseMaterial}
                  onChange={(e) =>
                    setPurchaseMaterial(e.target.value as "scrap" | "daig")
                  }
                >
                  <option value="scrap">{t("prod.scrap")}</option>
                  <option value="daig">{t("prod.daig")}</option>
                </select>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label>{t("purchases.quantityKg")}</Label>
                <Input
                  type="number"
                  min={1}
                  step={1}
                  value={purchaseQty}
                  onChange={(e) => setPurchaseQty(e.target.value)}
                  placeholder="0"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label>{t("purchases.ratePerKg")}</Label>
                <Input
                  type="number"
                  min={0}
                  step="0.01"
                  value={purchaseRate}
                  onChange={(e) => setPurchaseRate(e.target.value)}
                  placeholder="0"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label>
                  Discount{" "}
                  {purchaseDiscountBasis === "per_kg" ? "per kg" : "amount"}
                </Label>
                <Input
                  type="number"
                  min={0}
                  step="0.01"
                  value={purchaseDiscount}
                  onChange={(e) => setPurchaseDiscount(e.target.value)}
                  placeholder="0"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label>Discount basis</Label>
                <select
                  className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                  value={purchaseDiscountBasis}
                  onChange={(e) =>
                    setPurchaseDiscountBasis(
                      e.target.value as "total" | "per_kg",
                    )
                  }
                >
                  <option value="total">Discount on total</option>
                  <option value="per_kg">Discount per kg</option>
                </select>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label>Discount type</Label>
                <select
                  className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                  value={purchaseDiscountType}
                  onChange={(e) =>
                    setPurchaseDiscountType(
                      e.target.value as "cash" | "advance",
                    )
                  }
                >
                  <option value="cash">Cash payment</option>
                  <option value="advance">Advance payment</option>
                </select>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label>{t("common.date")}</Label>
                <Input
                  type="date"
                  value={purchaseDate}
                  onChange={(e) => setPurchaseDate(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label>{t("purchases.totalAmount")}</Label>
                <div className="font-data flex h-9 items-center rounded-md border bg-muted/30 px-3 text-sm font-semibold">
                  {purchaseTotal > 0 ? formatMoney(purchaseTotal) : "—"}
                </div>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label>Net payable after discount</Label>
                <div className="font-data flex h-9 items-center rounded-md border bg-muted/30 px-3 text-sm font-semibold">
                  {purchaseTotal > 0 ? formatMoney(purchaseNetTotal) : "—"}
                </div>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label>{t("common.notes")}</Label>
                <Input
                  value={purchaseNotes}
                  onChange={(e) => setPurchaseNotes(e.target.value)}
                />
              </div>
            </div>
            <Button
              type="button"
              className="mt-3 gap-2"
              disabled={savingPurchase}
              onClick={() => void onAddPurchase()}
            >
              {savingPurchase ? (
                <Loader2 className="size-4 animate-spin" />
              ) : null}
              {t("common.save")}
            </Button>
          </CardContent>
        ) : null}
      </Card>

      <Card>
        <CardHeader>
          <div>
            <CardTitle className="text-nameplate text-sm">
              {t("supplierDetail.previousPending")}
            </CardTitle>
            <p className="mt-1 text-sm text-muted-foreground">
              {t("supplierDetail.previousPendingDesc")}
            </p>
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label>{t("common.from")}</Label>
              <Input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                onInput={(e) =>
                  setDateFrom((e.target as HTMLInputElement).value)
                }
              />
            </div>
            <div className="grid gap-1.5">
              <Label>{t("common.to")}</Label>
              <Input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                onInput={(e) => setDateTo((e.target as HTMLInputElement).value)}
              />
            </div>
          </div>
          <div className="mt-4 border-t pt-4">
            <PartyPendingByMonth
              key={`${dateFrom}|${dateTo}`}
              snapshot={periodPending}
              dateFrom={dateFrom}
              dateTo={dateTo}
            />
          </div>
        </CardContent>
      </Card>

      <div>
        <SupplierHistoryCalendar
          supplierId={id}
          entries={entries}
          onChanged={() => load({ silent: true })}
        />
      </div>
    </div>
  );
}
