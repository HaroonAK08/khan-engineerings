const Supplier = require("./supplier.model");
const LedgerEntry = require("../ledger/ledger.model");
const Purchase = require("../purchases/purchase.model");

function httpError(message, statusCode) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function roundMoney(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

async function create(data) {
  const name = data.name?.trim();
  if (!name) throw httpError("Name is required", 400);

  const supplier = await Supplier.create({
    name,
    nameUr: data.nameUr?.trim() || "",
    phone: data.phone?.trim() || "",
    email: data.email?.trim().toLowerCase() || "",
    address: data.address?.trim() || "",
    notes: data.notes?.trim() || "",
    isActive: data.isActive !== undefined ? Boolean(data.isActive) : true,
  });
  return supplier;
}

async function list({ q, active } = {}) {
  const filter = {};
  if (active === "true" || active === true) filter.isActive = true;
  if (active === "false" || active === false) filter.isActive = false;
  if (q?.trim()) {
    const term = q.trim();
    filter.$or = [
      { name: new RegExp(term, "i") },
      { nameUr: new RegExp(term, "i") },
      { phone: new RegExp(term, "i") },
      { email: new RegExp(term, "i") },
    ];
  }
  return Supplier.find(filter).sort({ name: 1 });
}

async function listAllLedger() {
  return LedgerEntry.find({})
    .populate("supplier", "name nameUr")
    .populate("sourceParty", "name")
    .populate("sourceInstrument", "amount dueDate status")
    .populate(
      "purchase",
      "quantityKg ratePerKg invoiceNo materialType totalAmount freightAmount discountAmount discountBasis discountPerKg discountPercent discountType amountPaid balance purchaseDate notes"
    )
    .sort({ entryDate: -1, createdAt: -1 });
}

async function getById(id) {
  const supplier = await Supplier.findById(id);
  if (!supplier) throw httpError("Supplier not found", 404);
  return supplier;
}

async function getBalance(supplierId) {
  const entries = await LedgerEntry.find({ supplier: supplierId });
  let balance = 0;
  for (const e of entries) {
    if (e.type === "purchase") balance += e.amount;
    else if (e.type === "payment") balance -= e.amount;
    else if (e.type === "adjustment") balance += e.signedAmount ?? 0;
  }
  return Math.round(balance * 100) / 100;
}

async function getWithBalance(id) {
  const supplier = await getById(id);
  const balance = await getBalance(id);
  const [purchaseStats, previousPendingAgg, paidAgg] = await Promise.all([
    Purchase.aggregate([
      { $match: { supplier: supplier._id } },
      {
        $group: {
          _id: null,
          totalPurchases: {
            $sum: { $subtract: [{ $add: ["$totalAmount", { $ifNull: ["$freightAmount", 0] }] }, { $ifNull: ["$discountAmount", 0] }] },
          },
          purchaseCount: { $sum: 1 },
          totalDiscount: { $sum: { $ifNull: ["$discountAmount", 0] } },
          discountedPurchases: {
            $sum: { $cond: [{ $gt: [{ $ifNull: ["$discountAmount", 0] }, 0] }, 1, 0] },
          },
          totalKg: { $sum: "$quantityKg" },
        },
      },
    ]),
    LedgerEntry.aggregate([
      {
        $match: {
          supplier: supplier._id,
          type: "adjustment",
          signedAmount: { $gt: 0 },
        },
      },
      { $group: { _id: null, total: { $sum: "$signedAmount" } } },
    ]),
    LedgerEntry.aggregate([
      { $match: { supplier: supplier._id, type: "payment" } },
      { $group: { _id: null, total: { $sum: "$amount" } } },
    ]),
  ]);
  const previousPending = roundMoney(previousPendingAgg[0]?.total || 0);
  const totalPurchases = roundMoney(purchaseStats[0]?.totalPurchases || 0);
  const totalPaid = roundMoney(paidAgg[0]?.total || 0);
  return {
    supplier,
    balance,
    previousPending,
    stats: {
      purchaseCount: purchaseStats[0]?.purchaseCount || 0,
      totalPurchases,
      totalPaid,
      totalDiscount: roundMoney(purchaseStats[0]?.totalDiscount || 0),
      discountedPurchases: purchaseStats[0]?.discountedPurchases || 0,
      totalKg: purchaseStats[0]?.totalKg || 0,
      totalDue: roundMoney(previousPending + totalPurchases),
    },
  };
}

async function update(id, data) {
  const supplier = await getById(id);
  if (data.name !== undefined) {
    const name = data.name.trim();
    if (!name) throw httpError("Name is required", 400);
    supplier.name = name;
  }
  if (data.nameUr !== undefined) supplier.nameUr = data.nameUr.trim();
  if (data.phone !== undefined) supplier.phone = data.phone.trim();
  if (data.email !== undefined) supplier.email = data.email.trim().toLowerCase();
  if (data.address !== undefined) supplier.address = data.address.trim();
  if (data.notes !== undefined) supplier.notes = data.notes.trim();
  if (data.isActive !== undefined) supplier.isActive = Boolean(data.isActive);
  await supplier.save();
  return supplier;
}

async function remove(id) {
  const supplier = await getById(id);
  const purchaseCount = await require("../purchases/purchase.model").countDocuments({
    supplier: id,
  });
  if (purchaseCount > 0) {
    throw httpError("Cannot delete supplier with purchases. Deactivate instead.", 409);
  }
  if (await LedgerEntry.exists({ supplier: id })) {
    throw httpError("Cannot delete supplier with ledger entries. Deactivate instead.", 409);
  }
  await supplier.deleteOne();
  return { ok: true };
}

module.exports = {
  create,
  list,
  listAllLedger,
  getById,
  getWithBalance,
  getBalance,
  update,
  remove,
};
