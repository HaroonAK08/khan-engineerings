"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { formatDate, formatMoney } from "@/lib/materials-api";
import { formatMonthLabel, type PeriodPending } from "@/lib/party-pending";
import { useI18n } from "@/hooks/use-i18n";
import { PartyKhataGroups, type PartyKhata } from "@/components/party/party-khata-groups";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

/** The khata for the selected dates: before, added, paid, pending. */
export function PartyPendingByMonth({
  snapshot,
  dateFrom,
  parties,
}: {
  snapshot: PeriodPending;
  /** For a group: one row per party, opening to show its entries. */
  parties?: PartyKhata[];
  dateFrom: string;
  dateTo: string;
}) {
  const { t, locale } = useI18n();
  const [query, setQuery] = useState("");
  const showParty = new Set(snapshot.lines.map((l) => l.partyName)).size > 1;

  const lines = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return snapshot.lines;
    return snapshot.lines.filter(
      (l) =>
        l.label.toLowerCase().includes(q) ||
        l.partyName.toLowerCase().includes(q) ||
        l.date.includes(q)
    );
  }, [snapshot.lines, query]);

  const stats = [
    ...(dateFrom ? [{ label: t("recvReports.sum.opening"), value: snapshot.opening }] : []),
    { label: `+ ${t("recvReports.sum.billed")}`, value: snapshot.billed },
    { label: `− ${t("recvReports.sum.received")}`, value: snapshot.paid },
    { label: `= ${t("recvReports.sum.left")}`, value: snapshot.closing },
  ];
  const money = "font-data text-right text-sm";

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {stats.map((s) => (
          <div key={s.label} className="rounded-lg border bg-muted/30 px-3 py-3">
            <p className="font-data text-[10px] tracking-[0.12em] text-muted-foreground uppercase">
              {s.label}
            </p>
            <p className="font-data mt-1 text-lg font-semibold">{formatMoney(s.value)}</p>
          </div>
        ))}
      </div>

      {snapshot.months.length ? (
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("customerDetail.colMonth")}</TableHead>
                <TableHead className="text-right">{t("recvReports.sum.billed")}</TableHead>
                <TableHead className="text-right">{t("recvReports.sum.received")}</TableHead>
                <TableHead className="text-right">{t("recvReports.col.balance")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {snapshot.months.map((m) => (
                <TableRow key={m.month}>
                  <TableCell className="font-medium">{formatMonthLabel(m.month, locale)}</TableCell>
                  <TableCell className={money}>{formatMoney(m.billed)}</TableCell>
                  <TableCell className={money}>{formatMoney(m.paid)}</TableCell>
                  <TableCell className={`${money} font-semibold`}>{formatMoney(m.balance)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}

      <Input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={t("common.search")}
        className="sm:max-w-56"
      />
      {parties ? (
        <PartyKhataGroups parties={parties} query={query} showOpening={Boolean(dateFrom)} />
      ) : (
        <div className="overflow-hidden rounded-lg border">
          <Table containerClassName="max-h-[32rem] overflow-auto">
            <TableHeader className="sticky top-0 z-30 bg-card shadow-[0_1px_0_var(--border)]">
              <TableRow>
                <TableHead>{t("common.date")}</TableHead>
                {showParty ? <TableHead>{t("recvReports.col.party")}</TableHead> : null}
                <TableHead>{t("recvReports.col.reference")}</TableHead>
                <TableHead className="text-right">{t("recvReports.sum.billed")}</TableHead>
                <TableHead className="text-right">{t("recvReports.sum.received")}</TableHead>
                <TableHead className="text-right">{t("recvReports.col.balance")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {lines.map((l) => (
                <TableRow key={l.id}>
                  <TableCell className="font-data text-sm">{formatDate(l.date)}</TableCell>
                  {showParty ? <TableCell className="text-sm">{l.partyName}</TableCell> : null}
                  <TableCell className="text-sm whitespace-normal">
                    {l.href ? (
                      <Link href={l.href} className="text-primary hover:underline">
                        {l.label}
                      </Link>
                    ) : (
                      l.label
                    )}
                  </TableCell>
                  <TableCell className={money}>{l.debit ? formatMoney(l.debit) : ""}</TableCell>
                  <TableCell className={money}>{l.credit ? formatMoney(l.credit) : ""}</TableCell>
                  <TableCell className={`${money} font-semibold`}>{formatMoney(l.balance)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
