/**
 * Read-only copilot tools.
 *
 * These run the moment the model asks for them — they cannot change anything,
 * so there is no confirmation step. Each one returns a *compact summary* rather
 * than the raw service payload: the model pays per token, and the finished
 * stock / receivables services return hundreds of rows that would blow the
 * context window and tell it nothing extra.
 */

const customerService = require("../customers/customer.service");
const supplierService = require("../suppliers/supplier.service");
const productService = require("../products/product.service");
const purchaseService = require("../purchases/purchase.service");
const inventoryService = require("../inventory/inventory.service");
const productionService = require("../production/production.service");
const builtyService = require("../builty/builty.service");
const reportsService = require("../reports/reports.service");
const claimService = require("../claims/claim.service");
const supplierModel = require("../suppliers/supplier.model");
const workerService = require("../workers/worker.service");
const expenseService = require("../expenses/expense.service");
const salesmanService = require("../salesmen/salesman.service");
const ledgerService = require("../ledger/ledger.service");
const purchaseService2 = require("../purchases/purchase.service");
const partyGroupService = require("../party-groups/party-group.service");
const financeService = require("../finance/finance.service");
const Builty = require("../builty/builty.model");
const ProductionBatch = require("../production/production.model");
const Warehouse = require("../inventory/warehouse.model");
const ProductModel = require("../products/product.model");
const partyPriceService = require("../party-prices/party-product-price.service");
const { SCREEN_IDS, RECORD_PAGES, RECORD_TYPES, findScreen, screenList } = require("./copilot.screens");
const { resolve, explainFailure, normalize } = require("./copilot.resolve");
const CopilotAlias = require("./copilot.alias.model");
const {
  SIMPLE_REPORTS,
  SUBJECT_REPORTS,
  CUSTOM_MODULES,
  REPORT_IDS,
  catalogueText,
} = require("./copilot.reports");

const ROWS = 15;

function money(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function kg(n) {
  return Math.round((Number(n) || 0) * 1000) / 1000;
}

/** Shared date-range properties — most read tools accept the same pair. */
const DATE_RANGE_PROPS = {
  dateFrom: { type: "string", description: "Start date, YYYY-MM-DD. Omit for all time." },
  dateTo: { type: "string", description: "End date, YYYY-MM-DD. Omit for all time." },
};

/**
 * Summary tools answer with totals only. The rows behind them are left out
 * unless the user asks, so the model has no breakdown to read out unprompted.
 */
const DETAIL_PROP = {
  detail: {
    type: "boolean",
    description:
      "Leave out for totals only. Set true when the user asks for details, a breakdown, a list, or who/which is top — every row is returned.",
  },
};

/**
 * Resolve a name argument, or return the tool_result text explaining what to
 * ask the user. Returns `{ id }` on success, `{ error }` otherwise.
 */
async function need(kind, query) {
  const result = await resolve(kind, query);
  if (!result.ok) return { error: explainFailure(result) };
  return { id: result.id, label: result.label };
}

const readTools = [
  {
    name: "search_records",
    kind: "read",
    description:
      "Free-text search across parties, suppliers, builties, purchases, production batches, products, workers, salesmen and groups. Use this when the user mentions something you cannot place, or asks 'find X'.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search term, at least 2 characters" },
      },
      required: ["query"],
    },
    async run({ query }) {
      // Spellings taught earlier are checked here too. Searching is where the
      // assistant goes when a name means nothing to it, and a name learned
      // last week is no use if only the recording tools can see it.
      const spoken = normalize(query);
      const taught = spoken
        ? await CopilotAlias.findOne({
            $or: [{ spoken }, { tight: spoken.replace(/\s+/g, "") }],
          }).lean()
        : null;

      const { results } = await reportsService.globalSearch({ q: query, limit: 6 });
      const out = {};
      if (taught) {
        out.knownAs = {
          saidAs: query,
          means: taught.targetLabel,
          kind: taught.kind,
          note: `"${query}" was recorded earlier as meaning ${taught.targetLabel}. Use that unless the user says otherwise.`,
        };
      }
      for (const [key, rows] of Object.entries(results)) {
        if (rows.length) out[key] = rows.map((r) => ({ label: r.label, meta: r.meta }));
      }
      return Object.keys(out).length ? out : { message: `Nothing found for "${query}".` };
    },
  },

  {
    name: "get_party_balance",
    kind: "read",
    description:
      "How much one party (customer) owes. Returns outstanding balance, lifetime sales, total paid and claim credit. A negative balance means the party is in credit (has overpaid).",
    input_schema: {
      type: "object",
      properties: {
        partyName: { type: "string", description: "Party name as the user said it" },
      },
      required: ["partyName"],
    },
    async run({ partyName }) {
      const found = await need("party", partyName);
      if (found.error) return found.error;
      const { customer, balance, previousPending, stats } =
        await customerService.getWithBalance(found.id);
      return {
        party: customer.name,
        city: customer.city || null,
        outstandingBalance: money(balance),
        inCredit: balance < 0 ? money(-balance) : 0,
        previousPending: money(previousPending),
        lifetimeSales: money(stats.totalSales),
        lifetimePaid: money(stats.totalPaid),
        claimCredit: money(stats.claimCredit),
        builtyCount: stats.orderCount,
      };
    },
  },

  {
    name: "get_party_ledger",
    kind: "read",
    description:
      "Recent ledger entries (invoices, payments, adjustments) for one party, newest first. Use when the user asks for a party's history or statement.",
    input_schema: {
      type: "object",
      properties: {
        partyName: { type: "string" },
        limit: { type: "number", description: `How many entries, default ${ROWS}` },
      },
      required: ["partyName"],
    },
    async run({ partyName, limit }) {
      const found = await need("party", partyName);
      if (found.error) return found.error;
      const { entries, balance, instruments } = await customerService.listLedger(found.id);
      const take = Math.min(Math.max(Number(limit) || ROWS, 1), 50);
      return {
        party: found.label,
        balance: money(balance),
        pendingInstruments: instruments
          .filter((i) => i.status === "pending")
          .map((i) => ({ kind: i.kind, amount: money(i.amount), dueDate: i.dueDate })),
        entries: entries.slice(0, take).map((e) => ({
          date: e.entryDate,
          type: e.type,
          amount: money(e.type === "adjustment" ? e.signedAmount ?? e.amount : e.amount),
          builtyNo: e.builty?.builtyNo || null,
          notes: e.notes || "",
        })),
        totalEntries: entries.length,
      };
    },
  },

  {
    name: "get_supplier_balance",
    kind: "read",
    description:
      "How much the factory owes one supplier, with lifetime purchases and payments.",
    input_schema: {
      type: "object",
      properties: { supplierName: { type: "string" } },
      required: ["supplierName"],
    },
    async run({ supplierName }) {
      const found = await need("supplier", supplierName);
      if (found.error) return found.error;
      const { supplier, balance, previousPending, stats } =
        await supplierService.getWithBalance(found.id);
      return {
        supplier: supplier.name,
        weOwe: money(balance),
        previousPending: money(previousPending),
        lifetimePurchases: money(stats.totalPurchases),
        lifetimePaid: money(stats.totalPaid),
        purchaseCount: stats.purchaseCount,
      };
    },
  },

  {
    name: "get_raw_stock",
    kind: "read",
    description:
      "Raw material stock in kg — scrap and daig — with purchased, consumed and available kg plus average purchase rate.",
    input_schema: {
      type: "object",
      properties: {
        materialType: { enum: ["scrap", "daig"], description: "Omit for both" },
      },
    },
    async run({ materialType }) {
      const stock = await purchaseService.getStock(
        materialType ? { materialType } : undefined
      );
      const shape = (s) => ({
        material: s.materialType,
        availableKg: kg(s.availableKg),
        purchasedKg: kg(s.purchasedKg),
        consumedKg: kg(s.consumedKg),
        avgRatePerKg: money(s.avgRate),
        totalSpend: money(s.totalSpend),
      });
      if (materialType) return shape(stock);
      return { scrap: shape(stock.byMaterial.scrap), daig: shape(stock.byMaterial.daig) };
    },
  },

  {
    name: "get_finished_stock",
    kind: "read",
    description:
      "Finished goods on hand, in pieces, matching the Finished goods screen. Old inventory is kept apart, as it is in the app. Returns totals by family and the biggest lines. Pass productName to ask about one product.",
    input_schema: {
      type: "object",
      properties: {
        productName: { type: "string", description: "Filter to one product" },
      },
    },
    async run({ productName }) {
      const stock = await inventoryService.getFinishedStock(
        productName ? { q: productName } : {}
      );
      const old = await Warehouse.findOne({ code: "OLD" }).select("_id").lean();
      const isOld = (i) => Boolean(old) && String(i.warehouseId) === String(old._id);
      const current = stock.items.filter((i) => !isOld(i));
      const pieces = (rows, family) =>
        kg(rows.reduce((s, i) => s + (!family || i.family === family ? i.quantity : 0), 0));
      const items = [...current]
        .sort((a, b) => b.quantity - a.quantity)
        .slice(0, ROWS)
        .map((i) => ({
          product: i.name,
          family: i.family,
          pieces: i.quantity,
          isLow: Boolean(i.isLow),
        }));
      return {
        totalPieces: pieces(current),
        hubPieces: pieces(current, "hub"),
        drumPieces: pieces(current, "drum"),
        otherPieces: pieces(current, "other"),
        oldInventoryPieces: pieces(stock.items.filter(isOld)),
        skuCount: current.length,
        saleValue: money(current.reduce((s, i) => s + (i.saleValue || 0), 0)),
        items,
        truncated: current.length > items.length ? current.length : undefined,
      };
    },
  },

  {
    name: "get_low_stock_alerts",
    kind: "read",
    description: "Products below their low-stock threshold, plus depleted raw materials.",
    input_schema: { type: "object", properties: {} },
    async run() {
      const alerts = await inventoryService.getAlerts();
      return {
        count: alerts.count,
        rawMaterials: alerts.rawMaterials,
        lowProducts: alerts.finished.slice(0, ROWS).map((i) => ({
          product: i.name,
          pieces: i.quantity,
          threshold: i.lowStockThreshold,
        })),
      };
    },
  },

  {
    name: "get_receivables",
    kind: "read",
    description:
      "Money still to collect from parties, as a running-balance khata: payments come off each party's total. With no dates this is what they owe now; with dateTo it is what they owed at the end of that date. Returns the top parties by balance.",
    input_schema: {
      type: "object",
      properties: {
        ...DATE_RANGE_PROPS,
        ...DETAIL_PROP,
        partyName: { type: "string", description: "Limit to one party" },
      },
    },
    async run({ detail, dateFrom, dateTo, partyName }) {
      let customerId;
      if (partyName) {
        const found = await need("party", partyName);
        if (found.error) return found.error;
        customerId = found.id;
      }
      const report = await reportsService.getReceivablesReport({
        dateFrom,
        dateTo,
        customerId,
      });
      return {
        period: report.period,
        totalReceivable: money(report.totals.totalReceivable),
        advanceHeld: money(report.totals.totalAdvance),
        // Only with a start date: what was already pending, then what moved in the dates.
        ...(dateFrom && {
          pendingBefore: money(report.summary.totals.opening),
          billedInPeriod: money(report.summary.totals.billed),
          receivedInPeriod: money(report.summary.totals.received),
          returnsAndDiscounts: money(report.summary.totals.credits),
        }),
        partyCount: report.totals.partyCount,
        ...(detail && {
          topParties: report.byParty
            .map((p) => ({ party: p.name, balance: money(p.balance) })),
        }),
      };
    },
  },

  {
    name: "get_payables",
    kind: "read",
    description: "Money the factory owes suppliers, with the biggest balances first.",
    input_schema: { type: "object", properties: { ...DATE_RANGE_PROPS, ...DETAIL_PROP } },
    async run({ detail, dateFrom, dateTo }) {
      const report = await reportsService.getPayablesReport({ dateFrom, dateTo });
      const rows = report.bySupplier.filter((s) => s.balance > 0).sort((a, b) => b.balance - a.balance);
      return {
        period: report.period,
        totalPayable: money(report.totals.totalPayable),
        advancePaid: money(report.totals.totalAdvance),
        ...(dateFrom && {
          pendingBefore: money(report.totals.opening),
          billedInPeriod: money(report.totals.billed),
          paidInPeriod: money(report.totals.totalPaid),
        }),
        ...(detail && {
          topSuppliers: rows
            .map((s) => ({ supplier: s.name, balance: money(s.balance) })),
        }),
      };
    },
  },

  {
    name: "list_products",
    kind: "read",
    description:
      "The product catalogue with piece weight, family and selling price. Use to check a weight or price before quoting.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Filter by name or SKU" },
        family: { enum: ["hub", "drum", "other"] },
      },
    },
    async run({ query, family }) {
      const products = await productService.list({ q: query, family, active: true });
      const rows = products.slice(0, 40).map((p) => ({
        name: p.name,
        family: p.family,
        weightKg: p.weightKg,
        pricePerKg: money(p.pricePerKg),
        sellingPrice: money(p.sellingPrice),
        standardCost: money(p.standardCost),
      }));
      return { count: products.length, products: rows };
    },
  },

  {
    name: "get_sales_summary",
    kind: "read",
    description:
      "Sales totals for a period — builty count, net sales after returns, and money received in the period, with top parties. moneyReceivedInPeriod is the answer to 'how much did we receive'. Money is never tied to a particular builty; for what a party still owes, use the receivables tool.",
    input_schema: {
      type: "object",
      properties: { ...DATE_RANGE_PROPS, ...DETAIL_PROP, partyName: { type: "string" } },
    },
    async run({ detail, dateFrom, dateTo, partyName }) {
      let customerId;
      if (partyName) {
        const found = await need("party", partyName);
        if (found.error) return found.error;
        customerId = found.id;
      }
      const report = await builtyService.getSalesReport({ dateFrom, dateTo, customerId });
      const t = report.totals || {};
      return {
        period: report.period,
        builtyCount: t.orderCount,
        netSales: money(t.totalSales),
        salesBeforeReturns: money(t.grossSales),
        returns: money(t.salesReturns),
        moneyReceivedInPeriod: money(t.moneyReceived),
        hubUnits: t.hubUnits,
        drumUnits: t.drumUnits,
        ...(detail && {
          topParties: (report.topCustomers || []).map((p) => ({
            party: p.name,
            salesBeforeReturns: money(p.totalSales),
          })),
        }),
        ...(detail && {
          builties: (report.records || []).map((r) => ({
            builtyNo: r.orderNo,
            date: r.orderDate,
            party: r.customer,
            amount: money(r.totalAmount),
          })),
        }),
      };
    },
  },

  {
    name: "get_money_received",
    kind: "read",
    description:
      "Money received from parties in a period, by the date it came in — the same as the Received report. Use for 'October mein kitna paisa aaya', 'total received', 'collection', 'what did X pay us this month'.",
    input_schema: {
      type: "object",
      properties: { ...DATE_RANGE_PROPS, ...DETAIL_PROP, partyName: { type: "string" } },
    },
    async run({ detail, dateFrom, dateTo, partyName }) {
      let customerId;
      if (partyName) {
        const found = await need("party", partyName);
        if (found.error) return found.error;
        customerId = found.id;
      }
      const report = await reportsService.getReceivedReport({ dateFrom, dateTo, customerId });
      return {
        period: report.period,
        totalReceived: money(report.totals.totalReceived),
        paymentCount: report.records.length,
        partyCount: report.byParty.length,
        ...(detail && {
          topParties: report.byParty
            .map((p) => ({ party: p.name, received: money(p.amount) })),
        }),
        ...(detail && {
          payments: report.records.map((r) => ({
            date: r.date,
            party: r.partyName,
            amount: money(r.amount),
            method: r.method,
          })),
        }),
      };
    },
  },

  {
    name: "get_money_paid",
    kind: "read",
    description:
      "Money paid to suppliers in a period, by payment date — the same as the Paid report. Includes party cheques passed on to suppliers. Salaries and other factory expenses are not in it: use get_expense_summary for those.",
    input_schema: {
      type: "object",
      properties: { ...DATE_RANGE_PROPS, ...DETAIL_PROP, supplierName: { type: "string" } },
    },
    async run({ detail, dateFrom, dateTo, supplierName }) {
      let supplierId;
      if (supplierName) {
        const found = await need("supplier", supplierName);
        if (found.error) return found.error;
        supplierId = found.id;
      }
      const report = await reportsService.getPaidReport({ dateFrom, dateTo, supplierId });
      return {
        period: report.period,
        totalPaid: money(report.totals.totalPaid),
        paymentCount: report.records.length,
        ...(detail && {
          suppliers: report.bySupplier
            .map((s) => ({ supplier: s.name, paid: money(s.amount) })),
        }),
        ...(detail && {
          payments: report.records.map((r) => ({
            date: r.date,
            supplier: r.partyName,
            amount: money(r.amount),
            method: r.method,
          })),
        }),
      };
    },
  },

  {
    name: "get_production_summary",
    kind: "read",
    description:
      "Production for a period — batches run, material consumed, pieces produced, waste.",
    input_schema: {
      type: "object",
      properties: { ...DATE_RANGE_PROPS, ...DETAIL_PROP, family: { enum: ["hub", "drum", "other"] } },
    },
    async run({ detail, dateFrom, dateTo, family }) {
      const report = await productionService.getReport({ dateFrom, dateTo, family });
      const t = report.totals || {};
      return {
        period: { from: dateFrom || null, to: dateTo || null },
        batchCount: t.batchCount,
        materialUsedKg: kg(t.netConsumedKg),
        scrapKg: kg(t.scrapKg),
        daigKg: kg(t.daigKg),
        wasteKg: kg(t.wasteKg),
        piecesProduced: t.finishedUnits ?? t.goodUnits,
        brokenUnits: t.brokenUnits,
        lossRate: t.lossRate,
        ...(detail && {
          byProduct: (report.byProduct || []).map((p) => ({
            product: p.name,
            family: p.family,
            pieces: p.finishedUnits ?? p.goodUnits ?? 0,
          })),
        }),
      };
    },
  },
  {
    name: "get_product_sales_ranking",
    kind: "read",
    description:
      "Which products sold most in a period, ranked. Returns quantity sold, revenue and average price per product. Use for 'which hub sells best', 'top selling drum', 'product wise sales'.",
    input_schema: {
      type: "object",
      properties: {
        ...DATE_RANGE_PROPS,
        family: { enum: ["hub", "drum", "other"], description: "Limit to one family" },
        sortBy: { enum: ["revenue", "quantity"], description: "Default revenue" },
        partyName: { type: "string", description: "Limit to one party" },
        limit: { type: "number" },
      },
    },
    async run({ dateFrom, dateTo, family, sortBy, partyName, limit }) {
      let customerId;
      if (partyName) {
        const found = await need("party", partyName);
        if (found.error) return found.error;
        customerId = found.id;
      }
      const report = await builtyService.getSalesReport({ dateFrom, dateTo, customerId });
      let rows = report.byProduct || [];
      if (family) rows = rows.filter((r) => r.family === family);
      const key = sortBy === "quantity" ? "quantity" : "revenue";
      rows = [...rows].sort((a, b) => (b[key] || 0) - (a[key] || 0));
      const take = Math.min(Math.max(Number(limit) || 20, 1), 60);

      return {
        period: report.period,
        rankedBy: key,
        family: family || "all",
        productCount: rows.length,
        products: rows.slice(0, take).map((r, i) => ({
          rank: i + 1,
          product: r.name,
          family: r.family,
          quantitySold: r.quantity,
          revenue: money(r.revenue),
          avgUnitPrice: money(r.avgUnitPrice),
        })),
      };
    },
  },

  {
    name: "find_builty",
    kind: "read",
    description:
      "Look up builties by number, bill number, party or date range. Use for 'show builty 2024/3', 'what did we send to X last week'.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Builty number or bill number" },
        partyName: { type: "string" },
        ...DATE_RANGE_PROPS,
        limit: { type: "number" },
      },
    },
    async run({ query, partyName, dateFrom, dateTo, limit }) {
      let customer;
      if (partyName) {
        const found = await need("party", partyName);
        if (found.error) return found.error;
        customer = found.id;
      }
      const take = Math.min(Math.max(Number(limit) || ROWS, 1), 50);
      const { rows, page } = await builtyService.listBuilties({
        q: query,
        customer,
        dateFrom,
        dateTo,
        limit: take,
      });
      return {
        total: page.total,
        showing: rows.length,
        builties: rows.map((b) => ({
          builtyNo: b.builtyNo,
          billNo: b.billNo || null,
          date: b.builtyDate,
          party: b.customer?.name || "",
          items: b.itemDetails,
          total: money(b.totalAmount),
        })),
      };
    },
  },

  {
    name: "list_claims",
    kind: "read",
    description:
      "Customer claims (returns). Shows what was claimed, the disposition, refund given and manufacturing loss.",
    input_schema: {
      type: "object",
      properties: {
        partyName: { type: "string" },
        status: { enum: ["open", "resolved", "cancelled"] },
        limit: { type: "number" },
      },
    },
    async run({ partyName, status, limit }) {
      let customer;
      if (partyName) {
        const found = await need("party", partyName);
        if (found.error) return found.error;
        customer = found.id;
      }
      const claims = await claimService.list({ customer, status });
      const take = Math.min(Math.max(Number(limit) || ROWS, 1), 40);
      return {
        total: claims.length,
        claims: claims.slice(0, take).map((c) => ({
          claimNo: c.claimNo,
          date: c.claimDate,
          party: c.customer?.name || "",
          builtyNo: c.builty?.builtyNo || null,
          status: c.status,
          refund: money(c.refundAmount),
          mfgLoss: money(c.mfgLossAmount),
          items: (c.items || []).map((i) => ({
            product: i.product?.name || "",
            quantity: i.quantity,
            disposition: i.disposition,
          })),
        })),
      };
    },
  },

  {
    name: "get_due_cheques_promises",
    kind: "read",
    description:
      "Cheques and payment promises whose date has arrived or passed and are still pending. Credit is never added automatically — these have to be received manually.",
    input_schema: { type: "object", properties: {} },
    async run() {
      const due = await customerService.listDueInstruments();
      const stillDue = (i) => (i.amount || 0) - (i.receivedAmount || 0);
      return {
        count: due.length,
        totalAmount: money(due.reduce((sum, i) => sum + stillDue(i), 0)),
        instruments: due.slice(0, 30).map((i) => ({
          party: i.customer?.name || "",
          kind: i.kind,
          amount: money(stillDue(i)),
          dueDate: i.dueDate,
          notes: i.notes || "",
        })),
      };
    },
  },

  {
    name: "list_suppliers",
    kind: "read",
    description: "Supplier list with contact details. Use to check a name or find who to buy from.",
    input_schema: {
      type: "object",
      properties: { query: { type: "string", description: "Filter by name or phone" } },
    },
    async run({ query }) {
      const filter = { isActive: { $ne: false } };
      if (query?.trim()) {
        const re = new RegExp(String(query).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
        filter.$or = [{ name: re }, { nameUr: re }, { phone: re }];
      }
      const rows = await supplierModel.find(filter).select("name nameUr phone").sort({ name: 1 }).lean();
      return {
        count: rows.length,
        suppliers: rows.slice(0, 50).map((s) => ({
          name: s.name,
          nameUr: s.nameUr || null,
          phone: s.phone || null,
        })),
      };
    },
  },

  {
    name: "list_workers",
    kind: "read",
    description: "Factory workers with their job, pay style and scope (hub / drum / common).",
    input_schema: {
      type: "object",
      properties: { scope: { enum: ["hub", "drum", "common"] } },
    },
    async run({ scope }) {
      const workers = await workerService.list({ active: "true", scope });
      return {
        count: workers.length,
        workers: workers.slice(0, 60).map((w) => ({
          name: w.name,
          nameUr: w.nameUr || null,
          job: w.job || null,
          payType: w.payType || null,
          lastRate: w.rate ?? null,
          scope: w.scope,
        })),
      };
    },
  },

  {
    name: "get_expense_summary",
    kind: "read",
    description:
      "Factory expenses for a period, broken down by category, with the total operating cost.",
    input_schema: { type: "object", properties: { ...DATE_RANGE_PROPS, ...DETAIL_PROP } },
    async run({ detail, dateFrom, dateTo }) {
      const report = await expenseService.getCostReport({ dateFrom, dateTo });
      return {
        period: { from: dateFrom || null, to: dateTo || null },
        totalOperatingCost: money(report.totals?.totalOperatingCost),
        expenseCount: report.totals?.expenseCount,
        ...(detail && {
          byCategory: (report.byCategory || [])
            .filter((c) => c.amount > 0)
            .map((c) => ({ category: c.label, amount: money(c.amount), entries: c.count })),
        }),
      };
    },
  },
  {
    name: "get_worker_payments",
    kind: "read",
    description:
      "Salary and wage payments made to ONE named worker, newest first, with the total for the period. Use for 'Sanaullah ko kitna diya', 'how much have we paid X', 'show me X's salary history'.",
    input_schema: {
      type: "object",
      properties: {
        workerName: { type: "string" },
        ...DATE_RANGE_PROPS,
        limit: { type: "number" },
      },
      required: ["workerName"],
    },
    async run({ workerName, dateFrom, dateTo, limit }) {
      const found = await need("worker", workerName);
      if (found.error) return found.error;

      const { payments, salaryPeriod } = await workerService.listPayments({
        workerId: found.id,
        dateFrom,
        dateTo,
      });
      const take = Math.min(Math.max(Number(limit) || 20, 1), 60);
      const total = payments.reduce((sum, p) => sum + (p.amount || 0), 0);

      return {
        worker: found.label,
        period: salaryPeriod
          ? { from: salaryPeriod.from, to: salaryPeriod.to, month: salaryPeriod.month }
          : { from: null, to: null, note: "all time" },
        paymentCount: payments.length,
        totalPaid: money(total),
        payments: payments.slice(0, take).map((p) => ({
          date: p.expenseDate,
          amount: money(p.amount),
          scope: p.scope,
          notes: p.notes || "",
        })),
      };
    },
  },

  {
    name: "get_salary_summary",
    kind: "read",
    description:
      "Salary payments for a period broken down BY WORKER, ranked by amount, with the overall total. Use for 'kis ko kitna diya', 'salary breakdown', 'who did we pay this month'.",
    input_schema: {
      type: "object",
      properties: {
        ...DATE_RANGE_PROPS,
        ...DETAIL_PROP,
        scope: { enum: ["hub", "drum", "common"] },
      },
    },
    async run({ detail, dateFrom, dateTo, scope }) {
      const { payments, salaryPeriod } = await workerService.listPayments({
        dateFrom,
        dateTo,
        scope,
      });

      const byWorker = new Map();
      for (const p of payments) {
        const key = String(p.worker?._id || p.worker || "unknown");
        const row = byWorker.get(key) || {
          worker: p.worker?.name || "Unknown",
          scope: p.worker?.scope || p.scope || "common",
          payments: 0,
          total: 0,
        };
        row.payments += 1;
        row.total += p.amount || 0;
        byWorker.set(key, row);
      }
      const rows = [...byWorker.values()].sort((a, b) => b.total - a.total);

      return {
        period: salaryPeriod
          ? { from: salaryPeriod.from, to: salaryPeriod.to, month: salaryPeriod.month }
          : { from: null, to: null, note: "all time" },
        workerCount: rows.length,
        totalPaid: money(rows.reduce((sum, r) => sum + r.total, 0)),
        ...(detail && {
          byWorker: rows.map((r) => ({ ...r, total: money(r.total) })),
        }),
      };
    },
  },

  {
    name: "list_purchases",
    kind: "read",
    description:
      "Raw material purchase history — who we bought from, how many kg, at what rate, and what is still owed on each.",
    input_schema: {
      type: "object",
      properties: {
        supplierName: { type: "string" },
        materialType: { enum: ["scrap", "daig"] },
        ...DATE_RANGE_PROPS,
        limit: { type: "number" },
      },
    },
    async run({ supplierName, materialType, dateFrom, dateTo, limit }) {
      let supplier;
      if (supplierName) {
        const found = await need("supplier", supplierName);
        if (found.error) return found.error;
        supplier = found.id;
      }
      const rows = await purchaseService2.list({ supplier, materialType, dateFrom, dateTo });
      const take = Math.min(Math.max(Number(limit) || ROWS, 1), 50);
      return {
        count: rows.length,
        totalKg: kg(rows.reduce((s, r) => s + (r.quantityKg || 0), 0)),
        totalSpend: money(rows.reduce((s, r) => s + (r.totalAmount || 0) + (r.freightAmount || 0) - (r.discountAmount || 0), 0)),
        purchases: rows.slice(0, take).map((r) => ({
          invoiceNo: r.invoiceNo || null,
          date: r.purchaseDate,
          supplier: r.supplier?.name || "",
          material: r.materialType,
          kg: kg(r.quantityKg),
          ratePerKg: money(r.ratePerKg),
          payable: money((r.totalAmount || 0) + (r.freightAmount || 0) - (r.discountAmount || 0)),
          balance: money(r.balance),
        })),
      };
    },
  },

  {
    name: "get_supplier_ledger",
    kind: "read",
    description:
      "Ledger entries for one supplier — purchases, payments and adjustments, newest first.",
    input_schema: {
      type: "object",
      properties: { supplierName: { type: "string" }, limit: { type: "number" } },
      required: ["supplierName"],
    },
    async run({ supplierName, limit }) {
      const found = await need("supplier", supplierName);
      if (found.error) return found.error;
      const entries = await ledgerService.listBySupplier(found.id);
      const rows = Array.isArray(entries) ? entries : entries.entries || [];
      const balance = Array.isArray(entries) ? null : entries.balance;
      const take = Math.min(Math.max(Number(limit) || ROWS, 1), 50);
      return {
        supplier: found.label,
        balance: balance != null ? money(balance) : undefined,
        totalEntries: rows.length,
        entries: rows.slice(0, take).map((e) => ({
          date: e.entryDate,
          type: e.type,
          amount: money(e.type === "adjustment" ? e.signedAmount ?? e.amount : e.amount),
          notes: e.notes || "",
        })),
      };
    },
  },

  {
    name: "list_production_batches",
    kind: "read",
    description:
      "Individual production runs — batch number, date, product, pieces and material consumed.",
    input_schema: {
      type: "object",
      properties: {
        productName: { type: "string" },
        family: { enum: ["hub", "drum", "other"] },
        ...DATE_RANGE_PROPS,
        limit: { type: "number" },
      },
    },
    async run({ productName, family, dateFrom, dateTo, limit }) {
      let product;
      if (productName) {
        const found = await need("product", productName);
        if (found.error) return found.error;
        product = found.id;
      }
      const take = Math.min(Math.max(Number(limit) || ROWS, 1), 50);
      const result = await productionService.list({
        product,
        family,
        dateFrom,
        dateTo,
        limit: take,
      });
      const rows = result.rows || result.batches || result;
      return {
        total: result.page?.total ?? rows.length,
        batches: rows.slice(0, take).map((b) => ({
          batchNo: b.batchNo,
          date: b.productionDate,
          family: b.family,
          status: b.status,
          inputKg: kg((b.inputs || []).reduce((s, i) => s + (i.quantityKg || 0), 0)),
          pieces: (b.outputs || []).reduce((s, o) => s + (o.quantity || 0), 0),
          products: (b.outputs || []).map((o) => o.product?.name).filter(Boolean),
        })),
      };
    },
  },

  {
    name: "list_salesmen",
    kind: "read",
    description: "Salesmen with the total commission paid to each.",
    input_schema: { type: "object", properties: {} },
    async run() {
      const rows = await salesmanService.list({ active: "true" });
      return {
        count: rows.length,
        salesmen: rows.slice(0, 40).map((s) => ({
          name: s.name,
          phone: s.phone || null,
          totalPaid: money(s.totalPaid),
        })),
      };
    },
  },
  {
    name: "generate_report",
    kind: "read",
    description:
      `Build a downloadable report as Excel or PDF and give the user a download button. Covers: ${catalogueText()}. Pick the closest report to what the user asked for; use "custom" with a list of sections when they want several areas in one document, and "full" for everything.`,
    input_schema: {
      type: "object",
      properties: {
        report: { enum: REPORT_IDS, description: "Which report to build" },
        format: { enum: ["xlsx", "pdf"], description: "Default xlsx (Excel)" },
        subjectName: {
          type: "string",
          description: "Party, supplier or group name — required by the *_statement reports",
        },
        modules: {
          type: "array",
          items: { enum: CUSTOM_MODULES },
          description: 'Sections for report "custom"',
        },
        dateFrom: { type: "string", description: "YYYY-MM-DD. Omit for all time." },
        dateTo: { type: "string", description: "YYYY-MM-DD. Omit for all time." },
      },
      required: ["report"],
    },
    async run({ report, format, subjectName, modules, dateFrom, dateTo }) {
      const wanted = format === "pdf" ? "pdf" : "xlsx";
      const params = new URLSearchParams({ format: wanted });
      if (dateFrom) params.set("dateFrom", dateFrom);
      if (dateTo) params.set("dateTo", dateTo);

      let path;
      let label;

      if (SIMPLE_REPORTS[report]) {
        path = SIMPLE_REPORTS[report].path;
        label = SIMPLE_REPORTS[report].label;
      } else if (SUBJECT_REPORTS[report]) {
        const spec = SUBJECT_REPORTS[report];
        const found = await need(spec.kind, subjectName || "");
        if (found.error) return found.error;
        path = `${spec.path}/${found.id}`;
        label = `${spec.label} — ${found.label}`;
      } else if (report === "custom") {
        const picked = (Array.isArray(modules) ? modules : []).filter((m) =>
          CUSTOM_MODULES.includes(m)
        );
        if (!picked.length) {
          return `Ask the user which sections they want. Choices: ${CUSTOM_MODULES.join(", ")}.`;
        }
        path = "custom";
        params.set("modules", picked.join(","));
        label = `Custom report (${picked.join(", ")})`;
      } else {
        return `"${report}" is not a report I can build. Choices: ${REPORT_IDS.join(", ")}.`;
      }

      const period =
        dateFrom || dateTo ? `${dateFrom || "start"} to ${dateTo || "today"}` : "all time";
      const filename = `${report}-${dateFrom || "all"}-${dateTo || "now"}.${wanted}`
        .replace(/[^a-zA-Z0-9._-]/g, "-");

      return {
        // Picked up by the chat service and turned into a download button.
        // The browser fetches it with the user's own session.
        download: {
          url: `/reports/export/${path}?${params.toString()}`,
          filename,
          label,
          format: wanted,
          period,
        },
        message: `${label} (${period}) is ready as ${wanted.toUpperCase()} — the user has a download button. Tell them it is ready; do not describe the contents, you have not seen them.`,
      };
    },
  },
  {
    name: "get_builty_detail",
    kind: "read",
    description:
      "Everything about ONE builty by its number — every line with quantity and price, payments against it, and any claims raised on it.",
    input_schema: {
      type: "object",
      properties: { builtyNo: { type: "string" } },
      required: ["builtyNo"],
    },
    async run({ builtyNo }) {
      const found = await Builty.findOne({ builtyNo: String(builtyNo).trim() })
        .select("_id")
        .lean();
      if (!found) return `No builty numbered "${builtyNo}". Ask the user to check the number.`;

      const { builty, payments, claims } = await builtyService.getBuilty(found._id);
      return {
        builtyNo: builty.builtyNo,
        billNo: builty.billNo || null,
        date: builty.builtyDate,
        party: builty.customer?.name || "",
        items: (builty.items || []).map((i) => ({
          product: i.product?.name || "",
          quantity: i.quantity,
          claimedQuantity: i.claimedQuantity || 0,
          pricing: i.pricingMode === "fixed" ? "fixed" : `${money(i.ratePerKg)}/kg`,
          weightKg: i.weightKg,
          unitPrice: money(i.unitPrice),
          lineTotal: money(i.lineTotal),
        })),
        discount: money(builty.discountAmount),
        total: money(builty.totalAmount),
        payments: (payments || []).map((p) => ({
          date: p.paymentDate,
          amount: money(p.amount),
          method: p.method,
        })),
        claims: (claims || []).map((c) => ({ claimNo: c.claimNo, refund: money(c.refundAmount) })),
      };
    },
  },

  {
    name: "get_production_batch",
    kind: "read",
    description:
      "Full detail of ONE production run by its batch number — material in, waste, pieces out, stage progress.",
    input_schema: {
      type: "object",
      properties: { batchNo: { type: "string" } },
      required: ["batchNo"],
    },
    async run({ batchNo }) {
      const batch = await ProductionBatch.findOne({ batchNo: String(batchNo).trim() })
        .populate("outputs.product", "name family weightKg")
        .populate("product", "name family")
        .lean();
      if (!batch) return `No batch numbered "${batchNo}". Ask the user to check the number.`;

      return {
        batchNo: batch.batchNo,
        date: batch.productionDate,
        family: batch.family,
        status: batch.status,
        currentStage: batch.currentStage,
        isRework: Boolean(batch.isRework),
        inputs: (batch.inputs || []).map((i) => ({ material: i.materialType, kg: kg(i.quantityKg) })),
        wasteKg: kg(batch.furnaceWasteKg),
        outputs: (batch.outputs || []).map((o) => ({
          product: o.product?.name || "",
          quantity: o.quantity,
          weightKg: o.weightKg,
        })),
        progress: (batch.outputProgress || []).map((p) => ({
          furnaceQty: p.furnaceQty,
          goodAfterTurning: p.goodAfterTurning,
          brokenAfterTurning: p.brokenAfterTurning,
          finishedQty: p.finishedQty,
        })),
        notes: batch.notes || "",
      };
    },
  },

  {
    name: "get_product_detail",
    kind: "read",
    description:
      "One product in full — piece weight, family, material, selling price and the cost breakdown (metal vs other costs).",
    input_schema: {
      type: "object",
      properties: { productName: { type: "string" } },
      required: ["productName"],
    },
    async run({ productName }) {
      const found = await need("product", productName);
      if (found.error) return found.error;
      const p = await ProductModel.findById(found.id).lean();
      return {
        name: p.name,
        nameUr: p.nameUr || null,
        sku: p.sku || null,
        family: p.family,
        materialType: p.materialType,
        weightKg: p.weightKg,
        pricePerKg: money(p.pricePerKg),
        sellingPrice: money(p.sellingPrice),
        cost: {
          total: money(p.standardCost),
          rawMaterial: money(p.rawMaterialCost),
          other: money(p.otherCost),
          updatedAt: p.costUpdatedAt,
        },
        margin: money((p.sellingPrice || 0) - (p.standardCost || 0)),
        lowStockThreshold: p.lowStockThreshold,
        isActive: p.isActive !== false,
      };
    },
  },

  {
    name: "list_party_groups",
    kind: "read",
    description:
      "Party groups with how many parties each holds and which channel (power_engineering / ik_engineering) it belongs to.",
    input_schema: {
      type: "object",
      properties: { channel: { enum: ["power_engineering", "ik_engineering"] } },
    },
    async run({ channel }) {
      const rows = await partyGroupService.list({ active: "true", channel });
      return {
        count: rows.length,
        groups: rows.map((g) => ({
          name: g.name,
          channel: g.channel,
          partyCount: g.partyCount,
        })),
      };
    },
  },

  {
    name: "get_group_summary",
    kind: "read",
    description:
      "One party group with its members and each member's outstanding balance, plus the group total.",
    input_schema: {
      type: "object",
      properties: { groupName: { type: "string" } },
      required: ["groupName"],
    },
    async run({ groupName }) {
      const found = await need("group", groupName);
      if (found.error) return found.error;
      const group = await partyGroupService.getWithMembers(found.id);
      const parties = group.parties || [];
      return {
        group: group.name,
        channel: group.channel,
        partyCount: parties.length,
        totalOutstanding: money(parties.reduce((sum, p) => sum + (p.balance || 0), 0)),
        parties: parties
          .slice(0, 40)
          .map((p) => ({ party: p.name, balance: money(p.balance) })),
      };
    },
  },

  {
    name: "get_production_margin",
    kind: "read",
    description:
      "Manufacturing cost versus sale value, split by hub and drum. Use for 'cost per kg' and 'margin on hubs'. For the business's total profit use get_party_margin, which is the Dashboard figure.",
    input_schema: { type: "object", properties: { ...DATE_RANGE_PROPS } },
    async run({ dateFrom, dateTo }) {
      const report = await financeService.getProductionMargin({ dateFrom, dateTo });
      const t = report.summary || {};
      const family = (f) =>
        f && {
          pieces: f.pieces,
          finishedKg: kg(f.finishedKg),
          materialCost: money(f.materialCost),
          overhead: money(f.overhead),
          totalCost: money(f.totalCost),
          costPerKg: money(f.costPerKg),
          sellValue: money(f.sellValue),
          profit: money(f.profit),
          marginPct: f.marginPct,
        };

      return {
        period: report.period,
        avgScrapRate: money(report.rates?.avgScrapRate),
        avgDaigRate: money(report.rates?.avgDaigRate),
        totals: {
          pieces: t.pieces,
          materialCost: money(t.materialCost),
          overhead: money(t.overhead),
          totalCost: money(t.totalCost),
          sellValue: money(t.sellValue),
          profit: money(t.profit),
          marginPct: t.marginPct,
        },
        hub: family(report.byFamily?.hub),
        drum: family(report.byFamily?.drum),
      };
    },
  },

  {
    name: "get_party_margin",
    kind: "read",
    description:
      "Net profit for a period (totals.profit, the Dashboard figure) and profit per party. Use for 'profit kitna hai', 'kis party se zyada faida', 'which customer is most profitable'.",
    input_schema: { type: "object", properties: { ...DATE_RANGE_PROPS } },
    async run({ dateFrom, dateTo }) {
      const report = await financeService.getPartySalesMargin({ dateFrom, dateTo });
      const rank = (rows, nameKey) =>
        [...(rows || [])]
          .sort((a, b) => (b.profit || 0) - (a.profit || 0))
          .slice(0, ROWS)
          .map((r) => ({
            name: r[nameKey],
            soldKg: kg(r.totalKg),
            sales: money(r.totalSale),
            makeCost: money(r.totalMfg),
            profit: money(r.profit),
          }));

      return {
        period: report.period,
        totals: report.totals,
        parties: rank(report.parties, "partyName"),
        groups: rank(report.groups, "groupName"),
      };
    },
  },

  {
    name: "get_monthly_finance",
    kind: "read",
    description:
      "Month-by-month income, expenses and profit across the last year. Use for trends and comparisons between months.",
    input_schema: { type: "object", properties: { ...DATE_RANGE_PROPS } },
    async run({ dateFrom, dateTo }) {
      const report = await financeService.getMonthly({ dateFrom, dateTo });
      // Months before the business started are all zero — drop them so the
      // model does not report a year of empty rows as a finding.
      const rows = (report.months || []).filter(
        (m) => m.revenue || m.netProfit || m.cashIn || m.cashOut
      );
      return {
        monthsWithActivity: rows.length,
        months: rows.map((m) => ({
          month: m.label,
          revenue: money(m.revenue),
          netProfit: money(m.netProfit),
          cashIn: money(m.cashIn),
          cashOut: money(m.cashOut),
        })),
      };
    },
  },

  {
    name: "list_stock_movements",
    kind: "read",
    description:
      "The stock ledger — every movement in or out, with the reason (purchase, production, sale, claim, adjustment). Use to trace why stock changed.",
    input_schema: {
      type: "object",
      properties: {
        itemType: { enum: ["raw_scrap", "raw_daig", "finished_good"] },
        productName: { type: "string" },
        reason: { type: "string", description: "e.g. purchase, sale, production_consume" },
        ...DATE_RANGE_PROPS,
        limit: { type: "number" },
      },
    },
    async run({ itemType, productName, reason, dateFrom, dateTo, limit }) {
      let product;
      if (productName) {
        const found = await need("product", productName);
        if (found.error) return found.error;
        product = found.id;
      }
      const take = Math.min(Math.max(Number(limit) || ROWS, 1), 50);
      const result = await inventoryService.listMovements({
        itemType,
        product,
        reason,
        dateFrom,
        dateTo,
        limit: take,
      });
      const rows = result.rows || result.movements || result;
      return {
        total: result.total ?? result.page?.total ?? rows.length,
        movements: rows.slice(0, take).map((m) => ({
          date: m.movementDate,
          itemType: m.itemType,
          direction: m.direction,
          reason: m.reason,
          quantity: m.quantity,
          unit: m.unit,
          product: m.product?.name || null,
          notes: m.notes || "",
        })),
      };
    },
  },
  {
    name: "navigate_to",
    kind: "read",
    description:
      `Open a screen in the app for the user. Use whenever they ask to be taken somewhere or shown a page — "take me to X", "mujhe X dikhao", "X kholo", "wahan le jao", "open X". Either pass a screen id, or a recordType plus recordName to open one record's own page. Screens: ${screenList()}.`,
    input_schema: {
      type: "object",
      properties: {
        screen: { enum: SCREEN_IDS, description: "Which screen to open" },
        recordType: {
          enum: RECORD_TYPES,
          description: "To open one record's page instead of a screen",
        },
        recordName: { type: "string", description: "The record's name, as the user said it" },
      },
    },
    async run({ screen, recordType, recordName }) {
      if (recordType) {
        const page = RECORD_PAGES[recordType];
        if (!page) return `"${recordType}" has no page of its own.`;
        const found = await need(page.kind, recordName || "");
        if (found.error) return found.error;
        return {
          navigation: { href: page.href(found.id), label: found.label },
          message: `Opening ${found.label}. Say so in one short line; do not describe the page, you cannot see it.`,
        };
      }

      if (!screen) {
        return "Ask the user which screen they want, or pass recordType and recordName for a specific record.";
      }
      const match = findScreen(screen);
      if (!match) return `"${screen}" is not a screen. Choices: ${SCREEN_IDS.join(", ")}.`;

      return {
        navigation: { href: match.href, label: match.label },
        message: `Opening ${match.label}. Say so in one short line; do not describe the page, you cannot see it.`,
      };
    },
  },
  {
    name: "get_party_prices",
    kind: "read",
    description:
      "The rates one party is normally charged, per product, remembered from their previous builties. Use for 'usman auto ko nissan kis rate pe dete hain', or to check a rate before making a builty.",
    input_schema: {
      type: "object",
      properties: { partyName: { type: "string" } },
      required: ["partyName"],
    },
    async run({ partyName }) {
      const found = await need("party", partyName);
      if (found.error) return found.error;
      const rows = await partyPriceService.listForCustomer(found.id);
      if (!rows.length) {
        return `${found.label} has no remembered rates yet — nothing has been sold to them, or rates were given each time.`;
      }
      // Rows carry product ids; names are looked up in one query.
      const products = await ProductModel.find({ _id: { $in: rows.map((r) => r.product) } })
        .select("name weightKg")
        .lean();
      const byId = new Map(products.map((p) => [String(p._id), p]));

      return {
        party: found.label,
        count: rows.length,
        prices: rows
          .map((r) => {
            const p = byId.get(String(r.product));
            return {
              product: p?.name || "(removed product)",
              weightKg: p?.weightKg ?? null,
              ...(r.pricingMode === "fixed"
                ? { fixedPerPiece: money(r.unitPrice) }
                : { ratePerKg: money(r.ratePerKg) }),
            };
          })
          .filter((r) => r.product !== "(removed product)")
          .slice(0, 40),
      };
    },
  },
];

module.exports = { readTools, need, money, kg };
