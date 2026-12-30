const test = require("node:test");
const assert = require("node:assert/strict");
const { allocateThisMonthFirst } = require("../src/utils/allocate-payments");

const inv = (id, date, amount) => ({ id, date, amount, kind: "invoice" });
const pay = (id, date, amount) => ({ id, date, amount });
const open = (rows) => Object.fromEntries(rows.map((r) => [r.id, r.remaining]));

test("money paid ahead settles later invoices", () => {
  const rows = allocateThisMonthFirst([inv("a", "2026-09-29", 500)], [pay("p", "2026-09-17", 800)]);
  assert.deepEqual(open(rows), { a: 0 });
});

test("an earlier open invoice is settled before a later one", () => {
  const rows = allocateThisMonthFirst(
    [inv("early", "2026-09-10", 500), inv("late", "2026-09-29", 500)],
    [pay("p", "2026-09-17", 600)]
  );
  assert.deepEqual(open(rows), { early: 0, late: 400 });
});

test("later payments keep their own month before an advance is used", () => {
  const rows = allocateThisMonthFirst(
    [inv("oct", "2026-10-05", 300), inv("nov", "2026-11-05", 300)],
    [pay("advance", "2026-09-01", 300), pay("nov-pay", "2026-11-06", 300)]
  );
  assert.deepEqual(open(rows), { oct: 0, nov: 0 });
});

test("unpaid total equals the ledger balance, and applications add up", () => {
  let seed = 7;
  const rnd = (n) => (seed = (seed * 16807) % 2147483647) % n;
  for (let run = 0; run < 300; run += 1) {
    const day = () => new Date(2026, rnd(6), 1 + rnd(28));
    const charges = Array.from({ length: 1 + rnd(12) }, (_, i) => ({
      id: `c${i}`,
      date: day(),
      amount: rnd(100000) / 100,
      kind: rnd(5) ? "invoice" : "adjustment",
    }));
    const payments = Array.from({ length: rnd(12) }, (_, i) => pay(`p${i}`, day(), rnd(100000) / 100));
    const rows = allocateThisMonthFirst(charges, payments);
    const cents = (list, key) => list.reduce((s, r) => s + Math.round(r[key] * 100), 0);
    const owed = Math.max(0, cents(charges, "amount") - cents(payments, "amount"));
    assert.equal(cents(rows, "remaining"), owed);
    assert.equal(cents(rows.applications, "amount"), cents(rows, "paid"));
  }
});
