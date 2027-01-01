"use client";

import { formatMoney } from "@/lib/materials-api";
import { PendingChange } from "@/components/reports/khata-stats";
import type { ReceivablesReport } from "@/lib/reports-api";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useI18n } from "@/hooks/use-i18n";

export type ChangeFilter = "all" | "up" | "down";

type Row = NonNullable<ReceivablesReport["summary"]>["rows"][number];

/** Whether what a party owes went up, went down, or either, over the dates. */
export function matchesChange(row: Row, filter: ChangeFilter) {
  const change = Math.round((row.left - row.opening) * 100) / 100;
  return filter === "all" || (filter === "up" ? change > 0 : change < 0);
}

export function PartySummaryCard({
  summary,
  showOpening,
  onOpen,
  filter = "all",
}: {
  summary: NonNullable<ReceivablesReport["summary"]>;
  showOpening: boolean;
  onOpen: (party: { partyId: string }) => void;
  filter?: ChangeFilter;
}) {
  const { t } = useI18n();
  const columns = [
    ...(showOpening ? [{ key: "opening", label: t("recvReports.sum.opening") } as const] : []),
    { key: "billed", label: t("recvReports.sum.billed") } as const,
    { key: "received", label: t("recvReports.sum.received") } as const,
    { key: "credits", label: t("recvReports.sum.credits") } as const,
    { key: "left", label: t("recvReports.sum.left") } as const,
  ];
  const rows = summary.rows.filter((r) => matchesChange(r, filter));
  const sum = (key: "opening" | "billed" | "received" | "credits" | "left") =>
    Math.round(rows.reduce((s, r) => s + r[key], 0) * 100) / 100;
  // The total row adds up only the parties shown.
  const totals =
    filter === "all"
      ? summary.totals
      : {
          opening: sum("opening"),
          billed: sum("billed"),
          received: sum("received"),
          credits: sum("credits"),
          left: sum("left"),
        };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-nameplate text-sm">{t("recvReports.sum.title")}</CardTitle>
        <CardDescription>{t("recvReports.sum.hint")}</CardDescription>
      </CardHeader>
      <CardContent className="px-0">
        <Table containerClassName="max-h-[28rem] overflow-auto">
          <TableHeader className="sticky top-0 z-30 bg-card shadow-[0_1px_0_var(--border)]">
            <TableRow>
              <TableHead>{t("recvReports.col.party")}</TableHead>
              {columns.map((c) => (
                <TableHead key={c.key} className="text-right">
                  {c.label}
                </TableHead>
              ))}
              {showOpening ? (
                <TableHead className="text-right">{t("recvReports.sum.change")}</TableHead>
              ) : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={columns.length + 2} className="text-muted-foreground">
                  {t("recvReports.empty")}
                </TableCell>
              </TableRow>
            ) : null}
            {rows.map((r) => (
              <TableRow key={r.partyId} className="cursor-pointer" onClick={() => onOpen(r)}>
                <TableCell className="font-medium text-primary">
                  <button type="button" className="underline-offset-2 hover:underline">
                    {r.name}
                  </button>
                </TableCell>
                {columns.map((c) => (
                  <TableCell key={c.key} className="font-data text-right text-xs">
                    {formatMoney(r[c.key])}
                  </TableCell>
                ))}
                {showOpening ? (
                  <TableCell className="font-data text-right text-xs">
                    <PendingChange totals={r} />
                  </TableCell>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
          <TableFooter>
            <TableRow>
              <TableCell className="font-medium">{t("recvReports.grandTotal")}</TableCell>
              {columns.map((c) => (
                <TableCell key={c.key} className="font-data text-right text-sm font-medium">
                  {formatMoney(totals[c.key])}
                </TableCell>
              ))}
              {showOpening ? (
                <TableCell className="font-data text-right text-sm font-medium">
                  <PendingChange totals={totals} />
                </TableCell>
              ) : null}
            </TableRow>
          </TableFooter>
        </Table>
      </CardContent>
    </Card>
  );
}
