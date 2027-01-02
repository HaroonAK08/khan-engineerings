const FinanceEntry = require("./finance.model");
const CustomerPayment = require("../customers/customer-payment.model");
const Builty = require("../builty/builty.model");
const Purchase = require("../purchases/purchase.model");
const LedgerEntry = require("../ledger/ledger.model");
const BatchExpense = require("../expenses/expense.model");
const ProductionBatch = require("../production/production.model");
const { EXPENSE_CATEGORIES } = require("../expenses/expense.constants");
const {
  isJavedWarma,
  classifyHubLabour,
  isDrumKhradWorkerName,
  isCommonSalaryWorkerName,
  JAVED_HUB_SHARE,
  JAVED_DRUM_SHARE,
} = require("./labour-groups");
const mongoose = require("mongoose");
const { withNetLineTotal } = require("../../utils/builty-discount");
const discounts = require("../customers/discounts");
const {
  mapWithConcurrency,
  SEGMENT_CONCURRENCY,
} = require("../../utils/concurrency");
const { memo } = require("../../utils/request-cache");
const {
  dayRange,
  wantsConfirmDuplicate,
  sameDayDuplicateError,
} = require("../../utils/sameDay");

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

function roundMoney(n) {
  return Math.round((n || 0) * 100) / 100;
}

function roundKg(n) {
  return Math.round((n || 0) * 1000) / 1000;
}

function splitCommonTax(amount, mode, hubKg, drumKg, hubPercent = 50, drumPercent = 50) {
  const out = { hub: 0, drum: 0, common: 0 };
  if (!(amount > 0)) return out;
  if (mode === "half" || mode === "percent") {
    const hubP = mode === "half" ? 50 : Number(hubPercent) || 50;
    const drumP = mode === "half" ? 50 : Number(drumPercent) || 50;
    if (hubKg > 0 && drumKg > 0) {
      const hubShare = roundMoney((amount * hubP) / 100);
      out.hub = hubShare;
      out.drum = roundMoney(amount - hubShare);
      return out;
    }
    if (hubKg > 0) {
      out.hub = roundMoney(amount);
      return out;
    }
    if (drumKg > 0) {
      out.drum = roundMoney(amount);
      return out;
    }
  }
  out.common = roundMoney(amount);
  return out;
}

function addScopePools(target, extra) {
  target.hub = roundMoney((target.hub || 0) + (extra.hub || 0));
  target.drum = roundMoney((target.drum || 0) + (extra.drum || 0));
  target.common = roundMoney((target.common || 0) + (extra.common || 0));
}

function periodBounds({ dateFrom, dateTo } = {}) {
  const now = new Date();
  const from = dateFrom
    ? parseDate(dateFrom, "dateFrom")
    : new Date(now.getFullYear(), now.getMonth(), 1);
  const to = dateTo
    ? parseDate(dateTo, "dateTo")
    : new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
  if (!dateTo) {
    // if only defaulting to month end, ensure end of day
    to.setHours(23, 59, 59, 999);
  } else {
    to.setHours(23, 59, 59, 999);
  }
  return { from, to };
}

function dateMatch(field, from, to) {
  return { [field]: { $gte: from, $lte: to } };
}

async function createEntry(data) {
  if (!["income", "expense"].includes(data.type)) {
    throw httpError("Type must be income or expense", 400);
  }
  const category = data.category?.trim();
  if (!category) throw httpError("Category is required", 400);
  const amount = Number(data.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw httpError("Amount must be greater than 0", 400);
  }
  const entryDate = parseDate(data.entryDate || new Date(), "Entry date");
  if (!wantsConfirmDuplicate(data)) {
    const { start, end } = dayRange(entryDate);
    const existing = await FinanceEntry.findOne({
      type: data.type,
      category,
      amount: roundMoney(amount),
      entryDate: { $gte: start, $lte: end },
    })
      .select("_id")
      .lean();
    if (existing) {
      const err = sameDayDuplicateError(
        `Trying to create another ${data.type} entry for "${category}" on the same day. Do you want to continue?`
      );
      err.existingId = existing._id;
      throw err;
    }
  }
  return FinanceEntry.create({
    type: data.type,
    category,
    amount: roundMoney(amount),
    entryDate,
    notes: data.notes?.trim() || "",
    reference: data.reference?.trim() || "",
  });
}

async function listEntries({ type, dateFrom, dateTo, q } = {}) {
  const filter = {};
  if (type) filter.type = type;
  if (dateFrom || dateTo) {
    const { from, to } = periodBounds({ dateFrom, dateTo });
    filter.entryDate = { $gte: from, $lte: to };
  }
  if (q?.trim()) {
    const term = q.trim();
    filter.$or = [
      { category: new RegExp(term, "i") },
      { notes: new RegExp(term, "i") },
      { reference: new RegExp(term, "i") },
    ];
  }
  return FinanceEntry.find(filter).sort({ entryDate: -1, createdAt: -1 });
}

async function removeEntry(id) {
  const entry = await FinanceEntry.findById(id);
  if (!entry) throw httpError("Entry not found", 404);
  await entry.deleteOne();
  return { ok: true };
}

async function sumField(Model, match, amountField = "amount") {
  const result = await Model.aggregate([
    { $match: match },
    { $group: { _id: null, total: { $sum: `$${amountField}` }, count: { $sum: 1 } } },
  ]);
  return {
    total: roundMoney(result[0]?.total || 0),
    count: result[0]?.count || 0,
  };
}

/** What a purchase really cost: material plus freight, less any discount. */
const PURCHASE_NET = {
  $subtract: [
    { $add: ["$totalAmount", { $ifNull: ["$freightAmount", 0] }] },
    { $ifNull: ["$discountAmount", 0] },
  ],
};

async function sumPurchasesNet(match) {
  const [row] = await Purchase.aggregate([
    { $match: match },
    { $group: { _id: null, total: { $sum: PURCHASE_NET }, count: { $sum: 1 } } },
  ]);
  return { total: roundMoney(row?.total || 0), count: row?.count || 0 };
}

/**
 * Loss on reworked claims is logged as a finance entry, but no cash leaves and
 * the cost of goods sold already includes it.
 */
const REWORK_LOSS = "claim_rework";

/**
 * The one net profit figure, the same as the Dashboard: sales minus the cost of
 * the goods sold (not the metal bought), plus other income, minus other expenses.
 */
async function netProfitFor(query, otherIncome, otherExpense) {
  const { totals } = await getPartySalesMargin(query);
  return roundMoney((totals?.profit || 0) + otherIncome - otherExpense);
}

async function getOverview(query = {}) {
  const { from, to } = periodBounds(query);
  const settingsService = require("../settings/settings.service");
  const salaryBounds = await settingsService.resolveSalaryBounds(from, to);
  const expenseMatch = settingsService.expenseMatchWithSalaryWindow(
    from,
    to,
    salaryBounds.from,
    salaryBounds.to
  );

  const claimService = require("../claims/claim.service");
  const [
    customerRevenueCash,
    salesInvoiced,
    supplierPaymentsCash,
    purchasesAccrual,
    manufacturingOps,
    manualIncome,
    manualExpense,
    materialEstimate,
    claimsPeriod,
    expensesPaid,
  ] = await Promise.all([
    sumField(CustomerPayment, dateMatch("paymentDate", from, to), "amount"),
    sumField(Builty, dateMatch("builtyDate", from, to), "totalAmount"),
    sumField(
      LedgerEntry,
      { ...dateMatch("entryDate", from, to), type: "payment", method: { $ne: "cheque" } },
      "amount"
    ),
    sumPurchasesNet(dateMatch("purchaseDate", from, to)),
    sumField(BatchExpense, expenseMatch, "amount"),
    sumField(FinanceEntry, { ...dateMatch("entryDate", from, to), type: "income" }, "amount"),
    sumField(
      FinanceEntry,
      { ...dateMatch("entryDate", from, to), type: "expense", category: { $ne: REWORK_LOSS } },
      "amount"
    ),
    estimateMaterialCost(from, to),
    claimService.summarizePeriod(from, to),
    // Cash goes by the day it was paid, not by the custom salary month.
    sumField(BatchExpense, dateMatch("expenseDate", from, to), "amount"),
  ]);

  const salesReturns = roundMoney(
    (claimsPeriod.totalRefund || 0) + (await discounts.totalForPeriod(from, to))
  );
  const salesGross = roundMoney(salesInvoiced.total);
  const salesNet = roundMoney(salesGross - salesReturns);

  const income = {
    customerPayments: customerRevenueCash.total,
    salesInvoiced: salesNet,
    salesGross,
    salesReturns,
    otherIncome: manualIncome.total,
    /** Cash-basis income used for cash flow */
    cashIn: roundMoney(customerRevenueCash.total + manualIncome.total),
    /** Accrual revenue for P&L (invoiced sales minus party claim credits) */
    revenue: roundMoney(salesNet + manualIncome.total),
  };

  const expenses = {
    supplierPayments: supplierPaymentsCash.total,
    rawMaterialPurchases: purchasesAccrual.total,
    manufacturingOperating: manufacturingOps.total,
    materialEstimate: materialEstimate.total,
    otherExpenses: manualExpense.total,
    cashOut: roundMoney(
      supplierPaymentsCash.total + expensesPaid.total + manualExpense.total
    ),
    totalAccrual: roundMoney(
      purchasesAccrual.total +
        manufacturingOps.total +
        materialEstimate.total +
        manualExpense.total
    ),
  };

  const operatingOther = manualExpense.total;
  const profit = await netProfitFor(query, manualIncome.total, operatingOther);
  const totalExpense = roundMoney(income.revenue - profit);
  const cogs = roundMoney(totalExpense - operatingOther);
  const cashFlow = roundMoney(income.cashIn - expenses.cashOut);
  const marginPct =
    income.revenue > 0 ? roundMoney((profit / income.revenue) * 100) : null;

  return {
    period: { from, to },
    income,
    expenses: {
      ...expenses,
      /** Cost of the goods sold plus other expenses: revenue minus net profit. */
      pnlExpenseTotal: totalExpense,
    },
    profitAndLoss: {
      revenue: income.revenue,
      salesGross,
      salesReturns,
      cogs,
      grossProfit: roundMoney(income.revenue - cogs),
      otherExpenses: operatingOther,
      netProfit: profit,
      marginPct,
      isProfit: profit >= 0,
    },
    cashFlow: {
      cashIn: income.cashIn,
      cashOut: expenses.cashOut,
      net: cashFlow,
    },
    counts: {
      builties: salesInvoiced.count,
      customerPayments: customerRevenueCash.count,
      purchases: purchasesAccrual.count,
      manufacturingExpenses: manufacturingOps.count,
      manualEntries: manualIncome.count + manualExpense.count,
    },
  };
}

async function estimateMaterialCost(from, to) {
  const rateResult = await Purchase.aggregate([
    { $group: { _id: null, avgRate: { $avg: "$ratePerKg" } } },
  ]);
  const avgRate = rateResult[0]?.avgRate || 0;
  const consumed = await ProductionBatch.aggregate([
    { $match: dateMatch("productionDate", from, to) },
    {
      $group: {
        _id: null,
        net: { $sum: { $subtract: ["$inputScrapKg", "$returnedScrapKg"] } },
        batches: { $sum: 1 },
      },
    },
  ]);
  const netKg = consumed[0]?.net || 0;
  return {
    total: roundMoney(netKg * avgRate),
    netKg: Math.round(netKg * 1000) / 1000,
    avgRate: roundMoney(avgRate),
    batches: consumed[0]?.batches || 0,
  };
}

async function getMonthly(query = {}) {
  const now = new Date();
  const months = Number(query.months) > 0 ? Math.min(Number(query.months), 24) : 12;
  const start = new Date(now.getFullYear(), now.getMonth() - (months - 1), 1);

  // Each month's overview is independent, so they are resolved concurrently and
  // mapped afterwards in the original order.
  const windows = Array.from({ length: months }, (_, i) => ({
    from: new Date(start.getFullYear(), start.getMonth() + i, 1),
    to: new Date(start.getFullYear(), start.getMonth() + i + 1, 0, 23, 59, 59, 999),
  }));
  // Nothing to work out for months before the first record.
  const firsts = await Promise.all([
    Builty.findOne().sort({ builtyDate: 1 }).select("builtyDate").lean(),
    ProductionBatch.findOne().sort({ productionDate: 1 }).select("productionDate").lean(),
    BatchExpense.findOne().sort({ expenseDate: 1 }).select("expenseDate").lean(),
    CustomerPayment.findOne().sort({ paymentDate: 1 }).select("paymentDate").lean(),
    LedgerEntry.findOne().sort({ entryDate: 1 }).select("entryDate").lean(),
    FinanceEntry.findOne().sort({ entryDate: 1 }).select("entryDate").lean(),
  ]);
  const firstDate = Math.min(
    ...firsts.filter(Boolean).map((d) =>
      Number(d.builtyDate || d.productionDate || d.expenseDate || d.paymentDate || d.entryDate)
    )
  );
  const emptyMonth = {
    profitAndLoss: { revenue: 0, netProfit: 0, isProfit: true },
    expenses: { pnlExpenseTotal: 0 },
    cashFlow: { cashIn: 0, cashOut: 0, net: 0 },
  };
  const overviews = await mapWithConcurrency(windows, SEGMENT_CONCURRENCY, async (w) =>
    Number(w.to) < firstDate
      ? emptyMonth
      : getOverview({ dateFrom: toDateInput(w.from), dateTo: toDateInput(w.to) })
  );

  const series = [];
  for (let i = 0; i < months; i += 1) {
    const from = windows[i].from;
    const overview = overviews[i];
    series.push({
      year: from.getFullYear(),
      month: from.getMonth() + 1,
      label: `${from.getFullYear()}-${String(from.getMonth() + 1).padStart(2, "0")}`,
      revenue: overview.profitAndLoss.revenue,
      expenses: overview.expenses.pnlExpenseTotal,
      netProfit: overview.profitAndLoss.netProfit,
      cashIn: overview.cashFlow.cashIn,
      cashOut: overview.cashFlow.cashOut,
      cashNet: overview.cashFlow.net,
      isProfit: overview.profitAndLoss.isProfit,
    });
  }

  return { months: series };
}

function monthKey(year, month) {
  return `${year}-${String(month).padStart(2, "0")}`;
}

function emptyYearProgressMonth(year, month) {
  return {
    year,
    month,
    label: monthKey(year, month),
    sales: 0,
    builtyCount: 0,
    productionPieces: 0,
    productionBatches: 0,
    productionKg: 0,
    purchaseSpend: 0,
    purchaseKg: 0,
    purchaseCount: 0,
    expenses: 0,
    netProfit: 0,
    cashIn: 0,
    cashOut: 0,
    cashNet: 0,
    isProfit: true,
  };
}

function mapMonthAgg(rows) {
  return new Map(rows.map((r) => [monthKey(r._id.y, r._id.m), r]));
}

async function getYearProgress(query = {}) {
  const now = new Date();
  const yearNum = Number(query.year);
  const year = Number.isFinite(yearNum) && yearNum >= 2000 && yearNum <= 2100
    ? Math.trunc(yearNum)
    : now.getFullYear();
  const from = new Date(year, 0, 1, 0, 0, 0, 0);
  const to = new Date(year, 11, 31, 23, 59, 59, 999);

  const [
    salesRows,
    productionRows,
    purchaseRows,
    customerPayRows,
    supplierPayRows,
    mfgExpenseRows,
    manualIncomeRows,
    manualExpenseRows,
    claimRows,
  ] = await Promise.all([
    Builty.aggregate([
      { $match: dateMatch("builtyDate", from, to) },
      {
        $group: {
          _id: { y: { $year: "$builtyDate" }, m: { $month: "$builtyDate" } },
          sales: { $sum: "$totalAmount" },
          builtyCount: { $sum: 1 },
        },
      },
    ]),
    ProductionBatch.aggregate([
      {
        $match: {
          ...dateMatch("productionDate", from, to),
          status: { $ne: "cancelled" },
        },
      },
      {
        $addFields: {
          _pieces: {
            $cond: [
              { $gt: [{ $size: { $ifNull: ["$outputProgress", []] } }, 0] },
              {
                $sum: {
                  $map: {
                    input: "$outputProgress",
                    as: "p",
                    in: {
                      $ifNull: [
                        "$$p.finishedQty",
                        { $ifNull: ["$$p.goodAfterTurning", 0] },
                      ],
                    },
                  },
                },
              },
              {
                $cond: [
                  { $gt: [{ $size: { $ifNull: ["$outputs", []] } }, 0] },
                  {
                    $sum: {
                      $map: {
                        input: "$outputs",
                        as: "o",
                        in: { $ifNull: ["$$o.quantity", 0] },
                      },
                    },
                  },
                  { $ifNull: ["$goodUnits", 0] },
                ],
              },
            ],
          },
          _kg: {
            $cond: [
              { $gt: [{ $size: { $ifNull: ["$inputs", []] } }, 0] },
              {
                $sum: {
                  $map: {
                    input: "$inputs",
                    as: "i",
                    in: { $ifNull: ["$$i.quantityKg", 0] },
                  },
                },
              },
              {
                $subtract: [
                  { $ifNull: ["$inputScrapKg", 0] },
                  { $ifNull: ["$returnedScrapKg", 0] },
                ],
              },
            ],
          },
        },
      },
      {
        $group: {
          _id: { y: { $year: "$productionDate" }, m: { $month: "$productionDate" } },
          productionPieces: { $sum: "$_pieces" },
          productionBatches: { $sum: 1 },
          productionKg: { $sum: "$_kg" },
        },
      },
    ]),
    Purchase.aggregate([
      { $match: dateMatch("purchaseDate", from, to) },
      {
        $group: {
          _id: { y: { $year: "$purchaseDate" }, m: { $month: "$purchaseDate" } },
          purchaseSpend: { $sum: PURCHASE_NET },
          purchaseKg: { $sum: "$quantityKg" },
          purchaseCount: { $sum: 1 },
        },
      },
    ]),
    CustomerPayment.aggregate([
      { $match: dateMatch("paymentDate", from, to) },
      {
        $group: {
          _id: { y: { $year: "$paymentDate" }, m: { $month: "$paymentDate" } },
          total: { $sum: "$amount" },
        },
      },
    ]),
    LedgerEntry.aggregate([
      // A party cheque passed to a supplier is not cash going out.
      {
        $match: {
          ...dateMatch("entryDate", from, to),
          type: "payment",
          method: { $ne: "cheque" },
        },
      },
      {
        $group: {
          _id: { y: { $year: "$entryDate" }, m: { $month: "$entryDate" } },
          total: { $sum: "$amount" },
        },
      },
    ]),
    BatchExpense.aggregate([
      { $match: dateMatch("expenseDate", from, to) },
      {
        $group: {
          _id: { y: { $year: "$expenseDate" }, m: { $month: "$expenseDate" } },
          total: { $sum: "$amount" },
        },
      },
    ]),
    FinanceEntry.aggregate([
      { $match: { ...dateMatch("entryDate", from, to), type: "income" } },
      {
        $group: {
          _id: { y: { $year: "$entryDate" }, m: { $month: "$entryDate" } },
          total: { $sum: "$amount" },
        },
      },
    ]),
    FinanceEntry.aggregate([
      {
        $match: {
          ...dateMatch("entryDate", from, to),
          type: "expense",
          category: { $ne: REWORK_LOSS },
        },
      },
      {
        $group: {
          _id: { y: { $year: "$entryDate" }, m: { $month: "$entryDate" } },
          total: { $sum: "$amount" },
        },
      },
    ]),
    require("../claims/claim.model").aggregate([
      { $match: { status: { $ne: "cancelled" }, ...dateMatch("claimDate", from, to) } },
      {
        $group: {
          _id: { y: { $year: "$claimDate" }, m: { $month: "$claimDate" } },
          refund: { $sum: "$refundAmount" },
        },
      },
    ]),
  ]);

  const salesMap = mapMonthAgg(salesRows);
  const productionMap = mapMonthAgg(productionRows);
  const purchaseMap = mapMonthAgg(purchaseRows);
  const customerPayMap = mapMonthAgg(customerPayRows);
  const supplierPayMap = mapMonthAgg(supplierPayRows);
  const mfgMap = mapMonthAgg(mfgExpenseRows);
  const manualIncomeMap = mapMonthAgg(manualIncomeRows);
  const manualExpenseMap = mapMonthAgg(manualExpenseRows);
  const claimMap = mapMonthAgg(claimRows);
  for (const line of await discounts.listPeriodLines(from, to)) {
    const at = new Date(line.entryDate);
    const key = monthKey(at.getUTCFullYear(), at.getUTCMonth() + 1);
    claimMap.set(key, { ...claimMap.get(key), refund: (claimMap.get(key)?.refund || 0) + line.refund });
  }

  // Empty months are skipped: working out profit is the slow part.
  const activeKeys = [
    ...new Set(
      [salesMap, productionMap, mfgMap, manualIncomeMap, manualExpenseMap, claimMap].flatMap((m) => [
        ...m.keys(),
      ])
    ),
  ];
  const profits = await mapWithConcurrency(activeKeys, SEGMENT_CONCURRENCY, (key) => {
    const [y, m] = key.split("-").map(Number);
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return netProfitFor(
      { dateFrom: `${key}-01`, dateTo: `${key}-${lastDay}` },
      manualIncomeMap.get(key)?.total || 0,
      manualExpenseMap.get(key)?.total || 0
    );
  });
  const profitMap = new Map(activeKeys.map((key, i) => [key, profits[i]]));

  const months = [];
  const totals = emptyYearProgressMonth(year, 0);
  delete totals.month;
  delete totals.label;
  delete totals.isProfit;
  delete totals.year;

  for (let month = 1; month <= 12; month += 1) {
    const key = monthKey(year, month);
    const sales = salesMap.get(key);
    const production = productionMap.get(key);
    const purchase = purchaseMap.get(key);
    const customerPay = customerPayMap.get(key)?.total || 0;
    const supplierPay = supplierPayMap.get(key)?.total || 0;
    const mfgOps = mfgMap.get(key)?.total || 0;
    const manualIncome = manualIncomeMap.get(key)?.total || 0;
    const manualExpense = manualExpenseMap.get(key)?.total || 0;

    const claimRefund = roundMoney(claimMap.get(key)?.refund || 0);
    const salesTotal = roundMoney((sales?.sales || 0) - claimRefund + manualIncome);
    const purchaseSpend = roundMoney(purchase?.purchaseSpend || 0);
    const netProfit = profitMap.get(key) || 0;
    const expenses = roundMoney(salesTotal - netProfit);
    const cashIn = roundMoney(customerPay + manualIncome);
    const cashOut = roundMoney(supplierPay + mfgOps + manualExpense);
    const cashNet = roundMoney(cashIn - cashOut);

    const point = {
      year,
      month,
      label: key,
      sales: salesTotal,
      builtyCount: sales?.builtyCount || 0,
      productionPieces: Math.round(production?.productionPieces || 0),
      productionBatches: production?.productionBatches || 0,
      productionKg: roundKg(production?.productionKg || 0),
      purchaseSpend,
      purchaseKg: roundKg(purchase?.purchaseKg || 0),
      purchaseCount: purchase?.purchaseCount || 0,
      expenses,
      netProfit,
      cashIn,
      cashOut,
      cashNet,
      isProfit: netProfit >= 0,
    };
    months.push(point);

    totals.sales = roundMoney(totals.sales + point.sales);
    totals.builtyCount += point.builtyCount;
    totals.productionPieces += point.productionPieces;
    totals.productionBatches += point.productionBatches;
    totals.productionKg = roundKg(totals.productionKg + point.productionKg);
    totals.purchaseSpend = roundMoney(totals.purchaseSpend + point.purchaseSpend);
    totals.purchaseKg = roundKg(totals.purchaseKg + point.purchaseKg);
    totals.purchaseCount += point.purchaseCount;
    totals.expenses = roundMoney(totals.expenses + point.expenses);
    totals.netProfit = roundMoney(totals.netProfit + point.netProfit);
    totals.cashIn = roundMoney(totals.cashIn + point.cashIn);
    totals.cashOut = roundMoney(totals.cashOut + point.cashOut);
    totals.cashNet = roundMoney(totals.cashNet + point.cashNet);
  }

  return { year, totals, months };
}

async function getCustomerRevenue(query = {}) {
  const { from, to } = periodBounds(query);

  const byCustomer = await Builty.aggregate([
    { $match: dateMatch("builtyDate", from, to) },
    {
      $group: {
        _id: "$customer",
        revenue: { $sum: "$totalAmount" },
        orderCount: { $sum: 1 },
      },
    },
    {
      $lookup: {
        from: "customers",
        localField: "_id",
        foreignField: "_id",
        as: "customer",
      },
    },
    { $unwind: { path: "$customer", preserveNullAndEmptyArrays: true } },
    { $sort: { revenue: -1 } },
  ]);

  const payments = await CustomerPayment.aggregate([
    { $match: dateMatch("paymentDate", from, to) },
    {
      $group: {
        _id: "$customer",
        cashCollected: { $sum: "$amount" },
      },
    },
  ]);
  const payMap = Object.fromEntries(payments.map((p) => [String(p._id), p.cashCollected]));

  return {
    period: { from, to },
    customers: byCustomer.map((row) => ({
      customerId: row._id,
      name: row.customer?.name || "Unknown",
      revenue: roundMoney(row.revenue),
      cashCollected: roundMoney(payMap[String(row._id)] || 0),
      orderCount: row.orderCount,
    })),
  };
}

async function getSupplierExpenses(query = {}) {
  const { from, to } = periodBounds(query);

  const purchases = await Purchase.aggregate([
    { $match: dateMatch("purchaseDate", from, to) },
    {
      $group: {
        _id: "$supplier",
        purchaseSpend: { $sum: PURCHASE_NET },
        purchaseCount: { $sum: 1 },
        kg: { $sum: "$quantityKg" },
      },
    },
    {
      $lookup: {
        from: "suppliers",
        localField: "_id",
        foreignField: "_id",
        as: "supplier",
      },
    },
    { $unwind: { path: "$supplier", preserveNullAndEmptyArrays: true } },
    { $sort: { purchaseSpend: -1 } },
  ]);

  const payments = await LedgerEntry.aggregate([
    { $match: { ...dateMatch("entryDate", from, to), type: "payment" } },
    {
      $group: {
        _id: "$supplier",
        cashPaid: { $sum: "$amount" },
      },
    },
  ]);
  const payMap = Object.fromEntries(payments.map((p) => [String(p._id), p.cashPaid]));

  return {
    period: { from, to },
    suppliers: purchases.map((row) => ({
      supplierId: row._id,
      name: row.supplier?.name || "Unknown",
      purchaseSpend: roundMoney(row.purchaseSpend),
      cashPaid: roundMoney(payMap[String(row._id)] || 0),
      purchaseCount: row.purchaseCount,
      kg: Math.round((row.kg || 0) * 1000) / 1000,
    })),
  };
}

async function getProductProfitability(query = {}) {
  const { from, to } = periodBounds(query);

  const sales = await Builty.aggregate([
    { $match: dateMatch("builtyDate", from, to) },
    ...withNetLineTotal(),
    {
      $group: {
        _id: "$items.product",
        revenue: { $sum: "$items.netLineTotal" },
        unitsSold: { $sum: "$items.quantity" },
        orderLines: { $sum: 1 },
      },
    },
  ]);

  const production = await ProductionBatch.aggregate([
    { $match: dateMatch("productionDate", from, to) },
    {
      $group: {
        _id: "$product",
        goodUnits: { $sum: "$goodUnits" },
        rejectedUnits: { $sum: "$rejectedUnits" },
        netConsumedKg: { $sum: { $subtract: ["$inputScrapKg", "$returnedScrapKg"] } },
        batchCount: { $sum: 1 },
      },
    },
  ]);

  const batchCosts = await BatchExpense.aggregate([
    { $match: dateMatch("expenseDate", from, to) },
    {
      $lookup: {
        from: "productionbatches",
        localField: "batch",
        foreignField: "_id",
        as: "batchDoc",
      },
    },
    { $unwind: { path: "$batchDoc", preserveNullAndEmptyArrays: true } },
    {
      $group: {
        _id: "$batchDoc.product",
        operatingCost: { $sum: "$amount" },
      },
    },
  ]);

  const material = await estimateMaterialCost(from, to);
  const prodMap = Object.fromEntries(production.map((p) => [String(p._id), p]));
  const costMap = Object.fromEntries(batchCosts.map((c) => [String(c._id), c.operatingCost]));
  const totalGood = production.reduce((s, p) => s + (p.goodUnits || 0), 0) || 1;

  const claimService = require("../claims/claim.service");
  const claimsPeriod = await claimService.summarizePeriod(from, to);

  const productIds = new Set([
    ...sales.map((s) => String(s._id)),
    ...production.map((p) => String(p._id)),
    ...Object.keys(claimsPeriod.byProduct || {}),
  ]);

  const Product = require("../products/product.model");
  const products = await Product.find({
    _id: { $in: [...productIds].filter((id) => id && id !== "undefined" && id !== "null") },
  });
  const nameMap = Object.fromEntries(products.map((p) => [String(p._id), p.name]));

  const rows = [...productIds]
    .filter((id) => id && id !== "undefined" && id !== "null")
    .map((id) => {
      const sale = sales.find((s) => String(s._id) === id);
      const claimRow = claimsPeriod.byProduct?.[id];
      const prod = prodMap[id];
      const revenue = roundMoney((sale?.revenue || 0) - (claimRow?.refund || 0));
      const unitsSold = (sale?.unitsSold || 0) - (claimRow?.units || 0);
      const goodUnits = prod?.goodUnits || 0;
      const operatingCost = costMap[id] || 0;
      const materialShare =
        totalGood > 0 && goodUnits > 0
          ? (goodUnits / totalGood) * material.total
          : 0;
      const cost = operatingCost + materialShare;
      const profit = revenue - cost;
      return {
        productId: id,
        name: nameMap[id] || "Unknown",
        revenue: roundMoney(revenue),
        unitsSold,
        goodUnitsProduced: goodUnits,
        operatingCost: roundMoney(operatingCost),
        materialCostShare: roundMoney(materialShare),
        totalCost: roundMoney(cost),
        profit: roundMoney(profit),
        marginPct: revenue > 0 ? roundMoney((profit / revenue) * 100) : null,
      };
    })
    .sort((a, b) => b.profit - a.profit);

  return {
    period: { from, to },
    products: rows,
    topEarner: rows[0] || null,
  };
}

async function getManufacturingAnalysis(query = {}) {
  const { from, to } = periodBounds(query);
  const costReport = await require("../expenses/expense.service").getCostReport({
    dateFrom: from.toISOString().slice(0, 10),
    dateTo: to.toISOString().slice(0, 10),
  });
  const material = await estimateMaterialCost(from, to);

  const byCategory = costReport.byCategory.map((c) => ({
    ...c,
    sharePct:
      costReport.totals.totalOperatingCost > 0
        ? roundMoney((c.amount / costReport.totals.totalOperatingCost) * 100)
        : 0,
  }));

  const unnecessaryHint = byCategory
    .filter((c) => c.amount > 0)
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 3);

  return {
    period: { from, to },
    operating: costReport.totals,
    byStage: costReport.byStage,
    byCategory,
    mostExpensiveStage: costReport.mostExpensiveStage,
    materialEstimate: material,
    totalManufacturingCost: roundMoney(
      costReport.totals.totalOperatingCost + material.total
    ),
    expenseHotspots: unnecessaryHint,
    monthlyTrend: costReport.byMonth,
  };
}

async function getExpenseBreakdown(query = {}) {
  const { from, to } = periodBounds(query);
  const overview = await getOverview({
    dateFrom: from.toISOString().slice(0, 10),
    dateTo: to.toISOString().slice(0, 10),
  });
  const manufacturing = await getManufacturingAnalysis({
    dateFrom: from.toISOString().slice(0, 10),
    dateTo: to.toISOString().slice(0, 10),
  });
  const manual = await FinanceEntry.aggregate([
    { $match: { ...dateMatch("entryDate", from, to), type: "expense" } },
    { $group: { _id: "$category", amount: { $sum: "$amount" }, count: { $sum: 1 } } },
    { $sort: { amount: -1 } },
  ]);

  const buckets = [
    {
      id: "raw_material",
      label: "Raw material purchases",
      amount: overview.expenses.rawMaterialPurchases,
    },
    {
      id: "manufacturing",
      label: "Manufacturing operating",
      amount: overview.expenses.manufacturingOperating,
    },
    {
      id: "other",
      label: "Other / manual expenses",
      amount: overview.expenses.otherExpenses,
    },
  ].sort((a, b) => b.amount - a.amount);

  return {
    period: { from, to },
    buckets,
    manufacturingCategories: manufacturing.byCategory,
    manualCategories: manual.map((m) => ({
      category: m._id,
      amount: roundMoney(m.amount),
      count: m.count,
    })),
    hotspots: [
      ...buckets.filter((b) => b.amount > 0).slice(0, 2),
      ...manufacturing.expenseHotspots.map((h) => ({
        id: h.category,
        label: `Mfg: ${h.label}`,
        amount: h.amount,
      })),
    ].sort((a, b) => b.amount - a.amount),
  };
}

/**
 * Blended purchase rate per kg (spend / kg), for the period with an all-time
 * fallback. Memoised per request — a twelve-month report asks for the same
 * month windows repeatedly while building per-family and per-party views.
 */
async function getAvgMaterialRates(from, to) {
  const key = `finance:matRates:${from ? new Date(from).getTime() : ""}:${to ? new Date(to).getTime() : ""}`;
  return memo(key, () => computeAvgMaterialRates(from, to));
}

async function computeAvgMaterialRates(from, to) {
  const match = {};
  if (from || to) Object.assign(match, dateMatch("purchaseDate", from, to));

  async function ratesFor(filter) {
    const rows = await Purchase.aggregate([
      ...(Object.keys(filter).length ? [{ $match: filter }] : []),
      {
        $group: {
          _id: "$materialType",
          spend: {
            $sum: { $subtract: [{ $add: ["$totalAmount", { $ifNull: ["$freightAmount", 0] }] }, { $ifNull: ["$discountAmount", 0] }] },
          },
          kg: { $sum: "$quantityKg" },
        },
      },
    ]);
    const rates = { scrap: 0, daig: 0 };
    for (const row of rows) {
      if (row._id === "scrap" || row._id === "daig") {
        rates[row._id] = row.kg > 0 ? (row.spend || 0) / row.kg : 0;
      }
    }
    return rates;
  }

  const period = await ratesFor(match);
  const needsFallback = (!period.scrap || !period.daig);
  // The all-time fallback is the same for every window, so it is shared across
  // the month segments of one request rather than recomputed per segment.
  const allTime = needsFallback
    ? await memo("finance:matRates:allTime", () => ratesFor({}))
    : period;
  return {
    scrap: period.scrap || allTime.scrap || 0,
    daig: period.daig || allTime.daig || 0,
    scrapSource: period.scrap ? "period" : "all_time",
    daigSource: period.daig ? "period" : "all_time",
  };
}

function emptyFamilyTotals() {
  return {
    pieces: 0,
    finishedKg: 0,
    scrapKg: 0,
    daigKg: 0,
    wasteKg: 0,
    materialCost: 0,
    overhead: 0,
    totalCost: 0,
    sellValue: 0,
    unitsSold: 0,
    profit: 0,
    costPerKg: null,
    overheadPerKg: null,
    marginPct: null,
  };
}

/**
 * Production cost & profit for a date range.
 * Multi-month ranges are computed per calendar month then merged so totals and
 * product/net profit stay additive (Sep + Oct = Sep–Oct).
 */
async function getProductionMargin(query = {}) {
  const { from, to } = periodBounds(query);
  const segments = calendarMonthSegments(from, to);
  if (segments.length <= 1) {
    return computeProductionMarginForPeriod(query);
  }

  // Segments are independent, so they are computed concurrently (bounded by the
  // connection pool). mapWithConcurrency preserves input order, so the merge
  // below folds them in exactly the same sequence as the previous serial loop.
  const parts = await mapWithConcurrency(segments, SEGMENT_CONCURRENCY, (seg) =>
    computeProductionMarginForPeriod({
      ...query,
      dateFrom: toDateInput(seg.from),
      dateTo: toDateInput(seg.to),
    })
  );
  return mergeProductionMarginReports(parts, { from, to });
}

function addNumberFields(target, source, keys) {
  for (const key of keys) {
    target[key] = (Number(target[key]) || 0) + (Number(source?.[key]) || 0);
  }
  return target;
}

function finalizeFamilyTotals(t) {
  t.pieces = Math.round(t.pieces || 0);
  t.finishedKg = roundKg(t.finishedKg);
  t.scrapKg = roundKg(t.scrapKg);
  t.daigKg = roundKg(t.daigKg);
  t.wasteKg = roundKg(t.wasteKg);
  t.materialCost = roundMoney(t.materialCost);
  t.overhead = roundMoney(t.overhead);
  t.totalCost = roundMoney(t.totalCost);
  t.sellValue = roundMoney(t.sellValue);
  t.unitsSold = Math.round(t.unitsSold || 0);
  t.profit = roundMoney(t.profit);
  t.costPerKg =
    t.finishedKg > 0 ? roundMoney(t.totalCost / t.finishedKg) : null;
  t.overheadPerKg =
    t.finishedKg > 0 ? roundMoney(t.overhead / t.finishedKg) : null;
  t.marginPct =
    t.sellValue > 0 ? roundMoney((t.profit / t.sellValue) * 100) : null;
  return t;
}

function mergeChannelFamilyLine(parts, channelKey, fam, finishedKgKey) {
  const lines = parts
    .map((p) => p.channelManufacture?.[channelKey]?.[fam])
    .filter(Boolean);
  if (!lines.length) return null;

  let matNum = 0;
  let salNum = 0;
  let mfgNum = 0;
  let addNum = 0;
  let den = 0;
  for (let i = 0; i < parts.length; i += 1) {
    const line = parts[i].channelManufacture?.[channelKey]?.[fam];
    if (!line) continue;
    const kg =
      Number(parts[i].summary?.[finishedKgKey]) ||
      Number(parts[i].byFamily?.[fam]?.finishedKg) ||
      0;
    const w = kg > 0 ? kg : 1;
    matNum += (Number(line.materialPerKg) || 0) * w;
    salNum += (Number(line.salariesPerKg) || 0) * w;
    mfgNum += (Number(line.mfgExpensesPerKg) || 0) * w;
    addNum += (Number(line.salesmanAddOnPerKg) || 0) * w;
    den += w;
  }
  const material = den > 0 ? roundMoney(matNum / den) : null;
  const salaries = den > 0 ? roundMoney(salNum / den) : null;
  const mfgExpenses = den > 0 ? roundMoney(mfgNum / den) : null;
  const salesmanAddOnPerKg = den > 0 ? roundMoney(addNum / den) : 0;
  const base = roundMoney(
    (material || 0) + (salaries || 0) + (mfgExpenses || 0) + (salesmanAddOnPerKg || 0)
  );
  const template = lines[lines.length - 1];
  return {
    materialPerKg: material,
    salariesPerKg: salaries,
    mfgExpensesPerKg: mfgExpenses,
    salesmanAddOnPerKg,
    salaryLines: template.salaryLines || [],
    expenseLines: template.expenseLines || [],
    totalPerKg: base > 0 ? base : null,
  };
}

function mergeProductionMarginReports(parts, { from, to }) {
  const productMap = new Map();
  const byFamily = { hub: emptyFamilyTotals(), drum: emptyFamilyTotals(), other: emptyFamilyTotals() };
  const expenseMap = new Map();
  const purchased = {
    scrapKg: 0,
    daigKg: 0,
    totalKg: 0,
    scrapAmount: 0,
    daigAmount: 0,
    totalAmount: 0,
    scrapCount: 0,
    daigCount: 0,
    purchaseCount: 0,
  };
  const used = {
    scrapKg: 0,
    daigKg: 0,
    totalKg: 0,
    scrapAmount: 0,
    daigAmount: 0,
    totalAmount: 0,
  };
  const summary = {
    pieces: 0,
    scrapKg: 0,
    daigKg: 0,
    wasteKg: 0,
    scrapCost: 0,
    daigCost: 0,
    materialCost: 0,
    overhead: 0,
    totalCost: 0,
    sellValue: 0,
    unitsSold: 0,
    hubSales: 0,
    drumSales: 0,
    otherSales: 0,
    hubUnits: 0,
    drumUnits: 0,
    otherUnits: 0,
    builtyCount: 0,
    profit: 0,
    hubFinishedKg: 0,
    drumFinishedKg: 0,
    overheadPools: { hub: 0, drum: 0, common: 0, electricity: 0 },
  };

  let scrapRateNum = 0;
  let scrapRateDen = 0;
  let daigRateNum = 0;
  let daigRateDen = 0;
  let anyElecActual = false;
  let anyElecEstimated = false;
  let elecActualBill = 0;
  let lastElecEstimate = null;
  let electricityIntensity = parts[0]?.summary?.electricityIntensity || null;
  let taxSplit = parts[0]?.summary?.taxSplit || null;
  let salaryPeriod = {
    from,
    to,
    custom: false,
    month: null,
    paymentFrom: null,
    paymentTo: null,
  };
  let salesmanLoad = 0;
  let salesmanSoldKg = 0;
  let salesmanAddOnNum = 0;
  let salesmanAddOnDen = 0;

  const productKeys = [
    "pieces",
    "finishedKg",
    "scrapKg",
    "daigKg",
    "wasteKg",
    "scrapCost",
    "daigCost",
    "materialCost",
    "overhead",
    "totalCost",
    "unitsSoldPeriod",
    "sellValue",
    "profit",
    "soldCogs",
  ];

  for (const part of parts) {
    const s = part.summary || {};
    addNumberFields(summary, s, [
      "pieces",
      "scrapKg",
      "daigKg",
      "wasteKg",
      "scrapCost",
      "daigCost",
      "materialCost",
      "overhead",
      "totalCost",
      "sellValue",
      "unitsSold",
      "hubSales",
      "drumSales",
      "otherSales",
      "hubUnits",
      "drumUnits",
      "otherUnits",
      "builtyCount",
      "profit",
      "hubFinishedKg",
      "drumFinishedKg",
    ]);
    addNumberFields(summary.overheadPools, s.overheadPools || {}, [
      "hub",
      "drum",
      "common",
      "electricity",
    ]);

    const scrapKg = Number(s.scrapKg) || 0;
    const daigKg = Number(s.daigKg) || 0;
    if (part.rates?.avgScrapRate != null && scrapKg > 0) {
      scrapRateNum += part.rates.avgScrapRate * scrapKg;
      scrapRateDen += scrapKg;
    }
    if (part.rates?.avgDaigRate != null && daigKg > 0) {
      daigRateNum += part.rates.avgDaigRate * daigKg;
      daigRateDen += daigKg;
    }

    const acc = s.electricityAccrual;
    if (acc) {
      elecActualBill = roundMoney(elecActualBill + (acc.actualBill || 0));
      if (acc.source === "actual" || acc.source === "mixed") anyElecActual = true;
      if (acc.source === "estimated" || acc.source === "mixed") {
        anyElecEstimated = true;
        if (acc.estimate) lastElecEstimate = acc.estimate;
      }
    }

    if (part.salaryPeriod?.custom) salaryPeriod = part.salaryPeriod;

    const pe = part.channelManufacture?.powerEngineering;
    if (pe) {
      salesmanLoad = roundMoney(salesmanLoad + (pe.salesmanLoad || 0));
      salesmanSoldKg = roundKg(salesmanSoldKg + (pe.salesmanSoldKg || 0));
      if (pe.salesmanAddOnPerKg != null && (pe.salesmanSoldKg || 0) > 0) {
        salesmanAddOnNum += pe.salesmanAddOnPerKg * pe.salesmanSoldKg;
        salesmanAddOnDen += pe.salesmanSoldKg;
      }
    }

    for (const fam of ["hub", "drum", "other"]) {
      addNumberFields(byFamily[fam], part.byFamily?.[fam] || {}, [
        "pieces",
        "finishedKg",
        "scrapKg",
        "daigKg",
        "wasteKg",
        "materialCost",
        "overhead",
        "totalCost",
        "sellValue",
        "unitsSold",
        "profit",
      ]);
    }

    for (const row of part.products || []) {
      const key = row.productId || row.name;
      if (!productMap.has(key)) {
        productMap.set(key, {
          productId: row.productId,
          name: row.name,
          family: row.family || "hub",
          pieces: 0,
          weightKg: Number(row.weightKg) || 0,
          finishedKg: 0,
          scrapKg: 0,
          daigKg: 0,
          wasteKg: 0,
          scrapCost: 0,
          daigCost: 0,
          materialCost: 0,
          overhead: 0,
          totalCost: 0,
          unitsSoldPeriod: 0,
          sellValue: 0,
          profit: 0,
          soldCogs: 0,
          standardCost: Number(row.standardCost) || 0,
          sellPriceSource: row.sellPriceSource || "none",
          costSource: row.costSource || null,
          saleOnly: true,
        });
      }
      const dest = productMap.get(key);
      addNumberFields(dest, row, productKeys);
      if (row.pieces > 0) dest.saleOnly = false;
      if (row.weightKg > 0) dest.weightKg = Number(row.weightKg) || dest.weightKg;
      if (row.standardCost > 0) dest.standardCost = Number(row.standardCost) || dest.standardCost;
      if (row.family) dest.family = row.family;
      if (row.name) dest.name = row.name;
    }

    for (const e of part.expenseBreakdown || []) {
      if (!expenseMap.has(e.id)) {
        expenseMap.set(e.id, {
          id: e.id,
          label: e.label,
          amount: 0,
          kind: e.kind || "overhead",
        });
      }
      expenseMap.get(e.id).amount = roundMoney(
        expenseMap.get(e.id).amount + (e.amount || 0)
      );
    }

    const pur = part.purchasedVsUsed?.purchased || {};
    const use = part.purchasedVsUsed?.used || {};
    addNumberFields(purchased, pur, Object.keys(purchased));
    addNumberFields(used, use, Object.keys(used));
  }

  finalizeFamilyTotals(byFamily.hub);
  finalizeFamilyTotals(byFamily.drum);
  finalizeFamilyTotals(byFamily.other);

  summary.pieces = Math.round(summary.pieces || 0);
  summary.scrapKg = roundKg(summary.scrapKg);
  summary.daigKg = roundKg(summary.daigKg);
  summary.wasteKg = roundKg(summary.wasteKg);
  summary.scrapCost = roundMoney(summary.scrapCost);
  summary.daigCost = roundMoney(summary.daigCost);
  summary.materialCost = roundMoney(summary.materialCost);
  summary.overhead = roundMoney(summary.overhead);
  summary.totalCost = roundMoney(summary.totalCost);
  summary.sellValue = roundMoney(summary.sellValue);
  summary.unitsSold = Math.round(summary.unitsSold || 0);
  summary.hubSales = roundMoney(summary.hubSales);
  summary.drumSales = roundMoney(summary.drumSales);
  summary.hubUnits = Math.round(summary.hubUnits || 0);
  summary.drumUnits = Math.round(summary.drumUnits || 0);
  summary.otherSales = roundMoney(summary.otherSales || 0);
  summary.otherUnits = Math.round(summary.otherUnits || 0);
  summary.builtyCount = Math.round(summary.builtyCount || 0);
  summary.profit = roundMoney(summary.profit);
  summary.hubFinishedKg = roundKg(summary.hubFinishedKg);
  summary.drumFinishedKg = roundKg(summary.drumFinishedKg);
  summary.marginPct =
    summary.sellValue > 0
      ? roundMoney((summary.profit / summary.sellValue) * 100)
      : null;
  // Segments are merged by summing raw totals, so recompute the derived per-kg
  // ratios from the combined figures instead of leaving a single segment's value.
  for (const totals of Object.values(byFamily)) {
    totals.costPerKg =
      totals.finishedKg > 0 ? roundMoney(totals.totalCost / totals.finishedKg) : null;
    totals.overheadPerKg =
      totals.finishedKg > 0 ? roundMoney(totals.overhead / totals.finishedKg) : null;
  }
  summary.hubCostPerKg = byFamily.hub.costPerKg;
  summary.drumCostPerKg = byFamily.drum.costPerKg;
  summary.hubOverheadPerKg = byFamily.hub.overheadPerKg;
  summary.drumOverheadPerKg = byFamily.drum.overheadPerKg;
  for (const key of ["hub", "drum", "common", "electricity"]) {
    summary.overheadPools[key] = roundMoney(summary.overheadPools[key] || 0);
  }

  const elecSource =
    anyElecActual && anyElecEstimated
      ? "mixed"
      : anyElecActual
        ? "actual"
        : anyElecEstimated
          ? "estimated"
          : "none";
  summary.electricityAccrual = {
    source: elecSource,
    amount: summary.overheadPools.electricity,
    actualBill: roundMoney(elecActualBill),
    estimate: lastElecEstimate,
  };
  summary.electricityIntensity = electricityIntensity;
  summary.taxSplit = taxSplit;

  const allFinishedKg = roundKg(summary.hubFinishedKg + summary.drumFinishedKg);
  const products = [...productMap.values()]
    .map((row) => {
      const pieces = Math.round(row.pieces || 0);
      const finishedKg = roundKg(row.finishedKg);
      const unitsSoldPeriod = Math.round(row.unitsSoldPeriod || 0);
      const sellValue = roundMoney(row.sellValue);
      const totalCost = roundMoney(row.totalCost);
      const overhead = roundMoney(row.overhead);
      const profit = roundMoney(row.profit);
      const soldCogs = roundMoney(row.soldCogs);
      const costPerPiece = pieces > 0 ? roundMoney(totalCost / pieces) : 0;
      const sellPricePerPiece =
        unitsSoldPeriod > 0 ? roundMoney(sellValue / unitsSoldPeriod) : 0;
      const unitMfg =
        unitsSoldPeriod > 0 ? roundMoney(soldCogs / unitsSoldPeriod) : costPerPiece;
      return {
        ...row,
        pieces,
        finishedKg,
        scrapKg: roundKg(row.scrapKg),
        daigKg: roundKg(row.daigKg),
        wasteKg: roundKg(row.wasteKg),
        scrapCost: roundMoney(row.scrapCost),
        daigCost: roundMoney(row.daigCost),
        materialCost: roundMoney(row.materialCost),
        overhead,
        totalCost,
        costPerPiece,
        costPerKg: finishedKg > 0 ? roundMoney(totalCost / finishedKg) : null,
        overheadPerKg: finishedKg > 0 ? roundMoney(overhead / finishedKg) : null,
        avgScrapRate:
          scrapRateDen > 0 ? roundMoney(scrapRateNum / scrapRateDen) : 0,
        avgDaigRate: daigRateDen > 0 ? roundMoney(daigRateNum / daigRateDen) : 0,
        standardCost: roundMoney(row.standardCost || 0),
        unitsSoldPeriod,
        sellValue,
        sellPricePerPiece,
        profit,
        soldCogs,
        profitPerPiece: roundMoney(sellPricePerPiece - unitMfg),
        marginPct:
          sellValue > 0 ? roundMoney((profit / sellValue) * 100) : null,
      };
    })
    .sort((a, b) => {
      if (!!a.saleOnly !== !!b.saleOnly) return a.saleOnly ? 1 : -1;
      return b.profit - a.profit;
    });

  purchased.scrapKg = roundKg(purchased.scrapKg);
  purchased.daigKg = roundKg(purchased.daigKg);
  purchased.totalKg = roundKg(purchased.scrapKg + purchased.daigKg);
  purchased.scrapAmount = roundMoney(purchased.scrapAmount);
  purchased.daigAmount = roundMoney(purchased.daigAmount);
  purchased.totalAmount = roundMoney(purchased.scrapAmount + purchased.daigAmount);
  purchased.scrapCount = Math.round(purchased.scrapCount || 0);
  purchased.daigCount = Math.round(purchased.daigCount || 0);
  purchased.purchaseCount = Math.round(purchased.purchaseCount || 0);

  used.scrapKg = roundKg(used.scrapKg);
  used.daigKg = roundKg(used.daigKg);
  used.totalKg = roundKg(used.scrapKg + used.daigKg);
  used.scrapAmount = roundMoney(used.scrapAmount);
  used.daigAmount = roundMoney(used.daigAmount);
  used.totalAmount = roundMoney(used.scrapAmount + used.daigAmount);

  const expenseBreakdown = [...expenseMap.values()]
    .filter((e) => e.amount > 0)
    .map((e) => {
      let divisorKg = allFinishedKg;
      if (e.id === "scrap_cost") divisorKg = summary.scrapKg;
      else if (e.id === "daig_cost") divisorKg = summary.daigKg;
      return {
        ...e,
        amount: roundMoney(e.amount),
        amountPerKg:
          divisorKg > 0 ? roundMoney(e.amount / divisorKg) : null,
      };
    });

  const salesmanAddOnPerKg =
    salesmanAddOnDen > 0 ? roundMoney(salesmanAddOnNum / salesmanAddOnDen) : 0;
  const channelManufacture = {
    ikEngineering: {
      id: "ik_engineering",
      name: "IK Engineering",
      hub: mergeChannelFamilyLine(parts, "ikEngineering", "hub", "hubFinishedKg"),
      drum: mergeChannelFamilyLine(parts, "ikEngineering", "drum", "drumFinishedKg"),
    },
    powerEngineering: {
      id: "power_engineering",
      name: "Power Engineering",
      hub: mergeChannelFamilyLine(parts, "powerEngineering", "hub", "hubFinishedKg"),
      drum: mergeChannelFamilyLine(parts, "powerEngineering", "drum", "drumFinishedKg"),
      salesmanLoad,
      salesmanAddOnPerKg,
      salesmanSoldKg,
    },
  };

  return {
    period: { from, to },
    salaryPeriod,
    rates: {
      avgScrapRate:
        scrapRateDen > 0 ? roundMoney(scrapRateNum / scrapRateDen) : 0,
      avgDaigRate: daigRateDen > 0 ? roundMoney(daigRateNum / daigRateDen) : 0,
      scrapSource: "period",
      daigSource: "period",
    },
    summary,
    purchasedVsUsed: { purchased, used },
    byFamily,
    products,
    expenseBreakdown,
    channelManufacture,
  };
}

async function computeProductionMarginForPeriod(query = {}) {
  const { from, to } = periodBounds(query);
  const settingsService = require("../settings/settings.service");
  const salaryBounds = await settingsService.resolveSalaryBounds(from, to);
  const taxSettings = await settingsService.getTaxSplit();
  const taxMode =
    query.taxSplit === "half" ||
    query.taxSplit === "per_kg" ||
    query.taxSplit === "percent"
      ? query.taxSplit
      : taxSettings.mode;
  const taxHubPercent = Number(taxSettings.hubPercent) || 50;
  const taxDrumPercent = Number(taxSettings.drumPercent) || 50;
  const electricitySettings = await settingsService.getElectricitySplit();
  const ELECTRICITY_HUB_INTENSITY = Number(electricitySettings.hubIntensity) || 0.6;
  const ELECTRICITY_DRUM_INTENSITY = Number(electricitySettings.drumIntensity) || 0.4;
  const expenseMatch = settingsService.expenseMatchWithSalaryWindow(
    from,
    to,
    salaryBounds.from,
    salaryBounds.to
  );
  const Product = require("../products/product.model");
  const { EXPENSE_CATEGORIES: expenseCats } = require("../domain/mfg.constants");

  const match = {
    status: { $ne: "cancelled" },
    ...dateMatch("productionDate", from, to),
  };

  const batches = await ProductionBatch.find(match)
    .populate("outputs.product", "name sku family weightKg pricePerKg sellingPrice")
    .populate("outputProgress.product", "name sku family weightKg pricePerKg sellingPrice")
    .populate("product", "name sku family weightKg pricePerKg sellingPrice")
    .lean();

  const rates = await getAvgMaterialRates(from, to);
  const avgScrapRate = rates.scrap;
  const avgDaigRate = rates.daig;

  // Cost each batch with that calendar month's purchase rate so multi-month
  // ranges stay additive (Sep material + Oct material = Sep–Oct material).
  const materialRatesByMonth = new Map();
  for (const b of batches) {
    const d = b.productionDate ? new Date(b.productionDate) : from;
    const key = `${d.getFullYear()}-${d.getMonth()}`;
    if (materialRatesByMonth.has(key)) continue;
    const segFrom = new Date(d.getFullYear(), d.getMonth(), 1, 0, 0, 0, 0);
    const segTo = new Date(d.getFullYear(), d.getMonth() + 1, 0, 23, 59, 59, 999);
    const a = segFrom < from ? from : segFrom;
    const bnd = segTo > to ? to : segTo;
    materialRatesByMonth.set(key, await getAvgMaterialRates(a, bnd));
  }

  const purchaseRows = await Purchase.aggregate([
    { $match: dateMatch("purchaseDate", from, to) },
    {
      $group: {
        _id: "$materialType",
        kg: { $sum: "$quantityKg" },
        amount: {
          $sum: { $subtract: [{ $add: ["$totalAmount", { $ifNull: ["$freightAmount", 0] }] }, { $ifNull: ["$discountAmount", 0] }] },
        },
        count: { $sum: 1 },
      },
    },
  ]);
  const purchasedByType = { scrap: { kg: 0, amount: 0, count: 0 }, daig: { kg: 0, amount: 0, count: 0 } };
  for (const row of purchaseRows) {
    if (row._id === "scrap" || row._id === "daig") {
      purchasedByType[row._id] = {
        kg: roundKg(row.kg || 0),
        amount: roundMoney(row.amount || 0),
        count: row.count || 0,
      };
    }
  }

  const byProductMap = new Map();

  function ensureRow(pid, name, family, sellPrice) {
    let row = byProductMap.get(pid);
    if (!row) {
      row = {
        productId: pid,
        name: name || "Product",
        family: family || "hub",
        pieces: 0,
        scrapKg: 0,
        daigKg: 0,
        wasteKg: 0,
        scrapCost: 0,
        daigCost: 0,
        sellPricePerPiece: Number(sellPrice) || 0,
      };
      byProductMap.set(pid, row);
    } else if (sellPrice && !row.sellPricePerPiece) {
      row.sellPricePerPiece = Number(sellPrice) || 0;
    }
    return row;
  }

  for (const b of batches) {
    let batchScrapKg = 0;
    let batchDaigKg = 0;
    if (Array.isArray(b.inputs) && b.inputs.length) {
      for (const inp of b.inputs) {
        const qty = inp.quantityKg || 0;
        if (inp.materialType === "daig") batchDaigKg += qty;
        else if (inp.materialType === "scrap" || !inp.materialType) batchScrapKg += qty;
      }
    } else {
      batchScrapKg = Math.max(0, (b.inputScrapKg || 0) - (b.returnedScrapKg || 0));
    }
    const batchWasteKg = b.furnaceWasteKg || b.materialLossKg || 0;

    const pieceLines = [];
    if (Array.isArray(b.outputProgress) && b.outputProgress.length) {
      for (const p of b.outputProgress) {
        const fin = p.finishedQty || p.goodAfterTurning || 0;
        if (fin <= 0) continue;
        const pid = String(p.product?._id || p.product || "");
        if (!pid) continue;
        const prodObj = typeof p.product === "object" ? p.product : null;
        pieceLines.push({
          productId: pid,
          quantity: fin,
          name: prodObj?.name || "Product",
          family: prodObj?.family || b.family || "hub",
          sellPrice: prodObj?.sellingPrice,
        });
      }
    } else if (Array.isArray(b.outputs) && b.outputs.length) {
      for (const out of b.outputs) {
        const qty = out.quantity || 0;
        if (qty <= 0) continue;
        const pid = String(out.product?._id || out.product || "");
        if (!pid) continue;
        const prodObj = typeof out.product === "object" ? out.product : null;
        pieceLines.push({
          productId: pid,
          quantity: qty,
          name: prodObj?.name || "Product",
          family: prodObj?.family || out.family || b.family || "hub",
          sellPrice: prodObj?.sellingPrice,
        });
      }
    } else {
      const legacyPid = String(b.product?._id || b.product || "");
      const qty = b.goodUnits || 0;
      if (legacyPid && qty > 0) {
        const prodObj = typeof b.product === "object" ? b.product : null;
        pieceLines.push({
          productId: legacyPid,
          quantity: qty,
          name: prodObj?.name || "Product",
          family: prodObj?.family || b.family || "hub",
          sellPrice: prodObj?.sellingPrice,
        });
      }
    }

    const batchFinished = pieceLines.reduce((s, l) => s + l.quantity, 0);
    const batchDate = b.productionDate ? new Date(b.productionDate) : from;
    const monthKey = `${batchDate.getFullYear()}-${batchDate.getMonth()}`;
    const monthRates = materialRatesByMonth.get(monthKey) || rates;
    for (const line of pieceLines) {
      const row = ensureRow(line.productId, line.name, line.family, line.sellPrice);
      row.pieces += line.quantity;
      if (batchFinished > 0) {
        const share = line.quantity / batchFinished;
        const scrapShare = batchScrapKg * share;
        const daigShare = batchDaigKg * share;
        row.scrapKg = roundKg(row.scrapKg + scrapShare);
        row.daigKg = roundKg(row.daigKg + daigShare);
        row.wasteKg = roundKg(row.wasteKg + batchWasteKg * share);
        row.scrapCost = (row.scrapCost || 0) + scrapShare * (monthRates.scrap || 0);
        row.daigCost = (row.daigCost || 0) + daigShare * (monthRates.daig || 0);
      }
    }
  }

  const productIds = [...byProductMap.keys()].filter(Boolean);
  const products = await Product.find({ _id: { $in: productIds } }).lean();
  const productMap = Object.fromEntries(products.map((p) => [String(p._id), p]));

  for (const row of byProductMap.values()) {
    const prod = productMap[row.productId];
    if (prod) {
      row.name = prod.name || row.name;
      row.family = prod.family || row.family;
      row.catalogSellPrice = Number(prod.sellingPrice) || 0;
      row.standardCost = Number(prod.standardCost) || 0;
    } else {
      row.standardCost = Number(row.standardCost) || 0;
    }
    const fromBatchKg = roundKg(
      Math.max(0, (row.scrapKg || 0) + (row.daigKg || 0) - (row.wasteKg || 0))
    );
    if (fromBatchKg > 0 && row.pieces > 0) {
      row.weightKg = roundKg(fromBatchKg / row.pieces);
      row.finishedKg = fromBatchKg;
    } else {
      row.weightKg = Number(prod?.weightKg || row.weightKg) || 0;
      row.finishedKg = roundKg((row.weightKg || 0) * (row.pieces || 0));
    }
    row.scrapCost = roundMoney(row.scrapCost || 0);
    row.daigCost = roundMoney(row.daigCost || 0);
  }

  // Actual builty sales this period (by product + by family).
  async function salesInPeriod() {
    const pipeline = [
      { $match: dateMatch("builtyDate", from, to) },
      ...withNetLineTotal(),
      { $match: { "items.quantity": { $gt: 0 } } },
      {
        $lookup: {
          from: "products",
          localField: "items.product",
          foreignField: "_id",
          as: "productDoc",
        },
      },
      { $unwind: { path: "$productDoc", preserveNullAndEmptyArrays: true } },
      {
        $group: {
          _id: {
            productId: "$items.product",
            family: { $ifNull: ["$productDoc.family", "hub"] },
          },
          revenue: { $sum: "$items.netLineTotal" },
          units: { $sum: "$items.quantity" },
          builtyIds: { $addToSet: "$_id" },
        },
      },
    ];
    const rows = await Builty.aggregate(pipeline);
    const byProduct = {};
    const byFamily = {
      hub: { revenue: 0, units: 0, builtyIds: new Set() },
      drum: { revenue: 0, units: 0, builtyIds: new Set() },
      other: { revenue: 0, units: 0, builtyIds: new Set() },
    };
    const allBuiltyIds = new Set();
    for (const r of rows) {
      const pid = r._id?.productId ? String(r._id.productId) : "";
      const fam = ["hub", "drum", "other"].includes(r._id?.family) ? r._id.family : "hub";
      const revenue = r.revenue || 0;
      const units = r.units || 0;
      if (pid) {
        byProduct[pid] = {
          revenue,
          units,
          avgSellPerPiece: units > 0 ? revenue / units : 0,
        };
      }
      byFamily[fam].revenue += revenue;
      byFamily[fam].units += units;
      for (const id of r.builtyIds || []) {
        byFamily[fam].builtyIds.add(String(id));
        allBuiltyIds.add(String(id));
      }
    }
    const claimService = require("../claims/claim.service");
    const claimsPeriod = await claimService.summarizePeriod(from, to);
    for (const [pid, claimRow] of Object.entries(claimsPeriod.byProduct || {})) {
      const current = byProduct[pid] || { revenue: 0, units: 0, avgSellPerPiece: 0 };
      const units = (current.units || 0) - (claimRow.units || 0);
      const revenue = roundMoney((current.revenue || 0) - (claimRow.refund || 0));
      byProduct[pid] = {
        revenue,
        units,
        avgSellPerPiece: units > 0 ? revenue / units : 0,
        reworkLoss: claimRow.mfgLoss || 0,
      };
      const fam = ["hub", "drum", "other"].includes(claimRow.family) ? claimRow.family : "hub";
      byFamily[fam].revenue = roundMoney(byFamily[fam].revenue - (claimRow.refund || 0));
      byFamily[fam].units = byFamily[fam].units - (claimRow.units || 0);
    }
    const discountLines = await discounts.listPeriodLines(from, to);
    for (const line of discountLines) {
      byFamily[line.family].revenue = roundMoney(byFamily[line.family].revenue - line.refund);
    }

    return {
      byProduct,
      hubSales: roundMoney(byFamily.hub.revenue),
      otherSales: roundMoney(byFamily.other.revenue),
      otherUnits: byFamily.other.units,
      drumSales: roundMoney(byFamily.drum.revenue),
      hubUnits: byFamily.hub.units,
      drumUnits: byFamily.drum.units,
      totalSales: roundMoney(
        byFamily.hub.revenue + byFamily.drum.revenue + byFamily.other.revenue
      ),
      totalUnits: byFamily.hub.units + byFamily.drum.units,
      builtyCount: allBuiltyIds.size,
      salesReturns: roundMoney(
        (claimsPeriod.totalRefund || 0) + discountLines.reduce((s, line) => s + line.refund, 0)
      ),
    };
  }

  const periodSalesAgg = await salesInPeriod();
  const periodSales = periodSalesAgg.byProduct;

  // Include products sold this period even if nothing was produced (otherwise sold totals miss them).
  const soldOnlyIds = Object.keys(periodSales).filter((id) => id && !byProductMap.has(id));
  if (soldOnlyIds.length) {
    const soldOnlyProducts = await Product.find({ _id: { $in: soldOnlyIds } }).lean();
    for (const prod of soldOnlyProducts) {
      const pid = String(prod._id);
      ensureRow(pid, prod.name, prod.family || "hub", prod.sellingPrice);
      productMap[pid] = prod;
      const row = byProductMap.get(pid);
      row.catalogSellPrice = Number(prod.sellingPrice) || 0;
      row.weightKg = Number(prod.weightKg) || 0;
      row.standardCost = Number(prod.standardCost) || 0;
      row.finishedKg = 0;
      row.family = prod.family || row.family || "hub";
      row.name = prod.name || row.name;
    }
  }

  const expenseByCategory = await BatchExpense.aggregate([
    { $match: expenseMatch },
    { $group: { _id: "$category", amount: { $sum: "$amount" } } },
  ]);
  const categoryAmountMap = Object.fromEntries(
    expenseByCategory.map((e) => [e._id, e.amount || 0])
  );
  const categoryLabel = Object.fromEntries(expenseCats.map((c) => [c.id, c.label]));

  const expenseByScopeCategory = await BatchExpense.aggregate([
    { $match: expenseMatch },
    {
      $lookup: {
        from: "workers",
        localField: "worker",
        foreignField: "_id",
        as: "_worker",
      },
    },
    {
      $addFields: {
        effectiveScope: {
          $let: {
            vars: {
              expenseScope: "$scope",
              workerScope: { $arrayElemAt: ["$_worker.scope", 0] },
            },
            in: {
              $cond: [
                {
                  $in: [
                    "$category",
                    ["electricity", "taxes", "paint", "lpg_gas", "petrol", "tools", "machine", "repairs"],
                  ],
                },
                "common",
                {
                  $cond: [
                    { $in: ["$$expenseScope", ["hub", "drum", "common"]] },
                    "$$expenseScope",
                    {
                      $cond: [
                        { $in: ["$$workerScope", ["hub", "drum", "common"]] },
                        "$$workerScope",
                        "common",
                      ],
                    },
                  ],
                },
              ],
            },
          },
        },
      },
    },
    {
      $group: {
        _id: {
          scope: "$effectiveScope",
          category: "$category",
        },
        amount: { $sum: "$amount" },
      },
    },
  ]);

  const salaryPools = { hub: 0, drum: 0, common: 0 };
  let hubKhradSalary = 0;
  let hubCastingSalary = 0;
  let hubOthersSalary = 0;
  let drumKhradSalary = 0;
  let drumMolderSalary = 0;
  const salaryByWorker = await BatchExpense.aggregate([
    {
      $match: {
        ...expenseMatch,
        category: "fixed_salary",
      },
    },
    {
      $lookup: {
        from: "workers",
        localField: "worker",
        foreignField: "_id",
        as: "_worker",
      },
    },
    {
      $addFields: {
        effectiveScope: {
          $let: {
            vars: {
              expenseScope: "$scope",
              workerScope: { $arrayElemAt: ["$_worker.scope", 0] },
            },
            in: {
              $cond: [
                { $in: ["$$expenseScope", ["hub", "drum", "common"]] },
                "$$expenseScope",
                {
                  $cond: [
                    { $in: ["$$workerScope", ["hub", "drum", "common"]] },
                    "$$workerScope",
                    "common",
                  ],
                },
              ],
            },
          },
        },
        workerName: { $ifNull: [{ $arrayElemAt: ["$_worker.name", 0] }, ""] },
      },
    },
    {
      $group: {
        _id: { name: "$workerName", scope: "$effectiveScope" },
        amount: { $sum: "$amount" },
      },
    },
  ]);
  for (const row of salaryByWorker) {
    const amount = row.amount || 0;
    if (!(amount > 0)) continue;
    const name = row._id?.name || "";
    const scope =
      row._id?.scope === "hub" || row._id?.scope === "drum" ? row._id.scope : "common";

    if (isJavedWarma(name)) {
      const toHub = roundMoney(amount * JAVED_HUB_SHARE);
      const toDrum = roundMoney(amount - toHub);
      hubKhradSalary = roundMoney(hubKhradSalary + toHub);
      drumKhradSalary = roundMoney(drumKhradSalary + toDrum);
      salaryPools.hub = roundMoney(salaryPools.hub + toHub);
      salaryPools.drum = roundMoney(salaryPools.drum + toDrum);
      continue;
    }

    if (isCommonSalaryWorkerName(name)) {
      salaryPools.common = roundMoney(salaryPools.common + amount);
      continue;
    }

    if (scope === "hub") {
      const group = classifyHubLabour(name);
      if (group === "khrad") hubKhradSalary = roundMoney(hubKhradSalary + amount);
      else if (group === "casting") hubCastingSalary = roundMoney(hubCastingSalary + amount);
      else hubOthersSalary = roundMoney(hubOthersSalary + amount);
      salaryPools.hub = roundMoney(salaryPools.hub + amount);
      continue;
    }

    if (scope === "drum") {
      if (isDrumKhradWorkerName(name)) {
        drumKhradSalary = roundMoney(drumKhradSalary + amount);
      } else {
        drumMolderSalary = roundMoney(drumMolderSalary + amount);
      }
      salaryPools.drum = roundMoney(salaryPools.drum + amount);
      continue;
    }

    salaryPools.common = roundMoney(salaryPools.common + amount);
  }

  /** Hub vs drum electricity intensity (settings: default 60/40 or custom %). */
  const overheadPools = {
    hub: salaryPools.hub,
    drum: salaryPools.drum,
    common: salaryPools.common,
  };
  let electricityCommon = 0;
  let taxHeld = 0;
  for (const row of expenseByScopeCategory) {
    const scope =
      row._id?.scope === "hub" || row._id?.scope === "drum" ? row._id.scope : "common";
    const amount = row.amount || 0;
    const category = row._id?.category || "";
    if (category === "fixed_salary") continue;
    if (category === "taxes") {
      taxHeld = roundMoney(taxHeld + amount);
      continue;
    }
    if (category === "electricity" && scope === "common") {
      electricityCommon = roundMoney(electricityCommon + amount);
    } else {
      overheadPools[scope] = roundMoney((overheadPools[scope] || 0) + amount);
    }
  }

  // Produced rows drive cost allocation; sold-only rows are merged after for complete sold totals.
  const producedRows = [...byProductMap.values()].filter((r) => r.pieces > 0);
  const hubFinishedKg = roundKg(
    producedRows.filter((r) => (r.family || "hub") !== "drum").reduce((s, r) => s + (r.finishedKg || 0), 0)
  );
  const drumFinishedKg = roundKg(
    producedRows.filter((r) => r.family === "drum").reduce((s, r) => s + (r.finishedKg || 0), 0)
  );
  const allFinishedKg = roundKg(hubFinishedKg + drumFinishedKg);
  const taxPools = splitCommonTax(
    taxHeld,
    taxMode,
    hubFinishedKg,
    drumFinishedKg,
    taxHubPercent,
    taxDrumPercent
  );
  addScopePools(overheadPools, taxPools);

  const electricityWeightTotal = producedRows.reduce((s, r) => {
    const kg = r.finishedKg || 0;
    const intensity =
      r.family === "drum" ? ELECTRICITY_DRUM_INTENSITY : ELECTRICITY_HUB_INTENSITY;
    return s + kg * intensity;
  }, 0);

  // Accrue electricity per calendar month: use that month's bill if present,
  // otherwise prior-month rate × that month's kg. Prevents a Sep bill from
  // wiping Oct's estimate when the selected range spans both months.
  const electricityAccrual = await resolveElectricityAccrualForRange({
    from,
    to,
    hubIntensity: ELECTRICITY_HUB_INTENSITY,
    drumIntensity: ELECTRICITY_DRUM_INTENSITY,
  });
  electricityCommon = electricityAccrual.amount;

  const overheadTotal = roundMoney(
    overheadPools.hub + overheadPools.drum + overheadPools.common + electricityCommon
  );

  const totalPieces = producedRows.reduce((s, r) => s + r.pieces, 0);

  function buildProductCostRow(row) {
    const scrapCost =
      row.scrapCost != null ? row.scrapCost : (row.scrapKg || 0) * avgScrapRate;
    const daigCost =
      row.daigCost != null ? row.daigCost : (row.daigKg || 0) * avgDaigRate;
    const materialCost = scrapCost + daigCost;
    const fam = ["hub", "drum", "other"].includes(row.family) ? row.family : "hub";
    const finishedKg = row.finishedKg || 0;
    let overhead = 0;
    if (finishedKg > 0) {
      if (fam === "hub" && hubFinishedKg > 0) {
        overhead += (finishedKg / hubFinishedKg) * overheadPools.hub;
      }
      if (fam === "drum" && drumFinishedKg > 0) {
        overhead += (finishedKg / drumFinishedKg) * overheadPools.drum;
      }
      if (allFinishedKg > 0) {
        overhead += (finishedKg / allFinishedKg) * overheadPools.common;
      }
      if (electricityCommon > 0 && electricityWeightTotal > 0) {
        const intensity =
          fam === "drum" ? ELECTRICITY_DRUM_INTENSITY : ELECTRICITY_HUB_INTENSITY;
        overhead += ((finishedKg * intensity) / electricityWeightTotal) * electricityCommon;
      }
    }
    const totalCost = materialCost + overhead;

    const period = periodSales[row.productId];
    const unitsSoldPeriod = period?.units || 0;
    let sellPricePerPiece = 0;
    let sellPriceSource = "none";
    if (unitsSoldPeriod > 0) {
      sellPricePerPiece = period.avgSellPerPiece;
      sellPriceSource = "period_sales";
    } else if (row.catalogSellPrice > 0) {
      sellPricePerPiece = row.catalogSellPrice;
      sellPriceSource = "catalog";
    }

    sellPricePerPiece = roundMoney(sellPricePerPiece);
    const sellValue = roundMoney(period?.revenue || 0);
    const costPerPiece = row.pieces > 0 ? totalCost / row.pieces : 0;
    const costPerKg = finishedKg > 0 ? totalCost / finishedKg : null;
    const overheadPerKg = finishedKg > 0 ? overhead / finishedKg : null;
    return {
      productId: row.productId,
      name: row.name,
      family: row.family,
      pieces: row.pieces || 0,
      weightKg: roundKg(row.weightKg || 0),
      finishedKg: roundKg(finishedKg),
      scrapKg: roundKg(row.scrapKg || 0),
      daigKg: roundKg(row.daigKg || 0),
      wasteKg: roundKg(row.wasteKg || 0),
      avgScrapRate: roundMoney(avgScrapRate),
      avgDaigRate: roundMoney(avgDaigRate),
      scrapCost: roundMoney(scrapCost),
      daigCost: roundMoney(daigCost),
      materialCost: roundMoney(materialCost),
      overhead: roundMoney(overhead),
      totalCost: roundMoney(totalCost),
      costPerPiece: roundMoney(costPerPiece),
      costPerKg: costPerKg != null ? roundMoney(costPerKg) : null,
      overheadPerKg: overheadPerKg != null ? roundMoney(overheadPerKg) : null,
      standardCost: roundMoney(row.standardCost || 0),
      sellPricePerPiece,
      sellPriceSource,
      unitsSoldPeriod,
      sellValue,
      // Filled after family cost/kg is known (sold COGS, not full production cost).
      profit: 0,
      profitPerPiece: roundMoney(sellPricePerPiece - costPerPiece),
      marginPct: null,
      soldCogs: 0,
      costSource: null,
    };
  }

  const productRows = [
    ...producedRows.map(buildProductCostRow),
    ...[...byProductMap.values()]
      // Net units go negative when a month has only returns; dropping those rows
      // lost the refund from profit.
      .filter((r) => {
        const sold = periodSales[r.productId];
        return !(r.pieces > 0) && Boolean(sold?.units || sold?.revenue);
      })
      .map(buildProductCostRow),
  ];

  const byFamily = { hub: emptyFamilyTotals(), drum: emptyFamilyTotals(), other: emptyFamilyTotals() };
  for (const row of productRows) {
    const fam = byFamily[row.family] ? row.family : "hub";
    const t = byFamily[fam];
    t.pieces += row.pieces;
    t.finishedKg = roundKg(t.finishedKg + (row.finishedKg || 0));
    t.scrapKg = roundKg(t.scrapKg + row.scrapKg);
    t.daigKg = roundKg(t.daigKg + row.daigKg);
    t.wasteKg = roundKg(t.wasteKg + row.wasteKg);
    t.materialCost = roundMoney(t.materialCost + row.materialCost);
    t.overhead = roundMoney(t.overhead + row.overhead);
    t.totalCost = roundMoney(t.totalCost + row.totalCost);
  }
  byFamily.hub.sellValue = periodSalesAgg.hubSales;
  byFamily.drum.sellValue = periodSalesAgg.drumSales;
  byFamily.hub.unitsSold = periodSalesAgg.hubUnits;
  byFamily.drum.unitsSold = periodSalesAgg.drumUnits;
  byFamily.other.sellValue = periodSalesAgg.otherSales;
  byFamily.other.unitsSold = periodSalesAgg.otherUnits;
  for (const totals of Object.values(byFamily)) {
    totals.costPerKg =
      totals.finishedKg > 0 ? roundMoney(totals.totalCost / totals.finishedKg) : null;
    totals.overheadPerKg =
      totals.finishedKg > 0 ? roundMoney(totals.overhead / totals.finishedKg) : null;
  }

  // P/L on sold goods: sold revenue − sold COGS.
  // Period production uses actual cost/pc. Units sold without matching production
  // (opening / other SKUs) use this period's family mfg $/kg × weight first — catalog
  // standardCost is often stale and understates overhead, which inflated ranking profit.
  for (const row of productRows) {
    const fam = ["hub", "drum", "other"].includes(row.family) ? row.family : "hub";
    const familyCostPerKg = byFamily[fam].costPerKg;
    const saleOnly = !(row.pieces > 0);
    row.saleOnly = saleOnly;

    const unitsSold = Number(row.unitsSoldPeriod) || 0;
    const piecesProduced = Number(row.pieces) || 0;
    const standardCost = Number(row.standardCost) || 0;
    const periodUnitCost = Number(row.costPerPiece) || 0;
    const familyUnitCost =
      familyCostPerKg != null && Number(row.weightKg) > 0
        ? familyCostPerKg * Number(row.weightKg)
        : 0;

    function currentMfgCost() {
      // 1) This period's actual family manufacturing $/kg × piece weight
      if (familyUnitCost > 0) {
        return { cost: familyUnitCost, source: "family_kg" };
      }
      // 2) Product catalog make-cost (last known production blend)
      if (standardCost > 0) return { cost: standardCost, source: "standard_cost" };
      // 3) Material rate × weight only (no overhead) — last resort
      const w = Number(row.weightKg) || 0;
      if (w > 0) {
        const rate = fam === "drum" ? avgDaigRate : avgScrapRate;
        if (rate > 0) {
          return { cost: w * rate, source: "material_rate" };
        }
      }
      return { cost: 0, source: "none" };
    }

    let soldCogs = 0;
    let unitMfgCost = periodUnitCost;
    let costSource = piecesProduced > 0 ? "period_production" : "none";

    if (saleOnly) {
      const cur = currentMfgCost();
      unitMfgCost = cur.cost;
      soldCogs = roundMoney(unitsSold * unitMfgCost);
      row.costPerPiece = roundMoney(unitMfgCost);
      row.costPerKg = null;
      row.overheadPerKg = null;
      costSource = cur.source;
    } else if (unitsSold > piecesProduced) {
      const openingUnits = unitsSold - piecesProduced;
      const cur = currentMfgCost();
      const openingUnit = cur.cost > 0 ? cur.cost : periodUnitCost;
      soldCogs = roundMoney(piecesProduced * periodUnitCost + openingUnits * openingUnit);
      unitMfgCost = unitsSold > 0 ? soldCogs / unitsSold : periodUnitCost;
      costSource =
        openingUnit > 0 && Math.abs(openingUnit - periodUnitCost) > 0.001
          ? "mixed"
          : "period_production";
    } else {
      soldCogs = roundMoney(unitsSold * periodUnitCost);
      unitMfgCost = periodUnitCost;
      costSource = "period_production";
    }

    // Work and metal lost when returned pieces were melted down again.
    soldCogs = roundMoney(soldCogs + (periodSales[row.productId]?.reworkLoss || 0));

    const profit = roundMoney(row.sellValue - soldCogs);
    row.soldCogs = soldCogs;
    row.profit = profit;
    row.profitPerPiece = roundMoney(row.sellPricePerPiece - unitMfgCost);
    row.marginPct =
      row.sellValue > 0 ? roundMoney((profit / row.sellValue) * 100) : null;
    row.costSource = costSource;
  }
  // Produced first (best P/L), then sold-without-production this period.
  productRows.sort((a, b) => {
    if (!!a.saleOnly !== !!b.saleOnly) return a.saleOnly ? 1 : -1;
    return b.profit - a.profit;
  });

  for (const key of Object.keys(byFamily)) {
    const t = byFamily[key];
    t.profit = roundMoney(
      productRows
        .filter((r) => (byFamily[r.family] ? r.family : "hub") === key)
        .reduce((s, r) => s + r.profit, 0)
    );
    t.marginPct = t.sellValue > 0 ? roundMoney((t.profit / t.sellValue) * 100) : null;
  }

  const mfgExpensePools = { hub: 0, drum: 0, common: 0 };
  /** category -> { hub, drum, common } for non-salary mfg expenses */
  const mfgCategoryPools = {};
  // Use resolved electricity (actual bill, or prior-month accrual estimate).
  let mfgElectricity = electricityCommon;
  let salesmanChannelLoad = 0;
  for (const row of expenseByScopeCategory) {
    const scope =
      row._id?.scope === "hub" || row._id?.scope === "drum" ? row._id.scope : "common";
    const category = row._id?.category || "";
    const amount = row.amount || 0;
    if (category === "salesman_commission" || category === "tour_expenses") {
      salesmanChannelLoad = roundMoney(salesmanChannelLoad + amount);
      continue;
    }
    if (category === "fixed_salary") {
      continue;
    }
    if (category === "taxes") {
      continue;
    }
    if (category === "electricity" && scope === "common") {
      // Already resolved into electricityCommon / mfgElectricity above.
      continue;
    }
    mfgExpensePools[scope] = roundMoney((mfgExpensePools[scope] || 0) + amount);
    if (!mfgCategoryPools[category]) {
      mfgCategoryPools[category] = { hub: 0, drum: 0, common: 0 };
    }
    mfgCategoryPools[category][scope] = roundMoney(
      (mfgCategoryPools[category][scope] || 0) + amount
    );
  }
  addScopePools(mfgExpensePools, taxPools);
  if (taxHeld > 0) {
    if (!mfgCategoryPools.taxes) mfgCategoryPools.taxes = { hub: 0, drum: 0, common: 0 };
    addScopePools(mfgCategoryPools.taxes, taxPools);
  }

  function allocateBucketPerKg(pools, electricityAmount) {
    const out = { hub: null, drum: null };
    for (const fam of ["hub", "drum"]) {
      const finishedKg = fam === "drum" ? drumFinishedKg : hubFinishedKg;
      if (finishedKg <= 0) {
        out[fam] = null;
        continue;
      }
      let amount = 0;
      if (fam === "hub") amount += pools.hub || 0;
      if (fam === "drum") amount += pools.drum || 0;
      if (allFinishedKg > 0) amount += (finishedKg / allFinishedKg) * (pools.common || 0);
      if (electricityAmount > 0 && electricityWeightTotal > 0) {
        const intensity =
          fam === "drum" ? ELECTRICITY_DRUM_INTENSITY : ELECTRICITY_HUB_INTENSITY;
        amount += ((finishedKg * intensity) / electricityWeightTotal) * electricityAmount;
      }
      out[fam] = roundMoney(amount / finishedKg);
    }
    return out;
  }

  function amountOnFamilyPerKg(amount, fam) {
    const finishedKg = fam === "drum" ? drumFinishedKg : hubFinishedKg;
    if (!(amount > 0) || finishedKg <= 0) return null;
    return roundMoney(amount / finishedKg);
  }

  const materialPerKg = {
    hub:
      byFamily.hub.finishedKg > 0
        ? roundMoney(byFamily.hub.materialCost / byFamily.hub.finishedKg)
        : null,
    drum:
      byFamily.drum.finishedKg > 0
        ? roundMoney(byFamily.drum.materialCost / byFamily.drum.finishedKg)
        : null,
  };
  const salariesPerKg = allocateBucketPerKg(salaryPools, 0);
  const mfgExpensesPerKg = allocateBucketPerKg(mfgExpensePools, mfgElectricity);
  /** Same rule as Party sale vs cost: tour+salesman ÷ PE sold kg only. */
  const salesmanSoldKg = await getSalesmanSoldKg(from, to);
  const salesmanAddOnPerKg =
    salesmanSoldKg > 0
      ? roundMoney(salesmanChannelLoad / salesmanSoldKg)
      : allFinishedKg > 0
        ? roundMoney(salesmanChannelLoad / allFinishedKg)
        : 0;

  const hubKhradPerKg = amountOnFamilyPerKg(hubKhradSalary, "hub");
  const hubCastingPerKg = amountOnFamilyPerKg(hubCastingSalary, "hub");
  const hubOthersPerKg = amountOnFamilyPerKg(hubOthersSalary, "hub");
  const commonSalarySplit = allocateBucketPerKg(
    { hub: 0, drum: 0, common: salaryPools.common },
    0
  );
  const drumKhradPerKg = amountOnFamilyPerKg(drumKhradSalary, "drum");
  const drumMolderPerKg = amountOnFamilyPerKg(drumMolderSalary, "drum");

  const expenseLineDefs = [];
  if (mfgElectricity > 0) {
    const elec = allocateBucketPerKg({ hub: 0, drum: 0, common: 0 }, mfgElectricity);
    expenseLineDefs.push({
      id: "electricity",
      label: categoryLabel.electricity || "Electricity",
      hub: elec.hub,
      drum: elec.drum,
    });
  }
  const mergedCategoryPools = { ...mfgCategoryPools };
  if (mergedCategoryPools.petrol) {
    if (!mergedCategoryPools.other) {
      mergedCategoryPools.other = { hub: 0, drum: 0, common: 0 };
    }
    for (const scope of ["hub", "drum", "common"]) {
      mergedCategoryPools.other[scope] = roundMoney(
        (mergedCategoryPools.other[scope] || 0) + (mergedCategoryPools.petrol[scope] || 0)
      );
    }
    delete mergedCategoryPools.petrol;
  }
  for (const [category, pools] of Object.entries(mergedCategoryPools)) {
    const total = (pools.hub || 0) + (pools.drum || 0) + (pools.common || 0);
    if (!(total > 0)) continue;
    const per = allocateBucketPerKg(pools, 0);
    if (per.hub == null && per.drum == null) continue;
    expenseLineDefs.push({
      id: category,
      label: categoryLabel[category] || category,
      hub: per.hub,
      drum: per.drum,
    });
  }
  expenseLineDefs.sort((a, b) => a.label.localeCompare(b.label));

  function familyChannelLine(fam, withSalesmanAddOn) {
    const material = materialPerKg[fam];
    const salaries = salariesPerKg[fam];
    const mfgExpenses = mfgExpensesPerKg[fam];
    const addOn = withSalesmanAddOn ? salesmanAddOnPerKg : 0;

    const salaryLines = [];
    if (fam === "hub") {
      if (hubKhradPerKg != null) {
        salaryLines.push({
          id: "khrad_salaries",
          label: "Khrad Labour",
          perKg: hubKhradPerKg,
        });
      }
      if (hubCastingPerKg != null) {
        salaryLines.push({
          id: "casting_labour",
          label: "Casting Labour",
          perKg: hubCastingPerKg,
        });
      }
      if (hubOthersPerKg != null) {
        salaryLines.push({
          id: "others_salaries",
          label: "Other salaries",
          perKg: hubOthersPerKg,
        });
      }
      if (commonSalarySplit.hub != null) {
        salaryLines.push({
          id: "common_salaries",
          label: "Common salaries",
          perKg: commonSalarySplit.hub,
        });
      }
    } else {
      if (drumKhradPerKg != null) {
        salaryLines.push({ id: "khrad_salaries", label: "Khrad Labour", perKg: drumKhradPerKg });
      }
      if (drumMolderPerKg != null) {
        salaryLines.push({
          id: "casting_labour",
          label: "Casting Labour",
          perKg: drumMolderPerKg,
        });
      }
      if (commonSalarySplit.drum != null) {
        salaryLines.push({
          id: "common_salaries",
          label: "Common salaries",
          perKg: commonSalarySplit.drum,
        });
      }
    }

    const expenseLines = expenseLineDefs
      .map((e) => ({
        id: e.id,
        label: e.label,
        perKg: fam === "hub" ? e.hub : e.drum,
      }))
      .filter((e) => e.perKg != null && e.perKg > 0);

    const parts = [material, salaries, mfgExpenses].filter((n) => n != null);
    if (!parts.length && !(withSalesmanAddOn && salesmanAddOnPerKg)) {
      return {
        materialPerKg: material,
        salariesPerKg: salaries,
        mfgExpensesPerKg: mfgExpenses,
        salesmanAddOnPerKg: withSalesmanAddOn ? salesmanAddOnPerKg : 0,
        salaryLines,
        expenseLines,
        totalPerKg: null,
      };
    }
    const base = roundMoney(
      (material || 0) + (salaries || 0) + (mfgExpenses || 0) + addOn
    );
    return {
      materialPerKg: material,
      salariesPerKg: salaries,
      mfgExpensesPerKg: mfgExpenses,
      salesmanAddOnPerKg: withSalesmanAddOn ? salesmanAddOnPerKg : 0,
      salaryLines,
      expenseLines,
      totalPerKg: base,
    };
  }

  const channelManufacture = {
    ikEngineering: {
      id: "ik_engineering",
      name: "IK Engineering",
      hub: familyChannelLine("hub", false),
      drum: familyChannelLine("drum", false),
    },
    powerEngineering: {
      id: "power_engineering",
      name: "Power Engineering",
      hub: familyChannelLine("hub", true),
      drum: familyChannelLine("drum", true),
      salesmanLoad: salesmanChannelLoad,
      salesmanAddOnPerKg,
      salesmanSoldKg,
    },
  };

  const totalScrapKg = roundKg(productRows.reduce((s, r) => s + r.scrapKg, 0));
  const totalDaigKg = roundKg(productRows.reduce((s, r) => s + r.daigKg, 0));
  const totalWasteKg = roundKg(productRows.reduce((s, r) => s + r.wasteKg, 0));
  const totalScrapCost = roundMoney(productRows.reduce((s, r) => s + r.scrapCost, 0));
  const totalDaigCost = roundMoney(productRows.reduce((s, r) => s + r.daigCost, 0));
  const totalMaterialCost = roundMoney(totalScrapCost + totalDaigCost);
  const totalOverhead = roundMoney(overheadTotal);
  const totalProductionCost = roundMoney(totalMaterialCost + totalOverhead);
  const totalSellValue = periodSalesAgg.totalSales;
  const totalProfit = roundMoney(productRows.reduce((s, r) => s + (r.profit || 0), 0));

  const expenseBreakdown = [
    { id: "scrap_cost", label: "Scrap Cost", amount: totalScrapCost, kind: "material" },
    { id: "daig_cost", label: "Daig Cost", amount: totalDaigCost, kind: "material" },
    ...expenseCats
      .map((c) => ({
        id: c.id,
        label: c.label,
        amount: roundMoney(
          c.id === "electricity" && electricityAccrual.source === "estimated"
            ? electricityCommon
            : categoryAmountMap[c.id] || 0
        ),
        kind: "overhead",
      }))
      .filter((c) => c.amount > 0),
    ...Object.entries(categoryAmountMap)
      .filter(([id]) => !expenseCats.some((c) => c.id === id))
      .map(([id, amount]) => ({
        id,
        label: categoryLabel[id] || id,
        amount: roundMoney(amount),
        kind: "overhead",
      }))
      .filter((c) => c.amount > 0),
  ]
    .filter((e) => e.amount > 0)
    .map((e) => {
      let divisorKg = allFinishedKg;
      if (e.id === "scrap_cost") divisorKg = totalScrapKg;
      else if (e.id === "daig_cost") divisorKg = totalDaigKg;
      return {
        ...e,
        amountPerKg:
          divisorKg > 0 ? roundMoney(e.amount / divisorKg) : null,
      };
    });

  // When estimated and electricity isn't in expenseCats filter path somehow, ensure it's present.
  if (
    electricityAccrual.source === "estimated" &&
    electricityCommon > 0 &&
    !expenseBreakdown.some((e) => e.id === "electricity")
  ) {
    expenseBreakdown.push({
      id: "electricity",
      label: categoryLabel.electricity || "Electricity",
      amount: electricityCommon,
      kind: "overhead",
      amountPerKg:
        allFinishedKg > 0 ? roundMoney(electricityCommon / allFinishedKg) : null,
    });
  }

  const purchasedScrap = purchasedByType.scrap;
  const purchasedDaig = purchasedByType.daig;
  const purchasedTotalKg = roundKg(purchasedScrap.kg + purchasedDaig.kg);
  const purchasedTotalAmount = roundMoney(purchasedScrap.amount + purchasedDaig.amount);

  return {
    period: { from, to },
    salaryPeriod: {
      from: salaryBounds.from,
      to: salaryBounds.to,
      custom: salaryBounds.custom,
      month: salaryBounds.month,
      paymentFrom: salaryBounds.period?.paymentFrom || null,
      paymentTo: salaryBounds.period?.paymentTo || null,
    },
    rates: {
      avgScrapRate: roundMoney(avgScrapRate),
      avgDaigRate: roundMoney(avgDaigRate),
      scrapSource: rates.scrapSource,
      daigSource: rates.daigSource,
    },
    summary: {
      pieces: totalPieces,
      scrapKg: totalScrapKg,
      daigKg: totalDaigKg,
      wasteKg: totalWasteKg,
      scrapCost: totalScrapCost,
      daigCost: totalDaigCost,
      materialCost: totalMaterialCost,
      overhead: totalOverhead,
      totalCost: totalProductionCost,
      sellValue: totalSellValue,
      unitsSold: periodSalesAgg.totalUnits,
      hubSales: periodSalesAgg.hubSales,
      otherSales: periodSalesAgg.otherSales,
      otherUnits: periodSalesAgg.otherUnits,
      drumSales: periodSalesAgg.drumSales,
      hubUnits: periodSalesAgg.hubUnits,
      drumUnits: periodSalesAgg.drumUnits,
      builtyCount: periodSalesAgg.builtyCount,
      profit: totalProfit,
      marginPct: totalSellValue > 0 ? roundMoney((totalProfit / totalSellValue) * 100) : null,
      hubFinishedKg,
      drumFinishedKg,
      hubCostPerKg: byFamily.hub.costPerKg,
      drumCostPerKg: byFamily.drum.costPerKg,
      hubOverheadPerKg: byFamily.hub.overheadPerKg,
      drumOverheadPerKg: byFamily.drum.overheadPerKg,
      overheadPools: {
        hub: overheadPools.hub,
        drum: overheadPools.drum,
        common: overheadPools.common,
        electricity: electricityCommon,
      },
      electricityAccrual: {
        source: electricityAccrual.source,
        amount: electricityCommon,
        actualBill: electricityAccrual.actualBill,
        estimate: electricityAccrual.estimate,
      },
      electricityIntensity: {
        hub: ELECTRICITY_HUB_INTENSITY,
        drum: ELECTRICITY_DRUM_INTENSITY,
        mode: electricitySettings.mode,
        hubPercent: electricitySettings.hubPercent,
        drumPercent: electricitySettings.drumPercent,
      },
      taxSplit: {
        mode: taxMode,
        hubPercent: taxHubPercent,
        drumPercent: taxDrumPercent,
      },
    },
    purchasedVsUsed: {
      purchased: {
        scrapKg: purchasedScrap.kg,
        daigKg: purchasedDaig.kg,
        totalKg: purchasedTotalKg,
        scrapAmount: purchasedScrap.amount,
        daigAmount: purchasedDaig.amount,
        totalAmount: purchasedTotalAmount,
        scrapCount: purchasedScrap.count,
        daigCount: purchasedDaig.count,
        purchaseCount: purchasedScrap.count + purchasedDaig.count,
      },
      used: {
        scrapKg: totalScrapKg,
        daigKg: totalDaigKg,
        totalKg: roundKg(totalScrapKg + totalDaigKg),
        scrapAmount: totalScrapCost,
        daigAmount: totalDaigCost,
        totalAmount: totalMaterialCost,
      },
    },
    byFamily,
    products: productRows,
    expenseBreakdown,
    channelManufacture,
  };
}

/** Groups that do NOT carry salesman commission + tour (user rule). */
const NO_SALESMAN_GROUP_NAMES = new Set(["i k", "ik", "machi goth"]);

const MAIN_CHANNELS = {
  powerEngineering: {
    id: "power_engineering",
    name: "Power Engineering",
    salesmanChannel: true,
  },
  ikEngineering: {
    id: "ik_engineering",
    name: "IK Engineering",
    salesmanChannel: false,
    memberGroups: ["I K", "Machi Goth"],
  },
};

function isSalesmanGroupName(name) {
  const key = String(name || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
  if (!key || key === "(no group)") return false;
  return !NO_SALESMAN_GROUP_NAMES.has(key);
}

/** Sold kg on Power Engineering (salesman) channel parties in the period. */
async function getSalesmanSoldKg(from, to) {
  return memo(`finance:salesmanSoldKg:${from ? new Date(from).getTime() : ""}:${to ? new Date(to).getTime() : ""}`, () =>
    computeSalesmanSoldKg(from, to)
  );
}

async function computeSalesmanSoldKg(from, to) {
  const Product = require("../products/product.model");
  const products = await Product.find({}).select("family weightKg").lean();
  const productMap = new Map(products.map((p) => [String(p._id), p]));

  const salesRows = await Builty.aggregate([
    { $match: dateMatch("builtyDate", from, to) },
    {
      $lookup: {
        from: "customers",
        localField: "customer",
        foreignField: "_id",
        as: "customerDoc",
      },
    },
    { $unwind: { path: "$customerDoc", preserveNullAndEmptyArrays: true } },
    {
      $lookup: {
        from: "partygroups",
        localField: "customerDoc.group",
        foreignField: "_id",
        as: "groupDoc",
      },
    },
    { $unwind: { path: "$groupDoc", preserveNullAndEmptyArrays: true } },
    { $unwind: { path: "$items", preserveNullAndEmptyArrays: false } },
    {
      $project: {
        groupName: { $ifNull: ["$groupDoc.name", "(no group)"] },
        productId: "$items.product",
        quantity: { $ifNull: ["$items.quantity", 0] },
        itemWeightKg: { $ifNull: ["$items.weightKg", 0] },
      },
    },
  ]);

  let soldKg = 0;
  for (const row of salesRows) {
    if (!isSalesmanGroupName(row.groupName)) continue;
    const product = productMap.get(String(row.productId)) || {};
    const weightKg = Number(row.itemWeightKg) > 0 ? Number(row.itemWeightKg) : 0;
    const qty = Number(row.quantity) || 0;
    soldKg += weightKg * qty;
  }
  return roundKg(soldKg);
}

/**
 * Party-wise sale vs manufacture P/L.
 * Does not change production-margin behaviour.
 * Factory mfg/kg = production cost/kg with commission+tour removed from common.
 * Salesman groups add commission+tour / salesman-sold-kg on top.
 *
 * Multi-month ranges are computed per calendar month then summed so
 * Sep profit + Oct profit equals the Sep–Oct combined view.
 */
async function getPartySalesMargin(query = {}) {
  const { from, to } = periodBounds(query);
  const segments = calendarMonthSegments(from, to);
  if (segments.length <= 1) {
    return computePartySalesMarginForPeriod(query);
  }

  // See getProductionMargin: concurrent, order-preserving, merged identically.
  const parts = await mapWithConcurrency(segments, SEGMENT_CONCURRENCY, (seg) =>
    computePartySalesMarginForPeriod({
      ...query,
      dateFrom: toDateInput(seg.from),
      dateTo: toDateInput(seg.to),
    })
  );
  return mergePartySalesMarginReports(parts, { from, to });
}

function emptyPartyMarginBucket() {
  return {
    hubQty: 0,
    drumQty: 0,
    totalQty: 0,
    hubKg: 0,
    drumKg: 0,
    totalKg: 0,
    hubSale: 0,
    drumSale: 0,
    totalSale: 0,
    hubMfg: 0,
    drumMfg: 0,
    totalMfg: 0,
    hubProfit: 0,
    drumProfit: 0,
    profit: 0,
  };
}

function addPartyMarginBucket(target, source) {
  for (const key of [
    "hubQty",
    "drumQty",
    "totalQty",
    "hubKg",
    "drumKg",
    "totalKg",
    "hubSale",
    "drumSale",
    "totalSale",
    "hubMfg",
    "drumMfg",
    "totalMfg",
    "hubProfit",
    "drumProfit",
    "profit",
  ]) {
    target[key] = (target[key] || 0) + (Number(source?.[key]) || 0);
  }
  return target;
}

function finalizePartyMarginBucket(t) {
  t.hubQty = Math.round(t.hubQty || 0);
  t.drumQty = Math.round(t.drumQty || 0);
  t.totalQty = Math.round(t.totalQty || 0);
  t.hubKg = roundKg(t.hubKg);
  t.drumKg = roundKg(t.drumKg);
  t.totalKg = roundKg(t.totalKg);
  for (const key of [
    "hubSale",
    "drumSale",
    "totalSale",
    "hubMfg",
    "drumMfg",
    "totalMfg",
    "hubProfit",
    "drumProfit",
    "profit",
  ]) {
    t[key] = roundMoney(t[key] || 0);
  }
  t.hubSalePerKg = t.hubKg > 0 ? roundMoney(t.hubSale / t.hubKg) : null;
  t.drumSalePerKg = t.drumKg > 0 ? roundMoney(t.drumSale / t.drumKg) : null;
  t.avgSalePerKg = t.totalKg > 0 ? roundMoney(t.totalSale / t.totalKg) : null;
  t.hubMfgPerKg = t.hubKg > 0 ? roundMoney(t.hubMfg / t.hubKg) : null;
  t.drumMfgPerKg = t.drumKg > 0 ? roundMoney(t.drumMfg / t.drumKg) : null;
  t.avgMfgPerKg = t.totalKg > 0 ? roundMoney(t.totalMfg / t.totalKg) : null;
  t.hubProfitPerKg = t.hubKg > 0 ? roundMoney(t.hubProfit / t.hubKg) : null;
  t.drumProfitPerKg = t.drumKg > 0 ? roundMoney(t.drumProfit / t.drumKg) : null;
  t.profitPerKg = t.totalKg > 0 ? roundMoney(t.profit / t.totalKg) : null;
  return t;
}

function mergePartySalesMarginReports(parts, { from, to }) {
  const partyMap = new Map();
  const groupMap = new Map();
  const totals = {
    ...emptyPartyMarginBucket(),
    salesman: emptyPartyMarginBucket(),
    direct: emptyPartyMarginBucket(),
  };
  const channelExpenseItems = [];
  let tourTotal = 0;
  let salesmanPayTotal = 0;
  let salesmanLoad = 0;
  let salesmanSoldKg = 0;
  let elecBill = 0;
  let elecHubShare = 0;
  let elecDrumShare = 0;
  let anyEstimated = false;
  let anyActual = false;
  let hubFactoryNum = 0;
  let hubFactoryDen = 0;
  let drumFactoryNum = 0;
  let drumFactoryDen = 0;
  let hubSalesmanNum = 0;
  let hubSalesmanDen = 0;
  let drumSalesmanNum = 0;
  let drumSalesmanDen = 0;
  let salesmanPerNum = 0;
  let salesmanPerDen = 0;
  const powerMemberGroups = new Set();
  const ikMemberGroups = new Set();
  let mainChannels = parts[0]?.mainChannels || null;
  let noSalesmanGroups = parts[0]?.rates?.noSalesmanGroups || [];

  for (const part of parts) {
    salesmanLoad = roundMoney(salesmanLoad + (part.rates?.salesmanLoad || 0));
    salesmanSoldKg = roundKg(salesmanSoldKg + (part.rates?.salesmanSoldKg || 0));
    elecBill = roundMoney(elecBill + (part.electricity?.bill || 0));
    elecHubShare = roundMoney(elecHubShare + (part.electricity?.hubShare || 0));
    elecDrumShare = roundMoney(elecDrumShare + (part.electricity?.drumShare || 0));
    const src = part.electricity?.source;
    if (src === "estimated" || src === "mixed") anyEstimated = true;
    if (src === "actual" || src === "mixed") anyActual = true;

    // Weight factory rates by sold kg in the matching channel for a stable blended display.
    if (part.rates?.hubFactoryCostPerKg != null) {
      const w = (part.totals?.direct?.hubKg || 0) + (part.totals?.salesman?.hubKg || 0) || 1;
      hubFactoryNum += part.rates.hubFactoryCostPerKg * w;
      hubFactoryDen += w;
    }
    if (part.rates?.drumFactoryCostPerKg != null) {
      const w = (part.totals?.direct?.drumKg || 0) + (part.totals?.salesman?.drumKg || 0) || 1;
      drumFactoryNum += part.rates.drumFactoryCostPerKg * w;
      drumFactoryDen += w;
    }
    if (part.rates?.hubMfgSalesman != null) {
      const w = part.totals?.salesman?.hubKg || 1;
      hubSalesmanNum += part.rates.hubMfgSalesman * w;
      hubSalesmanDen += w;
    }
    if (part.rates?.drumMfgSalesman != null) {
      const w = part.totals?.salesman?.drumKg || 1;
      drumSalesmanNum += part.rates.drumMfgSalesman * w;
      drumSalesmanDen += w;
    }
    if (part.rates?.salesmanPerSoldKg != null && (part.rates?.salesmanSoldKg || 0) > 0) {
      salesmanPerNum += part.rates.salesmanPerSoldKg * part.rates.salesmanSoldKg;
      salesmanPerDen += part.rates.salesmanSoldKg;
    }

    tourTotal = roundMoney(tourTotal + (part.channelExpenses?.tourTotal || 0));
    salesmanPayTotal = roundMoney(
      salesmanPayTotal + (part.channelExpenses?.salesmanPayTotal || 0)
    );
    for (const item of part.channelExpenses?.items || []) {
      channelExpenseItems.push(item);
    }

    for (const name of part.mainChannels?.powerEngineering?.memberGroups || []) {
      powerMemberGroups.add(name);
    }
    for (const name of part.mainChannels?.ikEngineering?.memberGroups || []) {
      ikMemberGroups.add(name);
    }

    addPartyMarginBucket(totals, part.totals || emptyPartyMarginBucket());
    addPartyMarginBucket(totals.salesman, part.totals?.salesman || emptyPartyMarginBucket());
    addPartyMarginBucket(totals.direct, part.totals?.direct || emptyPartyMarginBucket());

    for (const p of part.parties || []) {
      const key = p.partyId || p.partyName;
      if (!partyMap.has(key)) {
        partyMap.set(key, {
          ...emptyPartyMarginBucket(),
          partyId: p.partyId,
          partyName: p.partyName,
          groupId: p.groupId,
          groupName: p.groupName,
          salesmanChannel: p.salesmanChannel,
        });
      }
      addPartyMarginBucket(partyMap.get(key), p);
    }

    for (const g of part.groups || []) {
      const key = g.groupId || g.groupName;
      if (!groupMap.has(key)) {
        groupMap.set(key, {
          ...emptyPartyMarginBucket(),
          groupId: g.groupId,
          groupName: g.groupName,
          salesmanChannel: g.salesmanChannel,
          partyCount: 0,
        });
      }
      const row = groupMap.get(key);
      addPartyMarginBucket(row, g);
      row.partyCount += g.partyCount || 0;
    }
  }

  finalizePartyMarginBucket(totals);
  finalizePartyMarginBucket(totals.salesman);
  finalizePartyMarginBucket(totals.direct);

  const parties = [...partyMap.values()]
    .map((p) => finalizePartyMarginBucket(p))
    .filter((p) => p.totalKg > 0 || p.totalSale > 0)
    .sort((a, b) => a.profit - b.profit);

  const groups = [...groupMap.values()]
    .map((g) => finalizePartyMarginBucket(g))
    .sort((a, b) => a.profit - b.profit);

  const hubFactoryCostPerKg =
    hubFactoryDen > 0 ? roundMoney(hubFactoryNum / hubFactoryDen) : null;
  const drumFactoryCostPerKg =
    drumFactoryDen > 0 ? roundMoney(drumFactoryNum / drumFactoryDen) : null;
  const hubMfgSalesman =
    hubSalesmanDen > 0 ? roundMoney(hubSalesmanNum / hubSalesmanDen) : null;
  const drumMfgSalesman =
    drumSalesmanDen > 0 ? roundMoney(drumSalesmanNum / drumSalesmanDen) : null;
  const salesmanPerSoldKg =
    salesmanPerDen > 0 ? roundMoney(salesmanPerNum / salesmanPerDen) : 0;

  const elecSource =
    anyActual && anyEstimated
      ? "mixed"
      : anyActual
        ? "actual"
        : anyEstimated
          ? "estimated"
          : "none";

  channelExpenseItems.sort((a, b) => {
    const da = a.expenseDate ? new Date(a.expenseDate).getTime() : 0;
    const db = b.expenseDate ? new Date(b.expenseDate).getTime() : 0;
    return db - da;
  });

  if (mainChannels) {
    mainChannels = {
      powerEngineering: {
        ...mainChannels.powerEngineering,
        memberGroups: [...powerMemberGroups],
      },
      ikEngineering: {
        ...mainChannels.ikEngineering,
        memberGroups: ikMemberGroups.size
          ? [...ikMemberGroups]
          : mainChannels.ikEngineering?.memberGroups || [],
      },
    };
  }

  return {
    period: { from, to },
    rates: {
      hubFactoryCostPerKg,
      drumFactoryCostPerKg,
      hubMfgSalesman,
      drumMfgSalesman,
      salesmanPerSoldKg,
      salesmanLoad,
      salesmanSoldKg,
      noSalesmanGroups,
    },
    mainChannels,
    channelExpenses: {
      items: channelExpenseItems,
      tourTotal,
      salesmanPayTotal,
      total: roundMoney(tourTotal + salesmanPayTotal),
    },
    electricity: {
      bill: elecBill,
      source: elecSource,
      hubShare: elecHubShare,
      drumShare: elecDrumShare,
      hubPerKg:
        totals.hubKg > 0 ? roundMoney(elecHubShare / totals.hubKg) : null,
      drumPerKg:
        totals.drumKg > 0 ? roundMoney(elecDrumShare / totals.drumKg) : null,
    },
    totals,
    groups,
    parties,
  };
}

async function computePartySalesMarginForPeriod(query = {}) {
  const { from, to } = periodBounds(query);
  const margin = await computeProductionMarginForPeriod(query);

  const salesmanLoad = roundMoney(
    (margin.expenseBreakdown || [])
      .filter((e) => e.id === "salesman_commission" || e.id === "tour_expenses")
      .reduce((s, e) => s + (e.amount || 0), 0)
  );

  const hubFinishedKg = margin.summary?.hubFinishedKg || 0;
  const drumFinishedKg = margin.summary?.drumFinishedKg || 0;
  const allFinishedKg = roundKg(hubFinishedKg + drumFinishedKg);
  const commonSalesmanPerFinishedKg =
    allFinishedKg > 0 ? roundMoney(salesmanLoad / allFinishedKg) : 0;

  const hubFactoryCostPerKg =
    margin.summary?.hubCostPerKg != null
      ? roundMoney(margin.summary.hubCostPerKg - commonSalesmanPerFinishedKg)
      : null;
  const drumFactoryCostPerKg =
    margin.summary?.drumCostPerKg != null
      ? roundMoney(margin.summary.drumCostPerKg - commonSalesmanPerFinishedKg)
      : null;

  const Product = require("../products/product.model");
  const products = await Product.find({}).select("name family weightKg").lean();
  const productMap = new Map(products.map((p) => [String(p._id), p]));

  const salesRows = await Builty.aggregate([
    { $match: dateMatch("builtyDate", from, to) },
    {
      $lookup: {
        from: "customers",
        localField: "customer",
        foreignField: "_id",
        as: "customerDoc",
      },
    },
    { $unwind: { path: "$customerDoc", preserveNullAndEmptyArrays: true } },
    {
      $lookup: {
        from: "partygroups",
        localField: "customerDoc.group",
        foreignField: "_id",
        as: "groupDoc",
      },
    },
    { $unwind: { path: "$groupDoc", preserveNullAndEmptyArrays: true } },
    ...withNetLineTotal(),
    {
      $project: {
        customerId: "$customer",
        customerName: { $ifNull: ["$customerDoc.name", "Unknown party"] },
        groupId: "$groupDoc._id",
        groupName: { $ifNull: ["$groupDoc.name", "(no group)"] },
        productId: "$items.product",
        quantity: { $ifNull: ["$items.quantity", 0] },
        lineTotal: { $ifNull: ["$items.netLineTotal", 0] },
        itemWeightKg: { $ifNull: ["$items.weightKg", 0] },
      },
    },
  ]);

  const partyMap = new Map();
  let salesmanSoldKg = 0;

  function ensureMarginParty(pid, { name, groupId, groupName }) {
    if (!partyMap.has(pid)) {
      partyMap.set(pid, {
        partyId: pid,
        partyName: name || "Unknown party",
        groupId: groupId ? String(groupId) : null,
        groupName,
        salesmanChannel: isSalesmanGroupName(groupName),
        hubQty: 0,
        drumQty: 0,
        otherQty: 0,
        hubKg: 0,
        drumKg: 0,
        otherKg: 0,
        hubSale: 0,
        drumSale: 0,
        otherSale: 0,
        hubLoss: 0,
        drumLoss: 0,
        otherLoss: 0,
      });
    }
    return partyMap.get(pid);
  }

  for (const row of salesRows) {
    const pid = String(row.customerId || "unknown");
    const product = productMap.get(String(row.productId)) || {};
    const family = ["hub", "drum", "other"].includes(product.family) ? product.family : "hub";
    const weightKg = Number(row.itemWeightKg) > 0 ? Number(row.itemWeightKg) : 0;
    const qty = Number(row.quantity) || 0;
    const kg = weightKg * qty;
    const amount = Number(row.lineTotal) || 0;
    const groupName = row.groupName || "(no group)";
    const p = ensureMarginParty(pid, {
      name: row.customerName,
      groupId: row.groupId,
      groupName,
    });
    if (family === "drum") {
      p.drumQty += qty;
      p.drumKg += kg;
      p.drumSale += amount;
    } else if (family === "other") {
      p.otherQty += qty;
      p.otherKg += kg;
      p.otherSale += amount;
    } else {
      p.hubQty += qty;
      p.hubKg += kg;
      p.hubSale += amount;
    }
  }

  for (const p of partyMap.values()) {
    if (p.salesmanChannel) {
      salesmanSoldKg += p.hubKg + p.drumKg;
    }
  }
  salesmanSoldKg = roundKg(salesmanSoldKg);

  // Take returned goods back off each party, as the sales report does.
  const claimLines = await require("../claims/claim.service").listPeriodLines(from, to);
  for (const line of [...claimLines, ...(await discounts.listPeriodLines(from, to))]) {
    const p = ensureMarginParty(line.customerId || "unknown", {
      name: line.customerName,
      groupId: line.groupId,
      groupName: line.groupName || "(no group)",
    });
    p[`${line.family}Qty`] -= line.quantity;
    p[`${line.family}Kg`] -= line.kg;
    p[`${line.family}Sale`] -= line.refund;
    p[`${line.family}Loss`] += line.mfgLoss;
  }

  const salesmanPerSoldKg =
    salesmanSoldKg > 0 ? roundMoney(salesmanLoad / salesmanSoldKg) : 0;

  const hubMfgSalesman =
    hubFactoryCostPerKg != null
      ? roundMoney(hubFactoryCostPerKg + salesmanPerSoldKg)
      : null;
  const drumMfgSalesman =
    drumFactoryCostPerKg != null
      ? roundMoney(drumFactoryCostPerKg + salesmanPerSoldKg)
      : null;

  const parties = [...partyMap.values()]
    .map((p) => {
      const hubQty = Math.round(p.hubQty || 0);
      const drumQty = Math.round(p.drumQty || 0);
      const totalQty = hubQty + drumQty;
      const hubKg = roundKg(p.hubKg);
      const drumKg = roundKg(p.drumKg);
      const totalKg = roundKg(hubKg + drumKg);
      const hubSale = roundMoney(p.hubSale);
      const drumSale = roundMoney(p.drumSale);
      const totalSale = roundMoney(hubSale + drumSale);

      const hubMfgPerKg = p.salesmanChannel ? hubMfgSalesman : hubFactoryCostPerKg;
      const drumMfgPerKg = p.salesmanChannel ? drumMfgSalesman : drumFactoryCostPerKg;

      const hubMfg = roundMoney((hubMfgPerKg != null ? hubKg * hubMfgPerKg : 0) + p.hubLoss);
      const drumMfg = roundMoney(
        (drumMfgPerKg != null ? drumKg * drumMfgPerKg : 0) + p.drumLoss
      );
      const totalMfg = roundMoney(hubMfg + drumMfg);
      const hubProfit = roundMoney(hubSale - hubMfg);
      const drumProfit = roundMoney(drumSale - drumMfg);
      const profit = roundMoney(hubProfit + drumProfit);

      const hubSalePerKg = hubKg > 0 ? roundMoney(hubSale / hubKg) : null;
      const drumSalePerKg = drumKg > 0 ? roundMoney(drumSale / drumKg) : null;
      const avgSalePerKg = totalKg > 0 ? roundMoney(totalSale / totalKg) : null;
      const avgMfgPerKg = totalKg > 0 ? roundMoney(totalMfg / totalKg) : null;
      const hubProfitPerKg = hubKg > 0 ? roundMoney(hubProfit / hubKg) : null;
      const drumProfitPerKg = drumKg > 0 ? roundMoney(drumProfit / drumKg) : null;
      const profitPerKg = totalKg > 0 ? roundMoney(profit / totalKg) : null;

      return {
        partyId: p.partyId,
        partyName: p.partyName,
        groupId: p.groupId,
        groupName: p.groupName,
        salesmanChannel: p.salesmanChannel,
        hubQty,
        drumQty,
        totalQty,
        hubKg,
        drumKg,
        totalKg,
        hubSale,
        drumSale,
        totalSale,
        hubSalePerKg,
        drumSalePerKg,
        avgSalePerKg,
        hubMfgPerKg,
        drumMfgPerKg,
        avgMfgPerKg,
        hubMfg,
        drumMfg,
        totalMfg,
        hubProfit,
        drumProfit,
        profit,
        hubProfitPerKg,
        drumProfitPerKg,
        profitPerKg,
      };
    })
    .filter((p) => p.totalKg !== 0 || p.totalSale !== 0)
    .sort((a, b) => a.profit - b.profit);

  const totals = parties.reduce(
    (acc, p) => {
      acc.hubQty += p.hubQty;
      acc.drumQty += p.drumQty;
      acc.totalQty += p.totalQty;
      acc.hubKg += p.hubKg;
      acc.drumKg += p.drumKg;
      acc.totalKg += p.totalKg;
      acc.hubSale += p.hubSale;
      acc.drumSale += p.drumSale;
      acc.totalSale += p.totalSale;
      acc.hubMfg += p.hubMfg;
      acc.drumMfg += p.drumMfg;
      acc.totalMfg += p.totalMfg;
      acc.hubProfit += p.hubProfit;
      acc.drumProfit += p.drumProfit;
      acc.profit += p.profit;
      if (p.salesmanChannel) {
        acc.salesman.hubQty += p.hubQty;
        acc.salesman.drumQty += p.drumQty;
        acc.salesman.totalQty += p.totalQty;
        acc.salesman.hubKg += p.hubKg;
        acc.salesman.drumKg += p.drumKg;
        acc.salesman.totalKg += p.totalKg;
        acc.salesman.hubSale += p.hubSale;
        acc.salesman.drumSale += p.drumSale;
        acc.salesman.totalSale += p.totalSale;
        acc.salesman.hubMfg += p.hubMfg;
        acc.salesman.drumMfg += p.drumMfg;
        acc.salesman.totalMfg += p.totalMfg;
        acc.salesman.hubProfit += p.hubProfit;
        acc.salesman.drumProfit += p.drumProfit;
        acc.salesman.profit += p.profit;
      } else {
        acc.direct.hubQty += p.hubQty;
        acc.direct.drumQty += p.drumQty;
        acc.direct.totalQty += p.totalQty;
        acc.direct.hubKg += p.hubKg;
        acc.direct.drumKg += p.drumKg;
        acc.direct.totalKg += p.totalKg;
        acc.direct.hubSale += p.hubSale;
        acc.direct.drumSale += p.drumSale;
        acc.direct.totalSale += p.totalSale;
        acc.direct.hubMfg += p.hubMfg;
        acc.direct.drumMfg += p.drumMfg;
        acc.direct.totalMfg += p.totalMfg;
        acc.direct.hubProfit += p.hubProfit;
        acc.direct.drumProfit += p.drumProfit;
        acc.direct.profit += p.profit;
      }
      return acc;
    },
    {
      hubQty: 0,
      drumQty: 0,
      totalQty: 0,
      hubKg: 0,
      drumKg: 0,
      totalKg: 0,
      hubSale: 0,
      drumSale: 0,
      totalSale: 0,
      hubMfg: 0,
      drumMfg: 0,
      totalMfg: 0,
      hubProfit: 0,
      drumProfit: 0,
      profit: 0,
      salesman: {
        hubQty: 0,
        drumQty: 0,
        totalQty: 0,
        hubKg: 0,
        drumKg: 0,
        totalKg: 0,
        hubSale: 0,
        drumSale: 0,
        totalSale: 0,
        hubMfg: 0,
        drumMfg: 0,
        totalMfg: 0,
        hubProfit: 0,
        drumProfit: 0,
        profit: 0,
      },
      direct: {
        hubQty: 0,
        drumQty: 0,
        totalQty: 0,
        hubKg: 0,
        drumKg: 0,
        totalKg: 0,
        hubSale: 0,
        drumSale: 0,
        totalSale: 0,
        hubMfg: 0,
        drumMfg: 0,
        totalMfg: 0,
        hubProfit: 0,
        drumProfit: 0,
        profit: 0,
      },
    }
  );

  for (const key of ["hubKg", "drumKg", "totalKg"]) {
    totals[key] = roundKg(totals[key]);
  }
  totals.salesman.hubKg = roundKg(totals.salesman.hubKg);
  totals.salesman.drumKg = roundKg(totals.salesman.drumKg);
  totals.salesman.totalKg = roundKg(totals.salesman.totalKg);
  totals.direct.hubKg = roundKg(totals.direct.hubKg);
  totals.direct.drumKg = roundKg(totals.direct.drumKg);
  totals.direct.totalKg = roundKg(totals.direct.totalKg);
  for (const bucket of ["salesman", "direct", null]) {
    const t = bucket ? totals[bucket] : totals;
    t.hubQty = Math.round(t.hubQty || 0);
    t.drumQty = Math.round(t.drumQty || 0);
    t.totalQty = Math.round(t.totalQty || 0);
  }
  for (const key of [
    "hubSale",
    "drumSale",
    "totalSale",
    "hubMfg",
    "drumMfg",
    "totalMfg",
    "hubProfit",
    "drumProfit",
    "profit",
  ]) {
    totals[key] = roundMoney(totals[key]);
  }
  for (const bucket of ["salesman", "direct"]) {
    for (const key of [
      "hubSale",
      "drumSale",
      "totalSale",
      "hubMfg",
      "drumMfg",
      "totalMfg",
      "hubProfit",
      "drumProfit",
      "profit",
    ]) {
      totals[bucket][key] = roundMoney(totals[bucket][key]);
    }
    totals[bucket].hubKg = roundKg(totals[bucket].hubKg);
    totals[bucket].drumKg = roundKg(totals[bucket].drumKg);
    totals[bucket].totalKg = roundKg(totals[bucket].totalKg);
    totals[bucket].avgSalePerKg =
      totals[bucket].totalKg > 0
        ? roundMoney(totals[bucket].totalSale / totals[bucket].totalKg)
        : null;
    totals[bucket].avgMfgPerKg =
      totals[bucket].totalKg > 0
        ? roundMoney(totals[bucket].totalMfg / totals[bucket].totalKg)
        : null;
    totals[bucket].hubProfitPerKg =
      totals[bucket].hubKg > 0
        ? roundMoney(totals[bucket].hubProfit / totals[bucket].hubKg)
        : null;
    totals[bucket].drumProfitPerKg =
      totals[bucket].drumKg > 0
        ? roundMoney(totals[bucket].drumProfit / totals[bucket].drumKg)
        : null;
    totals[bucket].profitPerKg =
      totals[bucket].totalKg > 0
        ? roundMoney(totals[bucket].profit / totals[bucket].totalKg)
        : null;
  }
  totals.avgSalePerKg =
    totals.totalKg > 0 ? roundMoney(totals.totalSale / totals.totalKg) : null;
  totals.avgMfgPerKg =
    totals.totalKg > 0 ? roundMoney(totals.totalMfg / totals.totalKg) : null;
  totals.hubProfitPerKg =
    totals.hubKg > 0 ? roundMoney(totals.hubProfit / totals.hubKg) : null;
  totals.drumProfitPerKg =
    totals.drumKg > 0 ? roundMoney(totals.drumProfit / totals.drumKg) : null;
  totals.profitPerKg =
    totals.totalKg > 0 ? roundMoney(totals.profit / totals.totalKg) : null;

  const byGroupMap = new Map();
  for (const p of parties) {
    const gid = p.groupId || p.groupName;
    if (!byGroupMap.has(gid)) {
      byGroupMap.set(gid, {
        groupId: p.groupId,
        groupName: p.groupName,
        salesmanChannel: p.salesmanChannel,
        hubQty: 0,
        drumQty: 0,
        totalQty: 0,
        hubKg: 0,
        drumKg: 0,
        totalKg: 0,
        hubSale: 0,
        drumSale: 0,
        totalSale: 0,
        hubMfg: 0,
        drumMfg: 0,
        totalMfg: 0,
        hubProfit: 0,
        drumProfit: 0,
        profit: 0,
        partyCount: 0,
      });
    }
    const g = byGroupMap.get(gid);
    g.hubQty += p.hubQty;
    g.drumQty += p.drumQty;
    g.totalQty += p.totalQty;
    g.hubKg += p.hubKg;
    g.drumKg += p.drumKg;
    g.totalKg += p.totalKg;
    g.hubSale += p.hubSale;
    g.drumSale += p.drumSale;
    g.totalSale += p.totalSale;
    g.hubMfg += p.hubMfg;
    g.drumMfg += p.drumMfg;
    g.totalMfg += p.totalMfg;
    g.hubProfit += p.hubProfit;
    g.drumProfit += p.drumProfit;
    g.profit += p.profit;
    g.partyCount += 1;
  }

  const groups = [...byGroupMap.values()]
    .map((g) => ({
      ...g,
      hubQty: Math.round(g.hubQty),
      drumQty: Math.round(g.drumQty),
      totalQty: Math.round(g.totalQty),
      hubKg: roundKg(g.hubKg),
      drumKg: roundKg(g.drumKg),
      totalKg: roundKg(g.totalKg),
      hubSale: roundMoney(g.hubSale),
      drumSale: roundMoney(g.drumSale),
      totalSale: roundMoney(g.totalSale),
      hubMfg: roundMoney(g.hubMfg),
      drumMfg: roundMoney(g.drumMfg),
      totalMfg: roundMoney(g.totalMfg),
      hubProfit: roundMoney(g.hubProfit),
      drumProfit: roundMoney(g.drumProfit),
      profit: roundMoney(g.profit),
      hubSalePerKg: g.hubKg > 0 ? roundMoney(g.hubSale / g.hubKg) : null,
      drumSalePerKg: g.drumKg > 0 ? roundMoney(g.drumSale / g.drumKg) : null,
      avgSalePerKg: g.totalKg > 0 ? roundMoney(g.totalSale / g.totalKg) : null,
      hubMfgPerKg: g.salesmanChannel ? hubMfgSalesman : hubFactoryCostPerKg,
      drumMfgPerKg: g.salesmanChannel ? drumMfgSalesman : drumFactoryCostPerKg,
      avgMfgPerKg: g.totalKg > 0 ? roundMoney(g.totalMfg / g.totalKg) : null,
      hubProfitPerKg: g.hubKg > 0 ? roundMoney(g.hubProfit / g.hubKg) : null,
      drumProfitPerKg: g.drumKg > 0 ? roundMoney(g.drumProfit / g.drumKg) : null,
      profitPerKg: g.totalKg > 0 ? roundMoney(g.profit / g.totalKg) : null,
    }))
    .sort((a, b) => a.profit - b.profit);

  const elecBill = margin.summary?.overheadPools?.electricity || 0;
  const hubI = Number(margin.summary?.electricityIntensity?.hub) || 0.6;
  const drumI = Number(margin.summary?.electricityIntensity?.drum) || 0.4;
  const hubW = hubFinishedKg * hubI;
  const drumW = drumFinishedKg * drumI;
  const elecW = hubW + drumW;
  const elecHubShare = elecW > 0 ? (hubW / elecW) * elecBill : 0;
  const elecDrumShare = elecW > 0 ? (drumW / elecW) * elecBill : 0;

  const channelExpenseDocs = await BatchExpense.find({
    ...dateMatch("expenseDate", from, to),
    category: { $in: ["tour_expenses", "salesman_commission"] },
  })
    .populate("salesman", "name")
    .sort({ expenseDate: -1, createdAt: -1 })
    .lean();

  const channelExpenses = channelExpenseDocs.map((e) => ({
    _id: String(e._id),
    category: e.category,
    amount: roundMoney(e.amount || 0),
    expenseDate: e.expenseDate,
    notes: e.notes || "",
    title: e.title || "",
    salesmanId: e.salesman?._id ? String(e.salesman._id) : e.salesman ? String(e.salesman) : null,
    salesmanName: e.salesman?.name || null,
  }));

  const tourTotal = roundMoney(
    channelExpenses
      .filter((e) => e.category === "tour_expenses")
      .reduce((s, e) => s + e.amount, 0)
  );
  const salesmanPayTotal = roundMoney(
    channelExpenses
      .filter((e) => e.category === "salesman_commission")
      .reduce((s, e) => s + e.amount, 0)
  );

  const powerGroups = groups.filter((g) => g.salesmanChannel);
  const ikGroups = groups.filter((g) => !g.salesmanChannel);

  return {
    period: margin.period,
    rates: {
      hubFactoryCostPerKg,
      drumFactoryCostPerKg,
      hubMfgSalesman,
      drumMfgSalesman,
      salesmanPerSoldKg,
      salesmanLoad,
      salesmanSoldKg,
      noSalesmanGroups: MAIN_CHANNELS.ikEngineering.memberGroups,
    },
    mainChannels: {
      powerEngineering: {
        ...MAIN_CHANNELS.powerEngineering,
        memberGroups: powerGroups.map((g) => g.groupName),
      },
      ikEngineering: {
        ...MAIN_CHANNELS.ikEngineering,
        memberGroups: ikGroups.map((g) => g.groupName).length
          ? ikGroups.map((g) => g.groupName)
          : MAIN_CHANNELS.ikEngineering.memberGroups,
      },
    },
    channelExpenses: {
      items: channelExpenses,
      tourTotal,
      salesmanPayTotal,
      total: roundMoney(tourTotal + salesmanPayTotal),
    },
    electricity: {
      bill: roundMoney(elecBill),
      source: margin.summary?.electricityAccrual?.source || (elecBill > 0 ? "actual" : "none"),
      hubShare: roundMoney(elecHubShare),
      drumShare: roundMoney(elecDrumShare),
      hubPerKg: hubFinishedKg > 0 ? roundMoney(elecHubShare / hubFinishedKg) : null,
      drumPerKg: drumFinishedKg > 0 ? roundMoney(elecDrumShare / drumFinishedKg) : null,
    },
    totals,
    groups,
    parties,
  };
}

const FORCED_COMMON_EXPENSE = new Set([
  "electricity",
  "taxes",
  "paint",
  "lpg_gas",
  "petrol",
  "tools",
  "machine",
  "repairs",
]);

function toDateInput(d) {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

/** Split [from, to] into calendar-month segments clamped to the range. */
function calendarMonthSegments(from, to) {
  const segments = [];
  let cursor = new Date(from.getFullYear(), from.getMonth(), 1, 0, 0, 0, 0);
  const end = to;
  while (cursor <= end) {
    const monthStart = new Date(cursor.getFullYear(), cursor.getMonth(), 1, 0, 0, 0, 0);
    const monthEnd = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0, 23, 59, 59, 999);
    const segFrom = monthStart < from ? new Date(from) : monthStart;
    const segTo = monthEnd > to ? new Date(to) : monthEnd;
    if (segFrom <= segTo) {
      segments.push({ from: segFrom, to: segTo });
    }
    cursor = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1, 0, 0, 0, 0);
  }
  return segments;
}

function previousMonthWindow(from, dateFromStr) {
  // Prefer YYYY-MM-DD from the query so "previous month" is calendar-stable across timezones.
  const raw =
    typeof dateFromStr === "string" && /^\d{4}-\d{2}-\d{2}/.test(dateFromStr)
      ? dateFromStr.slice(0, 10)
      : toDateInput(from);
  const [yStr, mStr] = raw.split("-");
  const y = Number(yStr);
  const m = Number(mStr); // 1-12
  const prevY = m === 1 ? y - 1 : y;
  const prevM = m === 1 ? 12 : m - 1;
  const prevFrom = new Date(prevY, prevM - 1, 1, 0, 0, 0, 0);
  const prevTo = new Date(prevY, prevM, 0, 23, 59, 59, 999);
  return { from: prevFrom, to: prevTo };
}

function electricityIntensityWeight(hubKg, drumKg, hubIntensity, drumIntensity) {
  return (hubKg || 0) * (hubIntensity || 0) + (drumKg || 0) * (drumIntensity || 0);
}

async function sumElectricityInRange(from, to) {
  return memo(`finance:electricity:${from ? new Date(from).getTime() : ""}:${to ? new Date(to).getTime() : ""}`, () =>
    computeElectricityInRange(from, to)
  );
}

async function computeElectricityInRange(from, to) {
  const rows = await BatchExpense.aggregate([
    {
      $match: {
        category: "electricity",
        ...dateMatch("expenseDate", from, to),
      },
    },
    {
      $group: {
        _id: null,
        amount: { $sum: "$amount" },
        units: { $sum: { $ifNull: ["$quantity", 0] } },
      },
    },
  ]);
  return {
    amount: roundMoney(rows[0]?.amount || 0),
    units: roundKg(rows[0]?.units || 0),
  };
}

/**
 * Finished hub/drum kg for a window — same net-material rule as production margin.
 *
 * Memoised per request. The electricity accrual asks for the same month windows
 * from several places (current segment, previous-month fallback, per-segment
 * range resolution), and each call previously re-read every batch in the window
 * plus its products.
 */
async function getFamilyFinishedKg(from, to) {
  return memo(`finance:familyFinishedKg:${from ? new Date(from).getTime() : ""}:${to ? new Date(to).getTime() : ""}`, () =>
    computeFamilyFinishedKg(from, to)
  );
}

async function computeFamilyFinishedKg(from, to) {
  const Product = require("../products/product.model");
  const batches = await ProductionBatch.find({
    status: { $ne: "cancelled" },
    ...dateMatch("productionDate", from, to),
  })
    .populate("outputs.product", "family weightKg")
    .populate("outputProgress.product", "family weightKg")
    .populate("product", "family weightKg")
    .lean();

  const byProductMap = new Map();

  function ensureRow(pid, family) {
    let row = byProductMap.get(pid);
    if (!row) {
      row = { productId: pid, family: family || "hub", pieces: 0, scrapKg: 0, daigKg: 0, wasteKg: 0 };
      byProductMap.set(pid, row);
    }
    return row;
  }

  for (const b of batches) {
    let batchScrapKg = 0;
    let batchDaigKg = 0;
    if (Array.isArray(b.inputs) && b.inputs.length) {
      for (const inp of b.inputs) {
        const qty = inp.quantityKg || 0;
        if (inp.materialType === "daig") batchDaigKg += qty;
        else if (inp.materialType === "scrap" || !inp.materialType) batchScrapKg += qty;
      }
    } else {
      batchScrapKg = Math.max(0, (b.inputScrapKg || 0) - (b.returnedScrapKg || 0));
    }
    const batchWasteKg = b.furnaceWasteKg || b.materialLossKg || 0;

    const pieceLines = [];
    if (Array.isArray(b.outputProgress) && b.outputProgress.length) {
      for (const p of b.outputProgress) {
        const fin = p.finishedQty || p.goodAfterTurning || 0;
        if (fin <= 0) continue;
        const pid = String(p.product?._id || p.product || "");
        if (!pid) continue;
        const prodObj = typeof p.product === "object" ? p.product : null;
        pieceLines.push({
          productId: pid,
          quantity: fin,
          family: prodObj?.family || b.family || "hub",
        });
      }
    } else if (Array.isArray(b.outputs) && b.outputs.length) {
      for (const out of b.outputs) {
        const qty = out.quantity || 0;
        if (qty <= 0) continue;
        const pid = String(out.product?._id || out.product || "");
        if (!pid) continue;
        const prodObj = typeof out.product === "object" ? out.product : null;
        pieceLines.push({
          productId: pid,
          quantity: qty,
          family: prodObj?.family || out.family || b.family || "hub",
        });
      }
    } else {
      const legacyPid = String(b.product?._id || b.product || "");
      const qty = b.goodUnits || 0;
      if (legacyPid && qty > 0) {
        const prodObj = typeof b.product === "object" ? b.product : null;
        pieceLines.push({
          productId: legacyPid,
          quantity: qty,
          family: prodObj?.family || b.family || "hub",
        });
      }
    }

    const batchFinished = pieceLines.reduce((s, l) => s + l.quantity, 0);
    for (const line of pieceLines) {
      const row = ensureRow(line.productId, line.family);
      row.pieces += line.quantity;
      if (batchFinished > 0) {
        const share = line.quantity / batchFinished;
        row.scrapKg = roundKg(row.scrapKg + batchScrapKg * share);
        row.daigKg = roundKg(row.daigKg + batchDaigKg * share);
        row.wasteKg = roundKg(row.wasteKg + batchWasteKg * share);
      }
    }
  }

  const productIds = [...byProductMap.keys()].filter(Boolean);
  const products = productIds.length
    ? await Product.find({ _id: { $in: productIds } })
        .select("family weightKg")
        .lean()
    : [];
  const productMap = Object.fromEntries(products.map((p) => [String(p._id), p]));

  let hubFinishedKg = 0;
  let drumFinishedKg = 0;
  for (const row of byProductMap.values()) {
    const prod = productMap[row.productId];
    if (prod?.family) row.family = prod.family;
    const fromBatchKg = roundKg(
      Math.max(0, (row.scrapKg || 0) + (row.daigKg || 0) - (row.wasteKg || 0))
    );
    let finishedKg;
    if (fromBatchKg > 0 && row.pieces > 0) {
      finishedKg = fromBatchKg;
    } else {
      const weightKg = Number(prod?.weightKg) || 0;
      finishedKg = roundKg(weightKg * (row.pieces || 0));
    }
    if ((row.family || "hub") === "drum") drumFinishedKg += finishedKg;
    else hubFinishedKg += finishedKg;
  }

  return {
    hubFinishedKg: roundKg(hubFinishedKg),
    drumFinishedKg: roundKg(drumFinishedKg),
  };
}

/**
 * If the period has a real electricity bill, use it.
 * Otherwise accrue from the most recent prior month that has both a bill and production:
 * rate = priorBill / priorIntensityWeight, estimate = rate × currentIntensityWeight.
 */
async function resolveElectricityAccrual({
  actualAmount,
  currentWeight,
  hubIntensity,
  drumIntensity,
  periodFrom,
  dateFromStr,
  maxLookbackMonths = 3,
}) {
  const actual = roundMoney(actualAmount || 0);
  if (actual > 0) {
    return {
      amount: actual,
      source: "actual",
      actualBill: actual,
      estimate: null,
    };
  }
  if (!(currentWeight > 0)) {
    return { amount: 0, source: "none", actualBill: 0, estimate: null };
  }

  let window = previousMonthWindow(periodFrom, dateFromStr);
  for (let i = 0; i < maxLookbackMonths; i++) {
    const [bill, kg] = await Promise.all([
      sumElectricityInRange(window.from, window.to),
      getFamilyFinishedKg(window.from, window.to),
    ]);
    const priorWeight = electricityIntensityWeight(
      kg.hubFinishedKg,
      kg.drumFinishedKg,
      hubIntensity,
      drumIntensity
    );
    if (bill.amount > 0 && priorWeight > 0) {
      const ratePerWeightedKg = bill.amount / priorWeight;
      const estimatedAmount = roundMoney(ratePerWeightedKg * currentWeight);
      const unitPrice = bill.units > 0 ? bill.amount / bill.units : null;
      // Units attributed by intensity split, then ÷ finished kg → units/kg for each line.
      const hubUnitsPerKg =
        kg.hubFinishedKg > 0
          ? roundKg(((hubIntensity || 0) * (bill.units || 0)) / priorWeight)
          : null;
      const drumUnitsPerKg =
        kg.drumFinishedKg > 0
          ? roundKg(((drumIntensity || 0) * (bill.units || 0)) / priorWeight)
          : null;
      const hubCostPerKg =
        kg.hubFinishedKg > 0
          ? roundMoney(((hubIntensity || 0) * bill.amount) / priorWeight)
          : null;
      const drumCostPerKg =
        kg.drumFinishedKg > 0
          ? roundMoney(((drumIntensity || 0) * bill.amount) / priorWeight)
          : null;
      return {
        amount: estimatedAmount,
        source: "estimated",
        actualBill: 0,
        estimate: {
          priorFrom: window.from,
          priorTo: window.to,
          priorBill: roundMoney(bill.amount),
          priorUnits: bill.units,
          priorHubKg: kg.hubFinishedKg,
          priorDrumKg: kg.drumFinishedKg,
          priorWeight: roundKg(priorWeight),
          ratePerWeightedKg: roundMoney(ratePerWeightedKg),
          currentWeight: roundKg(currentWeight),
          unitPrice: unitPrice != null ? roundMoney(unitPrice) : null,
          hubUnitsPerKg,
          drumUnitsPerKg,
          hubCostPerKg,
          drumCostPerKg,
          hubIntensity: hubIntensity || 0,
          drumIntensity: drumIntensity || 0,
        },
      };
    }
    window = previousMonthWindow(window.from, toDateInput(window.from));
  }

  return { amount: 0, source: "none", actualBill: 0, estimate: null };
}

/**
 * Resolve electricity month-by-month inside [from, to].
 * A bill in September must not suppress October's accrual estimate.
 */
async function resolveElectricityAccrualForRange({
  from,
  to,
  hubIntensity,
  drumIntensity,
}) {
  const segments = calendarMonthSegments(from, to);
  let amount = 0;
  let actualBill = 0;
  let anyActual = false;
  let anyEstimated = false;
  let lastEstimate = null;

  // Resolve every segment concurrently, then fold them below in the original
  // order so the running rounded total and `lastEstimate` are unchanged.
  const resolvedSegments = await mapWithConcurrency(
    segments,
    SEGMENT_CONCURRENCY,
    async (seg) => {
      const [bill, kg] = await Promise.all([
        sumElectricityInRange(seg.from, seg.to),
        getFamilyFinishedKg(seg.from, seg.to),
      ]);
      const weight = electricityIntensityWeight(
        kg.hubFinishedKg,
        kg.drumFinishedKg,
        hubIntensity,
        drumIntensity
      );
      return resolveElectricityAccrual({
        actualAmount: bill.amount,
        currentWeight: weight,
        hubIntensity,
        drumIntensity,
        periodFrom: seg.from,
        dateFromStr: toDateInput(seg.from),
      });
    }
  );

  for (const resolved of resolvedSegments) {
    amount = roundMoney(amount + (resolved.amount || 0));
    actualBill = roundMoney(actualBill + (resolved.actualBill || 0));
    if (resolved.source === "actual") anyActual = true;
    if (resolved.source === "estimated") {
      anyEstimated = true;
      lastEstimate = resolved.estimate;
    }
  }

  const source =
    anyActual && anyEstimated
      ? "mixed"
      : anyActual
        ? "actual"
        : anyEstimated
          ? "estimated"
          : "none";

  return {
    amount: roundMoney(amount),
    source,
    actualBill: roundMoney(actualBill),
    estimate: lastEstimate,
  };
}

async function collectEditableChargeLines(from, to) {
  const settingsService = require("../settings/settings.service");
  const { EXPENSE_CATEGORIES: expenseCats } = require("../domain/mfg.constants");
  const categoryLabel = Object.fromEntries(expenseCats.map((c) => [c.id, c.label]));
  const salaryBounds = await settingsService.resolveSalaryBounds(from, to);
  const expenseMatch = settingsService.expenseMatchWithSalaryWindow(
    from,
    to,
    salaryBounds.from,
    salaryBounds.to
  );

  const expenseByScopeCategory = await BatchExpense.aggregate([
    { $match: expenseMatch },
    {
      $lookup: {
        from: "workers",
        localField: "worker",
        foreignField: "_id",
        as: "_worker",
      },
    },
    {
      $addFields: {
        effectiveScope: {
          $let: {
            vars: {
              expenseScope: "$scope",
              workerScope: { $arrayElemAt: ["$_worker.scope", 0] },
            },
            in: {
              $cond: [
                {
                  $in: [
                    "$category",
                    [
                      "electricity",
                      "taxes",
                      "paint",
                      "lpg_gas",
                      "petrol",
                      "tools",
                      "machine",
                      "repairs",
                    ],
                  ],
                },
                "common",
                {
                  $cond: [
                    { $in: ["$$expenseScope", ["hub", "drum", "common"]] },
                    "$$expenseScope",
                    {
                      $cond: [
                        { $in: ["$$workerScope", ["hub", "drum", "common"]] },
                        "$$workerScope",
                        "common",
                      ],
                    },
                  ],
                },
              ],
            },
          },
        },
      },
    },
    {
      $group: {
        _id: {
          scope: "$effectiveScope",
          category: "$category",
        },
        amount: { $sum: "$amount" },
      },
    },
  ]);

  const salaryPools = { hub: 0, drum: 0, common: 0 };
  const salaryByWorker = await BatchExpense.aggregate([
    {
      $match: {
        ...expenseMatch,
        category: "fixed_salary",
      },
    },
    {
      $lookup: {
        from: "workers",
        localField: "worker",
        foreignField: "_id",
        as: "_worker",
      },
    },
    {
      $addFields: {
        effectiveScope: {
          $let: {
            vars: {
              expenseScope: "$scope",
              workerScope: { $arrayElemAt: ["$_worker.scope", 0] },
            },
            in: {
              $cond: [
                { $in: ["$$expenseScope", ["hub", "drum", "common"]] },
                "$$expenseScope",
                {
                  $cond: [
                    { $in: ["$$workerScope", ["hub", "drum", "common"]] },
                    "$$workerScope",
                    "common",
                  ],
                },
              ],
            },
          },
        },
        workerName: { $ifNull: [{ $arrayElemAt: ["$_worker.name", 0] }, ""] },
      },
    },
    {
      $group: {
        _id: { name: "$workerName", scope: "$effectiveScope" },
        amount: { $sum: "$amount" },
      },
    },
  ]);

  for (const row of salaryByWorker) {
    const amount = row.amount || 0;
    if (!(amount > 0)) continue;
    const name = row._id?.name || "";
    const scope =
      row._id?.scope === "hub" || row._id?.scope === "drum" ? row._id.scope : "common";

    if (isJavedWarma(name)) {
      const toHub = roundMoney(amount * JAVED_HUB_SHARE);
      const toDrum = roundMoney(amount - toHub);
      salaryPools.hub = roundMoney(salaryPools.hub + toHub);
      salaryPools.drum = roundMoney(salaryPools.drum + toDrum);
      continue;
    }
    if (isCommonSalaryWorkerName(name)) {
      salaryPools.common = roundMoney(salaryPools.common + amount);
      continue;
    }
    if (scope === "hub") {
      salaryPools.hub = roundMoney(salaryPools.hub + amount);
      continue;
    }
    if (scope === "drum") {
      salaryPools.drum = roundMoney(salaryPools.drum + amount);
      continue;
    }
    salaryPools.common = roundMoney(salaryPools.common + amount);
  }

  let electricity = 0;
  let salesmanLoad = 0;
  const categoryPools = {};
  for (const row of expenseByScopeCategory) {
    const scope =
      row._id?.scope === "hub" || row._id?.scope === "drum" ? row._id.scope : "common";
    const category = row._id?.category || "";
    const amount = row.amount || 0;
    if (!(amount > 0)) continue;
    if (category === "fixed_salary") continue;
    if (category === "salesman_commission" || category === "tour_expenses") {
      salesmanLoad = roundMoney(salesmanLoad + amount);
      continue;
    }
    if (category === "electricity") {
      electricity = roundMoney(electricity + amount);
      continue;
    }
    const key = category === "petrol" ? "other" : category;
    if (!categoryPools[key]) categoryPools[key] = { hub: 0, drum: 0, common: 0 };
    const bucket = FORCED_COMMON_EXPENSE.has(category) ? "common" : scope;
    categoryPools[key][bucket] = roundMoney((categoryPools[key][bucket] || 0) + amount);
  }

  const lines = [];
  if (salaryPools.hub > 0) {
    lines.push({
      id: "salary_hub",
      label: "Hub salaries",
      amount: salaryPools.hub,
      allocation: "hub",
    });
  }
  if (salaryPools.drum > 0) {
    lines.push({
      id: "salary_drum",
      label: "Drum salaries",
      amount: salaryPools.drum,
      allocation: "drum",
    });
  }
  if (salaryPools.common > 0) {
    lines.push({
      id: "salary_common",
      label: "Common salaries",
      amount: salaryPools.common,
      allocation: "common",
    });
  }
  if (electricity > 0) {
    lines.push({
      id: "electricity",
      label: categoryLabel.electricity || "Electricity",
      amount: electricity,
      allocation: "electricity",
    });
  }
  for (const [category, pools] of Object.entries(categoryPools)) {
    const total = roundMoney((pools.hub || 0) + (pools.drum || 0) + (pools.common || 0));
    if (!(total > 0)) continue;
    let allocation = "common";
    if ((pools.hub || 0) > 0 && !(pools.drum || 0) && !(pools.common || 0)) allocation = "hub";
    else if ((pools.drum || 0) > 0 && !(pools.hub || 0) && !(pools.common || 0)) {
      allocation = "drum";
    }
    lines.push({
      id: category,
      label: categoryLabel[category] || category,
      amount: total,
      allocation,
    });
  }
  if (salesmanLoad > 0) {
    lines.push({
      id: "tour_salesman",
      label: "Tour + salesman",
      amount: salesmanLoad,
      allocation: "salesman",
    });
  }

  lines.sort((a, b) => a.label.localeCompare(b.label));
  return lines;
}

function materialPerKgFromMargin(margin, family) {
  const fam = margin?.byFamily?.[family];
  const cost = Number(fam?.materialCost) || 0;
  const kg = Number(fam?.finishedKg) || 0;
  if (!(cost > 0) || !(kg > 0)) return null;
  return roundMoney(cost / kg);
}

/** Raw material lines as totals against current finished kg (rate × current kg). */
function materialChargeLinesForCurrentKg(seedMargin, fallbackMargin, hubKg, drumKg) {
  const lines = [];
  for (const fam of ["hub", "drum"]) {
    const currentKg = fam === "drum" ? drumKg : hubKg;
    const seedRate = materialPerKgFromMargin(seedMargin, fam);
    const fallbackRate = materialPerKgFromMargin(fallbackMargin, fam);
    const rate = seedRate != null && seedRate > 0 ? seedRate : fallbackRate;
    const amount =
      rate != null && currentKg > 0
        ? roundMoney(rate * currentKg)
        : roundMoney(fallbackMargin?.byFamily?.[fam]?.materialCost || 0);
    if (!(amount > 0) && !(rate > 0)) continue;
    lines.push({
      id: fam === "drum" ? "material_drum" : "material_hub",
      label: fam === "drum" ? "Raw material (Drum)" : "Raw material (Hub)",
      amount: amount > 0 ? amount : roundMoney((rate || 0) * currentKg),
      allocation: fam === "drum" ? "material_drum" : "material_hub",
    });
  }
  return lines;
}

function materialChargeLinesFromMargin(margin) {
  return materialChargeLinesForCurrentKg(
    margin,
    margin,
    margin?.byFamily?.hub?.finishedKg || 0,
    margin?.byFamily?.drum?.finishedKg || 0
  );
}

function mergeChargeLineCatalog(actualLines, previousLines) {
  const always = [
    { id: "material_hub", label: "Raw material (Hub)", allocation: "material_hub" },
    { id: "material_drum", label: "Raw material (Drum)", allocation: "material_drum" },
    { id: "salary_hub", label: "Hub salaries", allocation: "hub" },
    { id: "salary_drum", label: "Drum salaries", allocation: "drum" },
    { id: "salary_common", label: "Common salaries", allocation: "common" },
    { id: "electricity", label: "Electricity", allocation: "electricity" },
    { id: "tour_salesman", label: "Tour + salesman", allocation: "salesman" },
  ];
  const map = new Map();
  for (const line of [...always, ...actualLines, ...previousLines]) {
    if (!map.has(line.id)) {
      map.set(line.id, {
        id: line.id,
        label: line.label,
        allocation: line.allocation,
        amount: 0,
      });
    } else {
      const row = map.get(line.id);
      row.label = line.label || row.label;
      row.allocation = line.allocation || row.allocation;
    }
  }
  const previousById = new Map(previousLines.map((l) => [l.id, l]));
  const actualById = new Map(actualLines.map((l) => [l.id, l]));
  let usedPrevious = 0;
  let usedActual = 0;
  for (const [id, row] of map.entries()) {
    const prev = previousById.get(id);
    const act = actualById.get(id);
    const prevAmount = roundMoney(prev?.amount || 0);
    const actAmount = roundMoney(act?.amount || 0);
    const isMaterial = id === "material_hub" || id === "material_drum";
    // Material always prefers this period's actual rate (never junk previous-month rates).
    if (isMaterial) {
      if (actAmount > 0) {
        row.amount = actAmount;
        usedActual += 1;
      } else if (prevAmount > 0) {
        row.amount = prevAmount;
        usedPrevious += 1;
      } else {
        row.amount = 0;
      }
    } else if (prevAmount > 0) {
      row.amount = prevAmount;
      usedPrevious += 1;
    } else if (actAmount > 0) {
      row.amount = actAmount;
      usedActual += 1;
    } else {
      row.amount = 0;
    }
    if (prev?.label) row.label = prev.label;
    else if (act?.label) row.label = act.label;
    if (prev?.allocation) row.allocation = prev.allocation;
    else if (act?.allocation) row.allocation = act.allocation;
  }
  return {
    lines: sortChargeLines([...map.values()]),
    seedSource: usedPrevious > 0 && usedActual === 0 ? "previous" : usedPrevious > 0 ? "previous" : "actual",
  };
}

/** Hub material → Drum material → Electricity → everything else (A–Z). */
function sortChargeLines(lines) {
  const rank = (id) => {
    if (id === "material_hub") return 0;
    if (id === "material_drum") return 1;
    if (id === "electricity") return 2;
    return 3;
  };
  return [...lines].sort((a, b) => {
    const ra = rank(a.id);
    const rb = rank(b.id);
    if (ra !== rb) return ra - rb;
    return a.label.localeCompare(b.label);
  });
}

function computeRatesFromChargeLines({
  lines,
  hubFinishedKg,
  drumFinishedKg,
  materialHubPerKg,
  materialDrumPerKg,
  salesmanSoldKg,
  electricityHubIntensity = 0.6,
  electricityDrumIntensity = 0.4,
}) {
  const hubKg = hubFinishedKg || 0;
  const drumKg = drumFinishedKg || 0;
  const allKg = roundKg(hubKg + drumKg);
  const ELECTRICITY_HUB_INTENSITY = Number(electricityHubIntensity) || 0.6;
  const ELECTRICITY_DRUM_INTENSITY = Number(electricityDrumIntensity) || 0.4;
  const electricityWeightTotal =
    hubKg * ELECTRICITY_HUB_INTENSITY + drumKg * ELECTRICITY_DRUM_INTENSITY;

  let hubOverhead = 0;
  let drumOverhead = 0;
  let materialHubAmount = null;
  let materialDrumAmount = null;
  let salesmanLoad = 0;
  const breakdown = [];

  for (const line of lines) {
    const amount = roundMoney(Number(line.amount) || 0);
    if (!(amount > 0) && line.allocation !== "salesman") continue;

    if (line.allocation === "salesman") {
      salesmanLoad = roundMoney(salesmanLoad + amount);
      breakdown.push({
        id: line.id,
        label: line.label,
        amount,
        hubPerKg: null,
        drumPerKg: null,
      });
      continue;
    }

    if (line.allocation === "material_hub") {
      materialHubAmount = amount;
      breakdown.push({
        id: line.id,
        label: line.label,
        amount,
        hubPerKg: hubKg > 0 ? roundMoney(amount / hubKg) : null,
        drumPerKg: null,
      });
      continue;
    }

    if (line.allocation === "material_drum") {
      materialDrumAmount = amount;
      breakdown.push({
        id: line.id,
        label: line.label,
        amount,
        hubPerKg: null,
        drumPerKg: drumKg > 0 ? roundMoney(amount / drumKg) : null,
      });
      continue;
    }

    let hubShare = 0;
    let drumShare = 0;
    if (line.allocation === "hub") {
      hubShare = amount;
    } else if (line.allocation === "drum") {
      drumShare = amount;
    } else if (line.allocation === "electricity") {
      if (electricityWeightTotal > 0) {
        hubShare = ((hubKg * ELECTRICITY_HUB_INTENSITY) / electricityWeightTotal) * amount;
        drumShare = ((drumKg * ELECTRICITY_DRUM_INTENSITY) / electricityWeightTotal) * amount;
      }
    } else {
      if (allKg > 0) {
        hubShare = (hubKg / allKg) * amount;
        drumShare = (drumKg / allKg) * amount;
      }
    }

    hubOverhead += hubShare;
    drumOverhead += drumShare;
    breakdown.push({
      id: line.id,
      label: line.label,
      amount,
      hubPerKg: hubKg > 0 ? roundMoney(hubShare / hubKg) : null,
      drumPerKg: drumKg > 0 ? roundMoney(drumShare / drumKg) : null,
    });
  }

  const matHubPerKg =
    materialHubAmount != null
      ? hubKg > 0
        ? roundMoney(materialHubAmount / hubKg)
        : null
      : materialHubPerKg != null
        ? roundMoney(materialHubPerKg)
        : null;
  const matDrumPerKg =
    materialDrumAmount != null
      ? drumKg > 0
        ? roundMoney(materialDrumAmount / drumKg)
        : null
      : materialDrumPerKg != null
        ? roundMoney(materialDrumPerKg)
        : null;

  const factoryHubPerKg =
    hubKg > 0 ? roundMoney((matHubPerKg || 0) + hubOverhead / hubKg) : null;
  const factoryDrumPerKg =
    drumKg > 0 ? roundMoney((matDrumPerKg || 0) + drumOverhead / drumKg) : null;
  const salesmanAddOnPerKg =
    salesmanLoad > 0
      ? salesmanSoldKg > 0
        ? roundMoney(salesmanLoad / salesmanSoldKg)
        : allKg > 0
          ? roundMoney(salesmanLoad / allKg)
          : 0
      : 0;
  const peHubPerKg =
    factoryHubPerKg != null ? roundMoney(factoryHubPerKg + salesmanAddOnPerKg) : null;
  const peDrumPerKg =
    factoryDrumPerKg != null ? roundMoney(factoryDrumPerKg + salesmanAddOnPerKg) : null;

  const materialHubTotal =
    materialHubAmount != null
      ? materialHubAmount
      : matHubPerKg != null
        ? matHubPerKg * hubKg
        : 0;
  const materialDrumTotal =
    materialDrumAmount != null
      ? materialDrumAmount
      : matDrumPerKg != null
        ? matDrumPerKg * drumKg
        : 0;

  const overallFactoryPerKg =
    allKg > 0
      ? roundMoney((materialHubTotal + materialDrumTotal + hubOverhead + drumOverhead) / allKg)
      : null;

  return {
    materialHubPerKg: matHubPerKg,
    materialDrumPerKg: matDrumPerKg,
    factoryHubPerKg,
    factoryDrumPerKg,
    overallPerKg: overallFactoryPerKg,
    salesmanLoad: roundMoney(salesmanLoad),
    salesmanAddOnPerKg,
    peHubPerKg,
    peDrumPerKg,
    breakdown,
  };
}

async function getChargesCalculator(query = {}) {
  const { from, to } = periodBounds(query);
  const prev = previousMonthWindow(from, query.dateFrom);
  const margin = await getProductionMargin(query);
  const hubFinishedKg = margin.byFamily?.hub?.finishedKg || 0;
  const drumFinishedKg = margin.byFamily?.drum?.finishedKg || 0;
  const materialHubPerKg =
    margin.channelManufacture?.ikEngineering?.hub?.materialPerKg ?? null;
  const materialDrumPerKg =
    margin.channelManufacture?.ikEngineering?.drum?.materialPerKg ?? null;
  const salesmanSoldKg =
    margin.channelManufacture?.powerEngineering?.salesmanSoldKg ||
    (await getSalesmanSoldKg(from, to));

  // Raw material always seeds from THIS period's rate/kg (× current finished kg).
  // Previous empty months often have tiny/junk material rates (e.g. 0.11) that should not
  // replace actual Hub/Drum rates like 165.19 / 169.99. Other charges still seed from previous month.
  const actualMaterialLines = materialChargeLinesForCurrentKg(
    margin,
    margin,
    hubFinishedKg,
    drumFinishedKg
  );

  const actualLines = sortChargeLines([
    ...actualMaterialLines,
    ...(await collectEditableChargeLines(from, to)),
  ]);
  const previousRaw = [
    ...actualMaterialLines,
    ...(await collectEditableChargeLines(prev.from, prev.to)),
  ];
  const { lines: previousLines, seedSource } = mergeChargeLineCatalog(
    actualLines,
    previousRaw
  );

  const ctx = {
    hubFinishedKg,
    drumFinishedKg,
    materialHubPerKg,
    materialDrumPerKg,
    salesmanSoldKg,
    electricityHubIntensity: margin.summary?.electricityIntensity?.hub ?? 0.6,
    electricityDrumIntensity: margin.summary?.electricityIntensity?.drum ?? 0.4,
  };

  return {
    period: {
      dateFrom: toDateInput(from),
      dateTo: toDateInput(to),
    },
    previousPeriod: {
      dateFrom: toDateInput(prev.from),
      dateTo: toDateInput(prev.to),
    },
    seedSource,
    hubFinishedKg,
    drumFinishedKg,
    salesmanSoldKg,
    materialHubPerKg,
    materialDrumPerKg,
    actual: {
      lines: actualLines,
      rates: computeRatesFromChargeLines({ lines: actualLines, ...ctx }),
    },
    previous: {
      lines: previousLines,
      rates: computeRatesFromChargeLines({ lines: previousLines, ...ctx }),
    },
  };
}

async function previewChargesCalculator(body = {}) {
  const query = { dateFrom: body.dateFrom, dateTo: body.dateTo };
  const baseline = await getChargesCalculator(query);
  const overrides = body.overrides && typeof body.overrides === "object" ? body.overrides : {};
  const seedLines = baseline.previous.lines.length
    ? baseline.previous.lines
    : baseline.actual.lines;

  const lines = sortChargeLines(
    seedLines.map((line) => {
      const raw = overrides[line.id];
      const amount =
        raw === undefined || raw === null || raw === ""
          ? line.amount
          : Number(raw);
      return {
        ...line,
        amount: Number.isFinite(amount) ? roundMoney(Math.max(0, amount)) : 0,
      };
    })
  );

  const rates = computeRatesFromChargeLines({
    lines,
    hubFinishedKg: baseline.hubFinishedKg,
    drumFinishedKg: baseline.drumFinishedKg,
    materialHubPerKg: baseline.materialHubPerKg,
    materialDrumPerKg: baseline.materialDrumPerKg,
    salesmanSoldKg: baseline.salesmanSoldKg,
  });

  return {
    period: baseline.period,
    previousPeriod: baseline.previousPeriod,
    hubFinishedKg: baseline.hubFinishedKg,
    drumFinishedKg: baseline.drumFinishedKg,
    salesmanSoldKg: baseline.salesmanSoldKg,
    materialHubPerKg: baseline.materialHubPerKg,
    materialDrumPerKg: baseline.materialDrumPerKg,
    actual: baseline.actual,
    assumption: { lines, rates },
  };
}

async function getCastingRates(query = {}) {
  const { splitCastingKhrad } = require("./casting-khrad");
  const margin = await getProductionMargin(query);
  const ik = margin.channelManufacture?.ikEngineering;
  const hub = splitCastingKhrad(ik?.hub, "hub");
  const drum = splitCastingKhrad(ik?.drum, "drum");
  return {
    period: margin.period,
    hub: {
      castingPerKg: hub.castingPerKg,
      khradPerKg: hub.khradPerKg,
    },
    drum: {
      castingPerKg: drum.castingPerKg,
      khradPerKg: drum.khradPerKg,
    },
  };
}

module.exports = {
  createEntry,
  listEntries,
  removeEntry,
  getOverview,
  getMonthly,
  getYearProgress,
  getCustomerRevenue,
  getSupplierExpenses,
  getProductProfitability,
  getManufacturingAnalysis,
  getExpenseBreakdown,
  getProductionMargin,
  getPartySalesMargin,
  getChargesCalculator,
  previewChargesCalculator,
  getCastingRates,
  EXPENSE_CATEGORIES,
};
