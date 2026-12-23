"use client";

import { useState } from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { ReportsSubnav } from "@/components/layout/reports-subnav";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useI18n } from "@/hooks/use-i18n";
import { todayInput } from "@/lib/date-range";
import { formatMoney } from "@/lib/materials-api";
import { useResource, queryKeys, policyForRange } from "@/lib/query";
import { getNetValueReport, type NetValueReport } from "@/lib/reports-api";

export default function NetValuePage() {
  const { t } = useI18n();
  const [date, setDate] = useState(todayInput);

  const query = useResource<NetValueReport>(
    queryKeys.reports.one("net-value", { date }),
    (signal) => getNetValueReport(date, signal),
    {
      enabled: Boolean(date),
      policy: policyForRange(date),
      revalidateOnMount: true,
      errorMessage: t("netValue.loadFailed"),
    },
  );
  const report = query.data ?? null;

  const lines = report
    ? [
        {
          sign: "+",
          label: t("netValue.receivable"),
          hint: t("netValue.receivableHint", { count: report.parties.length }),
          value: report.receivable,
        },
        ...(report.chequesPassed > 0
          ? [
              {
                sign: "−",
                label: t("netValue.cheques"),
                hint: t("netValue.chequesHint"),
                value: report.chequesPassed,
              },
            ]
          : []),
        {
          sign: "+",
          label: t("netValue.finished"),
          hint: t("netValue.finishedHint", { units: report.finished.units }),
          value: report.finished.value,
        },
        {
          sign: "+",
          label: t("netValue.raw"),
          hint: t("netValue.rawHint", {
            scrapKg: report.scrap.kg,
            scrapRate: formatMoney(report.scrap.rate),
            daigKg: report.daig.kg,
            daigRate: formatMoney(report.daig.rate),
          }),
          value: report.rawValue,
        },
        {
          sign: "−",
          label: t("netValue.payable"),
          hint: t("netValue.payableHint", { count: report.suppliers.length }),
          value: report.payable,
        },
      ]
    : [];

  const lists = report
    ? [
        {
          title: t("netValue.parties"),
          rows: report.parties,
          base: "/dashboard/party/customers",
        },
        {
          title: t("netValue.suppliers"),
          rows: report.suppliers,
          base: "/dashboard/suppliers",
        },
      ]
    : [];

  return (
    <div className="flex flex-col gap-6">
      <ReportsSubnav />
      <div>
        <h1 className="text-nameplate text-xl">{t("nav.netValue")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("netValue.subtitle")}
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <div className="grid gap-1.5">
          <Label htmlFor="net-value-date">{t("netValue.date")}</Label>
          <Input
            id="net-value-date"
            type="date"
            className="w-auto"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </div>
        <Button
          type="button"
          variant={date === todayInput() ? "default" : "outline"}
          onClick={() => setDate(todayInput())}
        >
          {t("common.today")}
        </Button>
      </div>

      {query.loading ? (
        <div className="flex justify-center py-16">
          <Loader2 className="size-6 animate-spin text-primary" />
        </div>
      ) : report ? (
        <>
          <Card>
            <CardContent className="flex flex-col">
              <p className="font-medium">
                {t("netValue.title", { date: report.date })}
              </p>
              {lines.map((line) => (
                <div
                  key={line.label}
                  className="flex items-center justify-between gap-4 border-b py-3"
                >
                  <div className="min-w-0">
                    <p>
                      <span className="font-data me-2">{line.sign}</span>
                      {line.label}
                    </p>
                    <p className="text-sm text-muted-foreground">{line.hint}</p>
                  </div>
                  <p className="font-data text-xl whitespace-nowrap">
                    {formatMoney(line.value)}
                  </p>
                </div>
              ))}
              <div className="flex items-center justify-between gap-4 pt-4">
                <p className="text-xl font-semibold">{t("netValue.total")}</p>
                <p
                  className={`font-data text-3xl font-semibold whitespace-nowrap ${
                    report.netValue < 0
                      ? "text-destructive"
                      : "text-emerald-700 dark:text-emerald-400"
                  }`}
                >
                  {formatMoney(report.netValue)}
                </p>
              </div>
              {report.partyAdvance > 0 ? (
                <p className="mt-3 text-sm text-muted-foreground">
                  {t("netValue.partyAdvance", {
                    amount: formatMoney(report.partyAdvance),
                  })}
                </p>
              ) : null}
              {report.supplierAdvance > 0 ? (
                <p className="mt-1 text-sm text-muted-foreground">
                  {t("netValue.supplierAdvance", {
                    amount: formatMoney(report.supplierAdvance),
                  })}
                </p>
              ) : null}
            </CardContent>
          </Card>

          <div className="grid items-start gap-4 lg:grid-cols-2">
            {lists.map((list) => (
              <Card key={list.base}>
                <CardContent>
                  <details>
                    <summary className="cursor-pointer font-medium">
                      {list.title} ({list.rows.length})
                    </summary>
                    {list.rows.length === 0 ? (
                      <p className="mt-3 text-sm text-muted-foreground">
                        {t("netValue.none")}
                      </p>
                    ) : (
                      <ul className="mt-2 divide-y">
                        {list.rows.map((row) => (
                          <li
                            key={row.id}
                            className="flex justify-between gap-3 py-2"
                          >
                            <Link
                              href={`${list.base}/${row.id}`}
                              className="hover:underline"
                            >
                              {row.name}
                            </Link>
                            <span className="font-data whitespace-nowrap">
                              {formatMoney(row.amount)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </details>
                </CardContent>
              </Card>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}
