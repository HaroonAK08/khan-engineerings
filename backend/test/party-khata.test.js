const test = require("node:test");
const assert = require("node:assert");
const { buildKhata } = require("../src/utils/party-khata");

const entry = (type, date, amount, partyId = "a") => ({ partyId, type, date, amount });
const entries = [
  entry("builty", "2026-01-10", 100),
  entry("builty", "2026-02-10", 100),
  entry("payment", "2026-03-05", 150),
];

test("a payment comes off the total, not off a particular bill", () => {
  const k = buildKhata(entries);
  assert.equal(k.totals.receivable, 50);
  assert.deepEqual(k.records.map((r) => r.balance), [100, 200, 50]);
});

test("picking a month shows what was owed at its end", () => {
  assert.equal(buildKhata(entries, { dateTo: "2026-01-31" }).totals.left, 100);
  const feb = buildKhata(entries, { dateFrom: "2026-02-01", dateTo: "2026-02-28" });
  assert.deepEqual([feb.totals.opening, feb.totals.billed, feb.totals.left], [100, 100, 200]);
  assert.equal(feb.records.length, 1);
});

test("cheques count as received, returns reduce the balance, overpayment is an advance", () => {
  const k = buildKhata([
    ...entries,
    entry("cheque", "2026-03-06", 60),
    entry("return", "2026-03-07", 10),
    entry("builty", "2026-03-01", 30, "b"),
  ]);
  assert.deepEqual([k.totals.received, k.totals.credits], [210, 10]);
  assert.deepEqual([k.totals.receivable, k.totals.advance, k.totals.left], [30, 20, 10]);
});
