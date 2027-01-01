"use client";

import { ArrowDown, ArrowUp } from "lucide-react";
import { formatDate, formatMoney } from "@/lib/materials-api";
import type { PartySummaryTotals } from "@/lib/reports-api";
import { Card, CardContent } from "@/components/ui/card";
import { useI18n } from "@/hooks/use-i18n";

/** How much more (red) or less (green) is pending than before the dates. */
export function PendingChange({ totals }: { totals: PartySummaryTotals }) {
  const change = Math.round((totals.left - totals.opening) * 100) / 100;
  if (!change) return <span className="text-muted-foreground">—</span>;
  const Arrow = change > 0 ? ArrowUp : ArrowDown;
  return (
    <span
      className={`font-data inline-flex items-center justify-end gap-1 ${
        change > 0 ? "text-destructive" : "text-emerald-600"
      }`}
    >
      <Arrow className="size-3.5" />
      {formatMoney(Math.abs(change))}
    </span>
  );
}

/** Pending before the dates, what was added and paid in them, and pending at the end. */
export function KhataStats({
  totals,
  dateFrom,
  dateTo,
}: {
  totals: PartySummaryTotals;
  dateFrom: string;
  dateTo: string;
}) {
  const { t } = useI18n();
  const until = dateTo ? formatDate(dateTo) : t("recvReports.sum.today");
  const stats = [
    ...(dateFrom
      ? [{ label: `${t("recvReports.sum.opening")} ${formatDate(dateFrom)}`, value: totals.opening }]
      : []),
    { label: `+ ${t("recvReports.sum.billed")}`, value: totals.billed },
    { label: `− ${t("recvReports.sum.received")}`, value: totals.received },
    { label: `− ${t("recvReports.sum.credits")}`, value: totals.credits },
    { label: `= ${t("recvReports.sum.left")} · ${until}`, value: totals.left },
  ];

  return (
    <Card>
      <CardContent className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          {stats.map((s) => (
            <div key={s.label} className="rounded-lg border border-border/70 px-4 py-3">
              <p className="font-data text-[10px] tracking-wider text-muted-foreground uppercase">
                {s.label}
              </p>
              <p className="font-data mt-1 text-lg">{formatMoney(s.value)}</p>
            </div>
          ))}
        </div>
        {dateFrom ? (
          <p className="text-sm">
            {t("recvReports.sum.change")}: <PendingChange totals={totals} />
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
