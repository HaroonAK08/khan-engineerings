function roundMoney(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function dayKey(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function monthKey(day) {
  return String(day || "").slice(0, 7);
}

function byDateThenId(a, b) {
  return a.date.localeCompare(b.date) || String(a.id).localeCompare(String(b.id));
}

/**
 * Each payment first covers this calendar month's invoices dated on/before the
 * payment, then older invoices, then previous-pending adjustments.
 * A payment never settles a later charge while an earlier one is open (avoids
 * Sep 17 paying Sep 29). Only money left over after every payment has been placed
 * is an advance; it then settles whatever is still open, oldest first, so the
 * unpaid total always equals the ledger balance.
 */
function allocateThisMonthFirst(chargesInput, paymentsInput) {
  const charges = (chargesInput || []).map((c) => {
    const date = dayKey(c.date);
    const amount = roundMoney(c.amount);
    return {
      ...c,
      id: String(c.id),
      date,
      month: monthKey(date),
      kind: c.kind === "adjustment" ? "adjustment" : "invoice",
      amount,
      paid: 0,
      remaining: amount,
    };
  });

  const payments = (paymentsInput || [])
    .map((p) => ({
      id: String(p.id || p.date || ""),
      date: dayKey(p.date),
      amount: roundMoney(p.amount),
    }))
    .filter((p) => p.amount > 0.001 && p.date)
    .sort(byDateThenId);

  charges.sort(byDateThenId);
  const applications = [];
  const advances = [];

  function apply(payment, left, targets) {
    for (const c of targets) {
      if (left <= 0) break;
      const take = roundMoney(Math.min(c.remaining, left));
      if (take <= 0) continue;
      c.paid = roundMoney(c.paid + take);
      c.remaining = roundMoney(c.remaining - take);
      left = roundMoney(left - take);
      applications.push({ paymentId: payment.id, chargeId: c.id, amount: take });
    }
    return left;
  }

  for (const payment of payments) {
    const month = monthKey(payment.date);
    // Only charges that already existed on the payment date.
    const open = charges.filter((c) => c.remaining > 0.001 && c.date <= payment.date);
    const invoices = open.filter((c) => c.kind !== "adjustment");
    const sameMonth = invoices.filter((c) => c.month === month).sort(byDateThenId);
    const older = invoices.filter((c) => c.month < month).sort(byDateThenId);
    const adjustments = open.filter((c) => c.kind === "adjustment").sort(byDateThenId);

    const left = apply(payment, payment.amount, [...sameMonth, ...older, ...adjustments]);
    if (left > 0) advances.push({ payment, left });
  }

  for (const { payment, left } of advances) {
    apply(payment, left, charges);
  }

  charges.applications = applications;
  return charges;
}

function paidById(allocated) {
  const map = new Map();
  for (const c of allocated) map.set(c.id, roundMoney(c.paid || 0));
  return map;
}

module.exports = {
  roundMoney,
  dayKey,
  monthKey,
  allocateThisMonthFirst,
  paidById,
};
