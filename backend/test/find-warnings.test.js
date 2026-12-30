const test = require("node:test");
const assert = require("node:assert/strict");
const { findWarnings } = require("../src/modules/warnings/find-warnings");

const empty = {
  customers: [{ _id: "c1", name: "Party" }],
  suppliers: [{ _id: "s1", name: "Supplier" }],
  products: [{ _id: "p1", name: "Hub" }],
  workers: [], salesmen: [], builties: [], payments: [], instruments: [], partyEntries: [],
  supplierEntries: [], claims: [], claimMovements: [], purchases: [], expenses: [], batches: [],
  finishedStock: [], rawStock: [],
};
const run = (data) => {
  const report = findWarnings({ ...empty, ...data }, "2026-12-31");
  return Object.fromEntries(report.checks.map((c) => [c.id, c.items]));
};
const order = (_id, builtyDate, unitPrice = 100, quantity = 1) => ({
  _id, builtyNo: _id, customer: "c1", builtyDate, totalAmount: unitPrice * quantity,
  items: [{ product: "p1", quantity, unitPrice }],
});
const invoice = (b) => ({ _id: `i${b._id}`, type: "invoice", builty: b._id, amount: b.totalAmount });

test("clean records give no warnings", () => {
  const b = order("b1", "2026-12-01");
  const report = findWarnings({ ...empty, builties: [b], partyEntries: [invoice(b)] }, "2026-12-31");
  assert.equal(report.errors + report.toCheck, 0);
});

test("electricity is expected only for finished months after the first bill", () => {
  const batches = ["06", "07", "08", "12"].map((m) => ({ _id: m, productionDate: `2026-${m}-10` }));
  const expenses = [{ _id: "e", category: "electricity", amount: 5, expenseDate: "2026-07-31" }];
  assert.deepEqual(run({ batches, expenses }).missingElectricity.map((r) => r.name), ["2026-08"]);
});

test("a price far from the usual one, or zero, is reported", () => {
  const builties = [100, 100, 110, 105, 95, 1, 0].map((p, i) => order(`b${i}`, `2026-0${i + 1}-01`, p));
  assert.deepEqual(run({ builties }).salePrices.map((r) => r.price), [1, 0]);
});

test("equal orders are duplicates only when close together", () => {
  const near = [order("a", "2026-10-01"), order("b", "2026-10-03")];
  const far = [order("a", "2026-10-01"), order("b", "2026-10-20")];
  assert.equal(run({ builties: near }).duplicateOrders.length, 1);
  assert.equal(run({ builties: far }).duplicateOrders.length, 0);
});

test("a claim without its credit or stock is reported unless cancelled", () => {
  const claim = (over) => ({
    _id: "k", claimNo: "K", customer: "c1", claimDate: "2026-09-20", status: "open",
    refundAmount: 50, ledgerEntry: null, items: [{ disposition: "returned" }], ...over,
  });
  assert.equal(run({ claims: [claim()] }).incompleteClaims[0].missing, "both");
  assert.equal(run({ claims: [claim({ status: "cancelled" })] }).incompleteClaims.length, 0);
  const saved = {
    claims: [claim({ ledgerEntry: "L" })],
    partyEntries: [{ _id: "L", type: "adjustment", amount: 50 }],
    claimMovements: [{ refId: "k" }],
  };
  assert.equal(run(saved).incompleteClaims.length, 0);
});

test("a transferred cheque must be on both ledgers", () => {
  const instruments = [{ _id: "q", customer: "c1", status: "transferred", amount: 9, transfer: { supplier: "s1" } }];
  const partyEntries = [{ _id: "L", type: "adjustment", instrument: "q", amount: 9 }];
  const supplierEntries = [{ sourceInstrument: "q" }];
  assert.equal(run({ instruments, supplierEntries }).chequeOneSided.length, 1);
  assert.equal(run({ instruments, supplierEntries, partyEntries }).chequeOneSided.length, 0);
});

test("deleted parties, missing invoices, negative stock and future entries are reported", () => {
  const out = run({
    payments: [{ _id: "x", customer: "gone", amount: 5, paymentDate: "2026-10-01", method: "cash" }],
    builties: [order("b1", "2027-01-05")],
    finishedStock: [{ productId: "p1", name: "Hub", quantity: -2 }, { productId: "p2", quantity: 3 }],
  });
  for (const key of ["deletedParty", "orderLedger", "negativeStock", "futureDates"]) {
    assert.equal(out[key].length, 1, key);
  }
});

test("an entry marked correct stays hidden until its price changes", () => {
  const at = (p) => [100, 100, 110, 105, 95, p].map((v, i) => order(`b${i}`, `2026-0${i + 1}-01`, v));
  const [item] = run({ builties: at(1) }).salePrices;
  const again = findWarnings({ ...empty, builties: at(1), hiddenRefs: [item.ref] }, "2026-12-31");
  assert.equal(again.toCheck, 0);
  assert.equal(again.hidden[0].checkId, "salePrices");
  assert.equal(run({ builties: at(2), hiddenRefs: [item.ref] }).salePrices.length, 1);
});
