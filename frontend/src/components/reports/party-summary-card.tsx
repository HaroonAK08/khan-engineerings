"use client";

import { formatMoney } from "@/lib/materials-api";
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
      <CardContent className="max-h-[28rem] overflow-y-auto px-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("recvReports.col.party")}</TableHead>
              {columns.map((c) => (
                <TableHead key={c.key} className="text-right">
                  {c.label}
                </TableHead>
              ))}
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
            </TableRow>
          </TableFooter>
        </Table>
      </CardContent>
    </Card>
  );
}
