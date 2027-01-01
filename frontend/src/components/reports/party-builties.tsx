"use client";

import { Fragment, useMemo, useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight } from "lucide-react";
import { formatDate, formatMoney } from "@/lib/materials-api";
import { paymentStatusLabel, type SalesReport } from "@/lib/sales-api";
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

type Builty = NonNullable<SalesReport["records"]>[number];

/** Builties grouped under their party; click a party to see each one. */
export function PartyBuilties({
  records,
  salesReturns,
}: {
  records: Builty[];
  salesReturns: number;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState<Set<string>>(new Set());

  const parties = useMemo(() => {
    const map = new Map<
      string,
      { key: string; name: string; total: number; paid: number; balance: number; builties: Builty[] }
    >();
    for (const r of records) {
      const key = r.customerId ? String(r.customerId) : r.customer;
      const party =
        map.get(key) ?? { key, name: r.customer, total: 0, paid: 0, balance: 0, builties: [] };
      party.total += r.totalAmount || 0;
      party.paid += r.amountPaid || 0;
      party.balance += r.balance || 0;
      party.builties.push(r);
      map.set(key, party);
    }
    return [...map.values()].sort((a, b) => b.total - a.total);
  }, [records]);

  const grand = parties.reduce(
    (sum, p) => ({
      total: sum.total + p.total,
      paid: sum.paid + p.paid,
      balance: sum.balance + p.balance,
    }),
    { total: 0, paid: 0, balance: 0 }
  );

  function toggle(key: string) {
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }

  const money = "font-data text-right text-xs";

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t("common.customer")}</TableHead>
          <TableHead className="text-right">{t("nav.builty")}</TableHead>
          <TableHead className="text-right">{t("orders.col.total")}</TableHead>
          <TableHead className="text-right">{t("salesReports.collected")}</TableHead>
          <TableHead className="text-right">{t("common.balance")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {parties.length === 0 ? (
          <TableRow>
            <TableCell colSpan={5} className="text-muted-foreground">
              {t("salesReportsHub.none")}
            </TableCell>
          </TableRow>
        ) : (
          parties.map((p) => {
            const expanded = open.has(p.key);
            const Arrow = expanded ? ChevronDown : ChevronRight;
            return (
              <Fragment key={p.key}>
                <TableRow className="cursor-pointer" onClick={() => toggle(p.key)}>
                  <TableCell className="font-medium">
                    <button type="button" aria-expanded={expanded} className="flex items-center gap-2">
                      <Arrow className="size-4 shrink-0" />
                      {p.name}
                    </button>
                  </TableCell>
                  <TableCell className={money}>{p.builties.length}</TableCell>
                  <TableCell className={money}>{formatMoney(p.total)}</TableCell>
                  <TableCell className={money}>{formatMoney(p.paid)}</TableCell>
                  <TableCell className={`${money} text-destructive`}>
                    {formatMoney(p.balance)}
                  </TableCell>
                </TableRow>
                {expanded ? (
                  <TableRow className="bg-muted/40 hover:bg-muted/40">
                    <TableCell colSpan={5} className="p-0 pl-6">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>{t("common.date")}</TableHead>
                            <TableHead>{t("builty.col.no")}</TableHead>
                            <TableHead>{t("builty.col.billNo")}</TableHead>
                            <TableHead className="text-right">{t("orders.col.total")}</TableHead>
                            <TableHead className="text-right">{t("salesReports.collected")}</TableHead>
                            <TableHead className="text-right">{t("common.balance")}</TableHead>
                            <TableHead>{t("orders.col.payment")}</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {p.builties.map((r) => (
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
                              <TableCell className={money}>{formatMoney(r.totalAmount)}</TableCell>
                              <TableCell className={money}>{formatMoney(r.amountPaid)}</TableCell>
                              <TableCell className={`${money} text-destructive`}>
                                {formatMoney(r.balance)}
                              </TableCell>
                              <TableCell className="text-sm">
                                {paymentStatusLabel(r.paymentStatus, t)}
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </TableCell>
                  </TableRow>
                ) : null}
              </Fragment>
            );
          })
        )}
      </TableBody>
      {parties.length > 0 ? (
        <TableFooter>
          <TableRow>
            <TableCell className="font-medium">{t("recvReports.grandTotal")}</TableCell>
            <TableCell className={money}>{records.length}</TableCell>
            <TableCell className={money}>{formatMoney(grand.total)}</TableCell>
            <TableCell className={money}>{formatMoney(grand.paid)}</TableCell>
            <TableCell className={`${money} text-destructive`}>{formatMoney(grand.balance)}</TableCell>
          </TableRow>
          {salesReturns > 0 ? (
            <>
              <TableRow>
                <TableCell colSpan={2}>{t("salesReportsHub.returns")}</TableCell>
                <TableCell className={money}>−{formatMoney(salesReturns)}</TableCell>
                <TableCell colSpan={2} />
              </TableRow>
              <TableRow>
                <TableCell colSpan={2} className="font-medium">
                  {t("salesReportsHub.allSales")}
                </TableCell>
                <TableCell className={`${money} font-medium`}>
                  {formatMoney(grand.total - salesReturns)}
                </TableCell>
                <TableCell colSpan={2} />
              </TableRow>
            </>
          ) : null}
        </TableFooter>
      ) : null}
    </Table>
  );
}
