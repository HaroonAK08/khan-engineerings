const { roundMoney, dayKey } = require("./allocate-payments");

/** What is owed (to us by a party, by us to a supplier) goes up for these, down for the rest. */
const DEBITS = new Set(["previous_pending", "builty", "purchase"]);
const TOTAL_FIELD = {
  previous_pending: "billed",
  builty: "billed",
  purchase: "billed",
  payment: "received",
  cheque: "received",
  return: "credits",
  discount: "credits",
};

/**
 * Running-balance (khata) view per party. No payment is tied to a bill: each one
 * comes off the party's total. "opening" is everything before dateFrom, entries
 * after dateTo are ignored, and a negative "left" is an advance.
 */
function buildKhata(entries, { dateFrom, dateTo } = {}) {
  const from = dateFrom ? String(dateFrom).slice(0, 10) : "";
  const to = dateTo ? String(dateTo).slice(0, 10) : "";
  const dated = entries
    .map((e) => ({ ...e, partyId: String(e.partyId || ""), day: dayKey(e.date) }))
    .filter((e) => e.partyId && (!to || e.day <= to))
    // On one day, bills go before the money paid against the balance.
    .sort(
      (a, b) =>
        a.day.localeCompare(b.day) || Number(DEBITS.has(b.type)) - Number(DEBITS.has(a.type))
    );

  const parties = new Map();
  const records = [];
  for (const { day, amount, ...entry } of dated) {
    const party = parties.get(entry.partyId) || {
      partyId: entry.partyId,
      opening: 0,
      billed: 0,
      received: 0,
      credits: 0,
      left: 0,
      entryCount: 0,
    };
    parties.set(entry.partyId, party);
    const value = roundMoney(amount);
    const isDebit = DEBITS.has(entry.type);
    party.left = roundMoney(party.left + (isDebit ? value : -value));
    if (from && day < from) {
      party.opening = party.left;
      continue;
    }
    const field = TOTAL_FIELD[entry.type];
    party[field] = roundMoney(party[field] + value);
    party.entryCount += 1;
    records.push({
      ...entry,
      debit: isDebit ? value : 0,
      credit: isDebit ? 0 : value,
      balance: party.left,
    });
  }

  const rows = [...parties.values()]
    .filter((p) => p.left || p.entryCount)
    .sort((a, b) => b.left - a.left);
  const sum = (key, list = rows) => roundMoney(list.reduce((s, r) => s + r[key], 0));
  return {
    rows,
    records,
    totals: {
      opening: sum("opening"),
      billed: sum("billed"),
      received: sum("received"),
      credits: sum("credits"),
      left: sum("left"),
      receivable: sum("left", rows.filter((r) => r.left > 0)),
      advance: roundMoney(-sum("left", rows.filter((r) => r.left < 0))),
    },
  };
}

module.exports = { buildKhata };
