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

export function PartySummaryCard({
  summary,
  showOpening,
  onOpen,
}: {
  summary: NonNullable<ReceivablesReport["summary"]>;
  showOpening: boolean;
  onOpen: (party: { partyId: string }) => void;
}) {
  const { t } = useI18n();
  const columns = [
    ...(showOpening ? [{ key: "opening", label: t("recvReports.sum.opening") } as const] : []),
    { key: "billed", label: t("recvReports.sum.billed") } as const,
    { key: "received", label: t("recvReports.sum.received") } as const,
    { key: "credits", label: t("recvReports.sum.credits") } as const,
    { key: "left", label: t("recvReports.sum.left") } as const,
  ];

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
            {summary.rows.map((r) => (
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
                  {formatMoney(summary.totals[c.key])}
                </TableCell>
              ))}
              {showOpening ? (
                <TableCell className="font-data text-right text-sm font-medium">
                  <PendingChange totals={summary.totals} />
                </TableCell>
              ) : null}
            </TableRow>
          </TableFooter>
        </Table>
      </CardContent>
    </Card>
  );
}
