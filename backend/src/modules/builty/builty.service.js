const Builty = require("./builty.model");
const CustomerPayment = require("../customers/customer-payment.model");
const CustomerLedgerEntry = require("../customers/customer-ledger.model");
const { CHEQUE_CREDITS } = require("../customers/cheque-credit");
const customerService = require("../customers/customer.service");
const inventoryService = require("../inventory/inventory.service");
const Product = require("../products/product.model");
const mongoose = require("mongoose");
const {
  dayRange,
  wantsConfirmDuplicate,
  sameDayDuplicateError,
} = require("../../utils/sameDay");
const {
  allocateThisMonthFirst,
  paidById,
} = require("../../utils/allocate-payments");
const { resolveWeightKg } = require("../../utils/product-weight");
const { applyDiscount, withNetLineTotal } = require("../../utils/builty-discount");

function toObjectId(id) {
  if (!id) return null;
  if (id instanceof mongoose.Types.ObjectId) return id;
  if (typeof id === "object" && id._id) return toObjectId(id._id);
  return new mongoose.Types.ObjectId(String(id));
}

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
  return Math.round(n * 100) / 100;
}

function paymentStatusFor(amountPaid, totalAmount) {
  if (amountPaid <= 0) return "unpaid";
  if (amountPaid + 1e-9 >= totalAmount) return "paid";
  return "partial";
}

/**
 * Turn raw line input into priced builty items. Two pricing modes:
 *  - rate_kg: lineTotal = quantity x product.weightKg x ratePerKg
 *  - fixed:   lineTotal = the amount the user typed for the whole line
 */
async function normalizeItems(items, { asOfDate, useAsOfWeight = false } = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw httpError("Add at least one product", 400);
  }
  // Load every referenced product in one query instead of one per line.
  // Validation order is unchanged: the "Product is required" check still runs
  // per line, in order, before any "Product not found".
  for (const raw of items) {
    if (!raw.product) throw httpError("Product is required on each line", 400);
  }
  const productIds = [...new Set(items.map((raw) => String(raw.product)))];
  const productDocs = await Product.find({ _id: { $in: productIds } });
  const productsById = new Map(productDocs.map((doc) => [String(doc._id), doc]));

  const normalized = [];
  let totalAmount = 0;
  for (const raw of items) {
    const product = productsById.get(String(raw.product));
    if (!product) throw httpError("Product not found", 404);

    const quantity = Number(raw.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw httpError("Quantity must be greater than 0", 400);
    }

    const mode = raw.pricingMode === "fixed" ? "fixed" : "rate_kg";
    const priceBasis = raw.priceBasis === "casting_only" ? "casting_only" : "selling";
    const locked = Number(raw.weightKg);
    const asOf = resolveWeightKg(product, asOfDate);
    const catalog = Number.isFinite(asOf) && asOf > 0 ? asOf : Number(product.weightKg);
    const weightKg =
      !useAsOfWeight && Number.isFinite(locked) && locked > 0
        ? locked
        : Number.isFinite(catalog)
          ? catalog
          : 0;
    let ratePerKg = 0;
    let unitPrice = 0;
    let lineTotal = 0;

    if (mode === "rate_kg") {
      ratePerKg = Number(raw.ratePerKg);
      if (!Number.isFinite(ratePerKg) || ratePerKg < 0) {
        throw httpError("Rate per kg is invalid", 400);
      }
      if (weightKg <= 0) {
        throw httpError(`Set a weight (kg) on "${product.name}" or use a fixed amount`, 400);
      }
      unitPrice = roundMoney(weightKg * ratePerKg);
      lineTotal = roundMoney(quantity * unitPrice);
    } else {
      const fixed = Number(raw.fixedAmount ?? raw.unitPrice ?? raw.lineTotal);
      if (!Number.isFinite(fixed) || fixed < 0) {
        throw httpError("Fixed amount is invalid", 400);
      }
      unitPrice = roundMoney(fixed);
      lineTotal = roundMoney(quantity * unitPrice);
    }

    totalAmount += lineTotal;
    normalized.push({
      product: product._id,
      quantity,
      claimedQuantity: Number(raw.claimedQuantity) || 0,
      pricingMode: mode,
      priceBasis,
      ratePerKg: roundMoney(ratePerKg),
      weightKg: roundMoney(weightKg),
      unitPrice,
      lineTotal,
    });
  }
  return { items: normalized, totalAmount: roundMoney(totalAmount) };
}

/** Stock may go negative when shipping — no hard block. */
async function assertStockAvailable() {
  return;
}

function itemsSubtotal(builty) {
  return roundMoney(
    (builty.items || []).reduce((sum, line) => sum + (Number(line.lineTotal) || 0), 0)
  );
}

function summary(builty) {
  return {
    subtotal: itemsSubtotal(builty),
    discountAmount: roundMoney(builty.discountAmount || 0),
    totalAmount: roundMoney(builty.totalAmount || 0),
    amountPaid: roundMoney(builty.amountPaid || 0),
    balance: roundMoney(builty.balance || 0),
    paymentStatus: builty.paymentStatus || "unpaid",
  };
}

async function refreshBuiltyTotals(builty) {
  await syncCustomerBuiltyPaymentStatuses(builty.customer?._id || builty.customer);
  return Builty.findById(builty._id);
}

/**
 * Party payments first cover this month's builties, then older builties,
 * then previous pending. Leftover credit can settle newer builties.
 */
async function syncCustomerBuiltyPaymentStatuses(customerId) {
  const oid = toObjectId(customerId);
  if (!oid) return;

  const [payments, adjustments, builties] = await Promise.all([
    CustomerPayment.find({ customer: oid }).select("_id amount paymentDate").lean(),
    CustomerLedgerEntry.find({
      customer: oid,
      type: "adjustment",
    })
      .select("_id signedAmount amount entryDate")
      .lean(),
    Builty.find({ customer: oid }).sort({ builtyDate: 1, createdAt: 1 }),
  ]);

  const credits = payments.map((p) => ({
    id: String(p._id),
    date: p.paymentDate,
    amount: p.amount || 0,
  }));
  for (const a of adjustments) {
    if ((a.signedAmount || 0) < 0) {
      credits.push({
        id: String(a._id),
        date: a.entryDate,
        amount: Math.abs(a.signedAmount || 0),
      });
    }
  }

  const allocated = allocateThisMonthFirst(
    [
      ...builties.map((b) => ({
        id: String(b._id),
        date: b.builtyDate,
        amount: b.totalAmount || 0,
        kind: "invoice",
      })),
      ...adjustments
        .filter((a) => (a.signedAmount || 0) > 0)
        .map((a) => ({
          id: String(a._id),
          date: a.entryDate,
          amount: a.signedAmount || a.amount || 0,
          kind: "adjustment",
        })),
    ],
    credits
  );
  const paid = paidById(allocated);

  for (const builty of builties) {
    const total = roundMoney(builty.totalAmount || 0);
    const amountPaid = roundMoney(Math.min(paid.get(String(builty._id)) || 0, total));
    const balance = roundMoney(Math.max(0, total - amountPaid));
    const paymentStatus = paymentStatusFor(amountPaid, total);

    const changed =
      roundMoney(builty.amountPaid || 0) !== amountPaid ||
      roundMoney(builty.balance || 0) !== balance ||
      (builty.paymentStatus || "unpaid") !== paymentStatus;

    if (changed) {
      builty.amountPaid = amountPaid;
      builty.balance = balance;
      builty.paymentStatus = paymentStatus;
      await builty.save();
    }
  }
}

async function resyncAllCustomerPaymentStatuses() {
  const [fromBuilties, fromPayments, fromLedger] = await Promise.all([
    Builty.distinct("customer"),
    CustomerPayment.distinct("customer"),
    CustomerLedgerEntry.distinct("customer"),
  ]);
  const ids = [
    ...new Set(
      [...fromBuilties, ...fromPayments, ...fromLedger]
        .map((id) => String(id || ""))
        .filter(Boolean)
    ),
  ];
  for (const id of ids) {
    await syncCustomerBuiltyPaymentStatuses(id);
  }
  return ids.length;
}

function itemSummary(builty) {
  const items = Array.isArray(builty.items) ? builty.items : [];
  return items
    .map((line) => {
      const name =
        line.product && typeof line.product === "object" ? line.product.name : "Item";
      const claimed = Number(line.claimedQuantity) || 0;
      if (claimed > 0) {
        return `${name} x ${line.quantity || 0} (claimed ${claimed})`;
      }
      return `${name} x ${line.quantity || 0}`;
    })
    .filter(Boolean);
}

function toRow(builty) {
  return {
    _id: builty._id,
    builtyNo: builty.builtyNo,
    billNo: builty.billNo || "",
    builtyDate: builty.builtyDate,
    customer: builty.customer,
    itemCount: (builty.items || []).length,
    itemDetails: itemSummary(builty),
    notes: builty.notes,
    ...summary(builty),
  };
}

/** Fields a client may sort the builty list by. */
const BUILTY_SORT_FIELDS = {
  builtyDate: "builtyDate",
  builtyNo: "builtyNo",
  billNo: "billNo",
  totalAmount: "totalAmount",
  balance: "balance",
  paymentStatus: "paymentStatus",
  createdAt: "createdAt",
};

const BUILTY_PAGE_SIZE = 50;
const BUILTY_MAX_PAGE_SIZE = 200;

/** User input reaching a RegExp must be escaped. */
function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Builty list.
 *
 * Returns `{ rows, page }`. `page` is additive — callers that only read the
 * array keep working. `all=true` opts out of paging for the day-grouped and
 * export screens, which need whole date ranges.
 */
async function listBuilties(query = {}) {
  const { q, customer, paymentStatus, dateFrom, dateTo } = query;
  const filter = {};
  if (customer) filter.customer = customer;
  if (paymentStatus) filter.paymentStatus = paymentStatus;
  if (dateFrom || dateTo) {
    filter.builtyDate = {};
    if (dateFrom) filter.builtyDate.$gte = parseDate(dateFrom, "dateFrom");
    if (dateTo) {
      const end = parseDate(dateTo, "dateTo");
      end.setHours(23, 59, 59, 999);
      filter.builtyDate.$lte = end;
    }
  }
  if (q?.trim()) {
    const term = escapeRegex(q.trim());
    filter.$or = [{ builtyNo: new RegExp(term, "i") }, { billNo: new RegExp(term, "i") }];
  }

  const sortField = BUILTY_SORT_FIELDS[query.sortBy] || "builtyDate";
  const dir = String(query.sortDir).toLowerCase() === "asc" ? 1 : -1;
  // createdAt and _id are always tiebreakers so paging cannot skip or repeat.
  const sort =
    sortField === "createdAt"
      ? { createdAt: dir, _id: dir }
      : { [sortField]: dir, createdAt: dir, _id: dir };

  const wantsAll = query.all === true || query.all === "true";
  const requestedSize = Number(query.limit ?? query.pageSize);
  const pageSize = wantsAll
    ? 0
    : Math.min(
        BUILTY_MAX_PAGE_SIZE,
        Math.max(
          1,
          Number.isFinite(requestedSize) && requestedSize > 0
            ? requestedSize
            : BUILTY_PAGE_SIZE
        )
      );
  const requestedPage = Number(query.page);
  const page =
    Number.isFinite(requestedPage) && requestedPage > 0 ? Math.floor(requestedPage) : 1;

  const cursor = Builty.find(filter)
    .populate("customer", "name phone")
    .populate({ path: "items.product", select: "name sku" })
    .sort(sort);
  if (!wantsAll) cursor.skip((page - 1) * pageSize).limit(pageSize);

  const [builties, total] = await Promise.all([
    cursor.lean(),
    Builty.countDocuments(filter),
  ]);

  const effectiveSize = wantsAll ? total || builties.length : pageSize;
  return {
    rows: builties.map(toRow),
    page: {
      page: wantsAll ? 1 : page,
      pageSize: effectiveSize,
      total,
      totalPages: effectiveSize > 0 ? Math.max(1, Math.ceil(total / effectiveSize)) : 1,
      hasMore: wantsAll ? false : page * pageSize < total,
      returned: builties.length,
      all: wantsAll,
    },
  };
}

async function getBuilty(id) {
  const builty = await Builty.findById(id)
    .populate("customer", "name phone address")
    .populate("warehouse", "name code")
    .populate({ path: "items.product", select: "name sku unitLabel weightKg standardCost" });
  if (!builty) throw httpError("Builty not found", 404);
  await syncCustomerBuiltyPaymentStatuses(builty.customer?._id || builty.customer);
  const fresh = await Builty.findById(id)
    .populate("customer", "name phone address")
    .populate("warehouse", "name code")
    .populate({ path: "items.product", select: "name sku unitLabel weightKg standardCost" });
  const payments = await CustomerPayment.find({ builty: fresh._id }).sort({
    paymentDate: -1,
    createdAt: -1,
  });
  const Claim = require("../claims/claim.model");
  const claims = await Claim.find({ builty: fresh._id })
    .populate("items.product", "name sku family")
    .sort({ claimDate: -1, createdAt: -1 });
  return { builty: fresh, summary: summary(fresh), payments, claims };
}

async function createBuilty(data) {
  const builtyNo = String(data.builtyNo || "").trim();
  if (!builtyNo) throw httpError("Builty number is required", 400);
  if (await Builty.exists({ builtyNo })) {
    throw httpError(`Builty number ${builtyNo} is already used`, 409);
  }

  await customerService.getById(data.customer);
  const builtyDate = parseDate(data.builtyDate || new Date(), "Builty date");
  const { items, totalAmount: subtotal } = await normalizeItems(data.items, {
    asOfDate: builtyDate,
    useAsOfWeight: true,
  });
  const { discountAmount, totalAmount } = applyDiscount(subtotal, data.discountAmount);

  if (!wantsConfirmDuplicate(data)) {
    const { start, end } = dayRange(builtyDate);
    const existing = await Builty.findOne({
      customer: data.customer,
      builtyDate: { $gte: start, $lte: end },
    })
      .select("_id builtyNo")
      .lean();
    if (existing) {
      const customer = await customerService.getById(data.customer);
      const partyName = customer?.name || "this party";
      const err = sameDayDuplicateError(
        `Trying to create a duplicate builty entry on the same day for "${partyName}". Do you want to continue?`
      );
      err.existingId = existing._id;
      throw err;
    }
  }

  const warehouse = data.warehouse || (await inventoryService.getDefaultWarehouse())._id;
  await assertStockAvailable(items, warehouse);

  const builty = await Builty.create({
    builtyNo,
    billNo: data.billNo?.trim() || "",
    customer: data.customer,
    builtyDate,
    warehouse,
    items,
    discountAmount,
    totalAmount,
    amountPaid: 0,
    balance: totalAmount,
    paymentStatus: "unpaid",
    notes: data.notes?.trim() || "",
  });

  for (const line of items) {
    await inventoryService.recordMovement({
      itemType: "finished_good",
      direction: "out",
      reason: "sale",
      quantity: line.quantity,
      unit: "pcs",
      product: line.product,
      warehouse,
      refType: "builty",
      refId: builty._id,
      movementDate: builtyDate,
      notes: `Builty ${builtyNo}`,
    });
  }

  await CustomerLedgerEntry.create({
    customer: data.customer,
    type: "invoice",
    amount: totalAmount,
    builty: builty._id,
    entryDate: builtyDate,
    notes: `Builty ${builtyNo}`,
  });

  const paymentGiven = Number(data.amountPaid ?? data.paymentGiven ?? 0);
  if (Number.isFinite(paymentGiven) && paymentGiven > 0) {
    await recordBuiltyPayment(builty._id, {
      amount: paymentGiven,
      paymentDate: data.paymentDate || builtyDate,
      method: data.method,
      reference: data.reference,
      notes: data.paymentNotes,
    });
  }

  await syncCustomerBuiltyPaymentStatuses(data.customer);
  const partyPriceService = require("../party-prices/party-product-price.service");
  await partyPriceService.rememberFromItems(data.customer, items);
  return getBuilty(builty._id);
}

async function updateBuilty(id, data) {
  const builty = await Builty.findById(id);
  if (!builty) throw httpError("Builty not found", 404);

  const oldCustomerId = String(builty.customer);
  let customerChanged = false;
  if (data.customer !== undefined && data.customer) {
    const nextCustomerId = String(data.customer);
    if (nextCustomerId !== oldCustomerId) {
      await customerService.getById(nextCustomerId);
      builty.customer = nextCustomerId;
      customerChanged = true;
    }
  }

  if (data.builtyNo !== undefined) {
    const nextNo = String(data.builtyNo || "").trim();
    if (!nextNo) throw httpError("Builty number is required", 400);
    if (nextNo !== builty.builtyNo) {
      if (await Builty.exists({ builtyNo: nextNo, _id: { $ne: builty._id } })) {
        throw httpError(`Builty number ${nextNo} is already used`, 409);
      }
      builty.builtyNo = nextNo;
    }
  }
  if (data.billNo !== undefined) builty.billNo = String(data.billNo || "").trim();
  if (data.builtyDate !== undefined) {
    builty.builtyDate = parseDate(data.builtyDate, "Builty date");
  }
  const headerChanged = builty.isModified("builtyDate") || builty.isModified("builtyNo");
  if (data.notes !== undefined) builty.notes = String(data.notes || "").trim();

  let warehouseChanged = false;
  if (data.warehouse !== undefined && data.warehouse) {
    const nextWarehouse = String(data.warehouse);
    const currentWarehouse = String(builty.warehouse?._id || builty.warehouse || "");
    if (nextWarehouse !== currentWarehouse) {
      builty.warehouse = nextWarehouse;
      warehouseChanged = true;
    }
  }

  let itemsChanged = false;
  if (data.items !== undefined) {
    const claimedByProduct = new Map();
    const weightByProduct = new Map();
    for (const line of builty.items || []) {
      const pid = String(line.product?._id || line.product);
      claimedByProduct.set(pid, Number(line.claimedQuantity) || 0);
      if (Number(line.weightKg) > 0) weightByProduct.set(pid, Number(line.weightKg));
    }
    const withClaimed = (data.items || []).map((raw) => ({
      ...raw,
      claimedQuantity:
        raw.claimedQuantity != null
          ? raw.claimedQuantity
          : claimedByProduct.get(String(raw.product)) || 0,
      weightKg:
        Number(raw.weightKg) > 0
          ? Number(raw.weightKg)
          : weightByProduct.get(String(raw.product)) || undefined,
    }));
    const { items } = await normalizeItems(withClaimed, {
      asOfDate: builty.builtyDate,
    });
    const warehouse =
      builty.warehouse || (await inventoryService.getDefaultWarehouse())._id;

    await assertStockAvailable(items, warehouse);

    builty.items = items;
    builty.warehouse = warehouse;
    itemsChanged = true;
    await inventoryService.writeFinishedSale(builty);

    const partyPriceService = require("../party-prices/party-product-price.service");
    await partyPriceService.rememberFromItems(builty.customer, items);
  } else if (warehouseChanged || headerChanged) {
    await inventoryService.writeFinishedSale(builty);
  }

  if (data.discountAmount !== undefined || itemsChanged || headerChanged) {
    const subtotal = itemsSubtotal(builty);
    const discountInput =
      data.discountAmount !== undefined ? data.discountAmount : builty.discountAmount;
    const { discountAmount, totalAmount } = applyDiscount(subtotal, discountInput);
    builty.discountAmount = discountAmount;
    builty.totalAmount = totalAmount;

    const invoiceUpdate = await CustomerLedgerEntry.updateMany(
      { builty: builty._id, type: "invoice" },
      {
        $set: {
          amount: totalAmount,
          entryDate: builty.builtyDate,
          notes: `Builty ${builty.builtyNo}`,
        },
      }
    );
    if (!invoiceUpdate.matchedCount) {
      await CustomerLedgerEntry.create({
        customer: builty.customer,
        type: "invoice",
        amount: totalAmount,
        builty: builty._id,
        entryDate: builty.builtyDate,
        notes: `Builty ${builty.builtyNo}`,
      });
    }
  }

  if (customerChanged) {
    const nextCustomerId = builty.customer;
    await CustomerLedgerEntry.updateMany(
      { builty: builty._id },
      { $set: { customer: nextCustomerId } }
    );
    const linkedPayments = await CustomerPayment.find({ builty: builty._id }).select("_id");
    const paymentIds = linkedPayments.map((p) => p._id);
    if (paymentIds.length) {
      await CustomerPayment.updateMany(
        { _id: { $in: paymentIds } },
        { $set: { customer: nextCustomerId } }
      );
      const CustomerInstrument = require("../customers/customer-instrument.model");
      await CustomerInstrument.updateMany(
        { payment: { $in: paymentIds } },
        { $set: { customer: nextCustomerId } }
      );
    }
    const Claim = require("../claims/claim.model");
    // A claim's credit is not linked to the builty, so it has to move separately.
    const creditIds = await Claim.distinct("ledgerEntry", { builty: builty._id });
    await CustomerLedgerEntry.updateMany(
      { _id: { $in: creditIds.filter(Boolean) } },
      { $set: { customer: nextCustomerId } }
    );
    await Claim.updateMany(
      { builty: builty._id },
      { $set: { customer: nextCustomerId } }
    );
  }

  await builty.save();
  if (customerChanged) {
    await syncCustomerBuiltyPaymentStatuses(oldCustomerId);
  }
  await syncCustomerBuiltyPaymentStatuses(builty.customer);
  return getBuilty(builty._id);
}

async function setBuiltyAmountPaid(id, targetPaid, meta = {}) {
  const builty = await Builty.findById(id);
  if (!builty) throw httpError("Builty not found", 404);

  const target = roundMoney(Math.min(Math.max(0, Number(targetPaid) || 0), builty.totalAmount || 0));
  const payments = await CustomerPayment.find({ builty: builty._id }).sort({
    paymentDate: -1,
    createdAt: -1,
  });
  const current = roundMoney(payments.reduce((sum, p) => sum + (p.amount || 0), 0));
  const delta = roundMoney(target - current);

  if (Math.abs(delta) < 1e-9) {
    await refreshBuiltyTotals(builty);
    return getBuilty(builty._id);
  }

  if (delta > 0) {
    await recordBuiltyPayment(builty._id, {
      amount: delta,
      paymentDate: meta.paymentDate || new Date(),
      method: meta.method || "cash",
      notes: meta.notes || "Payment updated",
    });
    return getBuilty(builty._id);
  }

  let remaining = roundMoney(-delta);
  for (const payment of payments) {
    if (remaining <= 1e-9) break;
    if (payment.amount <= remaining + 1e-9) {
      remaining = roundMoney(remaining - payment.amount);
      await CustomerLedgerEntry.deleteMany({ payment: payment._id });
      await payment.deleteOne();
    } else {
      const nextAmount = roundMoney(payment.amount - remaining);
      payment.amount = nextAmount;
      await payment.save();
      await CustomerLedgerEntry.updateMany(
        { payment: payment._id },
        { $set: { amount: nextAmount } }
      );
      remaining = 0;
    }
  }

  await refreshBuiltyTotals(builty);
  return getBuilty(builty._id);
}

async function updateBuiltyPayment(builtyId, paymentId, data) {
  const builty = await Builty.findById(builtyId);
  if (!builty) throw httpError("Builty not found", 404);

  const payment = await CustomerPayment.findOne({ _id: paymentId, builty: builty._id });
  if (!payment) throw httpError("Payment not found", 404);

  const nextAmount =
    data.amount !== undefined ? Number(data.amount) : payment.amount;
  if (!Number.isFinite(nextAmount) || nextAmount <= 0) {
    throw httpError("Payment amount must be greater than 0", 400);
  }

  const otherPaid = roundMoney(
    (await CustomerPayment.find({ builty: builty._id, _id: { $ne: payment._id } })).reduce(
      (sum, p) => sum + (p.amount || 0),
      0
    )
  );
  const maxAllowed = roundMoney((builty.totalAmount || 0) - otherPaid);
  if (nextAmount > maxAllowed + 0.01) {
    throw httpError(`Payment exceeds remaining balance (${roundMoney(maxAllowed)})`, 400);
  }

  payment.amount = roundMoney(nextAmount);
  if (data.paymentDate !== undefined) {
    payment.paymentDate = parseDate(data.paymentDate, "Payment date");
  }
  if (data.method !== undefined) payment.method = data.method || "cash";
  if (data.reference !== undefined) payment.reference = String(data.reference || "").trim();
  if (data.notes !== undefined) payment.notes = String(data.notes || "").trim();
  await payment.save();

  await CustomerLedgerEntry.updateMany(
    { payment: payment._id },
    {
      $set: {
        amount: payment.amount,
        entryDate: payment.paymentDate,
        notes: payment.notes || `Payment on builty ${builty.builtyNo}`,
      },
    }
  );

  await refreshBuiltyTotals(builty);
  return getBuilty(builty._id);
}

async function removeBuiltyPayment(builtyId, paymentId) {
  const builty = await Builty.findById(builtyId);
  if (!builty) throw httpError("Builty not found", 404);

  const payment = await CustomerPayment.findOne({ _id: paymentId, builty: builty._id });
  if (!payment) throw httpError("Payment not found", 404);

  await CustomerLedgerEntry.deleteMany({ payment: payment._id });
  await payment.deleteOne();
  await refreshBuiltyTotals(builty);
  return getBuilty(builty._id);
}

async function recordBuiltyPayment(id, data) {
  const builty = await Builty.findById(id);
  if (!builty) throw httpError("Builty not found", 404);

  const amount = Number(data.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw httpError("Payment amount must be greater than 0", 400);
  }
  if (amount > builty.balance + 0.01) {
    throw httpError(`Payment exceeds remaining balance (${builty.balance})`, 400);
  }

  const payment = await CustomerPayment.create({
    customer: builty.customer,
    builty: builty._id,
    amount: roundMoney(amount),
    paymentDate: parseDate(data.paymentDate || new Date(), "Payment date"),
    method: data.method || "cash",
    reference: data.reference?.trim() || "",
    notes: data.notes?.trim() || "",
  });

  await CustomerLedgerEntry.create({
    customer: builty.customer,
    type: "payment",
    amount: payment.amount,
    builty: builty._id,
    payment: payment._id,
    entryDate: payment.paymentDate,
    notes: data.notes?.trim() || `Payment on builty ${builty.builtyNo}`,
  });

  await syncCustomerBuiltyPaymentStatuses(builty.customer);
  return getBuilty(builty._id);
}

/** Undo a builty: puts the goods back in stock and clears its ledger. */
async function removeBuilty(id, { allowPaid = false } = {}) {
  const builty = await Builty.findById(id);
  if (!builty) throw httpError("Builty not found", 404);
  if (!allowPaid && ((builty.amountPaid || 0) > 0 || builty.paymentStatus === "paid")) {
    throw httpError("Cannot delete a paid builty.", 409);
  }

  await inventoryService.deleteMovementsByRef("builty", builty._id);
  await inventoryService.deleteMovementsByRef("builty_edit", builty._id);
  await inventoryService.deleteMovementsByRef("builty_delete", builty._id);

  // Money received stays on the party's account; only the invoice goes.
  await CustomerLedgerEntry.deleteMany({ builty: builty._id, type: "invoice" });
  await CustomerLedgerEntry.updateMany({ builty: builty._id }, { $set: { builty: null } });
  await CustomerPayment.updateMany({ builty: builty._id }, { $set: { builty: null } });
  const customerId = builty.customer;
  await builty.deleteOne();
  await syncCustomerBuiltyPaymentStatuses(customerId);
  return { deleted: true };
}

async function listPayments({ customer, builty, dateFrom, dateTo } = {}) {
  const filter = {};
  if (customer) filter.customer = customer;
  if (builty) filter.builty = builty;
  if (dateFrom || dateTo) {
    filter.paymentDate = {};
    if (dateFrom) filter.paymentDate.$gte = parseDate(dateFrom, "dateFrom");
    if (dateTo) {
      const end = parseDate(dateTo, "dateTo");
      end.setHours(23, 59, 59, 999);
      filter.paymentDate.$lte = end;
    }
  }
  return CustomerPayment.find(filter)
    .populate("customer", "name")
    .populate("builty", "builtyNo billNo")
    .sort({ paymentDate: -1, createdAt: -1 });
}

async function listLedger(customerId) {
  await customerService.getById(customerId);
  const entries = await CustomerLedgerEntry.find({ customer: customerId })
    .populate("builty", "builtyNo billNo")
    .populate("payment", "amount method")
    .sort({ entryDate: -1, createdAt: -1 });
  const balance = await customerService.getBalance(customerId);
  return { entries, balance };
}

async function getSalesReport({ dateFrom, dateTo, groupId, customerId } = {}) {
  const mongoose = require("mongoose");
  const Customer = require("../customers/customer.model");
  const PartyGroup = require("../party-groups/party-group.model");

  const match = {};
  let groupMeta = null;
  let partyMeta = null;

  if (customerId) {
    if (!mongoose.isValidObjectId(customerId)) throw httpError("Invalid party", 400);
    const customer = await Customer.findById(customerId).select("name phone group").lean();
    if (!customer) throw httpError("Party not found", 404);
    partyMeta = {
      id: String(customer._id),
      name: customer.name,
      phone: customer.phone || "",
    };
    match.customer = customer._id;
  } else if (groupId === "__ungrouped__" || groupId === "ungrouped") {
    groupMeta = { id: "", name: "Ungrouped" };
    const members = await Customer.find({
      $or: [{ group: null }, { group: { $exists: false } }],
    })
      .select("_id")
      .lean();
    const ids = members.map((m) => m._id);
    if (ids.length === 0) {
      return emptySalesReport(dateFrom, dateTo, groupMeta, null);
    }
    match.customer = { $in: ids };
  } else if (groupId) {
    if (!mongoose.isValidObjectId(groupId)) throw httpError("Invalid party group", 400);
    const group = await PartyGroup.findById(groupId).lean();
    if (!group) throw httpError("Party group not found", 404);
    groupMeta = { id: String(group._id), name: group.name };
    const members = await Customer.find({ group: group._id }).select("_id").lean();
    const ids = members.map((m) => m._id);
    if (ids.length === 0) {
      return emptySalesReport(dateFrom, dateTo, groupMeta, null);
    }
    match.customer = { $in: ids };
  }

  if (dateFrom || dateTo) {
    match.builtyDate = {};
    if (dateFrom) match.builtyDate.$gte = parseDate(dateFrom, "dateFrom");
    if (dateTo) {
      const end = parseDate(dateTo, "dateTo");
      end.setHours(23, 59, 59, 999);
      match.builtyDate.$lte = end;
    }
  }

  const outstandingMatch = { ...match, balance: { $gt: 0 } };

  // Money that came in during the period, whichever order it was for. Same as the Received report.
  const receivedMatch = {};
  if (match.customer) receivedMatch.customer = match.customer;
  if (match.builtyDate) receivedMatch.paymentDate = match.builtyDate;

  const [allBuilties, outstanding, byCustomer, totals, unitTotals, byProductRows, receivedRows, chequeRows] =
    await Promise.all([
    Builty.find(match)
      .populate("customer", "name phone group")
      .sort({ builtyDate: -1, createdAt: -1 }),
    Builty.find(outstandingMatch)
      .populate("customer", "name phone group")
      .sort({ balance: -1 }),
    Builty.aggregate([
      { $match: match },
      {
        $group: {
          _id: "$customer",
          orderCount: { $sum: 1 },
          totalSales: { $sum: "$totalAmount" },
          totalPaid: { $sum: "$amountPaid" },
          outstanding: { $sum: "$balance" },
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
      { $sort: { totalSales: -1 } },
    ]),
    Builty.aggregate([
      { $match: match },
      {
        $group: {
          _id: null,
          orderCount: { $sum: 1 },
          totalSales: { $sum: "$totalAmount" },
          totalPaid: { $sum: "$amountPaid" },
          outstanding: { $sum: "$balance" },
        },
      },
    ]),
    Builty.aggregate([
      { $match: match },
      ...withNetLineTotal(),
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
          _id: null,
          hubUnits: {
            $sum: {
              $cond: [
                { $eq: [{ $ifNull: ["$productDoc.family", "hub"] }, "hub"] },
                "$items.quantity",
                0,
              ],
            },
          },
          drumUnits: {
            $sum: {
              $cond: [{ $eq: ["$productDoc.family", "drum"] }, "$items.quantity", 0],
            },
          },
          otherUnits: {
            $sum: {
              $cond: [{ $eq: ["$productDoc.family", "other"] }, "$items.quantity", 0],
            },
          },
          totalUnits: { $sum: "$items.quantity" },
          hubSales: {
            $sum: {
              $cond: [
                { $eq: [{ $ifNull: ["$productDoc.family", "hub"] }, "hub"] },
                "$items.netLineTotal",
                0,
              ],
            },
          },
          otherSales: {
            $sum: {
              $cond: [{ $eq: ["$productDoc.family", "other"] }, "$items.netLineTotal", 0],
            },
          },
          drumSales: {
            $sum: {
              $cond: [{ $eq: ["$productDoc.family", "drum"] }, "$items.netLineTotal", 0],
            },
          },
        },
      },
    ]),
    Builty.aggregate([
      { $match: match },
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
          _id: "$items.product",
          name: { $first: { $ifNull: ["$productDoc.name", "Unknown"] } },
          family: { $first: { $ifNull: ["$productDoc.family", "hub"] } },
          quantity: { $sum: "$items.quantity" },
          revenue: { $sum: "$items.netLineTotal" },
        },
      },
      { $sort: { revenue: -1, name: 1 } },
    ]),
    CustomerPayment.aggregate([
      { $match: receivedMatch },
      { $group: { _id: null, total: { $sum: "$amount" }, count: { $sum: 1 } } },
    ]),
    CustomerLedgerEntry.aggregate([
      {
        $match: {
          ...CHEQUE_CREDITS,
          ...(match.customer ? { customer: match.customer } : {}),
          ...(match.builtyDate ? { entryDate: match.builtyDate } : {}),
        },
      },
      { $group: { _id: null, total: { $sum: "$amount" }, count: { $sum: 1 } } },
    ]),
  ]);

  function mapBuiltyRow(b) {
    return {
      orderId: b._id,
      orderNo: b.builtyNo,
      billNo: b.billNo || "",
      invoiceNo: b.billNo || b.builtyNo,
      customer: b.customer?.name || "Unknown",
      customerId: b.customer?._id ? String(b.customer._id) : "",
      groupId: b.customer?.group ? String(b.customer.group) : "",
      orderDate: b.builtyDate,
      dueDate: null,
      totalAmount: roundMoney(b.totalAmount || 0),
      amountPaid: roundMoney(b.amountPaid || 0),
      balance: roundMoney(b.balance || 0),
      paymentStatus: b.paymentStatus,
      href: `/dashboard/builty/${b._id}`,
    };
  }

  const records = allBuilties.map(mapBuiltyRow);
  const unpaidInvoices = outstanding.map(mapBuiltyRow);

  // Net of returns: subtract claims (same rule as the dashboard Production Cost & Profit).
  const claimsPeriod = await require("../claims/claim.service").summarizePeriod(
    match.builtyDate?.$gte,
    match.builtyDate?.$lte,
    { customer: match.customer }
  );
  const t = totals[0] || { orderCount: 0, totalSales: 0, totalPaid: 0, outstanding: 0 };
  const units = unitTotals[0] || {
    hubUnits: 0,
    drumUnits: 0,
    otherUnits: 0,
    totalUnits: 0,
    hubSales: 0,
    drumSales: 0,
    otherSales: 0,
  };

  const topCustomers = byCustomer.map((row) => ({
    customerId: row._id ? String(row._id) : "",
    name: row.customer?.name || "Unknown",
    groupId: row.customer?.group ? String(row.customer.group) : "",
    orderCount: row.orderCount,
    totalSales: roundMoney(row.totalSales),
    totalPaid: roundMoney(row.totalPaid),
    outstanding: roundMoney(row.outstanding),
  }));

  const allGroups = await PartyGroup.find({}).select("name").lean();
  const groupNameMap = new Map(allGroups.map((g) => [String(g._id), g.name]));
  const byGroupMap = new Map();
  for (const p of topCustomers) {
    const key = p.groupId || "__ungrouped__";
    const existing = byGroupMap.get(key);
    if (existing) {
      existing.orderCount += p.orderCount;
      existing.totalSales = roundMoney(existing.totalSales + p.totalSales);
      existing.totalPaid = roundMoney(existing.totalPaid + p.totalPaid);
      existing.outstanding = roundMoney(existing.outstanding + p.outstanding);
      existing.partyCount += 1;
    } else {
      byGroupMap.set(key, {
        groupId: p.groupId || "",
        name: p.groupId ? groupNameMap.get(p.groupId) || "—" : "Ungrouped",
        orderCount: p.orderCount,
        totalSales: p.totalSales,
        totalPaid: p.totalPaid,
        outstanding: p.outstanding,
        partyCount: 1,
      });
    }
  }
  const byGroup = [...byGroupMap.values()]
    .filter((g) => Boolean(g.groupId))
    .sort((a, b) => b.totalSales - a.totalSales);

  const grossByProduct = new Map(
    (byProductRows || []).map((row) => [
      row._id ? String(row._id) : "",
      {
        name: row.name || "Unknown",
        family: row.family,
        quantity: Number(row.quantity) || 0,
        revenue: Number(row.revenue) || 0,
      },
    ])
  );
  for (const [pid, c] of Object.entries(claimsPeriod.byProduct || {})) {
    const cur = grossByProduct.get(pid) || {
      name: c.name || "Unknown",
      family: c.family,
      quantity: 0,
      revenue: 0,
    };
    cur.quantity -= c.units || 0;
    cur.revenue -= c.refund || 0;
    grossByProduct.set(pid, cur);
  }
  const netProductRows = [...grossByProduct.entries()]
    .map(([id, r]) => ({ _id: id, ...r }))
    .sort((a, b) => b.revenue - a.revenue || String(a.name).localeCompare(String(b.name)));

  const byProduct = netProductRows.map((row) => {
    const quantity = Number(row.quantity) || 0;
    const revenue = roundMoney(row.revenue || 0);
    return {
      productId: row._id ? String(row._id) : "",
      name: row.name || "Unknown",
      family: ["hub", "drum", "other"].includes(row.family) ? row.family : "hub",
      quantity: Math.round(quantity),
      avgUnitPrice: quantity > 0 ? roundMoney(revenue / quantity) : 0,
      revenue,
    };
  });

  return {
    period: { from: dateFrom || null, to: dateTo || null },
    group: groupMeta,
    party: partyMeta,
    totals: {
      orderCount: t.orderCount,
      // Net sales and returns are built from the same per-product figures as the
      // dashboard (not the claim header total), so both pages always agree.
      totalSales: roundMoney(
        (units.hubSales || 0) -
          (claimsPeriod.hubRefund || 0) +
          (units.drumSales || 0) -
          (claimsPeriod.drumRefund || 0) +
          (units.otherSales || 0) -
          (claimsPeriod.otherRefund || 0)
      ),
      grossSales: roundMoney(t.totalSales || 0),
      salesReturns: roundMoney(
        (claimsPeriod.hubRefund || 0) +
          (claimsPeriod.drumRefund || 0) +
          (claimsPeriod.otherRefund || 0)
      ),
      /** Paid so far on this period's orders, on any date. Not the money received in it. */
      totalPaid: roundMoney(t.totalPaid || 0),
      moneyReceived: roundMoney((receivedRows[0]?.total || 0) + (chequeRows[0]?.total || 0)),
      moneyReceivedCount: (receivedRows[0]?.count || 0) + (chequeRows[0]?.count || 0),
      outstanding: roundMoney(t.outstanding || 0),
      hubUnits: Number(units.hubUnits || 0) - claimsPeriod.hubUnits,
      drumUnits: Number(units.drumUnits || 0) - claimsPeriod.drumUnits,
      otherUnits: Number(units.otherUnits || 0) - (claimsPeriod.otherUnits || 0),
      totalUnits:
        Number(units.totalUnits || 0) -
        claimsPeriod.hubUnits -
        claimsPeriod.drumUnits -
        (claimsPeriod.otherUnits || 0),
      grossUnits: Number(units.totalUnits || 0),
      returnedUnits:
        claimsPeriod.hubUnits + claimsPeriod.drumUnits + (claimsPeriod.otherUnits || 0),
      hubSales: roundMoney((units.hubSales || 0) - (claimsPeriod.hubRefund || 0)),
      drumSales: roundMoney((units.drumSales || 0) - (claimsPeriod.drumRefund || 0)),
      otherSales: roundMoney((units.otherSales || 0) - (claimsPeriod.otherRefund || 0)),
      partyCount: topCustomers.length,
      groupCount: byGroup.length,
    },
    records,
    outstanding: unpaidInvoices,
    topCustomers,
    byGroup,
    byProduct,
    whoOwes: unpaidInvoices
      .reduce((acc, inv) => {
        const key = String(inv.customerId || inv.customer);
        const existing = acc.find((a) => a.customerId === key);
        if (existing) {
          existing.balance = roundMoney(existing.balance + inv.balance);
          existing.invoices += 1;
        } else {
          acc.push({
            customerId: key,
            name: inv.customer,
            balance: inv.balance,
            invoices: 1,
          });
        }
        return acc;
      }, [])
      .sort((a, b) => b.balance - a.balance),
  };
}

function emptySalesReport(dateFrom, dateTo, groupMeta, partyMeta) {
  return {
    period: { from: dateFrom || null, to: dateTo || null },
    group: groupMeta,
    party: partyMeta,
    totals: {
      orderCount: 0,
      totalSales: 0,
      totalPaid: 0,
      moneyReceived: 0,
      moneyReceivedCount: 0,
      outstanding: 0,
      grossSales: 0,
      salesReturns: 0,
      grossUnits: 0,
      returnedUnits: 0,
      hubUnits: 0,
      drumUnits: 0,
      otherUnits: 0,
      totalUnits: 0,
      hubSales: 0,
      drumSales: 0,
      otherSales: 0,
      partyCount: 0,
      groupCount: 0,
    },
    records: [],
    outstanding: [],
    topCustomers: [],
    byGroup: [],
    byProduct: [],
    whoOwes: [],
  };
}

async function applySettlementDiscount(customerId, discountInput, paymentDate) {
  const wanted = roundMoney(Number(discountInput) || 0);
  if (wanted <= 0) return [];

  await syncCustomerBuiltyPaymentStatuses(customerId);
  const builties = await Builty.find({ customer: customerId }).sort({
    builtyDate: 1,
    createdAt: 1,
  });

  const open = builties
    .map((b) => ({
      builty: b,
      balance: roundMoney(b.balance || 0),
    }))
    .filter((row) => row.balance > 0.001);

  if (!open.length) return [];

  const openTotal = roundMoney(open.reduce((sum, row) => sum + row.balance, 0));
  const toApply = roundMoney(Math.min(wanted, openTotal));
  if (toApply <= 0.001) return [];

  const CustomerLedgerEntry = require("../customers/customer-ledger.model");
  const allocations = [];
  let remaining = toApply;

  for (let i = 0; i < open.length; i++) {
    const { builty, balance } = open[i];
    const isLast = i === open.length - 1;
    const share = isLast
      ? remaining
      : roundMoney(Math.min(balance, (toApply * balance) / openTotal));
    const take = roundMoney(Math.min(balance, Math.max(0, share), remaining));
    if (take <= 0.001) continue;

    builty.discountAmount = roundMoney((builty.discountAmount || 0) + take);
    builty.totalAmount = roundMoney(Math.max(0, (builty.totalAmount || 0) - take));
    await builty.save();

    await CustomerLedgerEntry.updateMany(
      { builty: builty._id, type: "invoice" },
      {
        $set: {
          amount: builty.totalAmount,
          notes: `Builty ${builty.builtyNo}`,
        },
      }
    );

    allocations.push({ builty: builty._id, amount: take });
    remaining = roundMoney(remaining - take);
    if (remaining <= 0.001) break;
  }

  return allocations;
}

async function reverseSettlementDiscount(allocations) {
  const list = Array.isArray(allocations) ? allocations : [];
  if (!list.length) return;

  const CustomerLedgerEntry = require("../customers/customer-ledger.model");
  for (const row of list) {
    const amount = roundMoney(row.amount || 0);
    if (amount <= 0.001 || !row.builty) continue;
    const builty = await Builty.findById(row.builty);
    if (!builty) continue;
    builty.discountAmount = roundMoney(Math.max(0, (builty.discountAmount || 0) - amount));
    builty.totalAmount = roundMoney((builty.totalAmount || 0) + amount);
    await builty.save();
    await CustomerLedgerEntry.updateMany(
      { builty: builty._id, type: "invoice" },
      {
        $set: {
          amount: builty.totalAmount,
          notes: `Builty ${builty.builtyNo}`,
        },
      }
    );
  }
}

module.exports = {
  listBuilties,
  getBuilty,
  createBuilty,
  updateBuilty,
  recordBuiltyPayment,
  updateBuiltyPayment,
  removeBuiltyPayment,
  removeBuilty,
  listPayments,
  listLedger,
  getSalesReport,
  syncCustomerBuiltyPaymentStatuses,
  resyncAllCustomerPaymentStatuses,
  applySettlementDiscount,
  reverseSettlementDiscount,
};
