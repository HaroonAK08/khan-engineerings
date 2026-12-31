const Customer = require("../customers/customer.model");
const Supplier = require("../suppliers/supplier.model");
const Builty = require("../builty/builty.model");
const Purchase = require("../purchases/purchase.model");
const ProductionBatch = require("../production/production.model");
const Product = require("../products/product.model");
const Worker = require("../workers/worker.model");
const Salesman = require("../salesmen/salesman.model");
const PartyGroup = require("../party-groups/party-group.model");
const CustomerLedgerEntry = require("../customers/customer-ledger.model");
const CustomerPayment = require("../customers/customer-payment.model");
const customerService = require("../customers/customer.service");
const supplierService = require("../suppliers/supplier.service");
const ledgerService = require("../ledger/ledger.service");
const builtyService = require("../builty/builty.service");
const purchaseService = require("../purchases/purchase.service");
const productionService = require("../production/production.service");
const expenseService = require("../expenses/expense.service");
const inventoryService = require("../inventory/inventory.service");
const financeService = require("../finance/finance.service");
const mongoose = require("mongoose");
const {
  buildExcel,
  buildExcelMulti,
  buildPdf,
  money,
  fmtDate,
  sendExcel,
  sendPdf,
} = require("./export.util");
const { allocateThisMonthFirst } = require("../../utils/allocate-payments");

function httpError(message, statusCode) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function parseDate(value, label = "Date") {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw httpError(`${label} is invalid`, 400);
  return d;
}

function periodLabel(dateFrom, dateTo) {
  if (dateFrom && dateTo) return `${dateFrom} - ${dateTo}`;
  if (dateFrom) return `From ${dateFrom}`;
  if (dateTo) return `Until ${dateTo}`;
  return "All time";
}

/** Currency-prefixed money, for the headline figures in a statement sent to another party. */
function moneyRs(n) {
  return `Rs ${money(n)}`;
}

function emptySearchResults() {
  return {
    customers: [],
    suppliers: [],
    orders: [],
    purchases: [],
    batches: [],
    products: [],
    workers: [],
    salesmen: [],
    groups: [],
  };
}

function batchProductName(batch) {
  const out = (batch.outputs || [])[0];
  if (out?.product && typeof out.product === "object")
    return out.product.name || "";
  if (batch.product && typeof batch.product === "object")
    return batch.product.name || "";
  return "";
}

function batchQty(batch) {
  const fromOutputs = (batch.outputs || []).reduce(
    (sum, row) => sum + (row.quantity || 0),
    0,
  );
  return fromOutputs || batch.goodUnits || 0;
}

async function globalSearch({ q, limit = 8 } = {}) {
  const term = (q || "").trim();
  if (!term || term.length < 2) {
    return { q: term, results: emptySearchResults() };
  }
  const re = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  const lim = Math.min(Math.max(Number(limit) || 8, 1), 25);

  const [customers, suppliers] = await Promise.all([
    Customer.find({ $or: [{ name: re }, { phone: re }, { email: re }] })
      .sort({ name: 1 })
      .limit(lim)
      .lean(),
    Supplier.find({
      $or: [{ name: re }, { nameUr: re }, { phone: re }, { email: re }],
    })
      .sort({ name: 1 })
      .limit(lim)
      .lean(),
  ]);
  const customerIds = customers.map((c) => c._id);
  const supplierIds = suppliers.map((s) => s._id);

  const [orders, purchases, batches, products, workers, salesmen, groups] =
    await Promise.all([
      Builty.find({
        $or: [
          { builtyNo: re },
          { billNo: re },
          { notes: re },
          ...(customerIds.length ? [{ customer: { $in: customerIds } }] : []),
        ],
      })
        .populate("customer", "name")
        .sort({ builtyDate: -1 })
        .limit(lim)
        .lean(),
      Purchase.find({
        $or: [
          { invoiceNo: re },
          { notes: re },
          { vehicleNo: re },
          ...(supplierIds.length ? [{ supplier: { $in: supplierIds } }] : []),
        ],
      })
        .populate("supplier", "name nameUr")
        .sort({ purchaseDate: -1 })
        .limit(lim)
        .lean(),
      ProductionBatch.find({ $or: [{ batchNo: re }, { notes: re }] })
        .populate("product", "name sku")
        .populate("outputs.product", "name sku")
        .sort({ productionDate: -1 })
        .limit(lim)
        .lean(),
      Product.find({ $or: [{ name: re }, { sku: re }] })
        .sort({ name: 1 })
        .limit(lim)
        .lean(),
      Worker.find({ $or: [{ name: re }, { nameUr: re }, { job: re }] })
        .sort({ name: 1 })
        .limit(lim)
        .lean(),
      Salesman.find({ $or: [{ name: re }, { phone: re }] })
        .sort({ name: 1 })
        .limit(lim)
        .lean(),
      PartyGroup.find({ name: re }).sort({ name: 1 }).limit(lim).lean(),
    ]);

  return {
    q: term,
    results: {
      customers: customers.map((c) => ({
        id: c._id,
        label: c.name,
        meta: c.phone || c.email || "",
        href: `/dashboard/party/customers/${c._id}`,
      })),
      suppliers: suppliers.map((s) => ({
        id: s._id,
        label: s.name,
        meta: s.phone || s.email || s.nameUr || "",
        href: `/dashboard/suppliers/${s._id}`,
      })),
      orders: orders.map((o) => ({
        id: o._id,
        label: o.billNo ? `${o.builtyNo} / ${o.billNo}` : o.builtyNo,
        meta: `${o.customer?.name || ""} · ${money(o.totalAmount)}`,
        href: `/dashboard/builty/${o._id}`,
      })),
      purchases: purchases.map((p) => ({
        id: p._id,
        label: p.invoiceNo || `Purchase ${fmtDate(p.purchaseDate)}`,
        meta: `${p.supplier?.name || ""} · ${p.quantityKg} kg`,
        href: "/dashboard/inventory",
      })),
      batches: batches.map((b) => ({
        id: b._id,
        label: b.batchNo || String(b._id).slice(-6),
        meta: `${batchProductName(b)} · ${batchQty(b)} units`,
        href: `/dashboard/production/history?q=${encodeURIComponent(b.batchNo || "")}`,
      })),
      products: products.map((p) => ({
        id: p._id,
        label: p.name,
        meta: p.sku || "",
        href: `/dashboard/products?q=${encodeURIComponent(p.name)}`,
      })),
      workers: workers.map((w) => ({
        id: w._id,
        label: w.name,
        meta: w.job || w.nameUr || "",
        href: `/dashboard/expenses/salaries/${w._id}`,
      })),
      salesmen: salesmen.map((s) => ({
        id: s._id,
        label: s.name,
        meta: s.phone || "",
        href: `/dashboard/salesmen/${s._id}`,
      })),
      groups: groups.map((g) => ({
        id: g._id,
        label: g.name,
        meta: g.notes || "",
        href: `/dashboard/party/groups/${g._id}`,
      })),
    },
  };
}

async function customerStatement(customerId, { dateFrom, dateTo } = {}) {
  const customer = await customerService.getById(customerId);
  const filter = { customer: customerId };
  if (dateFrom || dateTo) {
    filter.entryDate = {};
    if (dateFrom) filter.entryDate.$gte = parseDate(dateFrom, "dateFrom");
    if (dateTo) {
      const end = parseDate(dateTo, "dateTo");
      end.setHours(23, 59, 59, 999);
      filter.entryDate.$lte = end;
    }
  }

  const entries = await CustomerLedgerEntry.find(filter)
    .populate("builty", "builtyNo billNo")
    .populate("payment", "amount method")
    .sort({ entryDate: 1, createdAt: 1 });

  let running = 0;
  // Opening balance = all entries before dateFrom
  if (dateFrom) {
    const prior = await CustomerLedgerEntry.find({
      customer: customerId,
      entryDate: { $lt: parseDate(dateFrom, "dateFrom") },
    });
    for (const e of prior) {
      if (e.type === "invoice") running += e.amount;
      else if (e.type === "payment") running -= e.amount;
      else if (e.type === "adjustment") running += e.signedAmount ?? 0;
    }
  }

  function isInternalNote(notes) {
    return /^Payment [a-f0-9]{24}$/i.test(String(notes || "").trim());
  }

  const openingBalance = Math.round(running * 100) / 100;
  const lines = [];
  let bal = openingBalance;
  for (const e of entries) {
    let debit = 0;
    let credit = 0;
    if (e.type === "invoice") {
      debit = e.amount;
      bal += e.amount;
    } else if (e.type === "payment") {
      credit = e.amount;
      bal -= e.amount;
    } else if (e.type === "adjustment") {
      const s = e.signedAmount ?? 0;
      if (s >= 0) debit = s;
      else credit = Math.abs(s);
      bal += s;
    }

    let reference = "";
    const b = e.builty;
    const bNo = b?.builtyNo ? String(b.builtyNo).trim() : "";
    const billNo = b?.billNo ? String(b.billNo).trim() : "";
    if (e.type === "invoice") {
      if (bNo && billNo) {
        reference = `${bNo} · Bill: ${billNo}`;
      } else if (billNo) {
        reference = `Bill: ${billNo}`;
      } else if (bNo) {
        reference = bNo;
      } else {
        reference = e.notes || "Builty";
      }
    } else if (e.type === "payment") {
      reference =
        e.notes && !isInternalNote(e.notes) ? e.notes : "Party payment";
    } else if (e.type === "adjustment") {
      reference = e.notes && !isInternalNote(e.notes) ? e.notes : "Adjustment";
    } else {
      reference = e.notes || e.type;
    }

    lines.push({
      id: e._id,
      date: e.entryDate,
      type: e.type,
      reference,
      builtyNo: bNo,
      billNo: billNo,
      paymentId: e.payment ? String(e.payment) : "",
      debit: Math.round(debit * 100) / 100,
      credit: Math.round(credit * 100) / 100,
      balance: Math.round(bal * 100) / 100,
      notes: e.notes || "",
    });
  }

  const closingBalance = await customerService.getBalance(customerId);

  return {
    party: {
      id: customer._id,
      name: customer.name,
      phone: customer.phone || "",
      email: customer.email || "",
      address: customer.address || "",
      type: "customer",
    },
    period: { from: dateFrom || null, to: dateTo || null },
    openingBalance,
    closingBalance,
    periodBalance: Math.round(bal * 100) / 100,
    lines,
  };
}

async function groupStatement(groupId, { dateFrom, dateTo } = {}) {
  const PartyGroup = require("../party-groups/party-group.model");
  const Customer = require("../customers/customer.model");
  const group = await PartyGroup.findById(groupId);
  if (!group) throw httpError("Party group not found", 404);

  const members = await Customer.find({ group: groupId }).sort({ name: 1 });
  const parties = [];
  let openingBalance = 0;
  let closingBalance = 0;
  let periodBalance = 0;

  for (const member of members) {
    const s = await customerStatement(String(member._id), { dateFrom, dateTo });
    parties.push({
      partyId: String(s.party.id),
      name: s.party.name,
      phone: s.party.phone || "",
      openingBalance: s.openingBalance,
      closingBalance: s.closingBalance,
      periodBalance: s.periodBalance,
      lineCount: s.lines.length,
    });
    openingBalance += s.openingBalance;
    closingBalance += s.closingBalance;
    periodBalance += s.periodBalance;
  }

  return {
    group: { id: String(group._id), name: group.name },
    period: { from: dateFrom || null, to: dateTo || null },
    openingBalance: Math.round(openingBalance * 100) / 100,
    closingBalance: Math.round(closingBalance * 100) / 100,
    periodBalance: Math.round(periodBalance * 100) / 100,
    parties,
  };
}

async function customersOverviewStatement({ dateFrom, dateTo } = {}) {
  const Customer = require("../customers/customer.model");
  const members = await Customer.find({ isActive: true }).sort({ name: 1 });
  const parties = [];
  let openingBalance = 0;
  let closingBalance = 0;
  let periodBalance = 0;

  for (const member of members) {
    const s = await customerStatement(String(member._id), { dateFrom, dateTo });
    if (
      s.openingBalance === 0 &&
      s.closingBalance === 0 &&
      s.periodBalance === 0 &&
      s.lines.length === 0
    ) {
      continue;
    }
    parties.push({
      partyId: String(s.party.id),
      name: s.party.name,
      phone: s.party.phone || "",
      openingBalance: s.openingBalance,
      closingBalance: s.closingBalance,
      periodBalance: s.periodBalance,
      lineCount: s.lines.length,
    });
    openingBalance += s.openingBalance;
    closingBalance += s.closingBalance;
    periodBalance += s.periodBalance;
  }

  return {
    group: null,
    period: { from: dateFrom || null, to: dateTo || null },
    openingBalance: Math.round(openingBalance * 100) / 100,
    closingBalance: Math.round(closingBalance * 100) / 100,
    periodBalance: Math.round(periodBalance * 100) / 100,
    parties,
  };
}

async function supplierStatement(supplierId, { dateFrom, dateTo } = {}) {
  const supplier = await supplierService.getById(supplierId);
  const entries = await ledgerService.listBySupplier(supplierId, {
    dateFrom,
    dateTo,
  });
  const chronological = [...entries].reverse();

  let openingBalance = 0;
  if (dateFrom) {
    const LedgerEntry = require("../ledger/ledger.model");
    const prior = await LedgerEntry.find({
      supplier: supplierId,
      entryDate: { $lt: parseDate(dateFrom, "dateFrom") },
    });
    for (const e of prior) {
      if (e.type === "purchase") openingBalance += e.amount;
      else if (e.type === "payment") openingBalance -= e.amount;
      else if (e.type === "adjustment") openingBalance += e.signedAmount ?? 0;
    }
  }
  openingBalance = Math.round(openingBalance * 100) / 100;

  let bal = openingBalance;
  const lines = chronological.map((e) => {
    let debit = 0;
    let credit = 0;
    if (e.type === "purchase") {
      debit = e.amount;
      bal += e.amount;
    } else if (e.type === "payment") {
      credit = e.amount;
      bal -= e.amount;
    } else if (e.type === "adjustment") {
      const s = e.signedAmount ?? 0;
      if (s >= 0) debit = s;
      else credit = Math.abs(s);
      bal += s;
    }
    return {
      id: e._id,
      date: e.entryDate,
      type: e.type,
      reference: e.purchase?.invoiceNo || e.notes || e.type,
      purchase: e.purchase
        ? {
            invoiceNo: e.purchase.invoiceNo || "",
            materialType: e.purchase.materialType || "",
            quantityKg: e.purchase.quantityKg ?? "",
            ratePerKg: e.purchase.ratePerKg ?? 0,
            freightAmount: e.purchase.freightAmount ?? 0,
            totalAmount: e.purchase.totalAmount ?? 0,
          }
        : null,
      debit: Math.round(debit * 100) / 100,
      credit: Math.round(credit * 100) / 100,
      balance: Math.round(bal * 100) / 100,
      notes: e.notes || "",
    };
  });

  const closingBalance = await supplierService.getBalance(supplierId);

  return {
    party: {
      id: supplier._id,
      name: supplier.name,
      phone: supplier.phone || "",
      email: supplier.email || "",
      address: supplier.address || "",
      type: "supplier",
    },
    period: { from: dateFrom || null, to: dateTo || null },
    openingBalance,
    closingBalance,
    periodBalance: Math.round(bal * 100) / 100,
    lines,
  };
}

async function exportSales(query, format, res) {
  const report = await builtyService.getSalesReport(query);
  const drilledParty = Boolean(query.customerId || report.party);
  const view = ["whole", "party", "group"].includes(query.view)
    ? query.view
    : "party";
  const viewLabel = drilledParty
    ? `Party — ${report.party?.name || "detail"}`
    : view === "whole"
      ? "Overall"
      : view === "group"
        ? "Group wise"
        : "Party wise";
  const meta = {
    "Builty count": report.totals.orderCount,
    "Gross sales": money(report.totals.grossSales ?? report.totals.totalSales),
    "Returns / claims": money(report.totals.salesReturns ?? 0),
    "Net sales (after returns)": money(report.totals.totalSales),
    "Hub sales (net)": money(report.totals.hubSales),
    "Drum sales (net)": money(report.totals.drumSales),
    "Other sales (net)": money(report.totals.otherSales ?? 0),
    "Money received in period": money(report.totals.moneyReceived),
    "Paid so far on these orders": money(report.totals.totalPaid),
    "Still unpaid on these orders": money(report.totals.outstanding),
    "Hub units (net)": report.totals.hubUnits ?? 0,
    "Drum units (net)": report.totals.drumUnits ?? 0,
    "Other units (net)": report.totals.otherUnits ?? 0,
    "Total units (net)": report.totals.totalUnits ?? 0,
    "Units returned": report.totals.returnedUnits ?? 0,
    Period: periodLabel(query.dateFrom, query.dateTo),
    View: viewLabel,
    Group: report.group?.name || "All groups",
    Party: report.party?.name || "",
  };
  const title = report.party
    ? `Sales report — ${report.party.name}`
    : report.group
      ? `Sales report — ${report.group.name}`
      : "Sales report";

  const partyColumns = ["Party", "Orders", "Sales", "Paid", "Outstanding"];
  const partyRows = (report.topCustomers || []).map((p) => [
    p.name,
    p.orderCount,
    money(p.totalSales),
    money(p.totalPaid),
    money(p.outstanding),
  ]);

  const groupColumns = [
    "Group",
    "Parties",
    "Orders",
    "Sales",
    "Paid",
    "Outstanding",
  ];
  const groupRows = (report.byGroup || []).map((g) => [
    g.name,
    g.partyCount,
    g.orderCount,
    money(g.totalSales),
    money(g.totalPaid),
    money(g.outstanding),
  ]);

  const recordColumns = [
    "Builty",
    "Bill",
    "Party",
    "Date",
    "Total",
    "Paid",
    "Balance",
    "Status",
  ];
  const recordSource = report.records?.length
    ? report.records
    : report.outstanding || [];
  const recordRows = recordSource.map((o) => [
    o.orderNo,
    o.billNo || "—",
    o.customer,
    fmtDate(o.orderDate),
    money(o.totalAmount),
    money(o.amountPaid),
    money(o.balance),
    o.paymentStatus,
  ]);

  const itemColumns = ["Product", "Qty sold", "Avg price", "Sales"];
  const hubItemRows = (report.byProduct || [])
    .filter((p) => (p.family || "hub") === "hub")
    .map((p) => [p.name, p.quantity, money(p.avgUnitPrice), money(p.revenue)]);
  const drumItemRows = (report.byProduct || [])
    .filter((p) => p.family === "drum")
    .map((p) => [p.name, p.quantity, money(p.avgUnitPrice), money(p.revenue)]);

  if (format === "pdf") {
    const sections = [];
    if (hubItemRows.length) {
      sections.push({
        heading: "Hub — items sold",
        columns: itemColumns,
        rows: hubItemRows,
      });
    }
    if (drumItemRows.length) {
      sections.push({
        heading: "Drum — items sold",
        columns: itemColumns,
        rows: drumItemRows,
      });
    }
    if (drilledParty) {
      sections.push({
        heading: `All builties — ${report.party?.name || "Party"}`,
        columns: recordColumns,
        rows: recordRows,
      });
    } else if (view === "group") {
      sections.push({
        heading: "Sales by group",
        columns: groupColumns,
        rows: groupRows,
      });
    } else if (view === "party") {
      sections.push({
        heading: "Sales by party",
        columns: partyColumns,
        rows: partyRows,
      });
    } else {
      sections.push({
        heading: "Overall totals",
        columns: ["Metric", "Value"],
        rows: [
          ["Builty count", report.totals.orderCount],
          ["Gross sales", money(report.totals.grossSales ?? report.totals.totalSales)],
          ["Returns / claims", money(report.totals.salesReturns ?? 0)],
          ["Net sales (after returns)", money(report.totals.totalSales)],
          ["Hub sales (net)", money(report.totals.hubSales)],
          ["Drum sales (net)", money(report.totals.drumSales)],
          ["Other sales (net)", money(report.totals.otherSales ?? 0)],
          ["Money received in period", money(report.totals.moneyReceived)],
          ["Paid so far on these orders", money(report.totals.totalPaid)],
          ["Still unpaid on these orders", money(report.totals.outstanding)],
          ["Hub units (net)", report.totals.hubUnits ?? 0],
          ["Drum units (net)", report.totals.drumUnits ?? 0],
          ["Other units (net)", report.totals.otherUnits ?? 0],
          ["Total units (net)", report.totals.totalUnits ?? 0],
          ["Units returned", report.totals.returnedUnits ?? 0],
        ],
      });
      sections.push({
        heading: "All builties",
        columns: recordColumns,
        rows: recordRows,
      });
    }
    const buf = await buildPdf({
      title,
      subtitle: "Khan Engineerings",
      metaLines: Object.entries(meta)
        .filter(([, v]) => v !== "" && v != null)
        .map(([k, v]) => `${k}: ${v}`),
      sections,
    });
    return sendPdf(
      res,
      buf,
      drilledParty ? "sales-party-report.pdf" : "sales-report.pdf",
    );
  }
  const buf = await buildExcel({
    title,
    sheetName: "Sales",
    columns: drilledParty
      ? recordColumns
      : view === "group"
        ? groupColumns
        : view === "whole"
          ? recordColumns
          : partyColumns,
    rows: drilledParty
      ? recordRows
      : view === "group"
        ? groupRows
        : view === "whole"
          ? recordRows
          : partyRows,
    meta,
  });
  return sendExcel(
    res,
    buf,
    drilledParty ? "sales-party-report.xlsx" : "sales-report.xlsx",
  );
}

async function exportPurchases(query, format, res) {
  const report = await purchaseService.getReport(query);
  const drilledParty = Boolean(query.supplier || report.party);
  const view = ["whole", "party"].includes(query.view) ? query.view : "party";
  const viewLabel = drilledParty
    ? `Supplier — ${report.party?.name || "detail"}`
    : view === "whole"
      ? "Overall"
      : "Party wise";

  const partyColumns = ["Supplier", "Purchases", "Kg", "Spend", "Avg rate"];
  const partyRows = (report.byParty || report.bySupplier || []).map((s) => [
    s.name || s.supplierName || "Unknown",
    s.purchaseCount || s.count || 0,
    s.totalKg || s.kg || 0,
    money(s.totalSpend || s.spend || 0),
    money(s.avgRate || 0),
  ]);

  const recordColumns = ["Date", "Supplier", "Material", "Kg", "Rate", "Spend"];
  const recordRows = (report.records || []).map((r) => [
    fmtDate(r.date),
    r.supplierName,
    r.materialType,
    r.quantityKg,
    money(r.ratePerKg),
    money(r.spend),
  ]);

  const meta = {
    Period: periodLabel(query.dateFrom, query.dateTo),
    View: viewLabel,
    Supplier: report.party?.name || "",
    "Total kg": report.totals?.totalKg ?? "",
    "Total spend": money(report.totals?.totalSpend),
    Purchases: report.totals?.purchaseCount ?? "",
  };
  const title = report.party
    ? `Purchase report — ${report.party.name}`
    : "Purchase report";

  if (format === "pdf") {
    const sections = [];
    if (drilledParty) {
      sections.push({
        heading: `All purchases — ${report.party?.name || "Supplier"}`,
        columns: recordColumns,
        rows: recordRows,
      });
    } else if (view === "whole") {
      sections.push({
        heading: "Overall totals",
        columns: ["Metric", "Value"],
        rows: [
          ["Purchases", report.totals?.purchaseCount ?? 0],
          ["Total kg", report.totals?.totalKg ?? 0],
          ["Total spend", money(report.totals?.totalSpend)],
          ["Avg rate", money(report.totals?.avgRate)],
        ],
      });
      sections.push({
        heading: "All purchases",
        columns: recordColumns,
        rows: recordRows,
      });
    } else {
      sections.push({
        heading: "Purchases by supplier",
        columns: partyColumns,
        rows: partyRows,
      });
    }
    const buf = await buildPdf({
      title,
      subtitle: "Khan Engineerings",
      metaLines: Object.entries(meta)
        .filter(([, v]) => v !== "" && v != null)
        .map(([k, v]) => `${k}: ${v}`),
      sections,
    });
    return sendPdf(
      res,
      buf,
      drilledParty ? "purchases-supplier-report.pdf" : "purchases-report.pdf",
    );
  }
  const buf = await buildExcel({
    title,
    sheetName: "Purchases",
    columns: drilledParty || view === "whole" ? recordColumns : partyColumns,
    rows: drilledParty || view === "whole" ? recordRows : partyRows,
    meta,
  });
  return sendExcel(
    res,
    buf,
    drilledParty ? "purchases-supplier-report.xlsx" : "purchases-report.xlsx",
  );
}

async function exportProduction(query, format, res) {
  if (query.product) {
    return exportProductionProduct(query.product, query, format, res);
  }
  const report = await productionService.getReport(query);
  const hubColumns = [
    "Product",
    "Pieces",
    "Scrap kg",
    "Avg sell / pc",
    "Sold price",
  ];
  const drumColumns = [
    "Product",
    "Pieces",
    "Daig kg",
    "Avg sell / pc",
    "Sold price",
  ];
  const toHubRow = (p) => [
    p.name,
    p.goodUnits,
    p.scrapKg ?? 0,
    p.avgSellPerPiece ?? 0,
    p.soldPrice ?? 0,
  ];
  const toDrumRow = (p) => [
    p.name,
    p.goodUnits,
    p.daigKg ?? 0,
    p.avgSellPerPiece ?? 0,
    p.soldPrice ?? 0,
  ];
  const hubRows = (report.byProduct || [])
    .filter((p) => (p.family || "hub") === "hub")
    .map(toHubRow);
  const drumRows = (report.byProduct || [])
    .filter((p) => p.family === "drum")
    .map(toDrumRow);
  const sections = [
    {
      heading: "Hub",
      columns: hubColumns,
      rows: hubRows.length ? hubRows : [["—", 0, 0, 0, 0]],
    },
    {
      heading: "Drum",
      columns: drumColumns,
      rows: drumRows.length ? drumRows : [["—", 0, 0, 0, 0]],
    },
  ];
  const meta = {
    Period: periodLabel(query.dateFrom, query.dateTo),
    Batches: report.totals.batchCount,
    Hub: report.totals.byFamily?.hub ?? 0,
    Drum: report.totals.byFamily?.drum ?? 0,
    "Scrap used (kg)":
      report.totals.byMaterial?.scrap ?? report.totals.scrapKg ?? 0,
    "Daig used (kg)":
      report.totals.byMaterial?.daig ?? report.totals.daigKg ?? 0,
    "Good units": report.totals.goodUnits,
    "Reject rate": `${report.totals.rejectRate}%`,
    "Sold price": report.totals.soldPrice ?? 0,
    "Units sold": report.totals.unitsSold ?? 0,
  };
  const title = "Production report";
  if (format === "pdf") {
    const buf = await buildPdf({
      title,
      subtitle: "Khan Engineerings",
      sections,
      metaLines: Object.entries(meta).map(([k, v]) => `${k}: ${v}`),
    });
    return sendPdf(res, buf, "production-report.pdf");
  }
  const buf = await buildExcel({
    title,
    sheetName: "Production",
    sections,
    meta,
  });
  return sendExcel(res, buf, "production-report.xlsx");
}

async function exportProductionProduct(productId, query, format, res) {
  const report = await productionService.getProductReport(productId, query);
  const columns = ["Date", "Runs", "Pieces", "Used kg", "Waste kg"];
  const rows = (report.byDate || []).map((d) => [
    d.date,
    d.runs,
    d.quantity,
    d.usedKg,
    d.wasteKg,
  ]);
  const detailColumns = [
    "Date",
    "Pieces",
    "Used kg",
    "Waste kg",
    "Waste %",
    "Material",
  ];
  const detailRows = (report.runs || []).map((r) => [
    r.date,
    r.quantity,
    r.usedKg,
    r.wasteKg,
    `${r.wastePercent}%`,
    r.materialType,
  ]);
  const meta = {
    Product: report.product.name,
    Family: report.product.family || "",
    Period: periodLabel(query.dateFrom, query.dateTo),
    Runs: report.totals.runCount,
    Pieces: report.totals.pieces,
    "Used kg": report.totals.usedKg,
    "Waste %": `${report.totals.wastePercent}%`,
  };
  const title = `Production — ${report.product.name}`;
  if (format === "pdf") {
    const buf = await buildPdf({
      title,
      subtitle: "Khan Engineerings",
      metaLines: Object.entries(meta).map(([k, v]) => `${k}: ${v}`),
      sections: [
        { heading: "By date", columns, rows },
        { heading: "Run details", columns: detailColumns, rows: detailRows },
      ],
    });
    return sendPdf(
      res,
      buf,
      `production-${report.product.name.replace(/[^\w.-]+/g, "_")}.pdf`,
    );
  }
  const buf = await buildExcel({
    title,
    sheetName: "By date",
    columns,
    rows,
    meta,
  });
  return sendExcel(
    res,
    buf,
    `production-${report.product.name.replace(/[^\w.-]+/g, "_")}.xlsx`,
  );
}

async function exportExpenses(query, format, res) {
  const report = await expenseService.getCostReport(query);
  const columns = ["Category", "Amount", "Count"];
  const rows = (report.byCategory || []).map((c) => [
    c.label || c.category || "—",
    money(c.amount || 0),
    c.count || 0,
  ]);
  const meta = {
    Period: periodLabel(query.dateFrom, query.dateTo),
    "Total operating": money(report.totals?.totalOperatingCost || 0),
    Expenses: report.totals?.expenseCount || 0,
  };
  const title = "Expense / cost report";
  if (format === "pdf") {
    const buf = await buildPdf({
      title,
      subtitle: "Khan Engineerings",
      columns,
      rows,
      metaLines: Object.entries(meta).map(([k, v]) => `${k}: ${v}`),
    });
    return sendPdf(res, buf, "expenses-report.pdf");
  }
  const buf = await buildExcel({
    title,
    sheetName: "Expenses",
    columns,
    rows,
    meta,
  });
  return sendExcel(res, buf, "expenses-report.xlsx");
}

function inventorySummaryRows(report) {
  const scrapKg =
    report.raw?.scrapKg ??
    report.raw?.byMaterial?.scrap?.availableKg ??
    report.raw?.availableKg ??
    0;
  const daigKg =
    report.raw?.daigKg ?? report.raw?.byMaterial?.daig?.availableKg ?? 0;
  const hubUnits = report.finishedStock?.hubUnits ?? 0;
  const drumUnits = report.finishedStock?.drumUnits ?? 0;
  const totalUnits = report.finishedStock?.totalUnits ?? 0;
  return {
    scrapKg,
    daigKg,
    hubUnits,
    drumUnits,
    totalUnits,
    summaryRows: [
      ["Raw scrap available (kg)", Number(scrapKg)],
      ["Raw daig available (kg)", Number(daigKg)],
      ["Finished hub units", Number(hubUnits)],
      ["Finished drum units", Number(drumUnits)],
      ["Finished total units", Number(totalUnits)],
    ],
    finishedRows: (report.finishedStock?.items || []).map((i) => [
      i.name,
      (i.family || "hub") === "drum" ? "Drum" : "Hub",
      i.quantity,
    ]),
  };
}

async function exportInventory(query, format, res) {
  const report = await inventoryService.getInventoryReport(query);
  const { summaryRows, finishedRows } = inventorySummaryRows(report);
  const asOfLabel = query.asOf
    ? String(query.asOf)
    : report.asOf
      ? new Date(report.asOf).toISOString().slice(0, 10)
      : "today";
  const meta = {
    "As of": asOfLabel,
    Period: periodLabel(query.dateFrom, query.dateTo),
  };
  const title = "Inventory report";
  const sections = [
    { heading: "Stock summary", columns: ["Item", "Value"], rows: summaryRows },
    {
      heading: "Finished goods",
      columns: ["Product", "Type", "Qty"],
      rows: finishedRows,
    },
  ];
  if (format === "pdf") {
    const buf = await buildPdf({
      title,
      subtitle: "Khan Engineerings",
      metaLines: Object.entries(meta).map(([k, v]) => `${k}: ${v}`),
      sections,
    });
    return sendPdf(res, buf, "inventory-report.pdf");
  }
  const buf = await buildExcel({
    title,
    sheetName: "Inventory",
    meta,
    sections,
  });
  return sendExcel(res, buf, "inventory-report.xlsx");
}

async function exportFinance(query, format, res) {
  const overview = await financeService.getOverview(query);
  const columns = ["Line", "Amount"];
  const rows = [
    [
      "Sales (invoiced)",
      money(
        overview.profitAndLoss.salesGross ?? overview.profitAndLoss.revenue,
      ),
    ],
    [
      "Claim credits / sales returns",
      money(overview.profitAndLoss.salesReturns || 0),
    ],
    ["Revenue", money(overview.profitAndLoss.revenue)],
    ["COGS", money(overview.profitAndLoss.cogs)],
    ["Gross profit", money(overview.profitAndLoss.grossProfit)],
    ["Other expenses", money(overview.profitAndLoss.otherExpenses)],
    ["Net profit", money(overview.profitAndLoss.netProfit)],
    ["Cash in", money(overview.cashFlow.cashIn)],
    ["Cash out", money(overview.cashFlow.cashOut)],
    ["Net cash", money(overview.cashFlow.net)],
  ];
  const meta = {
    Period: periodLabel(
      overview.period.from?.toISOString?.()?.slice(0, 10) || query.dateFrom,
      overview.period.to?.toISOString?.()?.slice(0, 10) || query.dateTo,
    ),
  };
  const title = "Finance P&L report";
  if (format === "pdf") {
    const buf = await buildPdf({
      title,
      subtitle: "Khan Engineerings",
      columns,
      rows,
      metaLines: Object.entries(meta).map(([k, v]) => `${k}: ${v}`),
    });
    return sendPdf(res, buf, "finance-report.pdf");
  }
  const buf = await buildExcel({
    title,
    sheetName: "PnL",
    columns,
    rows,
    meta,
  });
  return sendExcel(res, buf, "finance-report.xlsx");
}

async function exportStatement(type, id, query, format, res) {
  const statement =
    type === "customer"
      ? await customerStatement(id, query)
      : await supplierStatement(id, query);
  const columns = [
    "Date",
    "Type",
    "Builty",
    "Bill No.",
    "Reference",
    "Debit",
    "Credit",
    "Balance",
  ];
  const rows = [];

  if (statement.openingBalance !== 0 || query.dateFrom) {
    rows.push([
      query.dateFrom ? fmtDate(query.dateFrom) : "—",
      "Opening",
      "—",
      "—",
      "Opening balance",
      "—",
      "—",
      money(statement.openingBalance),
    ]);
  }

  for (const l of statement.lines) {
    rows.push({
      cells: [
        fmtDate(l.date),
        l.type,
        l.builtyNo || "—",
        l.billNo || "—",
        l.reference,
        l.debit ? money(l.debit) : "—",
        l.credit ? money(l.credit) : "—",
        money(l.balance),
      ],
      bg: l.type === "payment" ? "#e8f5e9" : null,
    });
  }

  if (statement.lines.length > 0) {
    const totalDebit = statement.lines.reduce((s, l) => s + (l.debit || 0), 0);
    const totalCredit = statement.lines.reduce(
      (s, l) => s + (l.credit || 0),
      0,
    );
    rows.push({
      bold: true,
      cells: [
        "Total",
        "",
        "",
        "",
        "",
        money(totalDebit),
        money(totalCredit),
        money(statement.periodBalance ?? statement.closingBalance),
      ],
    });
  }

  const meta = {
    Party: statement.party.name,
    Period: periodLabel(query.dateFrom, query.dateTo),
    Opening: money(statement.openingBalance),
    Closing: money(statement.closingBalance),
  };
  const title = `${type === "customer" ? "Customer" : "Supplier"} statement — ${statement.party.name}`;
  const filename = `${type}-statement-${statement.party.name.replace(/\s+/g, "-").toLowerCase()}`;
  if (format === "pdf") {
    const buf = await buildPdf({
      title,
      subtitle: "Khan Engineerings",
      columns,
      rows,
      metaLines: Object.entries(meta).map(([k, v]) => `${k}: ${v}`),
    });
    return sendPdf(res, buf, `${filename}.pdf`);
  }
  const buf = await buildExcel({
    title,
    sheetName: "Statement",
    columns,
    rows,
    meta,
  });
  return sendExcel(res, buf, `${filename}.xlsx`);
}

async function exportGroupStatement(groupId, query, format, res) {
  const statement = await groupStatement(groupId, query);
  const columns = ["Party", "Phone", "Opening", "Period", "Closing", "Lines"];
  const rows = statement.parties.map((p) => [
    p.name,
    p.phone || "",
    money(p.openingBalance),
    money(p.periodBalance),
    money(p.closingBalance),
    p.lineCount,
  ]);
  if (rows.length > 0) {
    rows.push([
      "Total",
      "",
      money(statement.openingBalance),
      money(statement.periodBalance),
      money(statement.closingBalance),
      "",
    ]);
  }
  const meta = {
    Group: statement.group.name,
    Period: periodLabel(query.dateFrom, query.dateTo),
    Opening: money(statement.openingBalance),
    Closing: money(statement.closingBalance),
    Parties: statement.parties.length,
  };
  const title = `Group statement — ${statement.group.name}`;
  const filename = `group-statement-${statement.group.name.replace(/\s+/g, "-").toLowerCase()}`;
  if (format === "pdf") {
    const buf = await buildPdf({
      title,
      subtitle: "Khan Engineerings",
      columns,
      rows,
      metaLines: Object.entries(meta).map(([k, v]) => `${k}: ${v}`),
    });
    return sendPdf(res, buf, `${filename}.pdf`);
  }
  const buf = await buildExcel({
    title,
    sheetName: "Group",
    columns,
    rows,
    meta,
  });
  return sendExcel(res, buf, `${filename}.xlsx`);
}

async function exportCustomersOverviewStatement(query, format, res) {
  const statement = await customersOverviewStatement(query);
  const columns = ["Party", "Phone", "Opening", "Period", "Closing", "Lines"];
  const rows = statement.parties.map((p) => [
    p.name,
    p.phone || "",
    money(p.openingBalance),
    money(p.periodBalance),
    money(p.closingBalance),
    p.lineCount,
  ]);
  if (rows.length > 0) {
    rows.push([
      "Total",
      "",
      money(statement.openingBalance),
      money(statement.periodBalance),
      money(statement.closingBalance),
      "",
    ]);
  }
  const meta = {
    View: "Overall",
    Period: periodLabel(query.dateFrom, query.dateTo),
    Opening: money(statement.openingBalance),
    Closing: money(statement.closingBalance),
    Parties: statement.parties.length,
  };
  const title = "Customer statements — Overall";
  if (format === "pdf") {
    const buf = await buildPdf({
      title,
      subtitle: "Khan Engineerings",
      columns,
      rows,
      metaLines: Object.entries(meta).map(([k, v]) => `${k}: ${v}`),
    });
    return sendPdf(res, buf, "customers-overview-statement.pdf");
  }
  const buf = await buildExcel({
    title,
    sheetName: "Customers",
    columns,
    rows,
    meta,
  });
  return sendExcel(res, buf, "customers-overview-statement.xlsx");
}

function dateRangeFilter(field, dateFrom, dateTo) {
  if (!dateFrom && !dateTo) return {};
  const range = {};
  if (dateFrom) range.$gte = parseDate(dateFrom, "dateFrom");
  if (dateTo) {
    const end = parseDate(dateTo, "dateTo");
    end.setHours(23, 59, 59, 999);
    range.$lte = end;
  }
  return { [field]: range };
}

function roundMoney(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function inDateRange(date, dateFrom, dateTo) {
  if (!dateFrom && !dateTo) return true;
  const t = new Date(date).getTime();
  if (Number.isNaN(t)) return false;
  if (dateFrom) {
    const from = parseDate(dateFrom, "dateFrom");
    from.setHours(0, 0, 0, 0);
    if (t < from.getTime()) return false;
  }
  if (dateTo) {
    const to = parseDate(dateTo, "dateTo");
    to.setHours(23, 59, 59, 999);
    if (t > to.getTime()) return false;
  }
  return true;
}

async function loadReceivablesLedgerData() {
  const [builties, adjustments, payments, creditAdjustments, allGroups] =
    await Promise.all([
      Builty.find({})
        .populate("customer", "name phone group")
        .populate({ path: "items.product", select: "name sku weightKg" })
        .sort({ builtyDate: 1, createdAt: 1 })
        .lean(),
      CustomerLedgerEntry.find({ type: "adjustment", signedAmount: { $gt: 0 } })
        .populate("customer", "name phone group")
        .sort({ entryDate: 1, createdAt: 1 })
        .lean(),
      CustomerPayment.find({}).select("customer amount paymentDate").lean(),
      CustomerLedgerEntry.find({ type: "adjustment", signedAmount: { $lt: 0 } })
        .select("customer signedAmount entryDate")
        .lean(),
      PartyGroup.find({}).select("name").lean(),
    ]);
  return {
    builties,
    adjustments,
    payments,
    creditAdjustments,
    groupNameMap: new Map(allGroups.map((g) => [String(g._id), g.name])),
  };
}

function buildReceivablesReportFromData(
  data,
  {
    dateFrom,
    dateTo,
    asOfDate,
    allowedCustomerIds = null,
    groupMeta = null,
    partyMeta = null,
  } = {},
) {
  const asOf = asOfDate ? String(asOfDate).slice(0, 10) : null;
  const { builties, adjustments, payments, creditAdjustments, groupNameMap } =
    data;

  const paymentsByCustomer = new Map();
  for (const p of payments) {
    if (asOf && !inDateRange(p.paymentDate, null, asOf)) continue;
    const id = String(p.customer || "");
    if (!id) continue;
    const list = paymentsByCustomer.get(id) || [];
    list.push({
      id: String(p._id),
      date: p.paymentDate,
      amount: p.amount || 0,
    });
    paymentsByCustomer.set(id, list);
  }
  for (const a of creditAdjustments) {
    if (asOf && !inDateRange(a.entryDate, null, asOf)) continue;
    const id = String(a.customer || "");
    if (!id) continue;
    const list = paymentsByCustomer.get(id) || [];
    list.push({
      id: String(a._id),
      date: a.entryDate,
      amount: Math.abs(a.signedAmount || 0),
    });
    paymentsByCustomer.set(id, list);
  }

  const byCustomer = new Map();

  function ensureParty(customerDoc, customerId) {
    const id = String(customerId || "");
    if (allowedCustomerIds && !allowedCustomerIds.has(id)) return null;
    if (!byCustomer.has(id)) {
      let partyGroupId = "";
      if (customerDoc && typeof customerDoc === "object" && customerDoc.group) {
        partyGroupId = String(customerDoc.group._id || customerDoc.group || "");
      }
      const c =
        customerDoc && typeof customerDoc === "object"
          ? {
              id,
              name: customerDoc.name || "—",
              phone: customerDoc.phone || "",
              groupId: partyGroupId,
            }
          : { id, name: "—", phone: "", groupId: "" };
      byCustomer.set(id, { ...c, previousPending: [], builties: [] });
    }
    return byCustomer.get(id);
  }

  for (const a of adjustments) {
    if (asOf && !inDateRange(a.entryDate, null, asOf)) continue;
    const cust = a.customer;
    const id = cust && typeof cust === "object" ? cust._id : a.customer;
    const party = ensureParty(cust, id);
    if (!party) continue;
    party.previousPending.push({
      type: "previous_pending",
      id: String(a._id),
      date: a.entryDate,
      reference: a.notes?.trim() || "Previous pending",
      totalAmount: roundMoney(a.signedAmount || a.amount),
      products: [],
      productLines: [],
      href: `/dashboard/party/customers/${party.id}`,
    });
  }

  for (const b of builties) {
    if (asOf && !inDateRange(b.builtyDate, null, asOf)) continue;
    const cust = b.customer;
    const id = cust && typeof cust === "object" ? cust._id : b.customer;
    const party = ensureParty(cust, id);
    if (!party) continue;
    const productLines = builtyProductLines(b);
    const products = (Array.isArray(b.items) ? b.items : [])
      .map((line) => formatBuiltyItemLine(line))
      .filter(Boolean);
    if (Number(b.discountAmount) > 0) {
      products.push(`Discount given −${formatMoneyPlain(b.discountAmount)}`);
    }
    party.builties.push({
      type: "builty",
      id: String(b._id),
      date: b.builtyDate,
      reference: b.builtyNo,
      totalAmount: roundMoney(b.totalAmount),
      products,
      productLines,
      href: `/dashboard/builty/${b._id}`,
    });
  }

  const records = [];
  for (const party of byCustomer.values()) {
    const charges = [
      ...party.previousPending.map((item) => ({
        ...item,
        kind: "adjustment",
        amount: item.totalAmount,
      })),
      ...party.builties.map((item) => ({
        ...item,
        kind: "invoice",
        amount: item.totalAmount,
      })),
    ];
    const allocated = allocateThisMonthFirst(
      charges,
      paymentsByCustomer.get(party.id) || [],
    );
    const byId = new Map(allocated.map((c) => [c.id, c]));

    for (const item of [...party.previousPending, ...party.builties]) {
      const row = byId.get(item.id);
      const amountPaid = roundMoney(row?.paid || 0);
      const balance = roundMoney(row?.remaining ?? item.totalAmount);
      if (balance <= 0) continue;
      if (!inDateRange(item.date, dateFrom, dateTo)) continue;

      records.push({
        id: item.id,
        type: item.type,
        date: item.date,
        reference: item.reference,
        partyId: party.id,
        partyName: party.name,
        partyPhone: party.phone,
        groupId: party.groupId || "",
        products: item.products || [],
        productLines: item.productLines || [],
        totalAmount: item.totalAmount,
        amountPaid,
        balance,
        href: item.href,
      });
    }
  }

  records.sort(
    (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
  );

  const byPartyMap = new Map();
  for (const r of records) {
    const key = r.partyId || r.partyName;
    const existing = byPartyMap.get(key);
    if (existing) {
      existing.balance = roundMoney(existing.balance + r.balance);
      existing.recordCount += 1;
    } else {
      byPartyMap.set(key, {
        partyId: r.partyId,
        name: r.partyName,
        phone: r.partyPhone,
        groupId: r.groupId || "",
        balance: r.balance,
        recordCount: 1,
      });
    }
  }
  const byParty = [...byPartyMap.values()].sort(
    (a, b) => b.balance - a.balance,
  );

  const byGroupMap = new Map();
  for (const p of byParty) {
    const key = p.groupId || "__ungrouped__";
    const existing = byGroupMap.get(key);
    if (existing) {
      existing.balance = roundMoney(existing.balance + p.balance);
      existing.recordCount += p.recordCount;
      existing.partyCount += 1;
    } else {
      byGroupMap.set(key, {
        groupId: p.groupId || "",
        name: p.groupId ? groupNameMap.get(p.groupId) || "—" : "Ungrouped",
        balance: p.balance,
        recordCount: p.recordCount,
        partyCount: 1,
      });
    }
  }
  const byGroup = [...byGroupMap.values()].sort(
    (a, b) => b.balance - a.balance,
  );
  const totalReceivable = roundMoney(
    records.reduce((s, r) => s + r.balance, 0),
  );

  return {
    period: { from: dateFrom || null, to: dateTo || null },
    group: groupMeta,
    party: partyMeta,
    totals: {
      totalReceivable,
      partyCount: byParty.length,
      groupCount: byGroup.filter((g) => Boolean(g.groupId)).length,
      recordCount: records.length,
    },
    byParty,
    byGroup,
    records,
  };
}

/**
 * Money still to collect after payment allocation (this month's builties first,
 * then older, then previous pending). With no dates = full outstanding (khata).
 * With a date range = unpaid builties / pending in that period only.
 */
async function getReceivablesReport({
  dateFrom,
  dateTo,
  groupId,
  customerId,
  asOfDate,
} = {}) {
  let allowedCustomerIds = null;
  let groupMeta = null;
  let partyMeta = null;

  if (groupId === "__ungrouped__" || groupId === "ungrouped") {
    groupMeta = { id: "", name: "Ungrouped" };
    const members = await Customer.find({
      $or: [{ group: null }, { group: { $exists: false } }],
    })
      .select("_id")
      .lean();
    allowedCustomerIds = new Set(members.map((m) => String(m._id)));
  } else if (groupId) {
    const group = await PartyGroup.findById(groupId).lean();
    if (!group) throw httpError("Party group not found", 404);
    groupMeta = { id: String(group._id), name: group.name };
    const members = await Customer.find({ group: group._id })
      .select("_id")
      .lean();
    allowedCustomerIds = new Set(members.map((m) => String(m._id)));
  }

  if (customerId) {
    if (!mongoose.isValidObjectId(customerId))
      throw httpError("Invalid party", 400);
    const customer = await Customer.findById(customerId)
      .select("name phone")
      .lean();
    if (!customer) throw httpError("Party not found", 404);
    partyMeta = { id: String(customer._id), name: customer.name };
    const id = String(customer._id);
    if (allowedCustomerIds && !allowedCustomerIds.has(id)) {
      allowedCustomerIds = new Set();
    } else {
      allowedCustomerIds = new Set([id]);
    }
  }

  const data = await loadReceivablesLedgerData();
  return buildReceivablesReportFromData(data, {
    dateFrom,
    dateTo,
    asOfDate,
    allowedCustomerIds,
    groupMeta,
    partyMeta,
  });
}

function isoDateOnMonthDay(year, monthIndex0, dayOfMonth) {
  const lastDay = new Date(year, monthIndex0 + 1, 0).getDate();
  const day = Math.min(Math.max(Number(dayOfMonth) || 1, 1), lastDay);
  return toIsoDateLocal(new Date(year, monthIndex0, day, 12, 0, 0, 0));
}

function dayOrdinalLabel(dayOfMonth) {
  const n = Math.trunc(Number(dayOfMonth) || 0);
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  if (n % 10 === 1) return `${n}st`;
  if (n % 10 === 2) return `${n}nd`;
  if (n % 10 === 3) return `${n}rd`;
  return `${n}th`;
}

/**
 * Jan–Dec matrix of receivables as of a selected date (payments after that date ignored).
 * Overall = rows are party groups; with groupId = rows are parties.
 */
async function getMonthlyReceivablesReport({ date, year, groupId } = {}) {
  const asOfRaw = date || toIsoDateLocal(new Date());
  const asOf = parseDate(asOfRaw, "date");
  asOf.setHours(23, 59, 59, 999);
  const y = Number(year) || asOf.getFullYear();
  const bounds = yearBounds(y);
  const dateFrom = toIsoDateLocal(bounds.start);
  const dateTo = toIsoDateLocal(asOf);
  const asOfIso = toIsoDateLocal(asOf);

  const report = await getReceivablesReport({
    dateFrom,
    dateTo,
    asOfDate: asOfIso,
    groupId: groupId || undefined,
  });

  const months = MONTH_LABELS.map((label, i) => ({
    key: `${y}-${String(i + 1).padStart(2, "0")}`,
    label,
  }));

  function emptyMonthMap() {
    return Object.fromEntries(months.map((m) => [m.key, 0]));
  }

  const mode = groupId ? "party" : "group";
  const groupNameById = new Map(
    (report.byGroup || []).map((g) => [
      g.groupId || "__ungrouped__",
      g.name || "Ungrouped",
    ]),
  );

  const rowsMap = new Map();
  for (const r of report.records || []) {
    const mk = monthKeyFromDate(r.date);
    if (!mk.startsWith(`${y}-`)) continue;
    const balance = roundMoney(r.balance || 0);
    if (balance <= 0) continue;

    let rowId;
    let rowName;
    if (mode === "party") {
      rowId = r.partyId || r.partyName || "unknown";
      rowName = r.partyName || "—";
    } else {
      rowId = r.groupId || "__ungrouped__";
      rowName = groupNameById.get(rowId) || (r.groupId ? "—" : "Ungrouped");
    }

    if (!rowsMap.has(rowId)) {
      rowsMap.set(rowId, {
        id: rowId === "__ungrouped__" ? "" : rowId,
        name: rowName,
        months: emptyMonthMap(),
        total: 0,
      });
    }
    const row = rowsMap.get(rowId);
    row.months[mk] = roundMoney((row.months[mk] || 0) + balance);
    row.total = roundMoney(row.total + balance);
  }

  const rows = [...rowsMap.values()].sort((a, b) => b.total - a.total);
  const monthTotals = emptyMonthMap();
  let grandTotal = 0;
  for (const row of rows) {
    for (const m of months) {
      monthTotals[m.key] = roundMoney(
        (monthTotals[m.key] || 0) + (row.months[m.key] || 0),
      );
    }
    grandTotal = roundMoney(grandTotal + row.total);
  }

  return {
    year: y,
    asOf: asOfIso,
    period: { from: dateFrom, to: dateTo },
    group: report.group || null,
    mode,
    months,
    rows,
    totals: {
      months: monthTotals,
      total: grandTotal,
      rowCount: rows.length,
    },
  };
}

async function sumAmountAsOf(Model, match, field = "amount") {
  const result = await Model.aggregate([
    { $match: match },
    { $group: { _id: null, total: { $sum: `$${field}` }, count: { $sum: 1 } } },
  ]);
  return roundMoney(result[0]?.total || 0);
}

async function getCashBalanceAsOf(asOfIso) {
  const end = parseDate(asOfIso, "asOf");
  end.setHours(23, 59, 59, 999);
  const LedgerEntry = require("../ledger/ledger.model");
  const FinanceEntry = require("../finance/finance.model");
  const BatchExpense = require("../expenses/expense.model");
  const [paymentsIn, incomeIn, supplierOut, mfgOut, otherOut] =
    await Promise.all([
      sumAmountAsOf(CustomerPayment, { paymentDate: { $lte: end } }, "amount"),
      sumAmountAsOf(
        FinanceEntry,
        { type: "income", entryDate: { $lte: end } },
        "amount",
      ),
      sumAmountAsOf(
        LedgerEntry,
        {
          type: "payment",
          method: { $ne: "cheque" },
          entryDate: { $lte: end },
        },
        "amount",
      ),
      sumAmountAsOf(BatchExpense, { expenseDate: { $lte: end } }, "amount"),
      sumAmountAsOf(
        FinanceEntry,
        // A reworked claim's loss is logged here too, but no cash left.
        { type: "expense", category: { $ne: "claim_rework" }, entryDate: { $lte: end } },
        "amount",
      ),
    ]);
  return roundMoney(paymentsIn + incomeIn - supplierOut - mfgOut - otherOut);
}

function snapshotAsOfForMonth(
  y,
  monthIndex0,
  { single, dayOfMonth, fromStr, toStr, todayIso },
) {
  if (single) {
    const asOf = isoDateOnMonthDay(y, monthIndex0, dayOfMonth);
    // Future cutoffs (e.g. Nov/Dec when today is Oct) stay blank — not confirmed yet.
    if (todayIso && asOf > todayIso) return null;
    return asOf;
  }
  const monthStart = `${y}-${String(monthIndex0 + 1).padStart(2, "0")}-01`;
  const monthEnd = toIsoDateLocal(new Date(y, monthIndex0 + 1, 0, 12, 0, 0, 0));
  if (monthEnd < fromStr || monthStart > toStr) return null;
  return monthEnd <= toStr ? monthEnd : toStr;
}

function roundQtyValue(n) {
  return Math.round((Number(n) || 0) * 1000) / 1000;
}

/**
 * Yearly calendar: name on the left, Jan–Dec of the year across.
 * Parties / groups = amount still to receive. Suppliers = amount still to pay.
 * Inventory / cash = stock or cash on hand as of that day each month.
 * dateMode=single = same day-of-month cutoff in every month (e.g. 11th of Jan…Dec).
 * dateMode=range = documents inside dateFrom/dateTo, bucketed by month
 *   (for inventory/cash: month-end snapshots inside the range).
 */
async function getYearlyCalendarReport({
  year,
  mode = "party",
  dateMode = "range",
  date,
  dateFrom,
  dateTo,
  family,
} = {}) {
  const view = ["party", "group", "supplier", "inventory", "cash"].includes(
    String(mode),
  )
    ? String(mode)
    : "party";
  const single = String(dateMode || "range") === "single";
  const inventoryFamily = ["all", "hub", "drum"].includes(String(family || ""))
    ? String(family)
    : "all";

  let y = Number(year);
  let fromStr;
  let toStr;
  let asOfIso;
  let dayOfMonth = null;

  if (single) {
    const asOfRaw = date || toIsoDateLocal(new Date());
    const asOf = parseDate(asOfRaw, "date");
    if (!Number.isInteger(y) || y < 2000 || y > 2100) y = asOf.getFullYear();
    dayOfMonth = asOf.getDate();
    fromStr = isoDateOnMonthDay(y, 0, dayOfMonth);
    toStr = isoDateOnMonthDay(y, 11, dayOfMonth);
    asOfIso = toIsoDateLocal(asOf);
  } else {
    if (!Number.isInteger(y) || y < 2000 || y > 2100) {
      if (dateFrom) {
        y = parseDate(dateFrom, "dateFrom").getFullYear();
      } else {
        y = new Date().getFullYear();
      }
    }
    const bounds = yearBounds(y);
    const start = dateFrom ? parseDate(dateFrom, "dateFrom") : bounds.start;
    start.setHours(0, 0, 0, 0);
    const end = dateTo ? parseDate(dateTo, "dateTo") : bounds.end;
    end.setHours(23, 59, 59, 999);
    const clippedStart =
      start.getTime() < bounds.start.getTime() ? bounds.start : start;
    const clippedEnd = end.getTime() > bounds.end.getTime() ? bounds.end : end;
    if (clippedStart.getTime() > clippedEnd.getTime()) {
      throw httpError("dateFrom must be before dateTo", 400);
    }
    fromStr = toIsoDateLocal(clippedStart);
    toStr = toIsoDateLocal(clippedEnd);
    asOfIso = toStr;
  }

  const months = MONTH_LABELS.map((label, i) => ({
    key: `${y}-${String(i + 1).padStart(2, "0")}`,
    label,
  }));

  const todayIso = toIsoDateLocal(new Date());
  const asOfOpts = { single, dayOfMonth, fromStr, toStr, todayIso };

  function emptyMonthMap() {
    return Object.fromEntries(months.map((m) => [m.key, 0]));
  }

  /** Latest month whose day-of-month cutoff has already occurred (single mode). */
  function focusMonthKey() {
    if (!single) return toStr.slice(0, 7);
    for (let i = 11; i >= 0; i -= 1) {
      if (snapshotAsOfForMonth(y, i, asOfOpts)) return months[i].key;
    }
    return asOfIso && asOfIso <= todayIso ? asOfIso.slice(0, 7) : `${y}-01`;
  }

  const rowsMap = new Map();
  function ensureRow(rowId, rowName, href, unit) {
    if (!rowsMap.has(rowId)) {
      rowsMap.set(rowId, {
        id: rowId === "__ungrouped__" ? "" : rowId,
        name: rowName,
        href: href || "",
        unit: unit || "money",
        months: emptyMonthMap(),
        total: 0,
      });
    }
    return rowsMap.get(rowId);
  }
  function addAmount(rowId, rowName, monthKey, amount, href) {
    const value = roundMoney(amount || 0);
    if (value <= 0) return;
    if (!monthKey.startsWith(`${y}-`)) return;
    const row = ensureRow(rowId, rowName, href, "money");
    row.months[monthKey] = roundMoney((row.months[monthKey] || 0) + value);
    row.total = roundMoney(row.total + value);
  }
  function setSnapshot(rowId, rowName, monthKey, amount, unit, href) {
    if (!monthKey.startsWith(`${y}-`)) return;
    const row = ensureRow(rowId, rowName, href || "", unit || "money");
    if (href) row.href = href;
    const value =
      unit === "kg" ? roundQtyValue(amount) : roundMoney(Number(amount) || 0);
    row.months[monthKey] = value;
  }

  function finishSnapshotRows(amountKind) {
    const focusKey = focusMonthKey();
    const rows = [...rowsMap.values()].sort(
      (a, b) =>
        Number(b.months[focusKey] || 0) - Number(a.months[focusKey] || 0),
    );
    const monthTotals = emptyMonthMap();
    let focusGrand = 0;
    for (const row of rows) {
      row.total = Number(row.months[focusKey] || 0);
      focusGrand = roundMoney(focusGrand + row.total);
      for (const m of months) {
        monthTotals[m.key] = roundMoney(
          (monthTotals[m.key] || 0) + (Number(row.months[m.key]) || 0),
        );
      }
    }
    return {
      year: y,
      mode: view,
      dateMode: single ? "single" : "range",
      asOf: asOfIso,
      dayOfMonth,
      period: { from: fromStr, to: toStr },
      amountKind,
      valueKind: "snapshot",
      months,
      rows,
      totals: {
        months: monthTotals,
        total: focusGrand,
        rowCount: rows.length,
      },
    };
  }

  if (view === "inventory") {
    if (inventoryFamily === "all") {
      for (const [id, name, unit] of [
        ["scrap", "Scrap", "kg"],
        ["daig", "Daig", "kg"],
        ["hub", "Hub", "pcs"],
        ["drum", "Drum", "pcs"],
      ]) {
        ensureRow(id, name, "", unit);
      }
    } else if (inventoryFamily === "hub") {
      ensureRow("hub", "Hub", "", "pcs");
    } else {
      ensureRow("drum", "Drum", "", "pcs");
    }

    for (let i = 0; i < 12; i += 1) {
      const asOf = snapshotAsOfForMonth(y, i, asOfOpts);
      if (!asOf) continue;
      const monthKey = months[i].key;
      const [raw, finished] = await Promise.all([
        inventoryFamily === "all"
          ? inventoryService.getRawStockAsOf(asOf)
          : Promise.resolve(null),
        inventoryService.getFinishedStock({ asOf }),
      ]);

      if (inventoryFamily === "all") {
        setSnapshot(
          "scrap",
          "Scrap",
          monthKey,
          raw.scrapKg ?? raw.byMaterial?.scrap?.availableKg ?? 0,
          "kg",
        );
        setSnapshot(
          "daig",
          "Daig",
          monthKey,
          raw.daigKg ?? raw.byMaterial?.daig?.availableKg ?? 0,
          "kg",
        );
        setSnapshot("hub", "Hub", monthKey, finished.hubUnits ?? 0, "pcs");
        setSnapshot("drum", "Drum", monthKey, finished.drumUnits ?? 0, "pcs");
      } else if (inventoryFamily === "hub") {
        setSnapshot("hub", "Hub", monthKey, finished.hubUnits ?? 0, "pcs");
        const byProduct = new Map();
        for (const item of finished.items || []) {
          if ((item.family || "hub") !== "hub") continue;
          const pid = String(item.productId || item.name || "");
          if (!pid) continue;
          const prev = byProduct.get(pid) || { name: item.name || "—", qty: 0 };
          prev.qty = roundMoney((prev.qty || 0) + (item.quantity || 0));
          byProduct.set(pid, prev);
        }
        for (const [pid, info] of byProduct.entries()) {
          setSnapshot(`hub:${pid}`, info.name, monthKey, info.qty, "pcs");
        }
      } else {
        setSnapshot("drum", "Drum", monthKey, finished.drumUnits ?? 0, "pcs");
        const byProduct = new Map();
        for (const item of finished.items || []) {
          if (item.family !== "drum") continue;
          const pid = String(item.productId || item.name || "");
          if (!pid) continue;
          const prev = byProduct.get(pid) || { name: item.name || "—", qty: 0 };
          prev.qty = roundMoney((prev.qty || 0) + (item.quantity || 0));
          byProduct.set(pid, prev);
        }
        for (const [pid, info] of byProduct.entries()) {
          setSnapshot(`drum:${pid}`, info.name, monthKey, info.qty, "pcs");
        }
      }
    }

    const order = ["scrap", "daig", "hub", "drum"];
    const rows = [...rowsMap.values()].sort((a, b) => {
      const ai = order.indexOf(a.id);
      const bi = order.indexOf(b.id);
      if (ai >= 0 || bi >= 0) {
        if (ai < 0) return 1;
        if (bi < 0) return -1;
        return ai - bi;
      }
      return String(a.name).localeCompare(String(b.name));
    });
    const focusKey = focusMonthKey();
    for (const row of rows) {
      row.total = Number(row.months[focusKey] || 0);
    }
    const focusTotal =
      inventoryFamily === "hub"
        ? Number(rowsMap.get("hub")?.total || 0)
        : inventoryFamily === "drum"
          ? Number(rowsMap.get("drum")?.total || 0)
          : 0;
    return {
      year: y,
      mode: view,
      inventoryFamily,
      dateMode: single ? "single" : "range",
      asOf: asOfIso,
      dayOfMonth,
      period: { from: fromStr, to: toStr },
      amountKind: "inventory",
      valueKind: "snapshot",
      months,
      rows,
      totals: {
        months: emptyMonthMap(),
        total: focusTotal,
        rowCount: rows.length,
      },
    };
  }

  if (view === "cash") {
    ensureRow("cash", "Cash in hand", "", "money");
    for (let i = 0; i < 12; i += 1) {
      const asOf = snapshotAsOfForMonth(y, i, asOfOpts);
      if (!asOf) continue;
      const balance = await getCashBalanceAsOf(asOf);
      setSnapshot("cash", "Cash in hand", months[i].key, balance, "money");
    }
    const rows = [...rowsMap.values()];
    const focusKey = focusMonthKey();
    for (const row of rows) {
      row.total = Number(row.months[focusKey] || 0);
    }
    const cashTotal = rows[0]?.total || 0;
    return {
      year: y,
      mode: view,
      dateMode: single ? "single" : "range",
      asOf: asOfIso,
      dayOfMonth,
      period: { from: fromStr, to: toStr },
      amountKind: "cash",
      valueKind: "snapshot",
      months,
      rows,
      totals: {
        months: emptyMonthMap(),
        total: cashTotal,
        rowCount: rows.length,
      },
    };
  }

  if (single) {
    // One date = outstanding as of that day in each month that has already passed.
    if (view === "supplier") {
      const payData = await loadPayablesLedgerData();
      for (let i = 0; i < 12; i += 1) {
        const asOf = snapshotAsOfForMonth(y, i, asOfOpts);
        if (!asOf) continue;
        const monthKey = months[i].key;
        for (const info of buildSupplierBalancesAsOf(payData, asOf)) {
          setSnapshot(
            info.id,
            info.name,
            monthKey,
            info.bal,
            "money",
            info.href,
          );
        }
      }
      return finishSnapshotRows("payable");
    }

    const data = await loadReceivablesLedgerData();
    const groupNameById = data.groupNameMap;
    for (let i = 0; i < 12; i += 1) {
      const asOf = snapshotAsOfForMonth(y, i, asOfOpts);
      if (!asOf) continue;
      const monthKey = months[i].key;
      // Full outstanding as of that day (unpaid from earlier months carries forward).
      const receivables = buildReceivablesReportFromData(data, {
        asOfDate: asOf,
      });
      const byRow = new Map();
      for (const r of receivables.records || []) {
        const balance = roundMoney(r.balance || 0);
        if (balance <= 0) continue;
        if (view === "party") {
          const id = r.partyId || r.partyName || "unknown";
          const prev = byRow.get(id) || {
            name: r.partyName || "—",
            href: r.partyId ? `/dashboard/party/customers/${r.partyId}` : "",
            bal: 0,
          };
          prev.bal = roundMoney(prev.bal + balance);
          byRow.set(id, prev);
        } else {
          const id = r.groupId || "__ungrouped__";
          const prev = byRow.get(id) || {
            name:
              groupNameById.get(r.groupId) || (r.groupId ? "—" : "Ungrouped"),
            href:
              id && id !== "__ungrouped__"
                ? `/dashboard/party/groups/${id}`
                : "",
            bal: 0,
          };
          prev.bal = roundMoney(prev.bal + balance);
          byRow.set(id, prev);
        }
      }
      for (const [id, info] of byRow.entries()) {
        setSnapshot(id, info.name, monthKey, info.bal, "money", info.href);
      }
    }
    return finishSnapshotRows("receivable");
  } else if (view === "supplier") {
    const payables = await getPayablesReport({
      dateFrom: fromStr,
      dateTo: toStr,
    });
    for (const r of payables.records || []) {
      addAmount(
        r.partyId || r.partyName || "unknown",
        r.partyName || "—",
        monthKeyFromDate(r.date),
        r.balance,
        r.href,
      );
    }
  } else {
    const receivables = await getReceivablesReport({
      dateFrom: fromStr,
      dateTo: toStr,
      asOfDate: asOfIso,
    });
    const groupNameById = new Map(
      (receivables.byGroup || []).map((g) => [
        g.groupId || "__ungrouped__",
        g.name || "Ungrouped",
      ]),
    );
    for (const r of receivables.records || []) {
      const balance = roundMoney(r.balance || 0);
      if (balance <= 0) continue;
      const mk = monthKeyFromDate(r.date);
      if (view === "party") {
        addAmount(
          r.partyId || r.partyName || "unknown",
          r.partyName || "—",
          mk,
          balance,
          r.partyId ? `/dashboard/party/customers/${r.partyId}` : "",
        );
      } else {
        const rowId = r.groupId || "__ungrouped__";
        addAmount(
          rowId,
          groupNameById.get(rowId) || (r.groupId ? "—" : "Ungrouped"),
          mk,
          balance,
          rowId && rowId !== "__ungrouped__"
            ? `/dashboard/party/groups/${rowId}`
            : "",
        );
      }
    }
  }

  const rows = [...rowsMap.values()].sort((a, b) => b.total - a.total);
  const monthTotals = emptyMonthMap();
  let grandTotal = 0;
  for (const row of rows) {
    for (const m of months) {
      monthTotals[m.key] = roundMoney(
        (monthTotals[m.key] || 0) + (row.months[m.key] || 0),
      );
    }
    grandTotal = roundMoney(grandTotal + row.total);
  }

  return {
    year: y,
    mode: view,
    dateMode: single ? "single" : "range",
    asOf: asOfIso,
    dayOfMonth,
    period: { from: fromStr, to: toStr },
    amountKind: view === "supplier" ? "payable" : "receivable",
    valueKind: "flow",
    months,
    rows,
    totals: {
      months: monthTotals,
      total: grandTotal,
      rowCount: rows.length,
    },
  };
}

/**
 * Cash/bank received from parties in a period — from CustomerPayment.
 * Supports party-wise and group-wise rollups.
 */
async function getReceivedReport({
  dateFrom,
  dateTo,
  groupId,
  customerId,
} = {}) {
  const PartyGroup = require("../party-groups/party-group.model");
  let allowedCustomerIds = null;
  let groupMeta = null;
  let partyMeta = null;

  if (groupId === "__ungrouped__" || groupId === "ungrouped") {
    groupMeta = { id: "", name: "Ungrouped" };
    const members = await Customer.find({
      $or: [{ group: null }, { group: { $exists: false } }],
    })
      .select("_id")
      .lean();
    allowedCustomerIds = new Set(members.map((m) => String(m._id)));
  } else if (groupId) {
    const group = await PartyGroup.findById(groupId).lean();
    if (!group) throw httpError("Party group not found", 404);
    groupMeta = { id: String(group._id), name: group.name };
    const members = await Customer.find({ group: group._id })
      .select("_id")
      .lean();
    allowedCustomerIds = new Set(members.map((m) => String(m._id)));
  }

  if (customerId) {
    if (!mongoose.isValidObjectId(customerId))
      throw httpError("Invalid party", 400);
    const customer = await Customer.findById(customerId)
      .select("name phone")
      .lean();
    if (!customer) throw httpError("Party not found", 404);
    partyMeta = { id: String(customer._id), name: customer.name };
    const id = String(customer._id);
    if (allowedCustomerIds && !allowedCustomerIds.has(id)) {
      allowedCustomerIds = new Set();
    } else {
      allowedCustomerIds = new Set([id]);
    }
  }

  const filter = {
    ...dateRangeFilter("paymentDate", dateFrom, dateTo),
  };
  if (allowedCustomerIds) {
    filter.customer = { $in: [...allowedCustomerIds] };
  }

  const [payments, allGroups] = await Promise.all([
    CustomerPayment.find(filter)
      .populate("customer", "name phone group")
      .populate("builty", "builtyNo")
      .sort({ paymentDate: -1, createdAt: -1 })
      .lean(),
    PartyGroup.find({}).select("name").lean(),
  ]);

  const groupNameMap = new Map(allGroups.map((g) => [String(g._id), g.name]));

  const records = payments.map((p) => {
    const cust =
      p.customer && typeof p.customer === "object" ? p.customer : null;
    const partyId = cust ? String(cust._id) : String(p.customer || "");
    const groupIdVal =
      cust && cust.group ? String(cust.group._id || cust.group || "") : "";
    const builtyNo =
      p.builty && typeof p.builty === "object" ? p.builty.builtyNo || "" : "";
    const reference =
      (p.reference && String(p.reference).trim()) ||
      builtyNo ||
      (p.notes && String(p.notes).trim()) ||
      "—";
    return {
      id: String(p._id),
      type: "payment",
      date: p.paymentDate,
      reference,
      method: p.method || "cash",
      notes: p.notes || "",
      partyId,
      partyName: cust?.name || "—",
      partyPhone: cust?.phone || "",
      groupId: groupIdVal,
      builtyId: p.builty
        ? String(typeof p.builty === "object" ? p.builty._id : p.builty)
        : "",
      amount: roundMoney(p.amount),
      href: partyId
        ? `/dashboard/party/customers/${partyId}`
        : "/dashboard/party/customers",
    };
  });

  const byPartyMap = new Map();
  for (const r of records) {
    const key = r.partyId || r.partyName;
    const existing = byPartyMap.get(key);
    if (existing) {
      existing.amount = roundMoney(existing.amount + r.amount);
      existing.recordCount += 1;
    } else {
      byPartyMap.set(key, {
        partyId: r.partyId,
        name: r.partyName,
        phone: r.partyPhone,
        groupId: r.groupId || "",
        amount: r.amount,
        recordCount: 1,
      });
    }
  }
  const byParty = [...byPartyMap.values()].sort((a, b) => b.amount - a.amount);

  const byGroupMap = new Map();
  for (const p of byParty) {
    const key = p.groupId || "__ungrouped__";
    const existing = byGroupMap.get(key);
    if (existing) {
      existing.amount = roundMoney(existing.amount + p.amount);
      existing.recordCount += p.recordCount;
      existing.partyCount += 1;
    } else {
      byGroupMap.set(key, {
        groupId: p.groupId || "",
        name: p.groupId ? groupNameMap.get(p.groupId) || "—" : "Ungrouped",
        amount: p.amount,
        recordCount: p.recordCount,
        partyCount: 1,
      });
    }
  }
  const byGroup = [...byGroupMap.values()]
    .filter((g) => Boolean(g.groupId))
    .sort((a, b) => b.amount - a.amount);

  const totalReceived = roundMoney(records.reduce((s, r) => s + r.amount, 0));

  return {
    period: { from: dateFrom || null, to: dateTo || null },
    group: groupMeta,
    party: partyMeta,
    totals: {
      totalReceived,
      partyCount: byParty.length,
      groupCount: byGroup.length,
      recordCount: records.length,
    },
    byParty,
    byGroup,
    records,
  };
}

async function getPaidReport({ dateFrom, dateTo, supplierId } = {}) {
  const LedgerEntry = require("../ledger/ledger.model");
  let partyMeta = null;

  const filter = {
    type: "payment",
    ...dateRangeFilter("entryDate", dateFrom, dateTo),
  };

  if (supplierId) {
    if (!mongoose.isValidObjectId(supplierId))
      throw httpError("Invalid supplier", 400);
    const supplier = await Supplier.findById(supplierId)
      .select("name phone")
      .lean();
    if (!supplier) throw httpError("Supplier not found", 404);
    partyMeta = { id: String(supplier._id), name: supplier.name };
    filter.supplier = supplier._id;
  }

  const payments = await LedgerEntry.find(filter)
    .populate("supplier", "name nameUr phone")
    .populate("purchase", "invoiceNo")
    .sort({ entryDate: -1, createdAt: -1 })
    .lean();

  const records = payments.map((p) => {
    const supplier =
      p.supplier && typeof p.supplier === "object"
        ? {
            id: String(p.supplier._id),
            name: p.supplier.name || "—",
            phone: p.supplier.phone || "",
          }
        : { id: String(p.supplier || ""), name: "—", phone: "" };
    const invoiceNo =
      p.purchase && typeof p.purchase === "object"
        ? p.purchase.invoiceNo || ""
        : "";
    const reference = (p.notes && String(p.notes).trim()) || invoiceNo || "—";
    return {
      id: String(p._id),
      type: "payment",
      date: p.entryDate,
      reference,
      notes: p.notes || "",
      partyId: supplier.id,
      partyName: supplier.name,
      partyPhone: supplier.phone,
      amount: roundMoney(p.amount),
      href: supplier.id
        ? `/dashboard/suppliers/${supplier.id}`
        : "/dashboard/suppliers",
    };
  });

  const bySupplierMap = new Map();
  for (const r of records) {
    const key = r.partyId || r.partyName;
    const existing = bySupplierMap.get(key);
    if (existing) {
      existing.amount = roundMoney(existing.amount + r.amount);
      existing.recordCount += 1;
    } else {
      bySupplierMap.set(key, {
        partyId: r.partyId,
        name: r.partyName,
        phone: r.partyPhone,
        amount: r.amount,
        balance: 0,
        recordCount: 1,
      });
    }
  }

  const supplierIdsForBalance = partyMeta
    ? [partyMeta.id]
    : [...bySupplierMap.keys()].filter((id) => mongoose.isValidObjectId(id));

  await Promise.all(
    supplierIdsForBalance.map(async (id) => {
      const balance = await supplierService.getBalance(id);
      const row = bySupplierMap.get(id);
      if (row) row.balance = roundMoney(balance);
      else if (partyMeta) {
        bySupplierMap.set(id, {
          partyId: id,
          name: partyMeta.name,
          phone: "",
          amount: 0,
          balance: roundMoney(balance),
          recordCount: 0,
        });
      }
    }),
  );

  const bySupplier = [...bySupplierMap.values()].sort(
    (a, b) => b.amount - a.amount,
  );
  const totalPaid = roundMoney(records.reduce((s, r) => s + r.amount, 0));
  const totalLeft = roundMoney(
    bySupplier.reduce((s, r) => s + Math.max(0, r.balance || 0), 0),
  );

  return {
    period: { from: dateFrom || null, to: dateTo || null },
    party: partyMeta,
    totals: {
      totalPaid,
      totalLeft,
      supplierCount: bySupplier.length,
      recordCount: records.length,
    },
    bySupplier,
    records,
  };
}

async function loadPayablesLedgerData() {
  const LedgerEntry = require("../ledger/ledger.model");
  const [purchases, ledger, suppliers] = await Promise.all([
    Purchase.find({})
      .populate("supplier", "name phone")
      .sort({ purchaseDate: 1, createdAt: 1 })
      .lean(),
    LedgerEntry.find({ type: { $in: ["payment", "adjustment"] } })
      .select("supplier type amount signedAmount entryDate notes")
      .lean(),
    Supplier.find({}).select("name phone").lean(),
  ]);
  const supplierNameById = new Map(
    suppliers.map((s) => [String(s._id), s.name || "—"]),
  );
  const supplierPhoneById = new Map(
    suppliers.map((s) => [String(s._id), s.phone || ""]),
  );
  return { purchases, ledger, supplierNameById, supplierPhoneById };
}

/** Outstanding payable per supplier as of a day (payments after that day ignored). */
function buildSupplierBalancesAsOf(data, asOfIso) {
  const asOf = String(asOfIso).slice(0, 10);
  const bySupplier = new Map();

  function ensure(id) {
    if (!bySupplier.has(id)) {
      bySupplier.set(id, {
        name: data.supplierNameById.get(id) || "—",
        href: `/dashboard/suppliers/${id}`,
        charges: [],
        credits: [],
      });
    }
    return bySupplier.get(id);
  }

  for (const p of data.purchases) {
    if (!inDateRange(p.purchaseDate, null, asOf)) continue;
    const sid =
      p.supplier && typeof p.supplier === "object"
        ? String(p.supplier._id || "")
        : String(p.supplier || "");
    if (!sid) continue;
    const row = ensure(sid);
    if (p.supplier && typeof p.supplier === "object" && p.supplier.name) {
      row.name = p.supplier.name;
    }
    row.charges.push({
      id: String(p._id),
      date: p.purchaseDate,
      amount:
        (p.totalAmount || 0) + (p.freightAmount || 0) - (p.discountAmount || 0),
      kind: "invoice",
    });
  }

  for (const e of data.ledger) {
    if (!inDateRange(e.entryDate, null, asOf)) continue;
    const sid = String(e.supplier || "");
    if (!sid) continue;
    const row = ensure(sid);
    if (e.type === "payment") {
      row.credits.push({
        id: String(e._id),
        date: e.entryDate,
        amount: e.amount || 0,
      });
    } else if ((e.signedAmount || 0) < 0) {
      row.credits.push({
        id: String(e._id),
        date: e.entryDate,
        amount: Math.abs(e.signedAmount || 0),
      });
    } else if ((e.signedAmount || 0) > 0) {
      row.charges.push({
        id: String(e._id),
        date: e.entryDate,
        amount: e.signedAmount || e.amount || 0,
        kind: "adjustment",
      });
    }
  }

  const out = [];
  for (const [id, info] of bySupplier.entries()) {
    const allocated = allocateThisMonthFirst(info.charges, info.credits);
    let bal = 0;
    for (const c of allocated) {
      bal = roundMoney(bal + (c.remaining || 0));
    }
    if (bal > 0.005) {
      out.push({ id, name: info.name, href: info.href, bal });
    }
  }
  return out;
}

async function getPayablesReport({ dateFrom, dateTo } = {}) {
  // Worked out in memory from the ledger. This used to rewrite purchase balances
  // on every view, and left previous pending out of what is owed.
  const data = await loadPayablesLedgerData();
  const bySupplierId = new Map();
  const bucket = (id) => {
    const key = String(id?._id || id || "");
    if (!bySupplierId.has(key)) bySupplierId.set(key, { rows: [], credits: [] });
    return bySupplierId.get(key);
  };
  const supplierFields = (id) => ({
    partyId: id,
    partyName: data.supplierNameById.get(id) || "—",
    partyPhone: data.supplierPhoneById.get(id) || "",
    href: id ? `/dashboard/suppliers/${id}` : "/dashboard/suppliers",
  });

  for (const p of data.purchases) {
    bucket(p.supplier).rows.push({
      id: String(p._id),
      type: "purchase",
      kind: "invoice",
      date: p.purchaseDate,
      reference: p.invoiceNo || "—",
      materialType: p.materialType || "scrap",
      discountAmount: roundMoney(p.discountAmount || 0),
      amount: roundMoney(
        (p.totalAmount || 0) + (p.freightAmount || 0) - (p.discountAmount || 0),
      ),
    });
  }
  for (const e of data.ledger) {
    const signed = e.type === "payment" ? -(e.amount || 0) : e.signedAmount || 0;
    if (signed < 0) {
      bucket(e.supplier).credits.push({
        id: String(e._id),
        date: e.entryDate,
        amount: -signed,
      });
    } else if (signed > 0) {
      bucket(e.supplier).rows.push({
        id: String(e._id),
        type: "previous_pending",
        kind: "adjustment",
        date: e.entryDate,
        reference: e.notes?.trim() || "Previous pending",
        materialType: "",
        discountAmount: 0,
        amount: roundMoney(signed),
      });
    }
  }

  const records = [];
  for (const [supplierId, { rows, credits }] of bySupplierId) {
    const allocated = new Map(
      allocateThisMonthFirst(rows, credits).map((c) => [c.id, c]),
    );
    for (const { kind, amount, ...row } of rows) {
      const { paid, remaining } = allocated.get(row.id);
      if (remaining <= 0.005 || !inDateRange(row.date, dateFrom, dateTo)) continue;
      records.push({
        ...row,
        ...supplierFields(supplierId),
        totalAmount: amount,
        amountPaid: paid,
        balance: remaining,
      });
    }
  }
  records.sort((a, b) => new Date(b.date) - new Date(a.date) || b.balance - a.balance);

  const bySupplierMap = new Map();
  for (const r of records) {
    const key = r.partyId || r.partyName;
    const existing = bySupplierMap.get(key);
    if (existing) {
      existing.balance = roundMoney(existing.balance + r.balance);
      existing.recordCount += 1;
    } else {
      bySupplierMap.set(key, {
        partyId: r.partyId,
        name: r.partyName,
        phone: r.partyPhone,
        balance: r.balance,
        recordCount: 1,
      });
    }
  }
  const bySupplier = [...bySupplierMap.values()].sort(
    (a, b) => b.balance - a.balance,
  );
  const totalPayable = roundMoney(records.reduce((s, r) => s + r.balance, 0));

  // Every payment made to suppliers in the period, including ones that cleared
  // a purchase completely — those purchases drop out of the payable list above.
  const LedgerEntry = require("../ledger/ledger.model");
  const [paidAgg] = await LedgerEntry.aggregate([
    { $match: { type: "payment", ...dateRangeFilter("entryDate", dateFrom, dateTo) } },
    { $group: { _id: null, total: { $sum: "$amount" }, count: { $sum: 1 } } },
  ]);

  return {
    period: { from: dateFrom || null, to: dateTo || null },
    totals: {
      totalPayable,
      totalPaid: roundMoney(paidAgg?.total || 0),
      paymentCount: paidAgg?.count || 0,
      supplierCount: bySupplier.length,
      recordCount: records.length,
    },
    bySupplier,
    records,
  };
}

const MONTH_LABELS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function yearBounds(year) {
  const y = Number(year);
  if (!Number.isInteger(y) || y < 2000 || y > 2100) {
    throw httpError("Year is invalid", 400);
  }
  const start = new Date(y, 0, 1, 0, 0, 0, 0);
  const end = new Date(y, 11, 31, 23, 59, 59, 999);
  return { year: y, start, end };
}

function toIsoDateLocal(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function monthKeyFromDate(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  const m = String(d.getMonth() + 1).padStart(2, "0");
  return `${d.getFullYear()}-${m}`;
}

function formatMoneyPlain(n) {
  const v = Number(n || 0);
  if (!Number.isFinite(v)) return "0";
  if (Math.abs(v - Math.round(v)) < 0.005) return String(Math.round(v));
  return v.toFixed(2);
}

function formatBuiltyItemLine(line) {
  const name =
    line.product && typeof line.product === "object"
      ? line.product.name
      : "Item";
  const qty = Number(line.quantity) || 0;
  const productWeight =
    line.product && typeof line.product === "object"
      ? Number(line.product.weightKg) || 0
      : 0;
  const weight =
    Number(line.weightKg) > 0 ? Number(line.weightKg) : productWeight;
  let unit = Number(line.unitPrice) || 0;
  const total = Number(line.lineTotal) || 0;
  if (unit <= 0 && qty > 0 && total > 0) unit = total / qty;

  let head = String(name || "Item").trim();
  const nameHasKg = /\d+(\.\d+)?\s*kg\b/i.test(head);
  if (weight > 0 && !nameHasKg) head += ` - ${formatMoneyPlain(weight)}kg`;
  head += ` × ${formatMoneyPlain(qty)}`;
  return `${head}  |  ${formatMoneyPlain(unit)} × ${formatMoneyPlain(qty)} = ${formatMoneyPlain(total)}`;
}

function builtyProductLines(b) {
  const lines = (Array.isArray(b.items) ? b.items : [])
    .map((line) => {
      const name =
        line.product && typeof line.product === "object"
          ? line.product.name
          : "Item";
      const qty = Number(line.quantity) || 0;
      let unit = Number(line.unitPrice) || 0;
      const total = Number(line.lineTotal) || 0;
      if (unit <= 0 && qty > 0 && total > 0) unit = total / qty;
      return {
        name: String(name || "Item").trim(),
        quantity: qty,
        unitPrice: roundMoney(unit),
        lineTotal: roundMoney(total),
      };
    })
    .filter((line) => line.name);
  if (Number(b.discountAmount) > 0) {
    const discount = roundMoney(b.discountAmount);
    lines.push({
      name: "Discount given",
      quantity: 1,
      unitPrice: roundMoney(-discount),
      lineTotal: roundMoney(-discount),
    });
  }
  return lines;
}

async function exportReceivables(query, format, res) {
  const report = await getReceivablesReport(query);
  const view = ["whole", "party", "group"].includes(query.view)
    ? query.view
    : "party";
  const period = periodLabel(query.dateFrom, query.dateTo);
  const viewLabel =
    view === "whole"
      ? "Overall"
      : view === "group"
        ? "Group wise"
        : "Party wise";
  const meta = {
    Period: period,
    Overall: !query.dateFrom && !query.dateTo ? "All" : period,
    View: viewLabel,
    Group: report.group?.name || "All groups",
    Party: report.party?.name || "All parties",
    "Total receivables": money(report.totals.totalReceivable),
    Parties: report.totals.partyCount,
    Groups: report.totals.groupCount,
    Records: report.totals.recordCount,
  };
  const title = report.party
    ? `Money receivables — ${report.party.name}`
    : report.group
      ? `Money receivables report — ${report.group.name}`
      : "Money receivables report";

  const partyColumns = ["Party", "Records", "Party receivable"];
  const partyRows = (report.byParty || []).map((p) => [
    p.name,
    p.recordCount,
    money(p.balance),
  ]);
  if (partyRows.length > 0) {
    partyRows.push([
      "Total receivables",
      report.totals.recordCount,
      money(report.totals.totalReceivable),
    ]);
  }

  const groupColumns = ["Group", "Parties", "Records", "Group receivable"];
  const groupRows = (report.byGroup || []).map((g) => [
    g.name,
    g.partyCount,
    g.recordCount,
    money(g.balance),
  ]);
  if (groupRows.length > 0) {
    groupRows.push([
      "Total receivables",
      report.totals.partyCount,
      report.totals.recordCount,
      money(report.totals.totalReceivable),
    ]);
  }

  const recordColumns = [
    "Date",
    "Type",
    "Reference",
    "Party",
    "Total",
    "Paid",
    "Balance",
  ];
  const recordColWidths = [0.11, 0.12, 0.16, 0.19, 0.14, 0.14, 0.14];
  const recordColAlign = [
    "left",
    "left",
    "left",
    "left",
    "right",
    "right",
    "right",
  ];
  const recordRows = (report.records || []).map((r) => [
    fmtDate(r.date),
    r.type === "previous_pending" ? "Previous pending" : "Builty",
    r.reference,
    r.partyName,
    money(r.totalAmount),
    money(r.amountPaid),
    money(r.balance),
  ]);

  const itemColumns = ["Product", "Qty", "Price", "Amount"];
  const itemColWidths = [0.46, 0.12, 0.21, 0.21];
  const itemColAlign = ["left", "right", "right", "right"];

  function pushRecordsSections(sections) {
    sections.push({
      heading: "All records",
      columns: recordColumns,
      columnWidths: recordColWidths,
      columnAlign: recordColAlign,
      rows: recordRows,
    });

    for (const r of report.records || []) {
      const lines = r.productLines || [];
      if (!lines.length) continue;
      const rows = lines.map((line) => [
        line.name,
        line.quantity,
        money(line.unitPrice),
        money(line.lineTotal),
      ]);
      const productsTotal = roundMoney(
        lines.reduce((sum, line) => sum + (Number(line.lineTotal) || 0), 0),
      );
      rows.push({
        bold: true,
        cells: ["Builty total", "", "", money(r.totalAmount)],
      });
      if (Math.abs(productsTotal - Number(r.totalAmount || 0)) > 0.009) {
        rows.splice(rows.length - 1, 0, {
          bold: false,
          cells: ["Line total", "", "", money(productsTotal)],
        });
      }
      const when = fmtDate(r.date);
      const heading = `Builty ${r.reference}  ·  ${r.partyName}  ·  ${when}`;
      sections.push({
        heading,
        columns: itemColumns,
        columnWidths: itemColWidths,
        columnAlign: itemColAlign,
        rows,
      });
    }
  }

  if (format === "pdf") {
    const sections = [];
    if (query.customerId || report.party) {
      sections.push({
        heading: report.party
          ? `Receivables — ${report.party.name}`
          : "Party receivables",
        columns: partyColumns,
        rows: partyRows,
      });
      pushRecordsSections(sections);
    } else if (view === "group") {
      sections.push({
        heading: "Receivable total of each group",
        columns: groupColumns,
        rows: groupRows,
      });
    } else if (view === "party") {
      sections.push({
        heading: "Receivable total of each party",
        columns: partyColumns,
        rows: partyRows,
      });
      pushRecordsSections(sections);
    } else {
      sections.push({
        heading: "Overall receivables",
        columns: ["Metric", "Value"],
        rows: [
          ["Total receivables", money(report.totals.totalReceivable)],
          ["Groups", report.totals.groupCount],
          ["Parties", report.totals.partyCount],
          ["Records", report.totals.recordCount],
        ],
      });
      pushRecordsSections(sections);
    }

    const buf = await buildPdf({
      title,
      subtitle: "Khan Engineerings",
      metaLines: [
        `View: ${viewLabel}`,
        `Overall: ${meta.Overall}`,
        `Group: ${meta.Group}`,
        `Party: ${meta.Party}`,
        `Total receivables: ${meta["Total receivables"]}`,
        `Parties: ${meta.Parties}`,
        `Records: ${meta.Records}`,
      ],
      sections,
    });
    return sendPdf(res, buf, "receivables-report.pdf");
  }

  const excelProductSections = [];
  for (const r of report.records || []) {
    const lines = r.productLines || [];
    if (!lines.length) continue;
    excelProductSections.push({
      heading: `Builty ${r.reference} · ${r.partyName} · ${fmtDate(r.date)}`,
      columns: itemColumns,
      rows: [
        ...lines.map((line) => [
          line.name,
          line.quantity,
          money(line.unitPrice),
          money(line.lineTotal),
        ]),
        {
          bold: true,
          cells: ["Builty total", "", "", money(r.totalAmount)],
        },
      ],
    });
  }

  const buf = await buildExcel({
    title,
    sheetName: "Receivables",
    meta,
    sections:
      view === "group"
        ? [{ heading: "By group", columns: groupColumns, rows: groupRows }]
        : view === "whole"
          ? [
              {
                heading: "Overall",
                columns: ["Metric", "Value"],
                rows: [
                  ["Total receivables", money(report.totals.totalReceivable)],
                  ["Groups", report.totals.groupCount],
                  ["Parties", report.totals.partyCount],
                  ["Records", report.totals.recordCount],
                ],
              },
              {
                heading: "All records",
                columns: recordColumns,
                rows: recordRows,
              },
              ...excelProductSections,
            ]
          : [
              { heading: "By party", columns: partyColumns, rows: partyRows },
              {
                heading: "All records",
                columns: recordColumns,
                rows: recordRows,
              },
              ...excelProductSections,
            ],
  });
  return sendExcel(res, buf, "receivables-report.xlsx");
}

async function exportMonthlyReceivables(query, format, res) {
  const report = await getMonthlyReceivablesReport(query);
  const year = report.year;
  const rowLabel = report.mode === "party" ? "Party" : "Group";
  const title = report.group
    ? `Monthly receivables — ${report.group.name} (${year})`
    : `Monthly receivables — all groups (${year})`;
  const columns = [rowLabel, ...report.months.map((m) => m.label), "Total"];
  const colWidths = [0.16, ...report.months.map(() => 0.06), 0.12];
  const colAlign = ["left", ...report.months.map(() => "right"), "right"];
  const rows = (report.rows || []).map((r) => [
    r.name,
    ...report.months.map((m) => money(r.months[m.key] || 0)),
    money(r.total),
  ]);
  if (rows.length > 0) {
    rows.push({
      bold: true,
      cells: [
        "Total",
        ...report.months.map((m) => money(report.totals.months[m.key] || 0)),
        money(report.totals.total),
      ],
    });
  }
  const meta = {
    "As of": report.asOf || "",
    Year: year,
    View: report.mode === "party" ? "Party wise" : "Group wise",
    Group: report.group?.name || "All groups",
    "Total receivables": money(report.totals.total),
    Rows: report.totals.rowCount,
  };

  if (format === "pdf") {
    const buf = await buildPdf({
      title,
      subtitle: "Khan Engineerings",
      layout: "landscape",
      metaLines: Object.entries(meta).map(([k, v]) => `${k}: ${v}`),
      sections: [
        {
          heading: report.group
            ? `Receivable by month — ${report.group.name}`
            : "Receivable by month — party groups",
          columns,
          columnWidths: colWidths,
          columnAlign: colAlign,
          rows,
        },
      ],
    });
    return sendPdf(res, buf, "monthly-receivables.pdf");
  }

  const buf = await buildExcel({
    title,
    sheetName: "Monthly",
    columns,
    rows: rows.map((r) => (Array.isArray(r) ? r : r.cells)),
    meta,
  });
  return sendExcel(res, buf, "monthly-receivables.xlsx");
}

function formatYearlyCell(value, unit) {
  const n = Number(value) || 0;
  if (unit === "kg") {
    if (Math.abs(n) < 0.0005) return "—";
    return `${n.toLocaleString("en-PK", { maximumFractionDigits: 3 })} kg`;
  }
  if (unit === "pcs") {
    if (Math.abs(n) < 0.0005) return "—";
    return String(Math.round(n));
  }
  if (Math.abs(n) < 0.005) return "—";
  return money(n);
}

async function exportYearlyCalendar(query, format, res) {
  const report = await getYearlyCalendarReport(query);
  const snapshot = report.valueKind === "snapshot";
  const rowLabel =
    report.mode === "supplier"
      ? "Supplier"
      : report.mode === "group"
        ? "Group"
        : report.mode === "inventory"
          ? "Item"
          : report.mode === "cash"
            ? "Cash"
            : "Party";
  const amountLabel =
    report.amountKind === "payable"
      ? "Amount to pay"
      : report.amountKind === "inventory"
        ? "Stock on hand"
        : report.amountKind === "cash"
          ? "Cash in hand"
          : "Amount to receive";
  const title = `Yearly ${report.mode} — ${report.year}`;
  const columns = [rowLabel, ...report.months.map((m) => m.label), "Total"];
  const colWidths = [0.16, ...report.months.map(() => 0.06), 0.12];
  const colAlign = ["left", ...report.months.map(() => "right"), "right"];
  const rows = (report.rows || []).map((r) => [
    r.name,
    ...report.months.map((m) =>
      formatYearlyCell(r.months[m.key] || 0, r.unit || "money"),
    ),
    formatYearlyCell(r.total, r.unit || "money"),
  ]);
  if (!snapshot && rows.length > 0) {
    rows.push({
      bold: true,
      cells: [
        "Total",
        ...report.months.map((m) => money(report.totals.months[m.key] || 0)),
        money(report.totals.total),
      ],
    });
  }
  const meta = {
    Year: report.year,
    View: rowLabel,
    "Date mode": report.dateMode === "single" ? "One date" : "Date range",
    Period:
      report.dateMode === "single" && report.dayOfMonth
        ? `${dayOrdinalLabel(report.dayOfMonth)} of each month`
        : `${report.period.from || ""} → ${report.period.to || ""}`,
    Rows: report.totals.rowCount,
  };
  if (!snapshot) meta[amountLabel] = money(report.totals.total);
  else if (report.amountKind === "cash")
    meta[amountLabel] = money(report.totals.total);

  if (format === "pdf") {
    const buf = await buildPdf({
      title,
      subtitle: "Khan Engineerings",
      layout: "landscape",
      metaLines: Object.entries(meta).map(([k, v]) => `${k}: ${v}`),
      sections: [
        {
          heading: `${amountLabel} by month`,
          columns,
          columnWidths: colWidths,
          columnAlign: colAlign,
          rows,
        },
      ],
    });
    return sendPdf(res, buf, `yearly-${report.mode}.pdf`);
  }

  const buf = await buildExcel({
    title,
    sheetName: "Yearly",
    columns,
    rows: rows.map((r) => (Array.isArray(r) ? r : r.cells)),
    meta,
  });
  return sendExcel(res, buf, `yearly-${report.mode}.xlsx`);
}

async function exportReceived(query, format, res) {
  const report = await getReceivedReport(query);
  const view = ["whole", "party", "group"].includes(query.view)
    ? query.view
    : "party";
  const period = periodLabel(query.dateFrom, query.dateTo);
  const viewLabel =
    view === "whole"
      ? "Overall"
      : view === "group"
        ? "Group wise"
        : "Party wise";
  const meta = {
    Period: period,
    Overall: !query.dateFrom && !query.dateTo ? "All" : period,
    View: viewLabel,
    Group: report.group?.name || "All groups",
    Party: report.party?.name || "All parties",
    "Total received": money(report.totals.totalReceived),
    Parties: report.totals.partyCount,
    Groups: report.totals.groupCount,
    Records: report.totals.recordCount,
  };
  const title = report.party
    ? `Money received — ${report.party.name}`
    : report.group
      ? `Money received report — ${report.group.name}`
      : "Money received report";

  const partyColumns = ["Party", "Records", "Amount received"];
  const partyRows = (report.byParty || []).map((p) => [
    p.name,
    p.recordCount,
    money(p.amount),
  ]);
  if (partyRows.length > 0) {
    partyRows.push([
      "Total received",
      report.totals.recordCount,
      money(report.totals.totalReceived),
    ]);
  }

  const groupColumns = ["Group", "Parties", "Records", "Amount received"];
  const groupRows = (report.byGroup || []).map((g) => [
    g.name,
    g.partyCount,
    g.recordCount,
    money(g.amount),
  ]);
  if (groupRows.length > 0) {
    groupRows.push([
      "Total received",
      report.totals.partyCount,
      report.totals.recordCount,
      money(report.totals.totalReceived),
    ]);
  }

  const recordColumns = ["Date", "Party", "Reference", "Method", "Amount"];
  const recordRows = (report.records || []).map((r) => [
    fmtDate(r.date),
    r.partyName,
    r.reference,
    r.method || "cash",
    money(r.amount),
  ]);

  if (format === "pdf") {
    const sections = [];
    if (query.customerId || report.party) {
      sections.push({
        heading: report.party
          ? `Received — ${report.party.name}`
          : "Party received",
        columns: partyColumns,
        rows: partyRows,
      });
      sections.push({
        heading: "All payments",
        columns: recordColumns,
        rows: recordRows,
      });
    } else if (view === "group") {
      sections.push({
        heading: "Received total of each group",
        columns: groupColumns,
        rows: groupRows,
      });
    } else if (view === "party") {
      sections.push({
        heading: "Received total of each party",
        columns: partyColumns,
        rows: partyRows,
      });
      sections.push({
        heading: "All payments",
        columns: recordColumns,
        rows: recordRows,
      });
    } else {
      sections.push({
        heading: "Overall received",
        columns: ["Metric", "Value"],
        rows: [
          ["Total received", money(report.totals.totalReceived)],
          ["Groups", report.totals.groupCount],
          ["Parties", report.totals.partyCount],
          ["Records", report.totals.recordCount],
        ],
      });
    }

    const buf = await buildPdf({
      title,
      subtitle: "Khan Engineerings",
      metaLines: [
        `View: ${viewLabel}`,
        `Overall: ${meta.Overall}`,
        `Group: ${meta.Group}`,
        `Party: ${meta.Party}`,
        `Total received: ${meta["Total received"]}`,
        `Parties: ${meta.Parties}`,
        `Records: ${meta.Records}`,
      ],
      sections,
    });
    return sendPdf(res, buf, "received-report.pdf");
  }

  const buf = await buildExcel({
    title,
    sheetName: "Received",
    columns:
      view === "group"
        ? groupColumns
        : view === "whole"
          ? ["Metric", "Value"]
          : recordColumns,
    rows:
      view === "group"
        ? groupRows
        : view === "whole"
          ? [
              ["Total received", money(report.totals.totalReceived)],
              ["Groups", report.totals.groupCount],
              ["Parties", report.totals.partyCount],
              ["Records", report.totals.recordCount],
            ]
          : recordRows,
    meta,
  });
  return sendExcel(res, buf, "received-report.xlsx");
}

async function exportPaid(query, format, res) {
  const report = await getPaidReport(query);
  const view = ["whole", "party"].includes(query.view) ? query.view : "party";
  const viewLabel = view === "whole" ? "Overall" : "Party wise";
  const period = periodLabel(query.dateFrom, query.dateTo);
  const meta = {
    Period: period,
    Overall: !query.dateFrom && !query.dateTo ? "All" : period,
    View: viewLabel,
    Supplier: report.party?.name || "All suppliers",
    "Total paid": money(report.totals.totalPaid),
    "Amount left": money(report.totals.totalLeft),
    Suppliers: report.totals.supplierCount,
    Records: report.totals.recordCount,
  };
  const title = report.party
    ? `Money paid — ${report.party.name}`
    : "Money paid to suppliers";

  const partyColumns = ["Supplier", "Payments", "Amount paid", "Amount left"];
  const partyRows = (report.bySupplier || []).map((p) => [
    p.name,
    p.recordCount,
    money(p.amount),
    money(Math.max(0, p.balance || 0)),
  ]);
  if (partyRows.length > 0) {
    partyRows.push([
      "Total",
      report.totals.recordCount,
      money(report.totals.totalPaid),
      money(report.totals.totalLeft),
    ]);
  }

  const recordColumns = ["Date", "Supplier", "Reference", "Amount"];
  const recordRows = (report.records || []).map((r) => [
    fmtDate(r.date),
    r.partyName,
    r.reference,
    money(r.amount),
  ]);

  if (format === "pdf") {
    const sections = [];
    if (query.supplierId || report.party) {
      sections.push({
        heading: report.party ? `Paid — ${report.party.name}` : "Supplier paid",
        columns: partyColumns,
        rows: partyRows,
      });
      sections.push({
        heading: "All payments",
        columns: recordColumns,
        rows: recordRows,
      });
    } else if (view === "party") {
      sections.push({
        heading: "Paid total of each supplier",
        columns: partyColumns,
        rows: partyRows,
      });
    } else {
      sections.push({
        heading: "Overall paid",
        columns: ["Metric", "Value"],
        rows: [
          ["Total paid", money(report.totals.totalPaid)],
          ["Amount left", money(report.totals.totalLeft)],
          ["Suppliers", report.totals.supplierCount],
          ["Records", report.totals.recordCount],
        ],
      });
      sections.push({
        heading: "All payments",
        columns: recordColumns,
        rows: recordRows,
      });
    }

    const buf = await buildPdf({
      title,
      subtitle: "Khan Engineerings",
      metaLines: [
        `View: ${viewLabel}`,
        `Overall: ${meta.Overall}`,
        `Supplier: ${meta.Supplier}`,
        `Total paid: ${meta["Total paid"]}`,
        `Amount left: ${meta["Amount left"]}`,
        `Suppliers: ${meta.Suppliers}`,
        `Records: ${meta.Records}`,
      ],
      sections,
    });
    return sendPdf(res, buf, "paid-report.pdf");
  }

  const buf = await buildExcel({
    title,
    sheetName: "Paid",
    columns: view === "whole" ? ["Metric", "Value"] : partyColumns,
    rows:
      view === "whole"
        ? [
            ["Total paid", money(report.totals.totalPaid)],
            ["Amount left", money(report.totals.totalLeft)],
            ["Suppliers", report.totals.supplierCount],
            ["Records", report.totals.recordCount],
          ]
        : partyRows,
    meta,
  });
  return sendExcel(res, buf, "paid-report.xlsx");
}

async function exportPayables(query, format, res) {
  const report = await getPayablesReport(query);
  const view = ["whole", "party"].includes(query.view) ? query.view : "party";
  const viewLabel = view === "whole" ? "Overall" : "Party wise";
  const period = periodLabel(query.dateFrom, query.dateTo);
  const meta = {
    Period: period,
    Overall: !query.dateFrom && !query.dateTo ? "All" : period,
    View: viewLabel,
    "Total payables": money(report.totals.totalPayable),
    Suppliers: report.totals.supplierCount,
    Records: report.totals.recordCount,
  };
  const title = "Money payables report";

  const partyColumns = ["Supplier", "Records", "Party payable"];
  const partyRows = (report.bySupplier || []).map((p) => [
    p.name,
    p.recordCount,
    money(p.balance),
  ]);
  if (partyRows.length > 0) {
    partyRows.push([
      "Total payables",
      report.totals.recordCount,
      money(report.totals.totalPayable),
    ]);
  }

  const recordColumns = [
    "Date",
    "Invoice / ref",
    "Supplier",
    "Material",
    "Discount",
    "Total",
    "Paid",
    "Balance",
  ];
  const recordRows = (report.records || []).map((r) => [
    fmtDate(r.date),
    r.reference,
    r.partyName,
    r.type === "previous_pending" ? "—" : r.materialType || "scrap",
    money(r.discountAmount || 0),
    money(r.totalAmount),
    money(r.amountPaid),
    money(r.balance),
  ]);

  if (format === "pdf") {
    const sections =
      view === "whole"
        ? [
            {
              heading: "Overall payables",
              columns: ["Metric", "Value"],
              rows: [
                ["Total payables", money(report.totals.totalPayable)],
                ["Suppliers", report.totals.supplierCount],
                ["Records", report.totals.recordCount],
              ],
            },
          ]
        : [
            {
              heading: "Payable total of each party",
              columns: partyColumns,
              rows: partyRows,
            },
            {
              heading: "All records",
              columns: recordColumns,
              rows: recordRows,
            },
          ];
    const buf = await buildPdf({
      title,
      subtitle: "Khan Engineerings",
      metaLines: [
        `View: ${viewLabel}`,
        `Overall: ${meta.Overall}`,
        `Total payables: ${meta["Total payables"]}`,
        `Suppliers: ${meta.Suppliers}`,
        `Records: ${meta.Records}`,
      ],
      sections,
    });
    return sendPdf(res, buf, "payables-report.pdf");
  }

  const buf = await buildExcel({
    title,
    sheetName: "Payables",
    columns: recordColumns,
    rows: recordRows,
    meta,
  });
  return sendExcel(res, buf, "payables-report.xlsx");
}

const COMBINED_MODULES = [
  "position",
  "sales",
  "purchases",
  "production",
  "expenses",
  "inventory",
  "finance",
  "receivables",
  "payables",
];

async function avgPurchaseRate(materialType, asOf) {
  const rateRow = await Purchase.aggregate([
    {
      $match: {
        materialType,
        ...dateRangeFilter("purchaseDate", null, asOf),
      },
    },
    {
      $group: {
        _id: null,
        spend: {
          $sum: {
            $subtract: [
              { $add: ["$totalAmount", { $ifNull: ["$freightAmount", 0] }] },
              { $ifNull: ["$discountAmount", 0] },
            ],
          },
        },
        kg: { $sum: "$quantityKg" },
      },
    },
  ]);
  const kg = rateRow[0]?.kg || 0;
  if (kg <= 0) return 0;
  return (rateRow[0].spend || 0) / kg;
}

async function partyCreditHeld() {
  const rows = await CustomerLedgerEntry.aggregate([
    {
      $group: {
        _id: "$customer",
        balance: {
          $sum: {
            $switch: {
              branches: [
                { case: { $eq: ["$type", "invoice"] }, then: "$amount" },
                {
                  case: { $eq: ["$type", "payment"] },
                  then: { $multiply: ["$amount", -1] },
                },
                {
                  case: { $eq: ["$type", "adjustment"] },
                  then: { $ifNull: ["$signedAmount", 0] },
                },
              ],
              default: 0,
            },
          },
        },
      },
    },
    { $match: { balance: { $lt: -0.001 } } },
  ]);
  const parties = [];
  let total = 0;
  const ids = rows.map((r) => r._id).filter(Boolean);
  const customers = ids.length
    ? await Customer.find({ _id: { $in: ids } })
        .select("name")
        .lean()
    : [];
  const nameById = new Map(customers.map((c) => [String(c._id), c.name]));
  for (const row of rows) {
    const amount = roundMoney(Math.abs(row.balance || 0));
    if (amount <= 0) continue;
    total = roundMoney(total + amount);
    parties.push({
      partyId: String(row._id),
      name: nameById.get(String(row._id)) || "—",
      amount,
    });
  }
  parties.sort((a, b) => b.amount - a.amount);
  return { total, partyCount: parties.length, parties };
}

async function getPositionReport({ dateFrom, dateTo } = {}) {
  const now = new Date();
  const monthFrom = dateFrom
    ? parseDate(dateFrom, "dateFrom")
    : new Date(now.getFullYear(), now.getMonth(), 1);
  const monthTo = dateTo
    ? (() => {
        const end = parseDate(dateTo, "dateTo");
        end.setHours(23, 59, 59, 999);
        return end;
      })()
    : new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
  const asOf = dateTo || now.toISOString().slice(0, 10);

  const { AssetItem } = require("../assets/asset.model");
  const assetService = require("../assets/asset.service");
  const claimService = require("../claims/claim.service");

  const [
    receivables,
    payables,
    inventory,
    creditHeld,
    assetSummary,
    scrapRate,
    daigRate,
  ] = await Promise.all([
    getReceivablesReport({}),
    getPayablesReport({}),
    inventoryService.getInventoryReport({ asOf }),
    partyCreditHeld(),
    assetService.getSummary(),
    avgPurchaseRate("scrap"),
    avgPurchaseRate("daig"),
  ]);

  const scrapKg = Number(
    inventory.raw?.scrapKg ??
      inventory.raw?.byMaterial?.scrap?.availableKg ??
      0,
  );
  const daigKg = Number(
    inventory.raw?.daigKg ?? inventory.raw?.byMaterial?.daig?.availableKg ?? 0,
  );
  const scrapValue = roundMoney(scrapKg * scrapRate);
  const daigValue = roundMoney(daigKg * daigRate);
  const rawValue = roundMoney(scrapValue + daigValue);

  const finished = inventory.finishedStock || {};
  const values = finished.values || {};
  const hubMfg = roundMoney(values.hubMfg || 0);
  const hubSale = roundMoney(values.hubSale || 0);
  const drumMfg = roundMoney(values.drumMfg || 0);
  const drumSale = roundMoney(values.drumSale || 0);
  const finishedMfg = roundMoney(values.finishedMfg || hubMfg + drumMfg);
  const finishedSale = roundMoney(values.finishedSale || hubSale + drumSale);

  const assetDateFilter = {
    $gte: monthFrom,
    $lte: monthTo,
  };
  const newAssets = await AssetItem.find({
    $or: [{ purchaseDate: assetDateFilter }, { createdAt: assetDateFilter }],
  })
    .populate("category", "name")
    .sort({ purchaseDate: -1, createdAt: -1 })
    .lean();
  const assetsIncreased = roundMoney(
    newAssets.reduce(
      (sum, item) =>
        sum + (Number(item.price) || 0) * (Number(item.quantity) || 1),
      0,
    ),
  );
  const addedAssets = newAssets.map((item) => ({
    id: String(item._id),
    name: item.name,
    category: item.category?.name || "",
    quantity: Number(item.quantity) || 1,
    price: roundMoney(item.price || 0),
    value: roundMoney((Number(item.price) || 0) * (Number(item.quantity) || 1)),
    date: item.purchaseDate || item.createdAt,
  }));

  return {
    period: {
      from: monthFrom,
      to: monthTo,
      asOf,
    },
    totals: {
      totalReceivable: roundMoney(receivables.totals?.totalReceivable || 0),
      totalPayable: roundMoney(payables.totals?.totalPayable || 0),
      creditHeld: creditHeld.total,
      rawValue,
      finishedMfg,
      finishedSale,
      assetsTotal: roundMoney(assetSummary.grandTotal || 0),
      assetsIncreased,
    },
    receivable: {
      total: roundMoney(receivables.totals?.totalReceivable || 0),
      partyCount: receivables.totals?.partyCount || 0,
    },
    payable: {
      total: roundMoney(payables.totals?.totalPayable || 0),
      supplierCount: payables.totals?.supplierCount || 0,
    },
    creditHeld,
    inventory: {
      scrap: { kg: scrapKg, rate: roundMoney(scrapRate), value: scrapValue },
      daig: { kg: daigKg, rate: roundMoney(daigRate), value: daigValue },
      rawValue,
      hub: {
        units: finished.hubUnits || 0,
        mfgValue: hubMfg,
        saleValue: hubSale,
      },
      drum: {
        units: finished.drumUnits || 0,
        mfgValue: drumMfg,
        saleValue: drumSale,
      },
      finished: {
        units: finished.totalUnits || 0,
        mfgValue: finishedMfg,
        saleValue: finishedSale,
      },
    },
    assets: {
      total: roundMoney(assetSummary.grandTotal || 0),
      itemCount: assetSummary.itemCount || 0,
      increased: assetsIncreased,
      newItemCount: addedAssets.length,
      added: addedAssets,
    },
    claimsThisPeriod: await claimService.summarizePeriod(monthFrom, monthTo),
  };
}

/**
 * Ledger balance of each party or supplier at the end of a day: everything
 * charged minus everything paid. Unlike the bill-by-bill allocation, money paid
 * ahead still comes off later bills, so this agrees with the ledger screens.
 * Positive balances are owed; negative ones are advances.
 */
function balancesAsOf(lines, asOf) {
  const byId = new Map();
  for (const { party, date, amount } of lines) {
    const id = String(party?._id || party || "");
    if (!id || !inDateRange(date, null, asOf)) continue;
    const row = byId.get(id) || { id, name: "—", amount: 0 };
    if (party.name) row.name = party.name;
    row.amount = roundMoney(row.amount + (Number(amount) || 0));
    byId.set(id, row);
  }
  const rows = [...byId.values()];
  const owed = rows
    .filter((r) => r.amount > 0.005)
    .sort((a, b) => b.amount - a.amount);
  return {
    rows: owed,
    total: roundMoney(owed.reduce((s, r) => s + r.amount, 0)),
    advance: roundMoney(
      rows.reduce((s, r) => s + Math.max(0, -r.amount), 0),
    ),
  };
}

/**
 * What the business was worth at the end of one day:
 * receivables + finished goods + raw material − money owed to suppliers.
 */
async function getNetValueReport({ date } = {}) {
  const asOf = String(date || toIsoDateLocal(new Date())).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
    throw httpError("Date is invalid", 400);
  }
  const CustomerInstrument = require("../customers/customer-instrument.model");
  const creditedCheques = await CustomerLedgerEntry.distinct("instrument", {
    instrument: { $ne: null },
  });

  const [
    receivablesData,
    payablesData,
    raw,
    finished,
    scrapRate,
    daigRate,
    passedCheques,
  ] = await Promise.all([
    loadReceivablesLedgerData(),
    loadPayablesLedgerData(),
    inventoryService.getRawStockAsOf(asOf),
    inventoryService.getFinishedStock({ asOf }),
    avgPurchaseRate("scrap", asOf),
    avgPurchaseRate("daig", asOf),
    CustomerInstrument.find({
      status: "transferred",
      _id: { $nin: creditedCheques },
      ...dateRangeFilter("transfer.transferDate", null, asOf),
    })
      .select("customer amount")
      .lean(),
  ]);

  const { builties, adjustments, payments, creditAdjustments } =
    receivablesData;
  const receivables = balancesAsOf(
    [
      ...builties.map((b) => ({
        party: b.customer,
        date: b.builtyDate,
        amount: b.totalAmount,
      })),
      ...[...adjustments, ...creditAdjustments].map((a) => ({
        party: a.customer,
        date: a.entryDate,
        amount: a.signedAmount,
      })),
      ...payments.map((p) => ({
        party: p.customer,
        date: p.paymentDate,
        amount: -p.amount,
      })),
    ],
    asOf,
  );
  const payables = balancesAsOf(
    [
      ...payablesData.purchases.map((p) => ({
        party: p.supplier,
        date: p.purchaseDate,
        amount:
          (p.totalAmount || 0) +
          (p.freightAmount || 0) -
          (p.discountAmount || 0),
      })),
      ...payablesData.ledger.map((e) => ({
        party: e.supplier,
        date: e.entryDate,
        amount: e.type === "payment" ? -e.amount : e.signedAmount,
      })),
    ],
    asOf,
  );
  const parties = receivables.rows;
  const suppliers = payables.rows;

  // Older cheques passed to suppliers have no credit on the party's ledger, so it
  // still shows them as unpaid. Take those off, or they count twice.
  const passedByParty = new Map();
  for (const c of passedCheques) {
    const id = String(c.customer);
    passedByParty.set(id, roundMoney((passedByParty.get(id) || 0) + c.amount));
  }
  const chequesPassed = roundMoney(
    parties.reduce(
      (sum, p) => sum + Math.min(p.amount, passedByParty.get(p.id) || 0),
      0,
    ),
  );

  const material = (kg, rate) => ({
    kg,
    rate: roundMoney(rate),
    value: roundMoney(kg * rate),
  });
  const scrap = material(raw.scrapKg, scrapRate);
  const daig = material(raw.daigKg, daigRate);

  const receivable = receivables.total;
  const payable = payables.total;
  const finishedValue = roundMoney(finished.values.finishedSale);
  const rawValue = roundMoney(scrap.value + daig.value);

  return {
    date: asOf,
    receivable,
    chequesPassed,
    finished: { units: finished.totalUnits, value: finishedValue },
    scrap,
    daig,
    rawValue,
    payable,
    partyAdvance: receivables.advance,
    supplierAdvance: payables.advance,
    netValue: roundMoney(
      receivable - chequesPassed + finishedValue + rawValue - payable,
    ),
    parties,
    suppliers,
  };
}

async function collectModuleSection(kind, query) {
  if (kind === "position") {
    const report = await getPositionReport(query);
    const inv = report.inventory;
    const t = report.totals || {};
    const conclusion = [
      ["Total receivable", money(t.totalReceivable)],
      ["Total payable", money(t.totalPayable)],
      ["Money at our place (party credit)", money(t.creditHeld)],
      ["Raw scrap kg (on hand)", inv.scrap.kg],
      ["Raw scrap purchase value", money(inv.scrap.value)],
      ["Raw daig kg (on hand)", inv.daig.kg],
      ["Raw daig purchase value", money(inv.daig.value)],
      ["Raw material purchase value", money(inv.rawValue)],
      ["Finished hub units (on hand)", inv.hub.units],
      ["Finished hub sale value", money(inv.hub.saleValue)],
      ["Finished drum units (on hand)", inv.drum.units],
      ["Finished drum sale value", money(inv.drum.saleValue)],
      ["Finished total units (on hand)", inv.finished.units],
      ["Finished sale value", money(inv.finished.saleValue)],
      ["Assets total", money(report.assets.total)],
      ["Assets increased this period", money(report.assets.increased)],
    ];
    return {
      id: "position",
      sheetName: "Position",
      title: "Company position",
      heading: "Company position",
      columns: ["Item", "On hand", "Value"],
      rows: [
        ["Raw scrap", `${inv.scrap.kg} kg`, money(inv.scrap.value)],
        ["Raw daig", `${inv.daig.kg} kg`, money(inv.daig.value)],
        ["Raw total", "", money(inv.rawValue)],
        ["Finished hub", inv.hub.units, money(inv.hub.saleValue)],
        ["Finished drum", inv.drum.units, money(inv.drum.saleValue)],
        ["Finished total", inv.finished.units, money(inv.finished.saleValue)],
      ],
      subsections: [
        {
          heading: "Money",
          columns: ["Item", "Amount"],
          rows: [
            ["Total receivable (parties still owe)", money(t.totalReceivable)],
            ["Total payable (we still owe)", money(t.totalPayable)],
            ["Money at our place (party credit held)", money(t.creditHeld)],
          ],
        },
        {
          heading: "Inventory present (on hand now)",
          columns: ["Item", "On hand", "Value"],
          rows: [
            [
              "Raw scrap — purchase value",
              `${inv.scrap.kg} kg`,
              money(inv.scrap.value),
            ],
            [
              "Raw daig — purchase value",
              `${inv.daig.kg} kg`,
              money(inv.daig.value),
            ],
            [
              "Finished hub — sale value",
              inv.hub.units,
              money(inv.hub.saleValue),
            ],
            [
              "Finished drum — sale value",
              inv.drum.units,
              money(inv.drum.saleValue),
            ],
            [
              "Finished altogether — sale value",
              inv.finished.units,
              money(inv.finished.saleValue),
            ],
          ],
        },
        {
          heading: "Assets (from Finance → Assets)",
          columns: ["Item", "Amount"],
          rows: [
            ["Assets total (all items)", money(report.assets.total)],
            ["Assets increased this period", money(report.assets.increased)],
            ["New asset items this period", report.assets.newItemCount],
          ],
        },
        {
          heading: "Assets purchased or added this period",
          columns: ["Name", "Category", "Qty", "Value", "Date"],
          rows:
            (report.assets.added || []).length > 0
              ? report.assets.added.map((item) => [
                  item.name,
                  item.category || "",
                  item.quantity,
                  money(item.value),
                  fmtDate(item.date),
                ])
              : [["None", "", "", "", ""]],
        },
      ],
      meta: {
        "Total receivable": money(t.totalReceivable),
        "Total payable": money(t.totalPayable),
        "Money at our place": money(t.creditHeld),
        "Finished sale value": money(inv.finished.saleValue),
        "Assets increased this period": money(report.assets.increased),
      },
      conclusion,
    };
  }

  if (kind === "sales") {
    const report = await builtyService.getSalesReport(query);
    const t = report.totals || {};
    return {
      id: "sales",
      sheetName: "Sales",
      title: "Sales",
      heading: "Sales",
      columns: [
        "Builty",
        "Bill",
        "Party",
        "Date",
        "Total",
        "Paid",
        "Balance",
        "Status",
      ],
      rows: (report.outstanding || []).map((o) => [
        o.orderNo,
        o.invoiceNo,
        o.customer,
        fmtDate(o.orderDate),
        money(o.totalAmount),
        money(o.amountPaid),
        money(o.balance),
        o.paymentStatus,
      ]),
      meta: {
        "Builty count": t.orderCount || 0,
        "Total sales (billed)": money(t.totalSales),
        "Hub sales": money(t.hubSales),
        "Drum sales": money(t.drumSales),
        "Total paid (collected)": money(t.totalPaid),
        "Outstanding (still unpaid)": money(t.outstanding),
        "Hub units": t.hubUnits ?? 0,
        "Drum units": t.drumUnits ?? 0,
        "Total units": t.totalUnits ?? 0,
      },
      conclusion: [
        ["Builty count", t.orderCount || 0],
        ["Total sales (billed)", money(t.totalSales)],
        ["Hub sales", money(t.hubSales)],
        ["Drum sales", money(t.drumSales)],
        ["Total paid (collected)", money(t.totalPaid)],
        ["Outstanding (still unpaid)", money(t.outstanding)],
        ["Hub units", t.hubUnits ?? 0],
        ["Drum units", t.drumUnits ?? 0],
        ["Total units", t.totalUnits ?? 0],
      ],
    };
  }

  if (kind === "purchases") {
    const report = await purchaseService.getReport(query);
    const t = report.totals || {};
    const byMat = report.byMaterialType || [];
    const scrap = byMat.find((m) => (m.materialType || "scrap") === "scrap");
    const daig = byMat.find((m) => m.materialType === "daig");
    const conclusion = [
      ["Purchase count", t.purchaseCount || 0],
      ["Total kg", t.totalKg ?? 0],
      ["Total spend", money(t.totalSpend)],
      ["Average rate / kg", money(t.avgRate)],
    ];
    if (scrap) {
      conclusion.push(
        ["Scrap kg", scrap.totalKg ?? 0],
        ["Scrap spend", money(scrap.totalSpend)],
      );
    }
    if (daig) {
      conclusion.push(
        ["Daig kg", daig.totalKg ?? 0],
        ["Daig spend", money(daig.totalSpend)],
      );
    }
    return {
      id: "purchases",
      sheetName: "Purchases",
      title: "Purchases",
      heading: "Purchases",
      columns: ["Supplier", "Purchases", "Kg", "Spend", "Avg rate"],
      rows: (report.bySupplier || []).map((s) => [
        s.name || s.supplierName || "Unknown",
        s.purchaseCount || s.count || 0,
        s.totalKg || s.kg || 0,
        money(s.totalSpend || s.spend || 0),
        money(s.avgRate || 0),
      ]),
      meta: {
        "Purchase count": t.purchaseCount || 0,
        "Total kg": t.totalKg ?? 0,
        "Total spend": money(t.totalSpend),
        "Average rate / kg": money(t.avgRate),
      },
      conclusion,
    };
  }

  if (kind === "production") {
    const report = await productionService.getReport(query);
    const t = report.totals || {};
    const hubColumns = [
      "Product",
      "Pieces",
      "Scrap kg",
      "Avg sell / pc",
      "Sold price",
    ];
    const drumColumns = [
      "Product",
      "Pieces",
      "Daig kg",
      "Avg sell / pc",
      "Sold price",
    ];
    const toHubRow = (p) => [
      p.name,
      p.goodUnits,
      p.scrapKg ?? 0,
      p.avgSellPerPiece ?? 0,
      p.soldPrice ?? 0,
    ];
    const toDrumRow = (p) => [
      p.name,
      p.goodUnits,
      p.daigKg ?? 0,
      p.avgSellPerPiece ?? 0,
      p.soldPrice ?? 0,
    ];
    const hubRows = (report.byProduct || [])
      .filter((p) => (p.family || "hub") === "hub")
      .map(toHubRow);
    const drumRows = (report.byProduct || [])
      .filter((p) => p.family === "drum")
      .map(toDrumRow);
    return {
      id: "production",
      sheetName: "Production",
      title: "Production",
      heading: "Production",
      columns: hubColumns,
      rows: [...hubRows, ...drumRows],
      subsections: [
        {
          heading: "Hub",
          columns: hubColumns,
          rows: hubRows.length ? hubRows : [["—", 0, 0, 0, 0]],
        },
        {
          heading: "Drum",
          columns: drumColumns,
          rows: drumRows.length ? drumRows : [["—", 0, 0, 0, 0]],
        },
      ],
      meta: {
        Batches: t.batchCount || 0,
        "Scrap used (kg)": t.totalInputKg ?? t.netConsumedKg ?? 0,
        "Waste (kg)": t.wasteKg ?? 0,
        "Good units": t.goodUnits || 0,
        "Rejected units": t.rejectedUnits || t.brokenUnits || 0,
        "Sold price": t.soldPrice || 0,
        "Units sold": t.unitsSold || 0,
      },
      conclusion: [
        ["Batches", t.batchCount || 0],
        ["Hub batches", t.byFamily?.hub ?? 0],
        ["Drum batches", t.byFamily?.drum ?? 0],
        ["Scrap used (kg)", t.totalInputKg ?? t.netConsumedKg ?? 0],
        ["Waste (kg)", t.wasteKg ?? 0],
        ["Good units", t.goodUnits || 0],
        ["Rejected units", t.rejectedUnits || t.brokenUnits || 0],
        ["Reject rate %", t.rejectRate ?? 0],
        ["Loss rate %", t.lossRate ?? 0],
        ["Sold price", t.soldPrice || 0],
        ["Units sold", t.unitsSold || 0],
      ],
    };
  }

  if (kind === "expenses") {
    const report = await expenseService.getCostReport(query);
    const t = report.totals || {};
    const topCats = (report.byCategory || [])
      .slice()
      .sort((a, b) => (b.amount || 0) - (a.amount || 0))
      .slice(0, 5);
    const conclusion = [
      ["Expense entries", t.expenseCount || 0],
      ["Total operating cost", money(t.totalOperatingCost || 0)],
    ];
    for (const c of topCats) {
      conclusion.push([
        `Category — ${c.label || c.category || "—"}`,
        money(c.amount || 0),
      ]);
    }
    return {
      id: "expenses",
      sheetName: "Expenses",
      title: "Expenses / costs",
      heading: "Expenses",
      columns: ["Category", "Amount", "Count"],
      rows: (report.byCategory || []).map((c) => [
        c.label || c.category || "—",
        money(c.amount || 0),
        c.count || 0,
      ]),
      meta: {
        "Expense entries": t.expenseCount || 0,
        "Total operating cost": money(t.totalOperatingCost || 0),
      },
      conclusion,
    };
  }

  if (kind === "inventory") {
    const report = await inventoryService.getInventoryReport(query);
    const produced = report.producedThisPeriod?.totals || {};
    const {
      scrapKg,
      daigKg,
      hubUnits,
      drumUnits,
      totalUnits,
      summaryRows,
      finishedRows,
    } = inventorySummaryRows(report);
    return {
      id: "inventory",
      sheetName: "Inventory",
      title: "Inventory",
      heading: "Inventory",
      columns: ["Product", "Type", "Qty"],
      rows: finishedRows,
      meta: {},
      subsections: [
        {
          heading: "Stock summary",
          columns: ["Item", "Value"],
          rows: summaryRows,
        },
        {
          heading: "Finished goods",
          columns: ["Product", "Type", "Qty"],
          rows: finishedRows,
        },
      ],
      conclusion: [
        ["Raw scrap available (kg)", scrapKg],
        ["Raw daig available (kg)", daigKg],
        ["Finished hub units", hubUnits],
        ["Finished drum units", drumUnits],
        ["Finished total units", totalUnits],
        ["Produced this period (good)", produced.goodUnits || 0],
        ["Produced this period (rejected)", produced.rejectedUnits || 0],
        ["Low-stock alerts", (report.lowStock || []).length],
      ],
    };
  }

  if (kind === "finance") {
    const overview = await financeService.getOverview(query);
    const pnl = overview.profitAndLoss || {};
    const cash = overview.cashFlow || {};
    const conclusion = [
      ["Sales (invoiced)", money(pnl.salesGross ?? pnl.revenue)],
      ["Claim credits / sales returns", money(pnl.salesReturns || 0)],
      ["Revenue", money(pnl.revenue)],
      ["COGS", money(pnl.cogs)],
      ["Gross profit", money(pnl.grossProfit)],
      ["Other expenses", money(pnl.otherExpenses)],
      ["Net profit", money(pnl.netProfit)],
      ["Profit margin %", pnl.marginPct == null ? "—" : pnl.marginPct],
      ["Cash in", money(cash.cashIn)],
      ["Cash out", money(cash.cashOut)],
      ["Net cash", money(cash.net)],
    ];
    return {
      id: "finance",
      sheetName: "Finance",
      title: "Finance P&L",
      heading: "Finance",
      columns: ["Line", "Amount"],
      rows: conclusion,
      meta: {
        Revenue: money(pnl.revenue),
        "Net profit": money(pnl.netProfit),
        "Net cash": money(cash.net),
      },
      conclusion,
    };
  }

  if (kind === "receivables") {
    const report = await getReceivablesReport(query);
    const t = report.totals || {};
    return {
      id: "receivables",
      sheetName: "Receivables",
      title: "Receivables",
      heading: "Receivables",
      columns: ["Party", "Phone", "Records", "Balance"],
      rows: (report.byParty || []).map((p) => [
        p.name,
        p.phone || "",
        p.recordCount,
        money(p.balance),
      ]),
      meta: {
        "Total receivable (parties still owe)": money(t.totalReceivable),
        "Parties with balance": t.partyCount || 0,
        Records: t.recordCount || 0,
      },
      conclusion: [
        ["Total receivable (parties still owe)", money(t.totalReceivable)],
        ["Parties with balance", t.partyCount || 0],
        ["Open records", t.recordCount || 0],
        ["Groups with balance", t.groupCount || 0],
      ],
    };
  }

  if (kind === "payables") {
    const report = await getPayablesReport(query);
    const t = report.totals || {};
    return {
      id: "payables",
      sheetName: "Payables",
      title: "Payables",
      heading: "Payables",
      columns: ["Supplier", "Phone", "Records", "Balance"],
      rows: (report.bySupplier || []).map((p) => [
        p.name,
        p.phone || "",
        p.recordCount,
        money(p.balance),
      ]),
      meta: {
        "Total payable (you still owe)": money(t.totalPayable),
        "Suppliers with balance": t.supplierCount || 0,
        Records: t.recordCount || 0,
      },
      conclusion: [
        ["Total payable (you still owe)", money(t.totalPayable)],
        ["Suppliers with balance", t.supplierCount || 0],
        ["Open purchase records", t.recordCount || 0],
      ],
    };
  }

  throw httpError(`Unknown report module: ${kind}`, 400);
}

function parseModules(raw) {
  const list = String(raw || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const unique = [...new Set(list)].filter((m) => COMBINED_MODULES.includes(m));
  if (unique.length === 0) {
    throw httpError(
      `Select at least one module (${COMBINED_MODULES.join(", ")})`,
      400,
    );
  }
  return unique;
}

function wantsSummaryOnly(query) {
  const v = String(query?.summaryOnly ?? query?.conclusion ?? "").toLowerCase();
  return (
    v === "1" ||
    v === "true" ||
    v === "yes" ||
    v === "summary" ||
    v === "conclusion"
  );
}

/** Collapse a module section to totals / conclusion rows only. */
function toSummarySection(section) {
  const rows = [];
  if (Array.isArray(section.conclusion) && section.conclusion.length > 0) {
    for (const row of section.conclusion) {
      if (Array.isArray(row) && row.length >= 2) {
        rows.push([row[0], row[1] == null || row[1] === "" ? "—" : row[1]]);
      }
    }
  } else {
    const meta = section.meta || {};
    for (const [k, v] of Object.entries(meta)) {
      rows.push([k, v == null || v === "" ? "—" : v]);
    }
    if (
      rows.length === 0 &&
      Array.isArray(section.rows) &&
      section.rows.length > 0
    ) {
      for (const row of section.rows) {
        if (Array.isArray(row) && row.length >= 2) rows.push([row[0], row[1]]);
      }
    }
  }
  if (rows.length === 0) {
    rows.push([
      "Records",
      Array.isArray(section.rows) ? section.rows.length : 0,
    ]);
  }
  return {
    ...section,
    title: `${section.title} — totals`,
    heading: `${section.heading} — totals`,
    sheetName: String(`${section.sheetName}-totals`).slice(0, 31),
    columns: ["Item", "Value"],
    rows,
    subsections: null,
    meta: {},
  };
}

function buildConclusionSection(sections) {
  const rows = [];
  for (const s of sections) {
    const summary = toSummarySection(s);
    for (const [item, value] of summary.rows) {
      rows.push([s.heading || s.title, item, value]);
    }
  }
  return {
    id: "conclusion",
    sheetName: "Conclusion",
    title: "Conclusion — totals",
    heading: "Conclusion — totals",
    columns: ["Module", "Item", "Value"],
    rows,
    subsections: null,
    meta: {},
  };
}

const COMBINED_URDU_LABELS = {
  "Company position": "کمپنی کی پوزیشن",
  Sales: "فروخت",
  Purchases: "خریداری",
  Production: "پیداوار",
  Expenses: "اخراجات",
  Inventory: "اسٹاک",
  Finance: "مالی امور",
  Receivables: "وصول طلب",
  Payables: "قابل ادائیگی",
  Conclusion: "خلاصہ",
  "Conclusion — totals": "خلاصہ — کل",
  "Company position — totals": "کمپنی کی پوزیشن — کل",
  "Sales — totals": "فروخت — کل",
  "Purchases — totals": "خریداری — کل",
  "Production — totals": "پیداوار — کل",
  "Expenses — totals": "اخراجات — کل",
  "Inventory — totals": "اسٹاک — کل",
  "Finance — totals": "مالی امور — کل",
  "Receivables — totals": "وصول طلب — کل",
  "Payables — totals": "قابل ادائیگی — کل",
  Summary: "خلاصہ",
  Item: "آئٹم",
  Value: "قدر",
  Date: "تاریخ",
  Product: "پروڈکٹ",
  Quantity: "مقدار",
  Qty: "مقدار",
  "Amount (Rs.)": "رقم (روپے)",
  "Rate (Rs.)": "ریٹ (روپے)",
  Total: "کل",
  Period: "مدت",
  Modules: "ماڈیولز",
  Content: "مواد",
  "full detail": "مکمل تفصیل",
  "totals / conclusion only": "صرف کل / خلاصہ",
};

async function localizeCombinedReport(report, language) {
  if (language !== "ur") return report;
  const products = await Product.find({ nameUr: { $exists: true, $ne: "" } })
    .select("name nameUr")
    .lean();
  const productNames = new Map(products.map((p) => [p.name, p.nameUr]));
  const translate = (value) => {
    const text = String(value ?? "");
    if (COMBINED_URDU_LABELS[text]) return COMBINED_URDU_LABELS[text];
    if (productNames.has(text)) return productNames.get(text);
    return text
      .replace(/ — Summary/g, " — خلاصہ")
      .replace(/ — totals/g, " — کل")
      .replace(/^Party$/, "فریق")
      .replace(/^Supplier$/, "سپلائر")
      .replace(/^Phone$/, "فون")
      .replace(/^Records$/, "ریکارڈز")
      .replace(/^Balance$/, "بقایا");
  };
  const translateRows = (rows) =>
    (rows || []).map((row) => {
      if (!Array.isArray(row)) {
        return {
          ...row,
          cells: Array.isArray(row.cells)
            ? row.cells.map(translate)
            : row.cells,
        };
      }
      return row.map(translate);
    });
  return {
    ...report,
    title: report.title
      .replace("Full company report", "مکمل کمپنی رپورٹ")
      .replace("Custom report", "حسب ضرورت رپورٹ"),
    sections: report.sections.map((section) => ({
      ...section,
      title: translate(section.title),
      heading: translate(section.heading),
      columns: (section.columns || []).map(translate),
      rows: translateRows(section.rows),
      meta: Object.fromEntries(
        Object.entries(section.meta || {}).map(([key, value]) => [
          translate(key),
          value,
        ]),
      ),
      subsections: (section.subsections || null)?.map((sub) => ({
        ...sub,
        heading: translate(sub.heading),
        columns: (sub.columns || []).map(translate),
        rows: translateRows(sub.rows),
      })),
    })),
  };
}

async function collectSections(modules, query) {
  const sections = [];
  for (const kind of modules) {
    sections.push(await collectModuleSection(kind, query));
  }
  if (wantsSummaryOnly(query)) {
    return [buildConclusionSection(sections)];
  }
  return sections;
}

async function exportCombined(modules, query, format, res, filenameBase) {
  let sections = await collectSections(modules, query);
  const localized = await localizeCombinedReport(
    { title: "", sections },
    query.language === "ur" ? "ur" : "en",
  );
  sections = localized.sections;
  const summaryOnly = wantsSummaryOnly(query);

  const period = periodLabel(query.dateFrom, query.dateTo);
  let title = summaryOnly
    ? modules.length === COMBINED_MODULES.length
      ? "Full company report — totals"
      : "Custom report — totals"
    : modules.length === COMBINED_MODULES.length
      ? "Full company report"
      : "Custom report";
  if (query.language === "ur") {
    title = summaryOnly
      ? modules.length === COMBINED_MODULES.length
        ? "مکمل کمپنی رپورٹ — کل"
        : "حسب ضرورت رپورٹ — کل"
      : modules.length === COMBINED_MODULES.length
        ? "مکمل کمپنی رپورٹ"
        : "حسب ضرورت رپورٹ";
  }
  const metaLines =
    query.language === "ur"
      ? [
          `مدت: ${period}`,
          `ماڈیولز: ${modules.join(", ")}`,
          summaryOnly ? "مواد: صرف کل / خلاصہ" : "مواد: مکمل تفصیل",
        ]
      : [
          `Period: ${period}`,
          `Modules: ${modules.join(", ")}`,
          summaryOnly
            ? "Content: totals / conclusion only"
            : "Content: full detail",
          `Generated: ${new Date().toISOString().slice(0, 19)}`,
        ];
  const fileBase = summaryOnly ? `${filenameBase}-totals` : filenameBase;

  if (format === "pdf") {
    const buf = await buildPdf({
      title,
      subtitle: "Khan Engineerings",
      metaLines,
      sections: sections.flatMap((s) => {
        const out = [];
        if (Object.keys(s.meta || {}).length > 0) {
          out.push({
            heading: `${s.heading} — Summary`,
            columns: ["Item", "Value"],
            rows: Object.entries(s.meta).map(([k, v]) => [k, v]),
          });
        }
        if (Array.isArray(s.subsections) && s.subsections.length > 0) {
          s.subsections.forEach((sub) => {
            out.push({
              heading: `${s.heading} — ${sub.heading}`,
              columns: sub.columns,
              rows: sub.rows,
            });
          });
          return out;
        }
        out.push({
          heading: s.heading,
          columns: s.columns,
          rows: s.rows,
        });
        return out;
      }),
    });
    return sendPdf(res, buf, `${fileBase}.pdf`);
  }

  const buf = await buildExcelMulti({
    title,
    sheets: sections.flatMap((s) => {
      const meta = { Period: period, ...(s.meta || {}) };
      if (Array.isArray(s.subsections) && s.subsections.length > 0) {
        return s.subsections.map((sub) => ({
          sheetName: String(`${s.sheetName}-${sub.heading}`).slice(0, 31),
          title: `${s.title} — ${sub.heading}`,
          columns: sub.columns,
          rows: sub.rows,
          meta: { Period: period },
        }));
      }
      return [
        {
          sheetName: s.sheetName,
          title: s.title,
          columns: s.columns,
          rows: s.rows,
          meta,
        },
      ];
    }),
  });
  return sendExcel(res, buf, `${fileBase}.xlsx`);
}

async function exportFull(query, format, res) {
  const modules = query.modules
    ? parseModules(query.modules)
    : COMBINED_MODULES;
  return exportCombined(modules, query, format, res, "full-report");
}

async function exportCustom(query, format, res) {
  const modules = parseModules(query.modules);
  return exportCombined(modules, query, format, res, "custom-report");
}

async function getCombinedPreview(query) {
  const modules = query.modules
    ? parseModules(query.modules)
    : COMBINED_MODULES;
  const summaryOnly = wantsSummaryOnly(query);
  const rawSections = await collectSections(modules, query);
  const report = {
    title: summaryOnly
      ? modules.length === COMBINED_MODULES.length
        ? "Full company report — totals"
        : "Custom report — totals"
      : modules.length === COMBINED_MODULES.length
        ? "Full company report"
        : "Custom report",
    period: periodLabel(query.dateFrom, query.dateTo),
    modules,
    summaryOnly,
    sections: rawSections.map((s) => ({
      id: s.id,
      title: s.title,
      heading: s.heading,
      columns: s.columns,
      rows: s.rows,
      subsections: s.subsections || null,
      meta: s.meta || {},
    })),
  };
  return localizeCombinedReport(report, query.language === "ur" ? "ur" : "en");
}

function productLabel(item, language = "en") {
  const product = item?.product;
  if (product && typeof product === "object") {
    if (language === "ur" && product.nameUr?.trim())
      return product.nameUr.trim();
    if (product.name) return product.name;
  }
  return "Product";
}

function productNameAndWeight(item, language = "en") {
  return { name: productLabel(item, language) };
}

function productFamilyLabel(item, language = "en") {
  const family = item?.product?.family || item?.family;
  if (language === "ur") return family === "drum" ? "ڈرم" : "ہب";
  return family === "drum" ? "Drum" : family === "hub" ? "Hub" : "—";
}

function reportText(language, english, urdu) {
  return language === "ur" ? urdu : english;
}

function paymentReference(reference, language) {
  const value = String(reference || "").trim();
  if (language !== "ur") return value || "Party payment";
  if (!value || /^party payment$/i.test(value)) return "فریق کی ادائیگی";
  if (/^cheque received$/i.test(value)) return "چیک موصول";
  return value;
}

function lineRate(item) {
  if (item?.pricingMode === "fixed") return Number(item.unitPrice) || 0;
  return Number(item.ratePerKg) || 0;
}

function fileSlug(name) {
  return (
    String(name || "report")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "report"
  );
}

function handoutTarget(query) {
  const audience = String(query.audience || "");
  const id = String(query.id || "").trim();
  if (!["party", "group", "supplier", "builty"].includes(audience)) {
    throw httpError("Choose a party, group, supplier, or builty", 400);
  }
  if (!id) throw httpError("Select who this report is for", 400);
  return { audience, id };
}

function section(id, heading, columns, rows, meta, layout = {}) {
  return {
    id,
    title: heading,
    heading,
    columns,
    rows,
    subsections: null,
    meta: meta || {},
    columnWidths: layout.columnWidths || null,
    columnAlign: layout.columnAlign || null,
  };
}

function builtyDetailRows(builties, { partyName } = {}) {
  const rows = [];
  for (const builty of builties) {
    const items = Array.isArray(builty.items) ? builty.items : [];
    const party = partyName || builty.customer?.name || "";
    const head = [
      party,
      fmtDate(builty.builtyDate),
      builty.builtyNo || "",
      builty.billNo || "",
    ];
    if (items.length === 0) {
      rows.push([
        ...head,
        builty.notes || "—",
        "",
        "",
        money(builty.totalAmount),
        money(builty.amountPaid),
        money(builty.balance),
      ]);
      continue;
    }
    items.forEach((item, index) => {
      const { name } = productNameAndWeight(item);
      rows.push([
        index === 0 ? head[0] : "",
        index === 0 ? head[1] : "",
        index === 0 ? head[2] : "",
        index === 0 ? head[3] : "",
        name,
        item.quantity ?? "",
        money(lineRate(item)),
        money(item.lineTotal),
        index === 0 ? money(builty.amountPaid) : "",
        index === 0 ? money(builty.balance) : "",
      ]);
    });
  }
  return rows;
}

/** Grand-total row for the Builties table: sums Qty/Amount/Paid/Remaining across all builties shown. */
function builtyTotalsRow(builties) {
  let qty = 0;
  let amount = 0;
  let paid = 0;
  let remaining = 0;
  for (const builty of builties) {
    const items = Array.isArray(builty.items) ? builty.items : [];
    for (const item of items) qty += Number(item.quantity) || 0;
    amount += Number(builty.totalAmount) || 0;
    paid += Number(builty.amountPaid) || 0;
    remaining += Number(builty.balance) || 0;
  }
  return {
    cells: [
      "",
      "",
      "",
      "",
      "Total",
      qty || "",
      "",
      money(amount),
      money(paid),
      money(remaining),
    ],
    bold: true,
  };
}

const BUILTY_COLUMNS = [
  "Party",
  "Date",
  "Builty",
  "Bill No.",
  "Product",
  "Qty",
  "Rate (Rs.)",
  "Amount (Rs.)",
  "Allocated (current, Rs.)",
  "Remaining (current, Rs.)",
];
const BUILTY_COLUMN_WIDTHS = [
  1.2, 0.8, 0.7, 0.75, 2.0, 0.5, 0.8, 0.95, 0.95, 0.95,
];
const BUILTY_COLUMN_ALIGN = [
  "left",
  "left",
  "left",
  "left",
  "left",
  "right",
  "right",
  "right",
  "right",
  "right",
];

const PARTY_TRANSACTION_COLUMN_WIDTHS = [
  0.8, 0.9, 0.7, 0.75, 0.8, 2.2, 0.5, 0.8, 1.0, 1.1, 1.0,
];
const PARTY_TRANSACTION_COLUMN_ALIGN = [
  "left",
  "left",
  "left",
  "left",
  "left",
  "left",
  "right",
  "right",
  "right",
  "right",
  "right",
];

async function partyHandout(customerId, query) {
  const language = query.language === "ur" ? "ur" : "en";
  const statement = await customerStatement(customerId, query);
  const builties = await Builty.find({
    customer: customerId,
    ...dateRangeFilter("builtyDate", query.dateFrom, query.dateTo),
  })
    .populate("items.product", "name nameUr family")
    .sort({ builtyDate: 1, createdAt: 1 });
  const payments = await CustomerPayment.find({
    customer: customerId,
    ...dateRangeFilter("paymentDate", query.dateFrom, query.dateTo),
  }).sort({ paymentDate: 1, createdAt: 1 });

  const billed = roundMoney(
    builties.reduce((sum, row) => sum + (Number(row.totalAmount) || 0), 0),
  );
  const received = roundMoney(
    payments.reduce((sum, row) => sum + (Number(row.amount) || 0), 0),
  );
  const meta = {
    [reportText(language, "Party", "فریق")]: statement.party.name,
    [reportText(language, "Phone", "فون")]: statement.party.phone || "—",
    [reportText(language, "Period", "مدت")]: periodLabel(
      query.dateFrom,
      query.dateTo,
    ),
    [reportText(language, "Previous remaining", "پچھلا بقایا")]: moneyRs(
      statement.openingBalance,
    ),
    [reportText(language, "Billed in period", "مدت کا بل")]: moneyRs(billed),
    [reportText(language, "Received in period", "مدت میں وصولی")]:
      moneyRs(received),
    [reportText(language, "Still to receive", "وصولی باقی")]: moneyRs(
      statement.periodBalance,
    ),
  };
  if (Math.abs(statement.periodBalance - statement.closingBalance) > 0.009) {
    meta[reportText(language, "Remaining now", "ابھی باقی")] = moneyRs(
      statement.closingBalance,
    );
  }

  // Receipts belong to payment ledger rows, never to invoice allocation snapshots.
  const transactionRows = [];
  for (const line of statement.lines) {
    if (line.type === "invoice") {
      const builty = line.builtyNo
        ? builties.find((row) => String(row.builtyNo) === line.builtyNo)
        : null;
      const items = Array.isArray(builty?.items) ? builty.items : [];
      if (items.length === 0) {
        transactionRows.push({
          cells: [
            fmtDate(line.date),
            reportText(language, "Builty", "بلٹی"),
            line.builtyNo || "—",
            line.billNo || "—",
            "—",
            line.reference || reportText(language, "Builty", "بلٹی"),
            "—",
            "—",
            money(line.debit),
            "",
            money(line.balance),
          ],
        });
        continue;
      }
      items.forEach((item, index) => {
        const { name } = productNameAndWeight(item, language);
        transactionRows.push({
          cells: [
            index === 0 ? fmtDate(line.date) : "",
            index === 0 ? reportText(language, "Builty", "بلٹی") : "",
            index === 0 ? line.builtyNo || "—" : "",
            index === 0 ? line.billNo || "—" : "",
            productFamilyLabel(item, language),
            name,
            item.quantity ?? "",
            money(lineRate(item)),
            money(item.lineTotal),
            "",
            index === 0 ? money(line.balance) : "",
          ],
        });
      });
    } else if (line.type === "payment") {
      const payment = line.paymentId
        ? payments.find((row) => String(row._id) === String(line.paymentId))
        : null;
      transactionRows.push({
        cells: [
          fmtDate(line.date),
          reportText(language, "Party payment", "فریق کی ادائیگی"),
          "—",
          "—",
          "—",
          paymentReference(payment?.reference || line.reference, language),
          "",
          "",
          "",
          money(line.credit),
          money(line.balance),
        ],
        bg: "#e8f5e9",
      });
    } else if (line.type === "adjustment" && (line.debit || line.credit)) {
      transactionRows.push({
        cells: [
          fmtDate(line.date),
          reportText(language, "Adjustment", "ایڈجسٹمنٹ"),
          "—",
          "—",
          "—",
          line.reference || line.notes || "Adjustment",
          "",
          "",
          line.debit ? money(line.debit) : "",
          line.credit ? money(line.credit) : "",
          money(line.balance),
        ],
      });
    }
  }

  if (transactionRows.length > 0) {
    transactionRows.push({
      cells: [
        "",
        reportText(language, "Total", "کل"),
        "",
        "",
        "",
        "",
        "",
        "",
        money(
          builties.reduce(
            (sum, row) => sum + (Number(row.totalAmount) || 0),
            0,
          ),
        ),
        money(
          payments.reduce((sum, row) => sum + (Number(row.amount) || 0), 0),
        ),
        money(statement.periodBalance),
      ],
      bold: true,
    });
  }

  const sections = [
    section(
      "transactions",
      reportText(language, "Party transactions", "فریق کے لین دین"),
      [
        reportText(language, "Date", "تاریخ"),
        reportText(language, "Type", "قسم"),
        reportText(language, "Builty", "بلٹی"),
        reportText(language, "Bill No.", "بل نمبر"),
        reportText(language, "H/D", "ہب/ڈرم"),
        reportText(language, "Product / Reference", "پروڈکٹ / حوالہ"),
        reportText(language, "Qty", "مقدار"),
        reportText(language, "Rate (Rs.)", "ریٹ (روپے)"),
        reportText(language, "Amount (Rs.)", "رقم (روپے)"),
        reportText(language, "Paid / Received (Rs.)", "ادا / وصول (روپے)"),
        reportText(language, "Remaining (Rs.)", "باقی (روپے)"),
      ],
      transactionRows,
      meta,
      {
        columnWidths: PARTY_TRANSACTION_COLUMN_WIDTHS,
        columnAlign: PARTY_TRANSACTION_COLUMN_ALIGN,
      },
    ),
  ];

  return {
    title: `${reportText(language, "Statement", "فریق کا بیان")} — ${statement.party.name}`,
    filename: `party-${fileSlug(statement.party.name)}`,
    layout: "landscape",
    period: periodLabel(query.dateFrom, query.dateTo),
    sections,
  };
}

async function groupHandout(groupId, query) {
  const statement = await groupStatement(groupId, query);
  const members = await Customer.find({ group: groupId })
    .select("name")
    .sort({ name: 1 });
  const ids = members.map((member) => member._id);
  const builties = await Builty.find({
    customer: { $in: ids },
    ...dateRangeFilter("builtyDate", query.dateFrom, query.dateTo),
  })
    .populate("customer", "name")
    .populate("items.product", "name")
    .sort({ builtyDate: 1, createdAt: 1 });
  const payments = await CustomerPayment.find({
    customer: { $in: ids },
    ...dateRangeFilter("paymentDate", query.dateFrom, query.dateTo),
  }).select("customer amount");

  const billedBy = new Map();
  const receivedBy = new Map();
  for (const builty of builties) {
    const key = String(builty.customer?._id || builty.customer);
    billedBy.set(
      key,
      (billedBy.get(key) || 0) + (Number(builty.totalAmount) || 0),
    );
  }
  for (const payment of payments) {
    const key = String(payment.customer);
    receivedBy.set(
      key,
      (receivedBy.get(key) || 0) + (Number(payment.amount) || 0),
    );
  }

  const partyRows = statement.parties.map((party) => [
    party.name,
    money(party.openingBalance),
    money(billedBy.get(party.partyId) || 0),
    money(receivedBy.get(party.partyId) || 0),
    money(party.periodBalance),
  ]);
  if (partyRows.length) {
    partyRows.push({
      cells: [
        "Total",
        money(statement.openingBalance),
        money([...billedBy.values()].reduce((sum, n) => sum + n, 0)),
        money([...receivedBy.values()].reduce((sum, n) => sum + n, 0)),
        money(statement.periodBalance),
      ],
      bold: true,
    });
  }

  const groupBuilties = builtyDetailRows(builties);
  if (builties.length) groupBuilties.push(builtyTotalsRow(builties));

  return {
    title: `Group statement — ${statement.group.name}`,
    filename: `group-${fileSlug(statement.group.name)}`,
    layout: "landscape",
    period: periodLabel(query.dateFrom, query.dateTo),
    sections: [
      section(
        "parties",
        "Parties",
        [
          "Party",
          "Previous remaining (Rs.)",
          "Billed (Rs.)",
          "Received (Rs.)",
          "Still to receive (Rs.)",
        ],
        partyRows,
        {
          Group: statement.group.name,
          Period: periodLabel(query.dateFrom, query.dateTo),
          Parties: statement.parties.length,
          "Still to receive": moneyRs(statement.periodBalance),
        },
        { columnAlign: ["left", "right", "right", "right", "right"] },
      ),
      section(
        "builties",
        "Builty details",
        BUILTY_COLUMNS,
        groupBuilties,
        null,
        {
          columnWidths: BUILTY_COLUMN_WIDTHS,
          columnAlign: BUILTY_COLUMN_ALIGN,
        },
      ),
    ],
  };
}

async function supplierHandout(supplierId, query) {
  const statement = await supplierStatement(supplierId, query);
  const purchases = await Purchase.find({
    supplier: supplierId,
    ...dateRangeFilter("purchaseDate", query.dateFrom, query.dateTo),
  }).sort({ purchaseDate: 1, createdAt: 1 });
  const purchased = roundMoney(
    purchases.reduce(
      (sum, row) =>
        sum +
        (Number(row.totalAmount) || 0) +
        (Number(row.freightAmount) || 0) -
        (Number(row.discountAmount) || 0),
      0,
    ),
  );
  const paid = roundMoney(
    statement.lines
      .filter((line) => line.type === "payment")
      .reduce((sum, line) => sum + (Number(line.credit) || 0), 0),
  );
  const meta = {
    Supplier: statement.party.name,
    Phone: statement.party.phone || "—",
    Period: periodLabel(query.dateFrom, query.dateTo),
    "Previous remaining": moneyRs(statement.openingBalance),
    "Purchased in period": moneyRs(purchased),
    "Paid in period": moneyRs(paid),
    "Still to pay": moneyRs(statement.periodBalance),
  };
  if (Math.abs(statement.periodBalance - statement.closingBalance) > 0.009) {
    meta["Remaining now"] = moneyRs(statement.closingBalance);
  }

  const purchaseByInvoice = new Map(
    purchases.map((purchase) => [String(purchase.invoiceNo || ""), purchase]),
  );
  const transactionRows = statement.lines.map((line) => {
    const listedPurchase = purchaseByInvoice.get(String(line.reference || ""));
    const purchase = { ...(listedPurchase || {}) };
    for (const key of [
      "invoiceNo",
      "materialType",
      "quantityKg",
      "ratePerKg",
      "freightAmount",
      "discountAmount",
      "totalAmount",
    ]) {
      const value = line.purchase?.[key];
      if (value !== undefined && value !== null && value !== "")
        purchase[key] = value;
    }
    const hasPurchase = Boolean(purchase.invoiceNo);
    const isPayment = line.type === "payment";
    const isPurchase = line.type === "purchase";
    const cells = [
      fmtDate(line.date),
      isPayment ? "Supplier payment" : isPurchase ? "Purchase" : line.type,
      purchase?.materialType || "—",
      purchase?.quantityKg ?? "—",
      hasPurchase ? money(purchase.ratePerKg) : "—",
      isPurchase && line.debit ? money(line.debit) : "—",
      line.credit ? money(line.credit) : "—",
      money(line.balance),
    ];
    return {
      cells,
      ...(isPayment ? { bg: "#e8f5e9" } : {}),
    };
  });

  if (transactionRows.length) {
    const totalDebit = statement.lines.reduce(
      (sum, line) => sum + (line.debit || 0),
      0,
    );
    const totalCredit = statement.lines.reduce(
      (sum, line) => sum + (line.credit || 0),
      0,
    );
    transactionRows.push({
      cells: [
        "",
        "Total",
        "",
        "",
        "",
        money(totalDebit),
        money(totalCredit),
        money(statement.periodBalance),
      ],
      bold: true,
    });
  }

  return {
    title: `Supplier statement — ${statement.party.name}`,
    filename: `supplier-${fileSlug(statement.party.name)}`,
    layout: "landscape",
    period: periodLabel(query.dateFrom, query.dateTo),
    sections: [
      section(
        "transactions",
        "Transactions",
        [
          "Date",
          "Type",
          "Material",
          "Kg",
          "Rate (Rs.)",
          "Amount (Rs.)",
          "Paid (Rs.)",
          "Remaining (Rs.)",
        ],
        transactionRows,
        meta,
        {
          columnAlign: [
            "left",
            "left",
            "left",
            "right",
            "right",
            "right",
            "right",
            "right",
          ],
        },
      ),
    ],
  };
}

async function builtyHandout(builtyId) {
  const builty = await Builty.findById(builtyId)
    .populate("customer", "name phone address")
    .populate("items.product", "name");
  if (!builty) throw httpError("Builty not found", 404);
  const payments = await CustomerPayment.find({ builty: builty._id }).sort({
    paymentDate: 1,
  });
  const partyName = builty.customer?.name || "Party";
  const rows = (builty.items || []).map((item) => {
    const { name } = productNameAndWeight(item);
    return [
      name,
      item.quantity ?? "",
      money(lineRate(item)),
      money(item.lineTotal),
    ];
  });
  if (rows.length) {
    rows.push({
      cells: ["Total", "", "", money(builty.totalAmount)],
      bold: true,
    });
  }
  const meta = {
    Party: partyName,
    Phone: builty.customer?.phone || "—",
    Date: fmtDate(builty.builtyDate),
    Builty: builty.builtyNo || "",
    "Bill no": builty.billNo || "—",
    Total: moneyRs(builty.totalAmount),
    "Allocated (current)": moneyRs(builty.amountPaid),
    "Still to receive (current)": moneyRs(builty.balance),
  };
  if (Number(builty.discountAmount) > 0)
    meta.Discount = moneyRs(builty.discountAmount);
  if (Number(builty.previousPending) > 0)
    meta["Previous pending"] = moneyRs(builty.previousPending);
  if (builty.notes) meta.Notes = builty.notes;

  const sections = [
    section(
      "items",
      "Items",
      ["Product", "Qty", "Rate (Rs.)", "Amount (Rs.)"],
      rows,
      meta,
      {
        columnAlign: ["left", "right", "right", "right"],
      },
    ),
  ];
  if (payments.length) {
    sections.push(
      section(
        "payments",
        "Direct payments on this builty",
        ["Date", "Method", "Reference", "Amount", "Notes"],
        payments.map((row) => [
          fmtDate(row.paymentDate),
          row.method || "",
          row.reference || "",
          money(row.amount),
          row.notes || "",
        ]),
        null,
        { columnAlign: ["left", "left", "left", "right", "left"] },
      ),
    );
  }
  return {
    title: `Builty ${builty.builtyNo} — ${partyName}`,
    filename: `builty-${fileSlug(builty.builtyNo)}`,
    layout: "portrait",
    period: fmtDate(builty.builtyDate),
    sections,
  };
}

async function buildHandout(query) {
  const { audience, id } = handoutTarget(query);
  if (audience === "party") return partyHandout(id, query);
  if (audience === "group") return groupHandout(id, query);
  if (audience === "supplier") return supplierHandout(id, query);
  return builtyHandout(id);
}

/** Preview rows retain styling metadata so the browser matches PDF/Excel output. */
function plainRows(rows) {
  return (rows || []).map((row) => (Array.isArray(row) ? row : row));
}

async function getHandoutPreview(query) {
  const report = await buildHandout(query);
  return {
    title: report.title,
    period: report.period,
    modules: [query.audience],
    summaryOnly: false,
    sections: report.sections.map((s) => ({ ...s, rows: plainRows(s.rows) })),
  };
}

async function exportHandout(query, format, res) {
  const report = await buildHandout(query);
  const meta = report.sections[0]?.meta || {};
  const sections = report.sections.map((part) => ({
    heading: part.heading,
    columns: part.columns,
    rows: part.rows,
    columnWidths: part.columnWidths,
    columnAlign: part.columnAlign,
  }));
  if (format === "pdf") {
    const buf = await buildPdf({
      title: report.title,
      subtitle: "Khan Engineerings",
      sections,
      metaPairs: Object.entries(meta),
      layout: report.layout,
    });
    return sendPdf(res, buf, `${report.filename}.pdf`);
  }
  const buf = await buildExcel({
    title: report.title,
    sheetName: "Statement",
    sections,
    meta,
  });
  return sendExcel(res, buf, `${report.filename}.xlsx`);
}

module.exports = {
  globalSearch,
  customerStatement,
  supplierStatement,
  groupStatement,
  customersOverviewStatement,
  getReceivablesReport,
  getMonthlyReceivablesReport,
  getReceivedReport,
  getPaidReport,
  getPayablesReport,
  getPositionReport,
  getNetValueReport,
  getYearlyCalendarReport,
  exportSales,
  exportPurchases,
  exportProduction,
  exportExpenses,
  exportInventory,
  exportFinance,
  exportReceivables,
  exportMonthlyReceivables,
  exportReceived,
  exportPaid,
  exportPayables,
  exportYearlyCalendar,
  exportStatement,
  exportGroupStatement,
  exportCustomersOverviewStatement,
  exportFull,
  exportCustom,
  getCombinedPreview,
  getHandoutPreview,
  exportHandout,
  COMBINED_MODULES,
};
