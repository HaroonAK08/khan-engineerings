"use client";

import { Fragment, useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight } from "lucide-react";
import { formatDate, formatMoney } from "@/lib/materials-api";
import { roundMoney, type KhataLine, type PeriodPending } from "@/lib/party-pending";
import { useI18n } from "@/hooks/use-i18n";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export type PartyKhata = PeriodPending & { id: string; name: string };

/** One row per party with its totals; open a party to see each entry. */
export function PartyKhataGroups({
  parties,
  query,
  showOpening,
}: {
  parties: PartyKhata[];
  query: string;
  showOpening: boolean;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState<Set<string>>(new Set());
  const q = query.trim().toLowerCase();
  const matches = (l: KhataLine) => l.label.toLowerCase().includes(q) || l.date.includes(q);

  // A party with nothing owed and nothing moved has no khata to show.
  const shown = parties
    .filter((p) => p.lines.length || p.opening || p.closing)
    .filter((p) => !q || p.name.toLowerCase().includes(q) || p.lines.some(matches))
    .sort((a, b) => b.closing - a.closing);
  const sum = (key: "opening" | "billed" | "paid" | "closing") =>
    roundMoney(shown.reduce((s, p) => s + p[key], 0));

  function toggle(id: string) {
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  const money = "font-data text-right text-sm";
  const columns = showOpening ? 5 : 4;

  return (
    <div className="overflow-hidden rounded-lg border">
      <Table containerClassName="max-h-[32rem] overflow-auto">
        <TableHeader className="sticky top-0 z-30 bg-card shadow-[0_1px_0_var(--border)]">
          <TableRow>
            <TableHead>{t("recvReports.col.party")}</TableHead>
            {showOpening ? (
              <TableHead className="text-right">{t("recvReports.sum.opening")}</TableHead>
            ) : null}
            <TableHead className="text-right">{t("recvReports.sum.billed")}</TableHead>
            <TableHead className="text-right">{t("recvReports.sum.received")}</TableHead>
            <TableHead className="text-right">{t("recvReports.col.balance")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {shown.length === 0 ? (
            <TableRow>
              <TableCell colSpan={columns} className="text-muted-foreground">
                {t("recvReports.empty")}
              </TableCell>
            </TableRow>
          ) : null}
          {shown.map((p) => {
            const expanded = open.has(p.id);
            const Arrow = expanded ? ChevronDown : ChevronRight;
            // Searching by a party's name keeps all its entries.
            const lines =
              !q || p.name.toLowerCase().includes(q) ? p.lines : p.lines.filter(matches);
            return (
              <Fragment key={p.id}>
                <TableRow className="cursor-pointer" onClick={() => toggle(p.id)}>
                  <TableCell>
                    <button type="button" aria-expanded={expanded} className="flex items-center gap-2">
                      <Arrow className="size-4 shrink-0 rtl:-scale-x-100" />
                      {p.name}
                    </button>
                  </TableCell>
                  {showOpening ? <TableCell className={money}>{formatMoney(p.opening)}</TableCell> : null}
                  <TableCell className={money}>{formatMoney(p.billed)}</TableCell>
                  <TableCell className={money}>{formatMoney(p.paid)}</TableCell>
                  <TableCell className={money}>{formatMoney(p.closing)}</TableCell>
                </TableRow>
                {expanded ? (
                  <TableRow className="bg-muted/40 hover:bg-muted/40">
                    <TableCell colSpan={columns} className="p-0 pl-6">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>{t("common.date")}</TableHead>
                            <TableHead>{t("recvReports.col.reference")}</TableHead>
                            <TableHead className="text-right">{t("recvReports.sum.billed")}</TableHead>
                            <TableHead className="text-right">{t("recvReports.sum.received")}</TableHead>
                            <TableHead className="text-right">{t("recvReports.col.balance")}</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {lines.length === 0 ? (
                            <TableRow>
                              <TableCell colSpan={5} className="text-muted-foreground">
                                {t("recvReports.empty")}
                              </TableCell>
                            </TableRow>
                          ) : null}
                          {lines.map((l) => (
                            <TableRow key={l.id}>
                              <TableCell className="font-data text-sm">{formatDate(l.date)}</TableCell>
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
                              <TableCell className={money}>{formatMoney(l.balance)}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </TableCell>
                  </TableRow>
                ) : null}
              </Fragment>
            );
          })}
        </TableBody>
        {shown.length ? (
          <TableFooter className="sticky bottom-0 z-30 bg-card shadow-[0_-1px_0_var(--border)]">
            <TableRow>
              <TableCell>{t("recvReports.grandTotal")}</TableCell>
              {showOpening ? <TableCell className={money}>{formatMoney(sum("opening"))}</TableCell> : null}
              <TableCell className={money}>{formatMoney(sum("billed"))}</TableCell>
              <TableCell className={money}>{formatMoney(sum("paid"))}</TableCell>
              <TableCell className={money}>{formatMoney(sum("closing"))}</TableCell>
            </TableRow>
          </TableFooter>
        ) : null}
      </Table>
    </div>
  );
}
