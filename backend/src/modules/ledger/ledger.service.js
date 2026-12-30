const LedgerEntry = require("./ledger.model");
const Purchase = require("../purchases/purchase.model");
const supplierService = require("../suppliers/supplier.service");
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

function toObjectId(id) {
  if (!id) return null;
  if (id instanceof mongoose.Types.ObjectId) return id;
  if (typeof id === "object" && id._id) return toObjectId(id._id);
  return new mongoose.Types.ObjectId(String(id));
}

const PURCHASE_POPULATE =
  "quantityKg ratePerKg invoiceNo materialType totalAmount freightAmount discountAmount discountBasis discountPerKg discountPercent discountType amountPaid balance purchaseDate notes";

async function syncPurchasePaid(purchaseId) {
  if (!purchaseId) return null;
  const purchase = await Purchase.findById(purchaseId);
  if (!purchase) return null;
  await syncSupplierPurchaseBalances(purchase.supplier);
  return Purchase.findById(purchaseId);
}

/** Payments first cover this month's purchases, then older, then previous pending. */
async function syncSupplierPurchaseBalances(supplierId) {
  const oid = toObjectId(supplierId);
  if (!oid) return;

  const [ledger, purchases] = await Promise.all([
    LedgerEntry.find({
      supplier: oid,
      type: { $in: ["payment", "adjustment"] },
    })
      .select("_id type amount signedAmount entryDate")
      .lean(),
    Purchase.find({ supplier: oid }).sort({ purchaseDate: 1, createdAt: 1 }),
  ]);

  const credits = [];
  const adjustments = [];
  for (const e of ledger) {
    if (e.type === "payment") {
      credits.push({ id: String(e._id), date: e.entryDate, amount: e.amount || 0 });
    } else if ((e.signedAmount || 0) < 0) {
      credits.push({
        id: String(e._id),
        date: e.entryDate,
        amount: Math.abs(e.signedAmount || 0),
      });
    } else if ((e.signedAmount || 0) > 0) {
      adjustments.push(e);
    }
  }

  const allocated = allocateThisMonthFirst(
    [
      ...purchases.map((p) => ({
        id: String(p._id),
        date: p.purchaseDate,
        amount: (p.totalAmount || 0) + (p.freightAmount || 0) - (p.discountAmount || 0),
        kind: "invoice",
      })),
      ...adjustments.map((a) => ({
        id: String(a._id),
        date: a.entryDate,
        amount: a.signedAmount || a.amount || 0,
        kind: "adjustment",
      })),
    ],
    credits
  );
  const paid = paidById(allocated);

  for (const purchase of purchases) {
    const payable = roundMoney(
      (purchase.totalAmount || 0) + (purchase.freightAmount || 0) - (purchase.discountAmount || 0)
    );
    const amountPaid = roundMoney(Math.min(paid.get(String(purchase._id)) || 0, payable));
    const balance = roundMoney(Math.max(0, payable - amountPaid));

    if (
      roundMoney(purchase.amountPaid || 0) !== amountPaid ||
      roundMoney(purchase.balance || 0) !== balance
    ) {
      purchase.amountPaid = amountPaid;
      purchase.balance = balance;
      await purchase.save();
    }
  }
}

async function resyncAllSupplierPurchaseBalances() {
  const [fromPurchases, fromLedger] = await Promise.all([
    Purchase.distinct("supplier"),
    LedgerEntry.distinct("supplier"),
  ]);
  const ids = [
    ...new Set(
      [...fromPurchases, ...fromLedger].map((id) => String(id || "")).filter(Boolean)
    ),
  ];
  for (const id of ids) {
    await syncSupplierPurchaseBalances(id);
  }
  return ids.length;
}

async function listBySupplier(supplierId, { dateFrom, dateTo } = {}) {
  await supplierService.getById(supplierId);
  await syncSupplierPurchaseBalances(supplierId);
  const filter = { supplier: supplierId };
  if (dateFrom || dateTo) {
    filter.entryDate = {};
    if (dateFrom) filter.entryDate.$gte = parseDate(dateFrom, "dateFrom");
    if (dateTo) {
      const end = parseDate(dateTo, "dateTo");
      end.setHours(23, 59, 59, 999);
      filter.entryDate.$lte = end;
    }
  }
  return LedgerEntry.find(filter)
    .populate("purchase", PURCHASE_POPULATE)
    .populate("sourceParty", "name")
    .populate("sourceInstrument", "amount dueDate status")
    .sort({ entryDate: -1, createdAt: -1 });
}

async function getBalance(supplierId) {
  return supplierService.getBalance(supplierId);
}

async function recordPayment(supplierId, data = {}) {
  const { amount, entryDate, notes, purchaseId, appliesTo, method, sourceInstrument, sourceParty } = data;
  const supplier = await supplierService.getById(supplierId);
  const n = roundMoney(Number(amount));
  if (!Number.isFinite(n) || n <= 0) throw httpError("Payment amount must be greater than 0", 400);

  let purchase = null;
  if (purchaseId) {
    purchase = await Purchase.findById(purchaseId);
    if (!purchase) throw httpError("Purchase not found", 404);
    if (String(purchase.supplier) !== String(supplierId)) {
      throw httpError("Purchase does not belong to this supplier", 400);
    }
  }

  let appliesToId = null;
  if (appliesTo) {
    const target = await LedgerEntry.findOne({ _id: appliesTo, supplier: supplierId });
    if (!target) throw httpError("Target ledger entry not found", 404);
    if (target.type === "payment") {
      throw httpError("Payment cannot apply to another payment", 400);
    }
    appliesToId = target._id;
  }

  const date = parseDate(entryDate || new Date(), "Entry date");

  if (!wantsConfirmDuplicate(data)) {
    const { start, end } = dayRange(date);
    const existing = await LedgerEntry.findOne({
      supplier: supplierId,
      type: "payment",
      amount: n,
      entryDate: { $gte: start, $lte: end },
    })
      .select("_id")
      .lean();
    if (existing) {
      const supplierName = supplier?.name || "this supplier";
      const err = sameDayDuplicateError(
        `Trying to create a duplicate payment entry on the same day for "${supplierName}" (${n}). Do you want to continue?`
      );
      err.existingId = existing._id;
      throw err;
    }
  }

  const payMethod = ["cash", "cheque", "online", "bank", "other"].includes(method)
    ? method
    : "cash";
  let sourceInstrumentId = null;
  let sourcePartyId = null;
  if (sourceInstrument) {
    if (!mongoose.isValidObjectId(sourceInstrument)) throw httpError("Invalid source cheque", 400);
    sourceInstrumentId = sourceInstrument;
  }
  if (sourceParty) {
    if (!mongoose.isValidObjectId(sourceParty)) throw httpError("Invalid source party", 400);
    sourcePartyId = sourceParty;
  }

  const entry = await LedgerEntry.create({
    supplier: supplierId,
    type: "payment",
    method: payMethod,
    sourceInstrument: sourceInstrumentId,
    sourceParty: sourcePartyId,
    amount: n,
    purchase: purchase ? purchase._id : null,
    appliesTo: appliesToId,
    entryDate: date,
    notes:
      notes?.trim() ||
      (purchase ? "Payment on purchase" : appliesToId ? "Payment on entry" : "Supplier payment"),
  });

  await syncSupplierPurchaseBalances(supplierId);

  const populated = await LedgerEntry.findById(entry._id).populate("purchase", PURCHASE_POPULATE);
  const balance = await getBalance(supplierId);
  return { entry: populated, balance };
}

async function recordAdjustment(supplierId, { amount, entryDate, notes }) {
  await supplierService.getById(supplierId);
  const n = Number(amount);
  if (!Number.isFinite(n) || n === 0) throw httpError("Adjustment amount must be non-zero", 400);

  const signed = roundMoney(n);
  const entry = await LedgerEntry.create({
    supplier: supplierId,
    type: "adjustment",
    amount: Math.abs(signed),
    signedAmount: signed,
    entryDate: parseDate(entryDate || new Date(), "Entry date"),
    notes: notes?.trim() || (signed > 0 ? "Previous pending" : "Adjustment"),
  });
  await syncSupplierPurchaseBalances(supplierId);
  const balance = await getBalance(supplierId);
  return { entry, balance };
}

async function updateEntry(supplierId, entryId, data) {
  await supplierService.getById(supplierId);
  const entry = await LedgerEntry.findOne({ _id: entryId, supplier: supplierId });
  if (!entry) throw httpError("Ledger entry not found", 404);
  if (entry.type === "purchase") {
    throw httpError("Edit this purchase from inventory / purchase history", 400);
  }

  if (
    entry.sourceInstrument &&
    data.amount !== undefined &&
    roundMoney(Number(data.amount)) !== entry.amount
  ) {
    throw httpError("This payment is a party cheque, so its amount cannot be changed", 400);
  }
  if (data.amount !== undefined) {
    const n = Number(data.amount);
    if (entry.type === "payment") {
      if (!Number.isFinite(n) || n <= 0) throw httpError("Payment amount must be greater than 0", 400);
      entry.amount = roundMoney(n);
      entry.signedAmount = null;
    } else {
      if (!Number.isFinite(n) || n === 0) throw httpError("Adjustment amount must be non-zero", 400);
      const signed = roundMoney(n);
      entry.signedAmount = signed;
      entry.amount = Math.abs(signed);
    }
  }
  if (data.entryDate !== undefined) {
    entry.entryDate = parseDate(data.entryDate, "Entry date");
  }
  if (data.notes !== undefined) {
    entry.notes = String(data.notes).trim();
  }

  await entry.save();
  if (entry.sourceInstrument && data.entryDate !== undefined) {
    const CustomerInstrument = require("../customers/customer-instrument.model");
    const { moveChequeCredit } = require("../customers/cheque-credit");
    await CustomerInstrument.updateOne(
      { _id: entry.sourceInstrument, "transfer.ledgerEntry": entry._id },
      { $set: { "transfer.transferDate": entry.entryDate } }
    );
    await moveChequeCredit(entry.sourceInstrument, entry.entryDate);
  }
  await syncSupplierPurchaseBalances(supplierId);

  const populated = await LedgerEntry.findById(entry._id).populate("purchase", PURCHASE_POPULATE);
  const balance = await getBalance(supplierId);
  return { entry: populated, balance };
}

async function removeEntry(supplierId, entryId) {
  await supplierService.getById(supplierId);
  const entry = await LedgerEntry.findOne({ _id: entryId, supplier: supplierId });
  if (!entry) throw httpError("Ledger entry not found", 404);
  if (entry.type === "purchase") {
    throw httpError("Delete this purchase from inventory / purchase history", 400);
  }
  await entry.deleteOne();
  if (entry.sourceInstrument) {
    const CustomerInstrument = require("../customers/customer-instrument.model");
    await CustomerInstrument.updateOne(
      { _id: entry.sourceInstrument, "transfer.ledgerEntry": entry._id },
      { $set: { status: "pending", "transfer.supplier": null, "transfer.ledgerEntry": null, "transfer.transferDate": null, "transfer.notes": "" } }
    );
    const { removeChequeCredit } = require("../customers/cheque-credit");
    await removeChequeCredit(entry.sourceInstrument);
  }
  await syncSupplierPurchaseBalances(supplierId);
  const balance = await getBalance(supplierId);
  return { balance };
}

module.exports = {
  listBySupplier,
  getBalance,
  recordPayment,
  recordAdjustment,
  updateEntry,
  removeEntry,
  syncPurchasePaid,
  syncSupplierPurchaseBalances,
  resyncAllSupplierPurchaseBalances,
};
