"use client";

import { useMemo } from "react";
import Link from "next/link";
import { ArrowLeft, Loader2 } from "lucide-react";
import { useResource, policyForRange, queryKeys } from "@/lib/query";
import {
  apiError,
  formatDate,
  formatKg,
  formatMoney,
  getPurchaseReport,
} from "@/lib/materials-api";
import { DateRangeFilter } from "@/components/date-range-filter";
import { ReportsSubnav } from "@/components/layout/reports-subnav";
import { useI18n } from "@/hooks/use-i18n";
import { usePersistedDateRange } from "@/hooks/use-persisted-date-range";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export default function PurchaseDiscountsPage() {
  const { t } = useI18n();
  const { dateFrom, dateTo, hydrated } = usePersistedDateRange();
  const params = useMemo(() => ({ dateFrom, dateTo }), [dateFrom, dateTo]);
  const query = useResource(
    queryKeys.reports.one("purchase-discounts", params),
    (signal) => getPurchaseReport(params, signal),
    {
      enabled: hydrated,
      policy: policyForRange(dateTo),
      errorMessage: t("purchReports.loadFailed"),
    },
  );
  const report = query.data;
  const discounts = (report?.records || []).filter(
    (r) => (r.discountAmount || 0) > 0,
  );
  const totalDiscount = discounts.reduce(
    (sum, r) => sum + (r.discountAmount || 0),
    0,
  );

  return (
    <div className="flex flex-col gap-6">
      <ReportsSubnav />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <Link
            href="/dashboard/reports/purchases"
            className="mb-2 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="size-3" />
            Back to purchase reports
          </Link>
          <h1 className="text-nameplate text-xl">Supplier discount register</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Complete record of discounts received, when they were received, and
            from which supplier.
          </p>
        </div>
        <Card className="min-w-52 border-emerald-500/40 bg-emerald-50/50 dark:bg-emerald-950/20">
          <CardContent className="p-4">
            <p className="font-data text-[10px] tracking-wider text-muted-foreground uppercase">
              Total discounts
            </p>
            <p className="font-data mt-1 text-2xl font-semibold text-emerald-700 dark:text-emerald-400">
              {formatMoney(totalDiscount)}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {discounts.length} discounted purchase
              {discounts.length === 1 ? "" : "s"}
            </p>
          </CardContent>
        </Card>
      </div>

      <DateRangeFilter />

      {query.loading || !report ? (
        <div className="flex justify-center py-16">
          <Loader2 className="size-6 animate-spin text-primary" />
        </div>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle className="text-nameplate text-sm">
              Discount details
            </CardTitle>
            <CardDescription>
              {dateFrom || "All dates"} → {dateTo || "Today"}. Each row is one
              purchase discount.
            </CardDescription>
          </CardHeader>
          <CardContent className="px-0">
            {discounts.length === 0 ? (
              <p className="px-6 py-12 text-center text-sm text-muted-foreground">
                No supplier discounts were recorded in this period.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>Supplier</TableHead>
                      <TableHead>Invoice</TableHead>
                      <TableHead>Material</TableHead>
                      <TableHead className="text-right">Quantity</TableHead>
                      <TableHead>Discount basis</TableHead>
                      <TableHead className="text-right">
                        Discount received
                      </TableHead>
                      <TableHead className="text-right">Net spend</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {discounts.map((r) => (
                      <TableRow key={r.id}>
                        <TableCell className="font-data whitespace-nowrap">
                          {formatDate(r.date)}
                        </TableCell>
                        <TableCell>
                          <Link
                            href={
                              r.href || `/dashboard/suppliers/${r.supplierId}`
                            }
                            className="font-medium text-primary hover:underline"
                          >
                            {r.supplierName}
                          </Link>
                        </TableCell>
                        <TableCell className="font-data text-xs">
                          {r.invoiceNo}
                        </TableCell>
                        <TableCell className="capitalize">
                          {r.materialType}
                        </TableCell>
                        <TableCell className="font-data text-right">
                          {formatKg(r.quantityKg)} kg
                        </TableCell>
                        <TableCell className="text-xs">
                          {r.discountBasis === "per_kg"
                            ? `${formatMoney(r.discountPerKg || 0)} / kg`
                            : "On total"}
                        </TableCell>
                        <TableCell className="font-data text-right font-semibold text-emerald-700 dark:text-emerald-400">
                          {formatMoney(r.discountAmount || 0)}
                        </TableCell>
                        <TableCell className="font-data text-right">
                          {formatMoney(r.spend)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                  <TableFooter>
                    <TableRow>
                      <TableCell colSpan={6} className="font-semibold">
                        Total discounts
                      </TableCell>
                      <TableCell className="font-data text-right font-semibold text-emerald-700 dark:text-emerald-400">
                        {formatMoney(totalDiscount)}
                      </TableCell>
                      <TableCell />
                    </TableRow>
                  </TableFooter>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
