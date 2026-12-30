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

export type PendingCharge = {
  id: string;
  date: string;
  month: string;
  amount: number;
  paid: number;
  remaining: number;
  kind: "invoice" | "adjustment";
  label: string;
  href?: string;
  partyName?: string;
  partyHref?: string;
};

export type MonthPending = {
  month: string;
  sale: number;
  paid: number;
  remaining: number;
  /** Still owed on charges dated in this month (not sale minus received). */
  unpaid: number;
  lines: PendingCharge[];
};

export type PendingDetailLine = {
  id: string;
  date: string;
  partyName: string;
  partyHref?: string;
  label: string;
  notes?: string;
  amount: number;
  href?: string;
};

export type PeriodPending = {
  previousRemaining: number;
  periodSale: number;
  periodPaid: number;
  /** Sale minus cash received in the range. NOT the same as `periodUnpaid`. */
  periodRemaining: number;
  /**
   * What is still owed on charges dated inside the range, after payments are
   * applied to specific charges. Cash received in the range may have settled
   * older charges, so this differs from `periodRemaining`.
   */
  periodUnpaid: number;
  totalRemaining: number;
  months: MonthPending[];
  /** Every charge dated in the range, paid or not. */
  periodLines: PendingCharge[];
  /** Only the charges still carrying a balance. Subset of `periodLines`. */
  leftoverLines: PendingCharge[];
  /** Every charge still unpaid as of the end date, old or new. Sums to the total owed. */
  owedLines: PendingCharge[];
  saleLines: PendingDetailLine[];
  paidLines: PendingDetailLine[];
  previousLines: PendingDetailLine[];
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

function applyPay(charges: PendingCharge[], payment: { date: string; amount: number }) {
  let left = roundMoney(payment.amount);
  if (left <= 0) return 0;

  const month = monthKey(payment.date);
  // Only charges that already existed on the payment date.
  const open = charges.filter((c) => c.remaining > 0.001 && c.date <= payment.date);
  const invoices = open.filter((c) => c.kind !== "adjustment");
  const sameMonth = invoices
    .filter((c) => c.month === month)
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const older = invoices
    .filter((c) => c.month < month)
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const adjustments = open
    .filter((c) => c.kind === "adjustment")
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

  for (const c of [...sameMonth, ...older, ...adjustments]) {
    if (left <= 0) break;
    const take = Math.min(c.remaining, left);
    c.paid = roundMoney(c.paid + take);
    c.remaining = roundMoney(c.remaining - take);
    left = roundMoney(left - take);
  }
  return left;
}

export function allocatePartyPending(entries: PendingLedgerEntry[]): PendingCharge[] {
  const charges: PendingCharge[] = [];
  const payments: Array<{ date: string; amount: number; id: string }> = [];

  for (const entry of entries) {
    const date = dayKey(entry.entryDate);
    const debit = chargeAmount(entry);
    const credit = paymentAmount(entry);
    if (debit > 0.001) {
      charges.push({
        id: entry._id,
        date,
        month: monthKey(date),
        amount: debit,
        paid: 0,
        remaining: debit,
        kind: entry.type === "adjustment" ? "adjustment" : "invoice",
        label: chargeLabel(entry),
        href: chargeHref(entry),
      });
    }
    if (credit > 0.001) {
      payments.push({ id: entry._id, date, amount: credit });
    }
  }

  charges.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  payments.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  let advance = 0;
  for (const payment of payments) advance = roundMoney(advance + applyPay(charges, payment));
  // Money left over once every payment is placed is an advance: it settles what is
  // still open, oldest first. Keep in step with backend/src/utils/allocate-payments.js.
  for (const c of charges) {
    if (advance <= 0) break;
    const take = roundMoney(Math.min(c.remaining, advance));
    c.paid = roundMoney(c.paid + take);
    c.remaining = roundMoney(c.remaining - take);
    advance = roundMoney(advance - take);
  }
  return charges;
}

export function computePeriodPending(
  entries: PendingLedgerEntry[],
  dateFrom?: string,
  dateTo?: string
): PeriodPending {
  const from = dateFrom || "0000-01-01";
  const to = dateTo || "9999-12-31";
  const inRange = (day: string) => day >= from && day <= to;

  // Ignore anything after the selected end date so the range is a closed statement.
  const asOfEntries = entries.filter((entry) => dayKey(entry.entryDate) <= to);
  const allocated = allocatePartyPending(asOfEntries);

  // Opening = unpaid before the range starts (payments before `from` only).
  const openingAllocated = allocatePartyPending(
    asOfEntries.filter((entry) => dayKey(entry.entryDate) < from)
  );
  const previousRemaining = roundMoney(
    openingAllocated.reduce((sum, c) => sum + (c.remaining > 0.001 ? c.remaining : 0), 0)
  );
  const previousLines: PendingDetailLine[] = openingAllocated
    .filter((c) => c.remaining > 0.001)
    .map((c) => ({
      id: c.id,
      date: c.date,
      partyName: "",
      label: c.label,
      amount: c.remaining,
      href: c.href,
    }));

  let periodSale = 0;
  let periodPaid = 0;

  const byMonth = new Map<string, MonthPending>();
  const monthRow = (month: string): MonthPending => {
    const row = byMonth.get(month) || {
      month,
      sale: 0,
      paid: 0,
      remaining: 0,
      unpaid: 0,
      lines: [],
    };
    byMonth.set(month, row);
    return row;
  };

  for (const entry of asOfEntries) {
    const day = dayKey(entry.entryDate);
    const debit = chargeAmount(entry);
    const credit = paymentAmount(entry);
    if (!inRange(day)) continue;
    periodSale = roundMoney(periodSale + debit);
    periodPaid = roundMoney(periodPaid + credit);
    const row = monthRow(monthKey(day));
    row.sale = roundMoney(row.sale + debit);
    row.paid = roundMoney(row.paid + credit);
    row.remaining = roundMoney(row.sale - row.paid);
  }

  const byDateDescCharge = (a: PendingCharge, b: PendingCharge) =>
    b.date.localeCompare(a.date) || a.id.localeCompare(b.id);

  // Every charge in the range, paid or not. `leftoverLines` keeps only the
  // unpaid ones, so a fully-paid builty used to vanish from the month listing
  // entirely and looked like missing data. Screens that want the complete
  // period use `periodLines`.
  const periodLines = allocated
    .filter((c) => inRange(c.date))
    .sort(byDateDescCharge);

  // Unpaid in this date range only (previous leftover is on the Previous card).
  const leftoverLines = periodLines.filter((c) => c.remaining > 0.001);
  const owedLines = allocated
    .filter((c) => c.remaining > 0.001)
    .sort(byDateDescCharge);

  for (const line of periodLines) {
    const row = monthRow(line.month);
    row.lines.push(line);
    row.unpaid = roundMoney(row.unpaid + line.remaining);
  }

  const periodRemaining = roundMoney(periodSale - periodPaid);
  const periodUnpaid = roundMoney(leftoverLines.reduce((sum, c) => sum + c.remaining, 0));
  const totalRemaining = roundMoney(previousRemaining + periodRemaining);

  const saleLines: PendingDetailLine[] = [];
  const paidLines: PendingDetailLine[] = [];
  for (const entry of asOfEntries) {
    const day = dayKey(entry.entryDate);
    if (!inRange(day)) continue;
    const debit = chargeAmount(entry);
    const credit = paymentAmount(entry);
    if (debit > 0.001) {
      saleLines.push({
        id: entry._id,
        date: day,
        partyName: "",
        label: chargeLabel(entry),
        notes: entry.notes?.trim() || undefined,
        amount: debit,
        href: chargeHref(entry),
      });
    }
    if (credit > 0.001) {
      paidLines.push({
        id: entry._id,
        date: day,
        partyName: "",
        label: entry.notes?.trim() || "Payment",
        notes: entry.notes?.trim() || undefined,
        amount: credit,
      });
    }
  }

  const byDateDesc = (a: PendingDetailLine, b: PendingDetailLine) =>
    b.date.localeCompare(a.date) || a.id.localeCompare(b.id);

  return {
    previousRemaining,
    periodSale,
    periodPaid,
    periodRemaining,
    periodUnpaid,
    totalRemaining,
    months: [...byMonth.values()].sort((a, b) => b.month.localeCompare(a.month)),
    periodLines,
    leftoverLines,
    owedLines,
    saleLines: saleLines.sort(byDateDesc),
    paidLines: paidLines.sort(byDateDesc),
    previousLines: previousLines.sort(byDateDesc),
  };
}

export function prefixPendingParty(
  snapshot: PeriodPending,
  partyName: string,
  partyHref?: string
): PeriodPending {
  const tag = (line: PendingCharge): PendingCharge => ({
    ...line,
    partyName,
    partyHref,
    label: `${partyName} · ${line.label}`,
  });
  const tagDetail = (line: PendingDetailLine): PendingDetailLine => ({
    ...line,
    partyName,
    partyHref: partyHref || line.partyHref,
  });
  return {
    ...snapshot,
    periodLines: snapshot.periodLines.map(tag),
    leftoverLines: snapshot.leftoverLines.map(tag),
    owedLines: snapshot.owedLines.map(tag),
    months: snapshot.months.map((m) => ({
      ...m,
      lines: m.lines.map(tag),
    })),
    saleLines: snapshot.saleLines.map(tagDetail),
    paidLines: snapshot.paidLines.map(tagDetail),
    previousLines: snapshot.previousLines.map(tagDetail),
  };
}

export function mergePeriodPending(snapshots: PeriodPending[]): PeriodPending {
  const months = new Map<string, MonthPending>();
  let previousRemaining = 0;
  let periodSale = 0;
  let periodPaid = 0;
  let periodRemaining = 0;
  let periodUnpaid = 0;
  let totalRemaining = 0;
  const leftoverLines: PendingCharge[] = [];
  const periodLines: PendingCharge[] = [];
  const owedLines: PendingCharge[] = [];
  const saleLines: PendingDetailLine[] = [];
  const paidLines: PendingDetailLine[] = [];
  const previousLines: PendingDetailLine[] = [];

  for (const snap of snapshots) {
    previousRemaining = roundMoney(previousRemaining + snap.previousRemaining);
    periodSale = roundMoney(periodSale + snap.periodSale);
    periodPaid = roundMoney(periodPaid + snap.periodPaid);
    periodRemaining = roundMoney(periodRemaining + snap.periodRemaining);
    periodUnpaid = roundMoney(periodUnpaid + snap.periodUnpaid);
    totalRemaining = roundMoney(totalRemaining + snap.totalRemaining);
    leftoverLines.push(...snap.leftoverLines);
    periodLines.push(...snap.periodLines);
    owedLines.push(...snap.owedLines);
    saleLines.push(...snap.saleLines);
    paidLines.push(...snap.paidLines);
    previousLines.push(...snap.previousLines);
    for (const m of snap.months) {
      const row = months.get(m.month) || {
        month: m.month,
        sale: 0,
        paid: 0,
        remaining: 0,
        unpaid: 0,
        lines: [],
      };
      row.sale = roundMoney(row.sale + m.sale);
      row.paid = roundMoney(row.paid + m.paid);
      row.remaining = roundMoney(row.remaining + m.remaining);
      row.unpaid = roundMoney(row.unpaid + m.unpaid);
      row.lines.push(...m.lines);
      months.set(m.month, row);
    }
  }

  leftoverLines.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
  periodLines.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
  owedLines.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
  const byDateDesc = (a: PendingDetailLine, b: PendingDetailLine) =>
    b.date.localeCompare(a.date) || a.id.localeCompare(b.id);
  return {
    previousRemaining,
    periodSale,
    periodPaid,
    periodRemaining,
    periodUnpaid,
    totalRemaining,
    months: [...months.values()].sort((a, b) => b.month.localeCompare(a.month)),
    periodLines,
    leftoverLines,
    owedLines,
    saleLines: saleLines.sort(byDateDesc),
    paidLines: paidLines.sort(byDateDesc),
    previousLines: previousLines.sort(byDateDesc),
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
