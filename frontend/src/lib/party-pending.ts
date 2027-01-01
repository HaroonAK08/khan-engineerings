import type { CustomerLedgerEntry } from "@/lib/sales-api";
import { calendarDay } from "@/lib/date-range";

type PendingLedgerEntry = {
  _id: string;
  type: string;
  amount: number;
  signedAmount?: number | null;
  entryDate: string;
  notes?: string;
  builty?: CustomerLedgerEntry["builty"];
  purchase?:
    | string
    | null
    | {
        _id?: string;
        invoiceNo?: string;
        totalAmount?: number;
        freightAmount?: number;
        discountAmount?: number;
        purchaseDate?: string;
      };
};

export function roundMoney(n: number) {
  return Math.round(n * 100) / 100;
}

export type KhataLine = {
  id: string;
  date: string;
  partyName: string;
  partyHref?: string;
  label: string;
  href?: string;
  /** Added to what is owed (bill, purchase, previous pending). */
  debit: number;
  /** Taken off what is owed (payment, return, discount, cheque). */
  credit: number;
  /** This party's running balance after the line. */
  balance: number;
};

export type KhataMonth = { month: string; billed: number; paid: number; balance: number };

/** A khata for one party (or a group merged): no payment is tied to a bill. */
export type PeriodPending = {
  /** Owed before dateFrom. Negative is an advance. */
  opening: number;
  billed: number;
  paid: number;
  /** opening + billed - paid, at the end of dateTo. */
  closing: number;
  months: KhataMonth[];
  lines: KhataLine[];
};

function dayKey(value: string) {
  return calendarDay(value);
}

function monthKey(day: string) {
  return day.slice(0, 7);
}

function chargeAmount(entry: PendingLedgerEntry) {
  if (entry.type === "payment") return 0;
  if (entry.type === "adjustment") {
    const signed = entry.signedAmount ?? 0;
    return signed > 0 ? roundMoney(signed) : 0;
  }
  if (entry.type === "purchase") {
    const purchase = entry.purchase && typeof entry.purchase === "object" ? entry.purchase : null;
    if (purchase) {
      return roundMoney((purchase.totalAmount || 0) + (purchase.freightAmount || 0) - (purchase.discountAmount || 0));
    }
    return roundMoney(entry.amount || 0);
  }
  const builty = entry.builty && typeof entry.builty === "object" ? entry.builty : null;
  return roundMoney(builty?.totalAmount ?? entry.amount ?? 0);
}

function paymentAmount(entry: PendingLedgerEntry) {
  if (entry.type === "payment") return roundMoney(entry.amount || 0);
  if (entry.type === "adjustment") {
    const signed = entry.signedAmount ?? 0;
    return signed < 0 ? roundMoney(Math.abs(signed)) : 0;
  }
  return 0;
}

function chargeLabel(entry: PendingLedgerEntry) {
  if (entry.type === "adjustment") return entry.notes?.trim() || "Previous pending";
  if (entry.type === "purchase") {
    const purchase = entry.purchase && typeof entry.purchase === "object" ? entry.purchase : null;
    return purchase?.invoiceNo || "Purchase";
  }
  const builty = entry.builty && typeof entry.builty === "object" ? entry.builty : null;
  return builty?.builtyNo || "Builty";
}

function chargeHref(entry: PendingLedgerEntry) {
  const builty = entry.builty && typeof entry.builty === "object" ? entry.builty : null;
  return builty?._id ? `/dashboard/builty/${builty._id}` : undefined;
}

function monthsOf(opening: number, lines: KhataLine[]): KhataMonth[] {
  const byMonth = new Map<string, KhataMonth>();
  let balance = opening;
  for (const line of [...lines].sort((a, b) => a.date.localeCompare(b.date))) {
    const month = monthKey(line.date);
    const row = byMonth.get(month) || { month, billed: 0, paid: 0, balance: 0 };
    row.billed = roundMoney(row.billed + line.debit);
    row.paid = roundMoney(row.paid + line.credit);
    balance = roundMoney(balance + line.debit - line.credit);
    row.balance = balance;
    byMonth.set(month, row);
  }
  return [...byMonth.values()].sort((a, b) => b.month.localeCompare(a.month));
}

export function computePeriodPending(
  entries: PendingLedgerEntry[],
  dateFrom: string,
  dateTo: string
): PeriodPending {
  const moves = entries
    .map((entry) => ({
      entry,
      date: dayKey(entry.entryDate),
      debit: chargeAmount(entry),
      credit: paymentAmount(entry),
    }))
    .filter((m) => (m.debit || m.credit) && (!dateTo || m.date <= dateTo))
    // On one day, bills go before the money paid against the balance.
    .sort((a, b) => a.date.localeCompare(b.date) || Number(b.debit > 0) - Number(a.debit > 0));

  let balance = 0;
  let opening = 0;
  let billed = 0;
  let paid = 0;
  const lines: KhataLine[] = [];
  for (const { entry, date, debit, credit } of moves) {
    balance = roundMoney(balance + debit - credit);
    if (dateFrom && date < dateFrom) {
      opening = balance;
      continue;
    }
    billed = roundMoney(billed + debit);
    paid = roundMoney(paid + credit);
    lines.push({
      id: entry._id,
      date,
      partyName: "",
      label: debit ? chargeLabel(entry) : entry.notes?.trim() || "Payment",
      href: chargeHref(entry),
      debit,
      credit,
      balance,
    });
  }

  return {
    opening,
    billed,
    paid,
    closing: balance,
    months: monthsOf(opening, lines),
    lines,
  };
}

export function prefixPendingParty(
  snapshot: PeriodPending,
  partyName: string,
  partyHref: string
): PeriodPending {
  return {
    ...snapshot,
    lines: snapshot.lines.map((line) => ({ ...line, partyName, partyHref })),
  };
}

export function mergePeriodPending(snapshots: PeriodPending[]): PeriodPending {
  const sum = (pick: (s: PeriodPending) => number) =>
    roundMoney(snapshots.reduce((total, s) => total + pick(s), 0));
  const opening = sum((s) => s.opening);
  const lines = snapshots
    .flatMap((s) => s.lines)
    .sort((a, b) => a.date.localeCompare(b.date));
  return {
    opening,
    billed: sum((s) => s.billed),
    paid: sum((s) => s.paid),
    closing: sum((s) => s.closing),
    months: monthsOf(opening, lines),
    lines,
  };
}

export function formatMonthLabel(month: string, locale: string) {
  const [year, m] = month.split("-").map(Number);
  if (!year || !m) return month;
  return new Date(year, m - 1, 1).toLocaleDateString(locale === "ur" ? "ur-PK" : "en-GB", {
    month: "long",
    year: "numeric",
  });
}
