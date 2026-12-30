"use client";

import { useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { CheckCircle2, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { useI18n } from "@/hooks/use-i18n";
import { usePersistedDateRange } from "@/hooks/use-persisted-date-range";
import { confirmAction } from "@/lib/confirm-action";
import { apiError, formatMoney } from "@/lib/materials-api";
import { useResource, queryKeys, policyForRange } from "@/lib/query";
import { listCustomers, type Customer } from "@/lib/sales-api";
import {
  getWarnings,
  moveDeletedPartyPayment,
  removeDeletedPartyPayment,
  removeDuplicateOrder,
  setWarningHidden,
  type WarningItem,
  type WarningsReport,
} from "@/lib/warnings-api";

export default function WarningsPage() {
  const { t } = useI18n();
  const query = useResource<WarningsReport>(
    queryKeys.reports.one("warnings"),
    (signal) => getWarnings(signal),
    {
      policy: policyForRange(),
      revalidateOnMount: true,
      errorMessage: t("warnings.loadFailed"),
    },
  );
  const report = query.data ?? null;
  const passed = report?.checks.filter((c) => c.items.length === 0) ?? [];
  const range = usePersistedDateRange();
  const [busy, setBusy] = useState("");
  const [moving, setMoving] = useState("");
  const [customers, setCustomers] = useState<Customer[]>([]);

  /** The linked pages share one date filter; widen it if it would hide this entry. */
  function showDates(item: WarningItem) {
    if (!item.date || /\/(builty|claims|cheques)/.test(item.href ?? "")) return;
    const dates = [item.date, item.otherDate ?? item.date].sort();
    const from = range.dateFrom && dates[0] < range.dateFrom ? dates[0] : range.dateFrom;
    const to = range.dateTo && dates[1] > range.dateTo ? dates[1] : range.dateTo;
    if (from === range.dateFrom && to === range.dateTo) return;
    range.setRange(from, to);
    toast.info(t("warnings.rangeChanged", { from: from || "…", to: to || "…" }));
  }

  async function run(key: string, action: () => Promise<void>) {
    setBusy(key);
    try {
      await action();
      setMoving("");
      await query.refetch();
    } catch (err) {
      toast.error(apiError(err, t("warnings.actionFailed")));
    } finally {
      setBusy("");
    }
  }

  async function startMove(key: string) {
    setMoving(key);
    if (customers.length > 0) return;
    try {
      setCustomers(await listCustomers());
    } catch (err) {
      toast.error(apiError(err, t("warnings.actionFailed")));
    }
  }

  async function movePayment(item: WarningItem, customer: Customer) {
    const ok = await confirmAction({
      title: t("warnings.moveConfirm", {
        amount: formatMoney(item.amount ?? 0),
        party: customer.name,
      }),
      confirmLabel: t("warnings.move"),
    });
    if (ok) await run(item.key, () => moveDeletedPartyPayment(item.key, customer._id));
  }

  async function deleteOrder(
    item: WarningItem,
    order: { id: string; no: string; date: string },
  ) {
    const ok = await confirmAction({
      title: t("warnings.deleteOrderConfirm", { no: order.no, date: order.date }),
      consequences: [
        t("confirm.builty.stockReturned"),
        t("warnings.deleteOrderEffect"),
      ],
    });
    if (ok) await run(item.key, () => removeDuplicateOrder(order.id));
  }

  async function deletePayment(item: WarningItem) {
    const ok = await confirmAction({
      title: t("warnings.deleteConfirm", { amount: formatMoney(item.amount ?? 0) }),
      consequences: [t("warnings.deleteEffect")],
    });
    if (ok) await run(item.key, () => removeDeletedPartyPayment(item.key));
  }

  function details(item: WarningItem) {
    return [
      item.note,
      item.otherDate && item.otherDate !== item.date
        ? `${item.otherDate} / ${item.date}`
        : item.date,
      item.missing ? t(`warnings.missing.${item.missing}`) : null,
      item.usual ? t("warnings.usual", { price: formatMoney(item.usual) }) : null,
      item.other !== undefined
        ? t("warnings.inLedger", { amount: formatMoney(item.other) })
        : null,
    ]
      .filter(Boolean)
      .join(" · ");
  }

  function figure(item: WarningItem) {
    if (item.quantity !== undefined) return `${item.quantity} ${item.unit ?? ""}`;
    const value = item.price ?? item.amount;
    return value === undefined ? "" : formatMoney(value);
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-nameplate text-xl">{t("nav.warnings")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("warnings.subtitle")}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          <RefreshCw className={query.isFetching ? "animate-spin" : undefined} />
          {t("warnings.recheck")}
        </Button>
      </div>

      {query.loading ? (
        <div className="flex justify-center py-16">
          <Loader2 className="size-6 animate-spin text-primary" />
        </div>
      ) : report ? (
        <>
          {(["error", "check"] as const).map((level) => {
            const checks = report.checks.filter(
              (c) => c.level === level && c.items.length > 0,
            );
            const count = level === "error" ? report.errors : report.toCheck;
            return (
              <section key={level} className="flex flex-col gap-3">
                <div>
                  <h2
                    className={`font-medium ${
                      level === "error" && count > 0 ? "text-destructive" : ""
                    }`}
                  >
                    {t(`warnings.level.${level}`)} ({count})
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    {t(`warnings.levelHint.${level}`)}
                  </p>
                </div>
                {checks.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    {t("warnings.none")}
                  </p>
                ) : null}
                {checks.map((check) => (
                  <Card key={check.id}>
                    <CardContent>
                      <details open={check.items.length <= 10}>
                        <summary className="cursor-pointer font-medium">
                          {t(`warnings.${check.id}.title`)} ({check.items.length})
                        </summary>
                        <p className="mt-1 text-sm text-muted-foreground">
                          {t(`warnings.${check.id}.fix`)}
                        </p>
                        <ul className="mt-2 divide-y">
                          {check.items.map((item) => (
                            <li
                              key={item.key}
                              className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2"
                            >
                              <div className="min-w-0">
                                {item.href ? (
                                  <Link
                                    href={item.href}
                                    onClick={() => showDates(item)}
                                    className="font-medium text-primary underline underline-offset-4"
                                  >
                                    {item.name}
                                  </Link>
                                ) : (
                                  <span className="font-medium">{item.name}</span>
                                )}
                                <p className="text-sm break-words text-muted-foreground">
                                  {details(item)}
                                </p>
                              </div>
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-data whitespace-nowrap">
                                  {figure(item)}
                                </span>
                                {item.ref ? (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={busy !== ""}
                                    onClick={() =>
                                      void run(item.key, () =>
                                        setWarningHidden(item.ref!, true),
                                      )
                                    }
                                  >
                                    {t("warnings.markCorrect")}
                                  </Button>
                                ) : null}
                                {item.orders?.map((order) => (
                                  <Button
                                    key={order.id}
                                    type="button"
                                    size="sm"
                                    variant="destructive"
                                    disabled={busy !== ""}
                                    onClick={() => void deleteOrder(item, order)}
                                  >
                                    {t("warnings.deleteOrder", { no: order.no })}
                                  </Button>
                                ))}
                                {check.id === "deletedParty" ? (
                                  <>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      disabled={busy !== ""}
                                      onClick={() => void startMove(item.key)}
                                    >
                                      {t("warnings.move")}
                                    </Button>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="destructive"
                                      disabled={busy !== ""}
                                      onClick={() => void deletePayment(item)}
                                    >
                                      {t("common.delete")}
                                    </Button>
                                  </>
                                ) : null}
                              </div>
                              {moving === item.key ? (
                                <select
                                  autoFocus
                                  aria-label={t("warnings.pickParty")}
                                  className="h-9 w-full rounded-lg border border-input bg-background px-2"
                                  value=""
                                  disabled={busy !== "" || customers.length === 0}
                                  onChange={(e) => {
                                    const customer = customers.find(
                                      (c) => c._id === e.target.value,
                                    );
                                    if (customer) void movePayment(item, customer);
                                  }}
                                >
                                  <option value="">{t("warnings.pickParty")}</option>
                                  {customers.map((c) => (
                                    <option key={c._id} value={c._id}>
                                      {c.name}
                                    </option>
                                  ))}
                                </select>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      </details>
                    </CardContent>
                  </Card>
                ))}
              </section>
            );
          })}

          {report.hidden.length > 0 ? (
            <details>
              <summary className="cursor-pointer font-medium">
                {t("warnings.hidden")} ({report.hidden.length})
              </summary>
              <ul className="mt-2 divide-y">
                {report.hidden.map((item) => (
                  <li
                    key={item.ref}
                    className="flex flex-wrap items-center justify-between gap-3 py-2"
                  >
                    <div className="min-w-0">
                      <p>
                        {item.name} · {figure(item)}
                      </p>
                      <p className="text-sm break-words text-muted-foreground">
                        {t(`warnings.${item.checkId}.title`)} · {details(item)}
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy !== ""}
                      onClick={() =>
                        void run(item.key, () => setWarningHidden(item.ref!, false))
                      }
                    >
                      {t("warnings.showAgain")}
                    </Button>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}

          {passed.length > 0 ? (
            <section>
              <h2 className="font-medium">{t("warnings.passed")}</h2>
              <ul className="mt-2 grid gap-1 text-sm text-muted-foreground sm:grid-cols-2">
                {passed.map((check) => (
                  <li key={check.id} className="flex items-center gap-2">
                    <CheckCircle2 className="size-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
                    {t(`warnings.${check.id}.title`)}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
