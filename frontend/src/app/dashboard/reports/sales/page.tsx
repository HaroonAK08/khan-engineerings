"use client";

import { queryKeys, useResource, policyForRange } from "@/lib/query";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { ReportsSubnav } from "@/components/layout/reports-subnav";
import { ExportButtons } from "@/components/reports/export-buttons";
import { PartyBuilties } from "@/components/reports/party-builties";
import {
  ReportViewToggle,
  type ReportViewMode,
} from "@/components/reports/report-view-toggle";
import { apiError, formatDate, formatMoney } from "@/lib/materials-api";
import {
  getSalesReport,
  listPartyGroups,
  paymentStatusLabel,
  type PartyGroup,
  type SalesReport,
} from "@/lib/sales-api";
import { downloadReportExport } from "@/lib/reports-api";
import { DateRangeFilter } from "@/components/date-range-filter";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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
import { usePersistedDateRange } from "@/hooks/use-persisted-date-range";

export default function SalesReportsHubPage() {
  const { t } = useI18n();
  const { dateFrom, dateTo, hydrated } = usePersistedDateRange();
  const [groupId, setGroupId] = useState("");
  const [partyId, setPartyId] = useState("");
  const [view, setView] = useState<ReportViewMode>("whole");
  const [groups, setGroups] = useState<PartyGroup[]>([]);
  const [exporting, setExporting] = useState<"pdf" | null>(null);

  useEffect(() => {
    listPartyGroups({ active: "true" })
      .then(setGroups)
      .catch(() => setGroups([]));
  }, []);

  const groupSelectItems = useMemo(() => {
    const items: Record<string, string> = {
      __all__: t("recvReports.allGroups"),
      __ungrouped__: t("recvReports.ungrouped"),
    };
    for (const g of groups) items[g._id] = g.name;
    return items;
  }, [groups, t]);

  const params = { dateFrom, dateTo, groupId: groupId || undefined, customerId: partyId || undefined };
  const query = useResource(
    queryKeys.reports.one("sales", params),
    (signal) => getSalesReport(params, signal),
    { enabled: hydrated, policy: policyForRange(dateTo), errorMessage: t("salesReportsHub.loadFailed") }
  );
  const report = query.data ?? null;
  const loading = query.loading;

  async function onExport(format: "pdf") {
    setExporting(format);
    try {
      await downloadReportExport("sales", {
        format,
        dateFrom,
        dateTo,
        groupId: groupId || undefined,
        customerId: partyId || undefined,
        view: partyId ? "party" : view,
      });
      toast.success(t("common.downloaded", { format: format.toUpperCase() }));
    } catch (err) {
      toast.error(apiError(err, t("common.exportFailed")));
    } finally {
      setExporting(null);
    }
  }

  function openGroup(g: { groupId: string; name: string }) {
    setPartyId("");
    setGroupId(g.groupId || "__ungrouped__");
    setView("party");
  }

  function openParty(p: { customerId: string; name: string }) {
    if (!p.customerId) return;
    setPartyId(p.customerId);
    setView("party");
  }

  function backToGroups() {
    setPartyId("");
    setGroupId("");
    setView("group");
  }

  function backToParties() {
    setPartyId("");
    setView("party");
  }

  const byGroup = report?.byGroup || [];
  const records = report?.records || [];
  // Memoised so the `|| []` fallback does not produce a fresh array on every
  // render, which was defeating the two useMemos below (docs/audit/05, FE-008).
  const byProduct = useMemo(() => report?.byProduct || [], [report]);
  const drilledGroup = Boolean(groupId) && !partyId;
  const drilledParty = Boolean(partyId);

  const hubProducts = useMemo(
    () => byProduct.filter((p) => (p.family || "hub") === "hub"),
    [byProduct]
  );
  const drumProducts = useMemo(
    () => byProduct.filter((p) => p.family === "drum"),
    [byProduct]
  );
  const otherProducts = useMemo(
    () => byProduct.filter((p) => p.family === "other"),
    [byProduct]
  );

  function renderItemsSoldTable(
    family: "hub" | "drum" | "other",
    rows: NonNullable<SalesReport["byProduct"]>
  ) {
    if (family === "other" && rows.length === 0) return null;
    const title =
      family === "hub" ? t("prod.hub") : family === "drum" ? t("prod.drum") : t("prod.other");
    const headerBg =
      family === "drum" ? "bg-yellow-300" : family === "other" ? "bg-slate-500" : "bg-sky-600";
    const isDrum = family === "drum";
    const headerText = isDrum ? "text-yellow-950" : "text-white";
    const totals = rows.reduce(
      (acc, p) => {
        acc.quantity += p.quantity || 0;
        acc.revenue += p.revenue || 0;
        return acc;
      },
      { quantity: 0, revenue: 0 }
    );
    const avgPrice = totals.quantity > 0 ? totals.revenue / totals.quantity : 0;

    return (
      <Card className="gap-0 overflow-visible py-0">
        <div className={`sticky top-0 z-20 rounded-t-xl shadow-md ${headerBg} ${headerText}`}>
          <div className="px-4 py-3 sm:px-5">
            <h2 className="text-nameplate text-base tracking-[0.12em] uppercase sm:text-lg">
              {title}
            </h2>
            <p className={`mt-0.5 text-xs ${isDrum ? "text-yellow-950/70" : "text-white/80"}`}>
              {t("salesReportsHub.itemsSoldDesc")}
            </p>
          </div>
        </div>
        <CardContent className="px-0 pt-0">
          {rows.length === 0 ? (
            <p className="px-6 py-8 text-center text-sm text-muted-foreground">
              {t("salesReportsHub.none")}
            </p>
          ) : (
            <Table containerClassName="overflow-visible">
              <TableHeader className="sticky top-12 z-10 shadow-sm [&_tr]:border-b-0">
                <TableRow className={`hover:bg-transparent ${headerBg}`}>
                  <TableHead className={`${headerBg} ${headerText} font-semibold`}>
                    {t("salesReportsHub.col.product")}
                  </TableHead>
                  <TableHead
                    className={`${headerBg} ${headerText} text-right font-semibold`}
                  >
                    {t("salesReportsHub.col.qty")}
                  </TableHead>
                  <TableHead
                    className={`${headerBg} ${headerText} text-right font-semibold`}
                  >
                    {t("salesReportsHub.col.avgPrice")}
                  </TableHead>
                  <TableHead
                    className={`${headerBg} ${headerText} text-right font-semibold`}
                  >
                    {t("salesReportsHub.col.sales")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((p) => (
                  <TableRow
                    key={p.productId || p.name}
                    className={
                      isDrum
                        ? "border-yellow-500/20 bg-yellow-400/15 hover:bg-yellow-400/25"
                        : "border-sky-500/10 bg-sky-500/5 hover:bg-sky-500/10"
                    }
                  >
                    <TableCell className="font-medium">{p.name}</TableCell>
                    <TableCell className="font-data text-right text-xs">{p.quantity}</TableCell>
                    <TableCell className="font-data text-right text-xs">
                      {formatMoney(p.avgUnitPrice)}
                    </TableCell>
                    <TableCell className="font-data text-right text-xs">
                      {formatMoney(p.revenue)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
              <TableFooter>
                <TableRow
                  className={
                    isDrum
                      ? "bg-yellow-400/20 font-medium hover:bg-yellow-400/20"
                      : "bg-sky-600/15 font-medium hover:bg-sky-600/15"
                  }
                >
                  <TableCell>{t("recvReports.grandTotal")}</TableCell>
                  <TableCell className="font-data text-right text-xs">
                    {totals.quantity}
                  </TableCell>
                  <TableCell className="font-data text-right text-xs">
                    {formatMoney(avgPrice)}
                  </TableCell>
                  <TableCell className="font-data text-right text-sm font-medium">
                    {formatMoney(totals.revenue)}
                  </TableCell>
                </TableRow>
              </TableFooter>
            </Table>
          )}
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <ReportsSubnav />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-nameplate text-xl">{t("rep.salesTitle")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t("salesReportsHub.subtitle")}</p>
        </div>
        <ExportButtons exporting={exporting} onExport={onExport} />
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <DateRangeFilter />
        <div className="grid gap-1.5">
          <Label className="sr-only">{t("recvReports.group")}</Label>
          <Select
            value={groupId || "__all__"}
            onValueChange={(v) => {
              setPartyId("");
              setGroupId(!v || v === "__all__" ? "" : v);
            }}
            items={groupSelectItems}
          >
            <SelectTrigger className="w-[180px]">
              <SelectValue placeholder={t("recvReports.allGroups")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">{groupSelectItems.__all__}</SelectItem>
              <SelectItem value="__ungrouped__">{groupSelectItems.__ungrouped__}</SelectItem>
              {groups.map((g) => (
                <SelectItem key={g._id} value={g._id}>
                  {groupSelectItems[g._id]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <ReportViewToggle
        value={view}
        onChange={(next) => {
          setPartyId("");
          if (next === "group") setGroupId("");
          setView(next);
        }}
      />

      {drilledGroup && view === "party" ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="outline" onClick={backToGroups}>
            {t("recvReports.backToGroups")}
          </Button>
          <p className="text-sm text-muted-foreground">
            {report?.group?.name ||
              (groupId === "__ungrouped__"
                ? t("recvReports.ungrouped")
                : groupSelectItems[groupId]) ||
              t("recvReports.group")}
          </p>
        </div>
      ) : null}

      {drilledParty ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="outline" onClick={backToParties}>
            {t("recvReports.backToParties")}
          </Button>
          {groupId ? (
            <Button type="button" size="sm" variant="ghost" onClick={backToGroups}>
              {t("recvReports.backToGroups")}
            </Button>
          ) : null}
          <p className="text-sm text-muted-foreground">
            {report?.party?.name || t("recvReports.col.party")}
          </p>
          {report?.party?.id ? (
            <Link
              href={`/dashboard/party/customers/${report.party.id}`}
              className="text-sm text-primary hover:underline"
            >
              {t("recvReports.openPartyPage")}
            </Link>
          ) : null}
        </div>
      ) : null}

      {loading || !report ? (
        <div className="flex justify-center py-16">
          <Loader2 className="size-6 animate-spin text-primary" />
        </div>
      ) : (
        <>
          {(() => {
            const tt = report.totals;
            const otherUnits = Math.round(tt.otherUnits ?? 0);
            const otherSales = tt.otherSales ?? 0;
            const mainSales = (tt.totalSales ?? 0) - otherSales;
            const mainUnits = Math.round((tt.totalUnits ?? 0) - otherUnits);
            const renderCards = (cards: { label: string; value: string }[]) => (
              <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
                {cards.map((s) => (
                  <Card key={s.label} className="py-0">
                    <CardContent className="p-4">
                      <p className="font-data text-[10px] tracking-wider text-muted-foreground uppercase">
                        {s.label}
                      </p>
                      <p className="font-data mt-1 text-xl">{s.value}</p>
                    </CardContent>
                  </Card>
                ))}
              </div>
            );
            return (
              <>
                <div className="flex flex-col gap-2">
                  <p className="text-nameplate text-sm">{t("salesReportsHub.mainSection")}</p>
                  {renderCards([
                    { label: t("salesReportsHub.netSales"), value: formatMoney(mainSales) },
                    { label: t("salesReportsHub.hubSales"), value: formatMoney(tt.hubSales ?? 0) },
                    { label: t("salesReportsHub.drumSales"), value: formatMoney(tt.drumSales ?? 0) },
                    { label: t("salesReportsHub.returns"), value: formatMoney(tt.salesReturns ?? 0) },
                    { label: t("salesReportsHub.hubUnits"), value: String(Math.round(tt.hubUnits ?? 0)) },
                    { label: t("salesReportsHub.drumUnits"), value: String(Math.round(tt.drumUnits ?? 0)) },
                    { label: t("salesReportsHub.totalUnits"), value: String(mainUnits) },
                    { label: t("salesReports.moneyReceived"), value: formatMoney(tt.moneyReceived ?? 0) },
                  ])}
                </div>
                {otherUnits !== 0 || otherSales !== 0 ? (
                  <div className="flex flex-col gap-2">
                    <p className="text-nameplate text-sm">{t("salesReportsHub.otherSection")}</p>
                    {renderCards([
                      { label: t("salesReportsHub.otherUnits"), value: String(otherUnits) },
                      { label: t("salesReportsHub.otherSales"), value: formatMoney(otherSales) },
                      {
                        label: t("salesReportsHub.allSales"),
                        value: formatMoney(tt.totalSales ?? 0),
                      },
                      {
                        label: t("salesReportsHub.allUnits"),
                        value: String(Math.round(tt.totalUnits ?? 0)),
                      },
                    ])}
                  </div>
                ) : null}
              </>
            );
          })()}

          {(view === "whole" || drilledParty) && !loading ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-nameplate text-sm">
                  {drilledParty
                    ? t("salesReportsHub.partyRecords", {
                        name: report.party?.name || t("recvReports.col.party"),
                      })
                    : t("salesReportsHub.allRecords")}
                </CardTitle>
                <CardDescription>
                  {drilledParty
                    ? t("salesReportsHub.partyPdfHint")
                    : t("salesReportsHub.allRecordsDesc")}
                </CardDescription>
              </CardHeader>
              <CardContent className="px-0">
                {drilledParty ? (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("common.date")}</TableHead>
                      <TableHead>{t("builty.col.no")}</TableHead>
                      <TableHead>{t("builty.col.billNo")}</TableHead>
                      {!drilledParty ? (
                        <TableHead>{t("common.customer")}</TableHead>
                      ) : null}
                      <TableHead className="text-right">{t("orders.col.total")}</TableHead>
                      <TableHead className="text-right">{t("salesReports.collected")}</TableHead>
                      <TableHead className="text-right">{t("common.balance")}</TableHead>
                      <TableHead>{t("orders.col.payment")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {records.length === 0 ? (
                      <TableRow>
                        <TableCell
                          colSpan={drilledParty ? 7 : 8}
                          className="text-muted-foreground"
                        >
                          {t("salesReportsHub.none")}
                        </TableCell>
                      </TableRow>
                    ) : (
                      records.map((r) => (
                        <TableRow key={r.orderId}>
                          <TableCell className="font-data text-xs whitespace-nowrap">
                            {formatDate(r.orderDate)}
                          </TableCell>
                          <TableCell>
                            <Link
                              href={r.href || `/dashboard/builty/${r.orderId}`}
                              className="font-data text-xs text-primary hover:underline"
                            >
                              {r.orderNo}
                            </Link>
                          </TableCell>
                          <TableCell className="font-data text-xs text-muted-foreground">
                            {r.billNo || "—"}
                          </TableCell>
                          {!drilledParty ? (
                            <TableCell className="text-sm">{r.customer}</TableCell>
                          ) : null}
                          <TableCell className="font-data text-right text-xs">
                            {formatMoney(r.totalAmount)}
                          </TableCell>
                          <TableCell className="font-data text-right text-xs">
                            {formatMoney(r.amountPaid)}
                          </TableCell>
                          <TableCell className="font-data text-right text-xs text-destructive">
                            {formatMoney(r.balance)}
                          </TableCell>
                          <TableCell className="text-sm">
                            {paymentStatusLabel(r.paymentStatus, t)}
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                  {records.length > 0 ? (
                    <TableFooter>
                      <TableRow>
                        <TableCell
                          colSpan={drilledParty ? 4 : 5}
                          className="font-medium"
                        >
                          {t("recvReports.grandTotal")}
                        </TableCell>
                        <TableCell className="font-data text-right text-xs">
                          {formatMoney(report.totals.totalSales)}
                        </TableCell>
                        <TableCell className="font-data text-right text-xs">
                          {formatMoney(report.totals.totalPaid)}
                        </TableCell>
                        <TableCell className="font-data text-right text-sm font-medium text-destructive">
                          {formatMoney(report.totals.outstanding)}
                        </TableCell>
                        <TableCell />
                      </TableRow>
                    </TableFooter>
                  ) : null}
                </Table>
                ) : (
                  <PartyBuilties
                    records={records}
                    salesReturns={report.totals.salesReturns ?? 0}
                  />
                )}
              </CardContent>
            </Card>
          ) : null}

          {view === "group" && !drilledParty ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-nameplate text-sm">{t("salesReportsHub.byGroup")}</CardTitle>
                <CardDescription>{t("recvReports.clickGroup")}</CardDescription>
              </CardHeader>
              <CardContent className="px-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("recvReports.col.group")}</TableHead>
                      <TableHead className="text-right">{t("recvReports.parties")}</TableHead>
                      <TableHead className="text-right">{t("customerDetail.orders")}</TableHead>
                      <TableHead className="text-right">{t("salesReports.sales")}</TableHead>
                      <TableHead className="text-right">{t("dash.outstanding")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {byGroup.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={5} className="text-muted-foreground">
                          {t("salesReportsHub.none")}
                        </TableCell>
                      </TableRow>
                    ) : (
                      byGroup.map((g) => (
                        <TableRow
                          key={g.groupId || g.name}
                          tabIndex={0}
                          className="cursor-pointer"
                          onClick={() => openGroup(g)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              openGroup(g);
                            }
                          }}
                        >
                          <TableCell className="font-medium text-primary underline-offset-2 hover:underline">
                            {g.name}
                          </TableCell>
                          <TableCell className="font-data text-right text-xs">
                            {g.partyCount}
                          </TableCell>
                          <TableCell className="font-data text-right text-xs">
                            {g.orderCount}
                          </TableCell>
                          <TableCell className="font-data text-right text-xs">
                            {formatMoney(g.totalSales)}
                          </TableCell>
                          <TableCell className="font-data text-right text-xs text-destructive">
                            {formatMoney(g.outstanding)}
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          ) : null}

          {view === "party" && !drilledParty ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-nameplate text-sm">
                  {t("salesReportsHub.byParty")}
                </CardTitle>
                <CardDescription>{t("salesReportsHub.clickParty")}</CardDescription>
              </CardHeader>
              <CardContent className="px-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("common.customer")}</TableHead>
                      <TableHead className="text-right">{t("customerDetail.orders")}</TableHead>
                      <TableHead className="text-right">{t("salesReports.sales")}</TableHead>
                      <TableHead className="text-right">{t("salesReports.collected")}</TableHead>
                      <TableHead className="text-right">{t("dash.outstanding")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {report.topCustomers.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={5} className="text-muted-foreground">
                          {t("salesReportsHub.none")}
                        </TableCell>
                      </TableRow>
                    ) : (
                      report.topCustomers.map((p) => (
                        <TableRow
                          key={String(p.customerId)}
                          tabIndex={0}
                          className="cursor-pointer"
                          onClick={() => openParty(p)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              openParty(p);
                            }
                          }}
                        >
                          <TableCell className="font-medium text-primary underline-offset-2 hover:underline">
                            {p.name}
                          </TableCell>
                          <TableCell className="font-data text-right text-xs">
                            {p.orderCount}
                          </TableCell>
                          <TableCell className="font-data text-right text-xs">
                            {formatMoney(p.totalSales)}
                          </TableCell>
                          <TableCell className="font-data text-right text-xs">
                            {formatMoney(p.totalPaid)}
                          </TableCell>
                          <TableCell className="font-data text-right text-xs text-destructive">
                            {formatMoney(p.outstanding)}
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                  {report.topCustomers.length > 0 ? (
                    <TableFooter>
                      <TableRow>
                        <TableCell className="font-medium">{t("recvReports.grandTotal")}</TableCell>
                        <TableCell className="font-data text-right text-xs">
                          {report.totals.orderCount}
                        </TableCell>
                        <TableCell className="font-data text-right text-xs">
                          {formatMoney(report.totals.totalSales)}
                        </TableCell>
                        <TableCell className="font-data text-right text-xs">
                          {formatMoney(report.totals.totalPaid)}
                        </TableCell>
                        <TableCell className="font-data text-right text-sm font-medium text-destructive">
                          {formatMoney(report.totals.outstanding)}
                        </TableCell>
                      </TableRow>
                    </TableFooter>
                  ) : null}
                </Table>
              </CardContent>
            </Card>
          ) : null}


          <div className="flex flex-col gap-4">
            {renderItemsSoldTable("hub", hubProducts)}
            {renderItemsSoldTable("drum", drumProducts)}
            {renderItemsSoldTable("other", otherProducts)}
          </div>
        </>
      )}
    </div>
  );
}
