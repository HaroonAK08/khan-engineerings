"use client";

import Link from "next/link";
import { formatDate, formatMoney } from "@/lib/materials-api";
import type { KhataRecord } from "@/lib/reports-api";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useI18n } from "@/hooks/use-i18n";
import type { MessageKey } from "@/lib/i18n/messages";

/** A khata: bills add to the balance, payments and returns take away from it. */
export function KhataTable({
  records,
  showParty,
}: {
  records: KhataRecord[];
  showParty: boolean;
}) {
  const { t } = useI18n();
  const money = "font-data text-right text-xs";

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t("common.date")}</TableHead>
          {showParty ? <TableHead>{t("recvReports.col.party")}</TableHead> : null}
          <TableHead>{t("recvReports.col.type")}</TableHead>
          <TableHead>{t("recvReports.col.reference")}</TableHead>
          <TableHead className="text-right">{t("recvReports.sum.billed")}</TableHead>
          <TableHead className="text-right">{t("recvReports.col.paid")}</TableHead>
          <TableHead className="text-right">{t("recvReports.col.balance")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {records.length === 0 ? (
          <TableRow>
            <TableCell colSpan={showParty ? 7 : 6} className="text-muted-foreground">
              {t("recvReports.empty")}
            </TableCell>
          </TableRow>
        ) : (
          records.map((r) => (
            <TableRow key={`${r.type}-${r.id}`}>
              <TableCell className="font-data text-xs whitespace-nowrap">
                {r.date ? formatDate(r.date) : "—"}
              </TableCell>
              {showParty ? <TableCell className="text-sm">{r.partyName}</TableCell> : null}
              <TableCell className="text-sm">
                {t(`recvReports.type.${r.type}` as MessageKey)}
              </TableCell>
              <TableCell className="max-w-[22rem] whitespace-normal">
                <Link href={r.href} className="font-data text-xs hover:underline">
                  {r.type === "opening" ? "—" : r.reference}
                </Link>
                {!showParty && r.products?.length ? (
                  <p className="text-[11px] leading-snug text-muted-foreground">
                    {r.products.join(" · ")}
                  </p>
                ) : null}
              </TableCell>
              <TableCell className={money}>{r.debit ? formatMoney(r.debit) : ""}</TableCell>
              <TableCell className={money}>{r.credit ? formatMoney(r.credit) : ""}</TableCell>
              <TableCell className={`${money} text-destructive`}>{formatMoney(r.balance)}</TableCell>
            </TableRow>
          ))
        )}
      </TableBody>
    </Table>
  );
}
