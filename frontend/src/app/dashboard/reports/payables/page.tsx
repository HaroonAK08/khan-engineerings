"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { ReportsSubnav } from "@/components/layout/reports-subnav";
import { ExportButtons } from "@/components/reports/export-buttons";
import {
  ReportViewToggle,
  type ReportViewMode,
} from "@/components/reports/report-view-toggle";
import { apiError, formatDate, formatMoney } from "@/lib/materials-api";
import { useResource, queryKeys, policyForRange } from "@/lib/query";
import {
  downloadReportExport,
  getPayablesReport,
  type PayablesReport,
} from "@/lib/reports-api";
import { DateRangeFilter } from "@/components/date-range-filter";
import { KhataStats } from "@/components/reports/khata-stats";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useI18n } from "@/hooks/use-i18n";
import { usePersistedDateRange } from "@/hooks/use-persisted-date-range";

export default function PayablesReportPage() {
  const { t } = useI18n();
  const { dateFrom, dateTo, hydrated } = usePersistedDateRange();
  const [view, setView] = useState<ReportViewMode>("party");
  const [exporting, setExporting] = useState<"pdf" | null>(null);

  const params = useMemo(() => {
    const params: { dateFrom?: string; dateTo?: string } = {};
    if (dateFrom) params.dateFrom = dateFrom;
    if (dateTo) params.dateTo = dateTo;
    return params;
  }, [dateFrom, dateTo]);

  // Cached per query key, so returning to this screen is instant and a
  // superseded request can never overwrite newer data.
  const query = useResource<PayablesReport | null>(
    queryKeys.reports.one("payables", params),
    (signal) => getPayablesReport(params, signal),
    {
      enabled: hydrated,
      policy: policyForRange(dateTo),
      revalidateOnMount: true,
      errorMessage: t("payReports.loadFailed"),
    },
  );
  const report = query.data ?? null;
  const loading = query.loading;

  async function onExport(format: "pdf") {
    setExporting(format);
    try {
      await downloadReportExport("payables", {
        format,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        view,
      });
      toast.success(t("common.downloaded", { format: format.toUpperCase() }));
    } catch (err) {
      toast.error(apiError(err, t("common.exportFailed")));
    } finally {
      setExporting(null);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <ReportsSubnav />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-nameplate text-xl">{t("rep.payTitle")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("payReports.subtitle")}
          </p>
        </div>
        <ExportButtons exporting={exporting} onExport={onExport} />
      </div>

      <DateRangeFilter showAll />

      <ReportViewToggle
        value={view}
        onChange={setView}
        modes={["whole", "party"]}
      />

      {loading || !report ? (
        <div className="flex justify-center py-16">
          <Loader2 className="size-6 animate-spin text-primary" />
        </div>
      ) : (
        <>
          <KhataStats
            totals={{
              opening: report.totals.opening,
              billed: report.totals.billed,
              received: report.totals.totalPaid,
              credits: report.totals.credits,
              left: report.totals.totalPayable - report.totals.totalAdvance,
            }}
            dateFrom={dateFrom}
            dateTo={dateTo}
          />
          <Link
            href="/dashboard/reports/paid"
            title={t("payReports.paidHint")}
            className="text-sm text-primary hover:underline"
          >
            {t("payReports.paid")} →
          </Link>

          {view === "party" ? (
            <>
              <Card>
                <CardHeader>
                  <CardTitle className="text-nameplate text-sm">
                    {t("payReports.bySupplier")}
                  </CardTitle>
                </CardHeader>
                <CardContent className="px-0">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t("payReports.col.supplier")}</TableHead>
                        <TableHead className="text-right">{t("recvReports.sum.opening")}</TableHead>
                        <TableHead className="text-right">{t("recvReports.sum.billed")}</TableHead>
                        <TableHead className="text-right">{t("recvReports.sum.received")}</TableHead>
                        <TableHead className="text-right">{t("recvReports.sum.credits")}</TableHead>
                        <TableHead className="text-right">{t("recvReports.sum.left")}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {report.bySupplier.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={6} className="text-muted-foreground">
                            {t("payReports.empty")}
                          </TableCell>
                        </TableRow>
                      ) : (
                        report.bySupplier.map((s) => (
                          <TableRow key={s.partyId}>
                            <TableCell>
                              <Link
                                href={`/dashboard/suppliers/${s.partyId}`}
                                className="hover:underline"
                              >
                                {s.name}
                              </Link>
                            </TableCell>
                            {[s.opening, s.billed, s.paid, s.credits].map((n, i) => (
                              <TableCell key={i} className="font-data text-right text-xs">
                                {formatMoney(n)}
                              </TableCell>
                            ))}
                            <TableCell className="font-data text-right text-xs text-destructive">
                              {formatMoney(s.balance)}
                            </TableCell>
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-nameplate text-sm">
                    {t("payReports.allRecords")}
                  </CardTitle>
                </CardHeader>
                <CardContent className="px-0">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t("common.date")}</TableHead>
                        <TableHead>{t("payReports.col.reference")}</TableHead>
                        <TableHead>{t("payReports.col.supplier")}</TableHead>
                        <TableHead>{t("payReports.col.material")}</TableHead>
                        <TableHead className="text-right">Discount</TableHead>
                        <TableHead className="text-right">
                          {t("recvReports.sum.billed")}
                        </TableHead>
                        <TableHead className="text-right">
                          {t("recvReports.sum.received")}
                        </TableHead>
                        <TableHead className="text-right">
                          {t("payReports.col.balance")}
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {report.records.length === 0 ? (
                        <TableRow>
                          <TableCell
                            colSpan={8}
                            className="text-muted-foreground"
                          >
                            {t("payReports.empty")}
                          </TableCell>
                        </TableRow>
                      ) : (
                        report.records.map((r) => (
                          <TableRow key={r.id}>
                            <TableCell className="font-data text-xs whitespace-nowrap">
                              {formatDate(r.date)}
                            </TableCell>
                            <TableCell>
                              <Link
                                href={r.href}
                                className="font-data text-xs hover:underline"
                              >
                                {r.reference}
                              </Link>
                            </TableCell>
                            <TableCell>{r.partyName}</TableCell>
                            <TableCell className="capitalize text-muted-foreground">
                              {r.type === "purchase" ? r.materialType : "—"}
                            </TableCell>
                            <TableCell className="font-data text-right text-xs">
                              {formatMoney(r.discountAmount || 0)}
                            </TableCell>
                            <TableCell className="font-data text-right text-xs">
                              {r.debit ? formatMoney(r.debit) : ""}
                            </TableCell>
                            <TableCell className="font-data text-right text-xs">
                              {r.credit ? formatMoney(r.credit) : ""}
                            </TableCell>
                            <TableCell className="font-data text-right text-xs text-destructive">
                              {formatMoney(r.balance)}
                            </TableCell>
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            </>
          ) : null}
        </>
      )}
    </div>
  );
}
