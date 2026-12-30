/**
 * Looks for entries that make the reports wrong, or probably do.
 * Pure: takes plain records, writes nothing. `error` means the data is
 * definitely inconsistent; `check` means it looks odd and a person must decide.
 */
const DAY_MS = 86400000;
const DUPLICATE_DAYS = 3;
/** A price this many times above or below the usual one is reported. */
const PRICE_FACTOR = 1.35;
const MIN_PRICES = 5;

const id = (ref) => String(ref?._id || ref || "");
const day = (date) => (date ? new Date(date).toISOString().slice(0, 10) : "");
const money = (n) => Math.round((Number(n) || 0) * 100) / 100;

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function groupBy(rows, key) {
  const map = new Map();
  for (const row of rows) {
    const k = key(row);
    if (map.has(k)) map.get(k).push(row);
    else map.set(k, [row]);
  }
  return [...map.values()];
}

/** Pairs each record with the one just before it when they match and are close in time. */
function repeats(rows, key, dateField, maxDays) {
  const found = [];
  for (const group of groupBy(rows, key)) {
    group.sort((a, b) => new Date(a[dateField]) - new Date(b[dateField]));
    for (let i = 1; i < group.length; i++) {
      const gap = new Date(day(group[i][dateField])) - new Date(day(group[i - 1][dateField]));
      if (gap <= maxDays * DAY_MS) found.push([group[i - 1], group[i]]);
    }
  }
  return found;
}

function oddPrices(rows, key) {
  const found = [];
  for (const group of groupBy(rows, key)) {
    const priced = group.filter((r) => r.price > 0);
    const usual = priced.length >= MIN_PRICES ? median(priced.map((r) => r.price)) : 0;
    for (const row of group) {
      const odd =
        row.price <= 0 ||
        (usual > 0 && (row.price > usual * PRICE_FACTOR || row.price < usual / PRICE_FACTOR));
      if (odd) found.push({ ...row, usual: money(usual) });
    }
  }
  return found;
}

/** Marks one odd-looking entry. Changing its price or amount makes it a new one. */
const hideRef = (checkId, item) => [checkId, item.key, item.price ?? item.amount ?? ""].join(":");

function findWarnings(data, today) {
  const hiddenRefs = new Set(data.hiddenRefs || []);
  const hidden = [];
  const partyName = new Map(data.customers.map((c) => [id(c), c.name]));
  const supplierName = new Map(data.suppliers.map((s) => [id(s), s.name]));
  const productName = new Map(data.products.map((p) => [id(p), p.name]));
  const party = (ref) => partyName.get(id(ref)) || "?";
  const supplier = (ref) => supplierName.get(id(ref)) || "?";
  const product = (ref) => productName.get(id(ref)) || "?";
  const personName = new Map(
    [...data.workers, ...data.salesmen].map((p) => [id(p), p.name])
  );

  // Months that have ended, from the first month a bill was entered.
  const billMonths = new Set(
    data.expenses.filter((e) => e.category === "electricity").map((e) => day(e.expenseDate).slice(0, 7))
  );
  const firstBill = [...billMonths].sort()[0];
  const workMonths = new Set(data.batches.map((b) => day(b.productionDate).slice(0, 7)));
  const missingElectricity = [...workMonths]
    .filter((m) => firstBill && m > firstBill && m < today.slice(0, 7) && !billMonths.has(m))
    .sort()
    .map((month) => ({ key: month, name: month, href: "/dashboard/expenses/electricity" }));

  const negativeStock = [
    ...data.rawStock
      .filter((r) => r.kg < -0.5)
      .map((r) => ({
        key: r.material,
        name: r.material,
        quantity: r.kg,
        unit: "kg",
        href: "/dashboard/inventory/movements",
      })),
    ...data.finishedStock
      .filter((r) => r.quantity < 0)
      .map((r) => ({
        key: `${id(r.productId)}-${id(r.warehouseId)}`,
        name: r.name,
        note: r.warehouseName,
        quantity: r.quantity,
        unit: r.unitLabel,
        href: r.isOldStock
          ? "/dashboard/old-inventory"
          : `/dashboard/inventory/finished?edit=${id(r.productId)}`,
      })),
  ].sort((a, b) => a.quantity - b.quantity);

  const deletedParty = data.payments
    .filter((p) => !partyName.has(id(p.customer)))
    .map((p) => ({ key: id(p), name: p.notes || p.method, date: day(p.paymentDate), amount: p.amount }));

  const stockedClaims = new Set(data.claimMovements.map((m) => id(m.refId)));
  const partyEntryIds = new Set(data.partyEntries.map(id));
  const incompleteClaims = data.claims
    .filter((c) => c.status !== "cancelled")
    .map((c) => ({
      claim: c,
      noCredit: !partyEntryIds.has(id(c.ledgerEntry)),
      noStock:
        !stockedClaims.has(id(c)) &&
        c.items.some(
          (i) => i.disposition === "returned" || (i.disposition === "rework" && i.recoveredKg !== 0)
        ),
    }))
    .filter((r) => r.noStock || (r.noCredit && r.claim.refundAmount > 0))
    .map(({ claim, noCredit, noStock }) => ({
      key: id(claim),
      name: party(claim.customer),
      note: claim.claimNo,
      date: day(claim.claimDate),
      missing: noCredit && noStock ? "both" : noCredit ? "credit" : "stock",
      href: `/dashboard/claims?edit=${id(claim)}`,
    }));

  const invoiced = new Map();
  for (const e of data.partyEntries) {
    if (e.type === "invoice" && e.builty) {
      invoiced.set(id(e.builty), money((invoiced.get(id(e.builty)) || 0) + e.amount));
    }
  }
  const orderLedger = data.builties
    .filter((b) => Math.abs((invoiced.get(id(b)) || 0) - (b.totalAmount || 0)) > 0.01)
    .map((b) => ({
      key: id(b),
      name: party(b.customer),
      note: b.builtyNo,
      date: day(b.builtyDate),
      amount: b.totalAmount,
      other: invoiced.get(id(b)) || 0,
      href: `/dashboard/builty/${id(b)}`,
    }));

  const credited = new Set(data.partyEntries.filter((e) => e.instrument).map((e) => id(e.instrument)));
  const supplierPaid = new Set(data.supplierEntries.map((e) => id(e.sourceInstrument)));
  const chequeOneSided = data.instruments
    .filter((i) => i.status === "transferred" && !(credited.has(id(i)) && supplierPaid.has(id(i))))
    .map((i) => ({
      key: id(i),
      name: party(i.customer),
      note: supplier(i.transfer?.supplier),
      date: day(i.transfer?.transferDate),
      amount: i.amount,
      href: "/dashboard/cheques",
    }));

  const pair = (rows, build) =>
    rows.map(([first, second]) => ({ key: `${id(first)}-${id(second)}`, ...build(first, second) }));
  const lines = (b) =>
    b.items
      .map((i) => `${id(i.product)}:${i.quantity}`)
      .sort()
      .join();

  const duplicateOrders = pair(
    repeats(data.builties, (b) => [id(b.customer), b.totalAmount, lines(b)].join("|"), "builtyDate", DUPLICATE_DAYS),
    (a, b) => ({
      name: party(b.customer),
      note: `${a.builtyNo} / ${b.builtyNo}`,
      orders: [a, b].map((o) => ({ id: id(o), no: o.builtyNo, date: day(o.builtyDate) })),
      date: day(b.builtyDate),
      otherDate: day(a.builtyDate),
      amount: b.totalAmount,
      href: `/dashboard/builty/${id(b)}`,
    })
  );
  const duplicatePayments = pair(
    repeats(
      data.payments.filter((p) => p.amount > 0 && partyName.has(id(p.customer))),
      (p) => [id(p.customer), p.amount].join("|"),
      "paymentDate",
      DUPLICATE_DAYS
    ),
    (a, b) => ({
      name: party(b.customer),
      note: a.method === b.method ? b.method : `${a.method} / ${b.method}`,
      date: day(b.paymentDate),
      otherDate: day(a.paymentDate),
      amount: b.amount,
      href: `/dashboard/party/customers/${id(b.customer)}`,
    })
  );
  const duplicatePurchases = pair(
    repeats(
      data.purchases,
      (p) => [id(p.supplier), p.materialType, p.quantityKg, p.totalAmount].join("|"),
      "purchaseDate",
      DUPLICATE_DAYS
    ),
    (a, b) => ({
      name: supplier(b.supplier),
      note: `${b.quantityKg} kg`,
      date: day(b.purchaseDate),
      otherDate: day(a.purchaseDate),
      amount: b.totalAmount,
      href: `/dashboard/suppliers/${id(b.supplier)}`,
    })
  );
  const expenseHref = (e) => {
    if (e.worker) return `/dashboard/expenses/salaries/${id(e.worker)}`;
    if (e.salesman) return `/dashboard/salesmen/${id(e.salesman)}`;
    if (e.category === "electricity") return "/dashboard/expenses/electricity/history";
    if (e.category === "taxes") return "/dashboard/expenses/taxes/history";
    return "/dashboard/expenses/other/history";
  };
  const duplicateExpenses = pair(
    repeats(
      data.expenses,
      (e) =>
        [e.category, id(e.worker), id(e.salesman), id(e.batch), e.stage, e.title, e.notes, e.amount].join("|"),
      "expenseDate",
      0
    ),
    (a, b) => ({
      name: personName.get(id(b.worker || b.salesman)) || b.title || b.notes || b.category.replace(/_/g, " "),
      date: day(b.expenseDate),
      otherDate: day(a.expenseDate),
      amount: b.amount,
      href: expenseHref(b),
    })
  );

  const salePrices = oddPrices(
    data.builties.flatMap((b) =>
      b.items.map((i, n) => ({
        key: `${id(b)}-${n}`,
        group: `${id(i.product)}|${i.priceBasis || "selling"}`,
        price: i.unitPrice || 0,
        name: product(i.product),
        note: `${party(b.customer)} · ${b.builtyNo}`,
        date: day(b.builtyDate),
        href: `/dashboard/builty/${id(b)}`,
      }))
    ),
    (r) => r.group
  ).map(({ group, ...row }) => row);
  const purchasePrices = oddPrices(
    data.purchases.map((p) => ({
      key: id(p),
      group: p.materialType,
      price: p.ratePerKg || 0,
      name: supplier(p.supplier),
      note: `${p.materialType} · ${p.quantityKg} kg`,
      date: day(p.purchaseDate),
      href: `/dashboard/suppliers/${id(p.supplier)}`,
    })),
    (r) => r.group
  ).map(({ group, ...row }) => row);

  const future = (rows, field, build) =>
    rows.filter((r) => day(r[field]) > today).map((r) => ({ key: id(r), date: day(r[field]), ...build(r) }));
  const futureDates = [
    ...future(data.builties, "builtyDate", (b) => ({
      name: party(b.customer),
      note: b.builtyNo,
      amount: b.totalAmount,
      href: `/dashboard/builty/${id(b)}`,
    })),
    ...future(data.payments, "paymentDate", (p) => ({
      name: party(p.customer),
      amount: p.amount,
      href: `/dashboard/party/customers/${id(p.customer)}`,
    })),
    ...future(data.purchases, "purchaseDate", (p) => ({
      name: supplier(p.supplier),
      amount: p.totalAmount,
      href: `/dashboard/suppliers/${id(p.supplier)}`,
    })),
    ...future(data.expenses, "expenseDate", (e) => ({
      name: personName.get(id(e.worker || e.salesman)) || e.title || e.category.replace(/_/g, " "),
      amount: e.amount,
      href: expenseHref(e),
    })),
    ...future(data.batches, "productionDate", (b) => ({
      name: b.batchNo,
      href: "/dashboard/production/history",
    })),
  ];

  const checks = [
    ["missingElectricity", "error", missingElectricity],
    ["negativeStock", "error", negativeStock],
    ["incompleteClaims", "error", incompleteClaims],
    ["deletedParty", "error", deletedParty],
    ["chequeOneSided", "error", chequeOneSided],
    ["orderLedger", "error", orderLedger],
    ["salePrices", "check", salePrices],
    ["purchasePrices", "check", purchasePrices],
    ["duplicateOrders", "check", duplicateOrders],
    ["duplicatePayments", "check", duplicatePayments],
    ["duplicatePurchases", "check", duplicatePurchases],
    ["duplicateExpenses", "check", duplicateExpenses],
    ["futureDates", "check", futureDates],
  ].map(([key, level, items]) => ({
    id: key,
    level,
    // Only odd-looking entries can be marked correct; a real mismatch cannot.
    items:
      level === "error"
        ? items
        : items
            .map((item) => ({ ...item, ref: hideRef(key, item) }))
            .filter((item) => {
              if (!hiddenRefs.has(item.ref)) return true;
              hidden.push({ ...item, checkId: key });
              return false;
            }),
  }));

  const count = (level) =>
    checks.filter((c) => c.level === level).reduce((n, c) => n + c.items.length, 0);
  return { today, errors: count("error"), toCheck: count("check"), checks, hidden };
}

module.exports = { findWarnings };
