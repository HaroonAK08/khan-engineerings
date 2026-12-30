const Purchase = require("./purchase.model");
const LedgerEntry = require("../ledger/ledger.model");
const supplierService = require("../suppliers/supplier.service");
const { MATERIAL_TYPE_IDS } = require("../domain/mfg.constants");
const {
  dayRange,
  wantsConfirmDuplicate,
  sameDayDuplicateError,
} = require("../../utils/sameDay");
const { allocateThisMonthFirst } = require("../../utils/allocate-payments");
const { memo } = require("../../utils/request-cache");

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

function assertPositiveNumber(value, label) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0)
    throw httpError(`${label} must be greater than 0`, 400);
  return n;
}

function assertNonNegative(value, label) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0)
    throw httpError(`${label} must be 0 or greater`, 400);
  return Math.round(n * 100) / 100;
}

function roundMoney(n) {
  return Math.round(n * 100) / 100;
}

function roundKg(n) {
  return Math.round((Number(n) || 0) * 1000) / 1000;
}

/** Auto invoice when supplier bill number not provided: PUR-YYYYMMDD-001 */
async function nextPurchaseInvoiceNo(purchaseDate) {
  const d =
    purchaseDate instanceof Date
      ? purchaseDate
      : new Date(purchaseDate || Date.now());
  const prefix = d.toISOString().slice(0, 10).replace(/-/g, "");
  const count = await Purchase.countDocuments({
    invoiceNo: new RegExp(`^PUR-${prefix}`),
  });
  return `PUR-${prefix}-${String(count + 1).padStart(3, "0")}`;
}

function computeAmounts({
  quantityKg,
  ratePerKg,
  totalAmount,
  freightAmount = 0,
  discountAmount = 0,
  discountBasis = "total",
  discountPerKg = 0,
  discountPercent = 0,
  amountPaid = 0,
}) {
  let materialTotal;
  let rate;

  if (totalAmount !== undefined && totalAmount !== null && totalAmount !== "") {
    materialTotal = assertPositiveNumber(totalAmount, "Total amount");
    rate = Math.round((materialTotal / quantityKg) * 10000) / 10000;
  } else {
    rate = assertPositiveNumber(ratePerKg, "Rate");
    materialTotal = roundMoney(quantityKg * rate);
  }

  const freight = assertNonNegative(freightAmount ?? 0, "Freight");
  const basis = discountBasis === "per_kg" ? "per_kg" : "total";
  const perKg = assertNonNegative(discountPerKg ?? 0, "Discount per kg");
  const enteredDiscount = assertNonNegative(discountAmount ?? 0, "Discount");
  const legacyPercent = assertNonNegative(
    discountPercent ?? 0,
    "Discount percentage",
  );
  const discount = roundMoney(
    basis === "per_kg"
      ? quantityKg * perKg
      : legacyPercent > 0
        ? (materialTotal + freight) * (legacyPercent / 100)
        : enteredDiscount,
  );
  const grossPayable = roundMoney(materialTotal + freight);
  if (discount > grossPayable)
    throw httpError("Discount cannot exceed payable", 400);
  const payable = roundMoney(grossPayable - discount);
  const paid = assertNonNegative(amountPaid ?? 0, "Amount paid");
  if (paid > payable) throw httpError("Amount paid cannot exceed payable", 400);
  const balance = roundMoney(payable - paid);
  return {
    totalAmount: materialTotal,
    ratePerKg: rate,
    freightAmount: freight,
    discountAmount: discount,
    discountBasis: basis,
    discountPerKg: basis === "per_kg" ? perKg : 0,
    discountPercent: 0,
    amountPaid: paid,
    balance,
    payable,
  };
}

async function create(data) {
  if (!data.supplier) throw httpError("Supplier is required", 400);
  await supplierService.getById(data.supplier);

  const materialType = data.materialType || "scrap";
  if (!MATERIAL_TYPE_IDS.includes(materialType)) {
    throw httpError("Material type must be scrap or daig", 400);
  }

  const quantityKg = assertPositiveNumber(data.quantityKg, "Quantity");
  if (!Number.isInteger(quantityKg)) {
    throw httpError("Quantity must be whole kilograms (no grams)", 400);
  }
  const hasTotal =
    data.totalAmount !== undefined &&
    data.totalAmount !== null &&
    data.totalAmount !== "";
  if (
    !hasTotal &&
    (data.ratePerKg === undefined ||
      data.ratePerKg === null ||
      data.ratePerKg === "")
  ) {
    throw httpError("Provide rate per kg or total amount", 400);
  }
  const {
    totalAmount,
    ratePerKg,
    freightAmount,
    discountAmount,
    discountBasis,
    discountPerKg,
    discountPercent,
    amountPaid,
    balance,
    payable,
  } = computeAmounts({
    quantityKg,
    ratePerKg: data.ratePerKg,
    totalAmount: hasTotal ? data.totalAmount : undefined,
    freightAmount: data.freightAmount ?? 0,
    discountAmount: data.discountAmount ?? 0,
    discountBasis: data.discountBasis ?? "total",
    discountPerKg: data.discountPerKg ?? 0,
    discountPercent: 0,
    amountPaid: data.amountPaid ?? 0,
  });
  const purchaseDate = parseDate(
    data.purchaseDate || new Date(),
    "Purchase date",
  );

  if (!wantsConfirmDuplicate(data)) {
    const { start, end } = dayRange(purchaseDate);
    const existing = await Purchase.findOne({
      supplier: data.supplier,
      materialType,
      quantityKg,
      purchaseDate: { $gte: start, $lte: end },
    })
      .select("_id invoiceNo")
      .lean();
    if (existing) {
      const supplier = await supplierService.getById(data.supplier);
      const supplierName = supplier?.name || "this supplier";
      const err = sameDayDuplicateError(
        `Trying to create a duplicate purchase entry on the same day for "${supplierName}" (${materialType}, ${quantityKg} kg). Do you want to continue?`,
      );
      err.existingId = existing._id;
      throw err;
    }
  }

  const invoiceNo =
    data.invoiceNo?.trim() || (await nextPurchaseInvoiceNo(purchaseDate));

  const purchase = await Purchase.create({
    supplier: data.supplier,
    materialType,
    quantityKg,
    ratePerKg,
    totalAmount,
    freightAmount,
    discountAmount,
    discountBasis,
    discountPerKg,
    discountPercent,
    discountType: ["cash", "advance"].includes(data.discountType)
      ? data.discountType
      : null,
    discountNotes: data.discountNotes?.trim() || "",
    amountPaid,
    balance,
    vehicleNo: data.vehicleNo?.trim() || "",
    purchaseDate,
    invoiceNo,
    notes: data.notes?.trim() || "",
  });

  await LedgerEntry.create({
    supplier: data.supplier,
    type: "purchase",
    amount: payable,
    purchase: purchase._id,
    entryDate: purchaseDate,
    notes: `Purchase ${invoiceNo} (${materialType})`,
  });

  if (amountPaid > 0) {
    await LedgerEntry.create({
      supplier: data.supplier,
      type: "payment",
      amount: amountPaid,
      purchase: purchase._id,
      entryDate: purchaseDate,
      notes: `Payment on purchase ${invoiceNo}`,
    });
  }

  const ledgerService = require("../ledger/ledger.service");
  await ledgerService.syncSupplierPurchaseBalances(data.supplier);

  const populated = await Purchase.findById(purchase._id).populate(
    "supplier",
    "name nameUr phone isActive",
  );
  try {
    const inventoryService = require("../inventory/inventory.service");
    await inventoryService.onPurchaseCreated(populated);
  } catch (e) {
    console.error("Inventory movement (purchase) failed:", e.message);
  }
  return populated;
}

async function list({ supplier, dateFrom, dateTo, q, materialType } = {}) {
  const filter = {};
  if (supplier) filter.supplier = supplier;
  if (materialType && MATERIAL_TYPE_IDS.includes(materialType)) {
    filter.materialType = materialType;
  }
  if (dateFrom || dateTo) {
    filter.purchaseDate = {};
    if (dateFrom) filter.purchaseDate.$gte = parseDate(dateFrom, "dateFrom");
    if (dateTo) {
      const end = parseDate(dateTo, "dateTo");
      end.setHours(23, 59, 59, 999);
      filter.purchaseDate.$lte = end;
    }
  }
  if (q?.trim()) {
    const term = q.trim();
    filter.$or = [
      { invoiceNo: new RegExp(term, "i") },
      { notes: new RegExp(term, "i") },
      { vehicleNo: new RegExp(term, "i") },
    ];
  }

  return Purchase.find(filter)
    .populate("supplier", "name nameUr phone isActive")
    .sort({ purchaseDate: -1, createdAt: -1 });
}

async function getById(id) {
  const purchase = await Purchase.findById(id).populate(
    "supplier",
    "name nameUr phone isActive",
  );
  if (!purchase) throw httpError("Purchase not found", 404);
  return purchase;
}

async function update(id, data) {
  const purchase = await Purchase.findById(id);
  if (!purchase) throw httpError("Purchase not found", 404);

  const oldSupplierId = String(purchase.supplier);
  if (data.supplier) {
    await supplierService.getById(data.supplier);
    purchase.supplier = data.supplier;
  }
  if (data.materialType !== undefined) {
    if (!MATERIAL_TYPE_IDS.includes(data.materialType)) {
      throw httpError("Material type must be scrap or daig", 400);
    }
    purchase.materialType = data.materialType;
  }
  if (data.quantityKg !== undefined) {
    purchase.quantityKg = assertPositiveNumber(data.quantityKg, "Quantity");
    if (!Number.isInteger(purchase.quantityKg)) {
      throw httpError("Quantity must be whole kilograms (no grams)", 400);
    }
  }

  const hasTotal =
    data.totalAmount !== undefined &&
    data.totalAmount !== null &&
    data.totalAmount !== "";
  // Ignore old amountPaid for validation — payments are supplier-level and
  // re-allocated by syncPurchasePaid after save. Clamping avoids blocking
  // rate/qty edits when the new payable is lower than a prior allocation.
  const amounts = computeAmounts({
    quantityKg: purchase.quantityKg,
    ratePerKg:
      data.ratePerKg !== undefined ? data.ratePerKg : purchase.ratePerKg,
    totalAmount: hasTotal ? data.totalAmount : undefined,
    freightAmount:
      data.freightAmount !== undefined
        ? data.freightAmount
        : purchase.freightAmount,
    discountAmount:
      data.discountAmount !== undefined
        ? data.discountAmount
        : purchase.discountAmount,
    discountBasis:
      data.discountBasis !== undefined
        ? data.discountBasis
        : purchase.discountBasis || "total",
    discountPerKg:
      data.discountPerKg !== undefined
        ? data.discountPerKg
        : purchase.discountPerKg || 0,
    discountPercent: 0,
    amountPaid: 0,
  });
  purchase.ratePerKg = amounts.ratePerKg;
  purchase.totalAmount = amounts.totalAmount;
  purchase.freightAmount = amounts.freightAmount;
  purchase.discountAmount = amounts.discountAmount;
  purchase.discountBasis = amounts.discountBasis;
  purchase.discountPerKg = amounts.discountPerKg;
  purchase.discountPercent = 0;
  if (data.discountType !== undefined) {
    purchase.discountType = ["cash", "advance"].includes(data.discountType)
      ? data.discountType
      : null;
  }
  if (data.discountNotes !== undefined)
    purchase.discountNotes = String(data.discountNotes).trim();
  purchase.amountPaid = Math.min(
    roundMoney(purchase.amountPaid || 0),
    amounts.payable,
  );
  purchase.balance = roundMoney(amounts.payable - purchase.amountPaid);

  if (data.purchaseDate !== undefined) {
    purchase.purchaseDate = parseDate(data.purchaseDate, "Purchase date");
  }
  if (data.invoiceNo !== undefined) purchase.invoiceNo = data.invoiceNo.trim();
  if (data.notes !== undefined) purchase.notes = data.notes.trim();
  if (data.vehicleNo !== undefined) purchase.vehicleNo = data.vehicleNo.trim();

  await purchase.save();

  const ledger = await LedgerEntry.findOne({
    purchase: purchase._id,
    type: "purchase",
  });
  if (ledger) {
    ledger.supplier = purchase.supplier;
    ledger.amount = amounts.payable;
    ledger.entryDate = purchase.purchaseDate;
    ledger.notes = purchase.invoiceNo
      ? `Purchase ${purchase.invoiceNo} (${purchase.materialType})`
      : `Purchase ${purchase.quantityKg} kg ${purchase.materialType} @ ${purchase.ratePerKg}/kg` +
        (purchase.freightAmount > 0
          ? ` + freight ${purchase.freightAmount}`
          : "");
    await ledger.save();
  }

  const {
    syncPurchasePaid,
    syncSupplierPurchaseBalances,
  } = require("../ledger/ledger.service");
  await syncPurchasePaid(purchase._id);
  if (oldSupplierId !== String(purchase.supplier)) {
    await syncSupplierPurchaseBalances(oldSupplierId);
  }

  try {
    const inventoryService = require("../inventory/inventory.service");
    await inventoryService.onPurchaseUpdated(purchase);
  } catch (e) {
    console.error("Inventory movement (purchase update) failed:", e.message);
  }

  return Purchase.findById(purchase._id).populate(
    "supplier",
    "name nameUr phone isActive",
  );
}

async function remove(id) {
  const purchase = await Purchase.findById(id);
  if (!purchase) throw httpError("Purchase not found", 404);
  await LedgerEntry.deleteMany({ purchase: purchase._id });
  try {
    const inventoryService = require("../inventory/inventory.service");
    await inventoryService.onPurchaseDeleted(purchase._id);
  } catch (e) {
    console.error("Inventory movement cleanup (purchase) failed:", e.message);
  }
  await purchase.deleteOne();
  const ledgerService = require("../ledger/ledger.service");
  await ledgerService.syncSupplierPurchaseBalances(purchase.supplier);
  return { ok: true };
}

/**
 * Purchased / consumed / available kg for one material type.
 * Memoised per request: inventory overview, alerts and several finance paths
 * all ask for the same two material types while building one response.
 */
async function aggregateStockForMaterial(materialType) {
  return memo(`purchases:stock:${materialType}`, () =>
    computeStockForMaterial(materialType),
  );
}

async function computeStockForMaterial(materialType) {
  const productionService = require("../production/production.service");
  const result = await Purchase.aggregate([
    { $match: { materialType } },
    {
      $group: {
        _id: null,
        totalKg: { $sum: "$quantityKg" },
        totalSpend: {
          $sum: {
            $subtract: [
              { $add: ["$totalAmount", { $ifNull: ["$freightAmount", 0] }] },
              { $ifNull: ["$discountAmount", 0] },
            ],
          },
        },
        purchaseCount: { $sum: 1 },
        avgRate: { $avg: "$ratePerKg" },
      },
    },
  ]);
  const row = result[0] || {
    totalKg: 0,
    totalSpend: 0,
    purchaseCount: 0,
    avgRate: 0,
  };
  const purchasedKg = Math.round((row.totalKg || 0) * 1000) / 1000;

  // Phase A+: production consumes per material type via new/legacy batches.
  let consumedKg = 0;
  if (materialType === "scrap" || materialType === "daig") {
    consumedKg =
      Math.round(
        (await productionService.sumNetConsumedForMaterial(materialType)) *
          1000,
      ) / 1000;
  }

  const returnedKg = await require("../inventory/inventory.service").claimReturnedKg(
    materialType,
  );
  const availableKg = roundKg(purchasedKg + returnedKg - consumedKg);

  return {
    material: materialType,
    materialType,
    unit: "kg",
    purchasedKg,
    consumedKg,
    returnedKg,
    totalKg: availableKg,
    availableKg,
    totalSpend: roundMoney(row.totalSpend || 0),
    purchaseCount: row.purchaseCount || 0,
    avgRate: roundMoney(row.avgRate || 0),
  };
}

async function getStock({ materialType } = {}) {
  if (materialType && MATERIAL_TYPE_IDS.includes(materialType)) {
    return aggregateStockForMaterial(materialType);
  }

  const [scrap, daig] = await Promise.all([
    aggregateStockForMaterial("scrap"),
    aggregateStockForMaterial("daig"),
  ]);

  // Backward-compatible default shape = scrap (existing UI)
  return {
    ...scrap,
    byMaterial: { scrap, daig },
  };
}

async function getReport({ dateFrom, dateTo, supplier, materialType } = {}) {
  const mongoose = require("mongoose");
  const Supplier = require("../suppliers/supplier.model");
  const match = {};
  let partyMeta = null;

  if (supplier) {
    if (!mongoose.isValidObjectId(supplier))
      throw httpError("Invalid supplier id", 400);
    const supplierDoc = await Supplier.findById(supplier)
      .select("name nameUr phone")
      .lean();
    if (!supplierDoc) throw httpError("Supplier not found", 404);
    partyMeta = {
      id: String(supplierDoc._id),
      name: supplierDoc.name,
      phone: supplierDoc.phone || "",
    };
    match.supplier = new mongoose.Types.ObjectId(supplier);
  }
  if (materialType && MATERIAL_TYPE_IDS.includes(materialType)) {
    match.materialType = materialType;
  }
  if (dateFrom || dateTo) {
    match.purchaseDate = {};
    if (dateFrom) match.purchaseDate.$gte = parseDate(dateFrom, "dateFrom");
    if (dateTo) {
      const end = parseDate(dateTo, "dateTo");
      end.setHours(23, 59, 59, 999);
      match.purchaseDate.$lte = end;
    }
  }

  const [purchases, bySupplier, byPartyAgg, summary, byMaterialType] =
    await Promise.all([
      Purchase.find(match)
        .populate("supplier", "name nameUr phone")
        .sort({ purchaseDate: -1, createdAt: -1 })
        .lean(),
      Purchase.aggregate([
        { $match: match },
        {
          $group: {
            _id: { supplier: "$supplier", materialType: "$materialType" },
            totalKg: { $sum: "$quantityKg" },
            totalSpend: {
              $sum: {
                $subtract: [
                  {
                    $add: ["$totalAmount", { $ifNull: ["$freightAmount", 0] }],
                  },
                  { $ifNull: ["$discountAmount", 0] },
                ],
              },
            },
            totalDiscount: { $sum: { $ifNull: ["$discountAmount", 0] } },
            purchaseCount: { $sum: 1 },
            avgRate: { $avg: "$ratePerKg" },
            minRate: { $min: "$ratePerKg" },
            maxRate: { $max: "$ratePerKg" },
          },
        },
        {
          $lookup: {
            from: "suppliers",
            localField: "_id.supplier",
            foreignField: "_id",
            as: "supplier",
          },
        },
        { $unwind: { path: "$supplier", preserveNullAndEmptyArrays: true } },
        { $sort: { "supplier.name": 1, "_id.materialType": 1 } },
      ]),
      Purchase.aggregate([
        { $match: match },
        {
          $group: {
            _id: "$supplier",
            totalKg: { $sum: "$quantityKg" },
            totalSpend: {
              $sum: {
                $subtract: [
                  {
                    $add: ["$totalAmount", { $ifNull: ["$freightAmount", 0] }],
                  },
                  { $ifNull: ["$discountAmount", 0] },
                ],
              },
            },
            totalDiscount: { $sum: { $ifNull: ["$discountAmount", 0] } },
            purchaseCount: { $sum: 1 },
            avgRate: { $avg: "$ratePerKg" },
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
        { $sort: { totalSpend: -1 } },
      ]),
      Purchase.aggregate([
        { $match: match },
        {
          $group: {
            _id: null,
            totalKg: { $sum: "$quantityKg" },
            totalSpend: {
              $sum: {
                $subtract: [
                  {
                    $add: ["$totalAmount", { $ifNull: ["$freightAmount", 0] }],
                  },
                  { $ifNull: ["$discountAmount", 0] },
                ],
              },
            },
            totalDiscount: { $sum: { $ifNull: ["$discountAmount", 0] } },
            purchaseCount: { $sum: 1 },
            avgRate: { $avg: "$ratePerKg" },
          },
        },
      ]),
      Purchase.aggregate([
        { $match: match },
        {
          $group: {
            _id: "$materialType",
            totalKg: { $sum: "$quantityKg" },
            totalSpend: {
              $sum: {
                $subtract: [
                  {
                    $add: ["$totalAmount", { $ifNull: ["$freightAmount", 0] }],
                  },
                  { $ifNull: ["$discountAmount", 0] },
                ],
              },
            },
            totalDiscount: { $sum: { $ifNull: ["$discountAmount", 0] } },
            purchaseCount: { $sum: 1 },
            avgRate: { $avg: "$ratePerKg" },
          },
        },
      ]),
    ]);

  const records = purchases.map((p) => {
    const supplierObj =
      p.supplier && typeof p.supplier === "object" ? p.supplier : null;
    const spend = roundMoney(
      (p.totalAmount || 0) + (p.freightAmount || 0) - (p.discountAmount || 0),
    );
    return {
      id: String(p._id),
      date: p.purchaseDate,
      invoiceNo: p.invoiceNo || "—",
      supplierId: supplierObj?._id
        ? String(supplierObj._id)
        : String(p.supplier || ""),
      supplierName: supplierObj?.name || "Unknown",
      materialType: p.materialType || "scrap",
      quantityKg: p.quantityKg || 0,
      ratePerKg: roundMoney(p.ratePerKg || 0),
      totalAmount: roundMoney(p.totalAmount || 0),
      freightAmount: roundMoney(p.freightAmount || 0),
      discountAmount: roundMoney(p.discountAmount || 0),
      discountBasis: p.discountBasis || "total",
      discountPerKg: roundMoney(p.discountPerKg || 0),
      discountPercent: roundMoney(p.discountPercent || 0),
      discountType: p.discountType || null,
      spend,
      amountPaid: roundMoney(p.amountPaid || 0),
      balance: roundMoney(p.balance || 0),
      href: supplierObj?._id
        ? `/dashboard/suppliers/${supplierObj._id}`
        : "/dashboard/suppliers",
    };
  });

  const suppliers = bySupplier.map((row) => ({
    supplierId: row._id.supplier ? String(row._id.supplier) : "",
    materialType: row._id.materialType || "scrap",
    name: row.supplier?.name || "Unknown",
    totalKg: Math.round(row.totalKg * 1000) / 1000,
    totalSpend: roundMoney(row.totalSpend),
    totalDiscount: roundMoney(row.totalDiscount),
    purchaseCount: row.purchaseCount,
    avgRate: roundMoney(row.avgRate),
    minRate: roundMoney(row.minRate),
    maxRate: roundMoney(row.maxRate),
  }));

  const byParty = byPartyAgg.map((row) => ({
    supplierId: row._id ? String(row._id) : "",
    name: row.supplier?.name || "Unknown",
    totalKg: Math.round(row.totalKg * 1000) / 1000,
    totalSpend: roundMoney(row.totalSpend),
    totalDiscount: roundMoney(row.totalDiscount),
    purchaseCount: row.purchaseCount,
    avgRate: roundMoney(row.avgRate),
  }));

  const totals = summary[0] || {
    totalKg: 0,
    totalSpend: 0,
    totalDiscount: 0,
    purchaseCount: 0,
    avgRate: 0,
  };
  const bestRateSupplier = suppliers.length > 0 ? suppliers[0] : null;
  const paid = await paidInPeriodByMaterial({ dateFrom, dateTo, supplier });

  return {
    period: { from: dateFrom || null, to: dateTo || null },
    party: partyMeta,
    totals: {
      totalKg: Math.round((totals.totalKg || 0) * 1000) / 1000,
      totalSpend: roundMoney(totals.totalSpend || 0),
      totalDiscount: roundMoney(totals.totalDiscount || 0),
      totalPaid: paid.total,
      paidKg: paid.totalKg,
      purchaseCount: totals.purchaseCount || 0,
      avgRate: roundMoney(totals.avgRate || 0),
      supplierCount: byParty.length,
    },
    records,
    byParty,
    bySupplier: suppliers,
    byMaterialType: ["scrap", "daig"].map((materialType) => {
      const row = byMaterialType.find(
        (r) => (r._id || "scrap") === materialType,
      );
      return {
        materialType,
        totalKg: Math.round((row?.totalKg || 0) * 1000) / 1000,
        totalSpend: roundMoney(row?.totalSpend || 0),
        totalDiscount: roundMoney(row?.totalDiscount || 0),
        totalPaid: materialType === "daig" ? paid.daig : paid.scrap,
        paidKg: materialType === "daig" ? paid.daigKg : paid.scrapKg,
        purchaseCount: row?.purchaseCount || 0,
        avgRate: roundMoney(row?.avgRate || 0),
      };
    }),
    bestRateSupplier,
  };
}

async function paidInPeriodByMaterial({ dateFrom, dateTo, supplier } = {}) {
  const mongoose = require("mongoose");
  const match = { type: "payment" };
  if (supplier) {
    if (!mongoose.isValidObjectId(supplier))
      throw httpError("Invalid supplier id", 400);
    match.supplier = new mongoose.Types.ObjectId(supplier);
  }
  if (dateFrom || dateTo) {
    match.entryDate = {};
    if (dateFrom) match.entryDate.$gte = parseDate(dateFrom, "dateFrom");
    if (dateTo) {
      const end = parseDate(dateTo, "dateTo");
      end.setHours(23, 59, 59, 999);
      match.entryDate.$lte = end;
    }
  }

  const periodPayments = await LedgerEntry.find(match)
    .select("supplier amount")
    .lean();
  const empty = {
    scrap: 0,
    daig: 0,
    other: 0,
    total: 0,
    scrapKg: 0,
    daigKg: 0,
    totalKg: 0,
  };
  if (!periodPayments.length) return empty;

  const periodIds = new Set(periodPayments.map((p) => String(p._id)));
  const supplierIds = [
    ...new Set(
      periodPayments.map((p) => String(p.supplier || "")).filter(Boolean),
    ),
  ];
  const supplierOids = supplierIds.map((id) => new mongoose.Types.ObjectId(id));

  const [purchases, ledger] = await Promise.all([
    Purchase.find({ supplier: { $in: supplierOids } })
      .select(
        "supplier materialType quantityKg totalAmount freightAmount discountAmount purchaseDate",
      )
      .lean(),
    LedgerEntry.find({
      supplier: { $in: supplierOids },
      type: { $in: ["payment", "adjustment"] },
    })
      .select("supplier type amount signedAmount entryDate")
      .lean(),
  ]);

  const purchasesBySupplier = new Map();
  for (const purchase of purchases) {
    const sid = String(purchase.supplier);
    const list = purchasesBySupplier.get(sid) || [];
    list.push(purchase);
    purchasesBySupplier.set(sid, list);
  }
  const ledgerBySupplier = new Map();
  for (const entry of ledger) {
    const sid = String(entry.supplier);
    const list = ledgerBySupplier.get(sid) || [];
    list.push(entry);
    ledgerBySupplier.set(sid, list);
  }

  const paid = { scrap: 0, daig: 0, other: 0 };
  const paidKg = { scrap: 0, daig: 0 };

  for (const sid of supplierIds) {
    const supplierPurchases = purchasesBySupplier.get(sid) || [];
    const entries = ledgerBySupplier.get(sid) || [];
    const credits = [];
    const adjustments = [];
    for (const entry of entries) {
      if (entry.type === "payment") {
        credits.push({
          id: String(entry._id),
          date: entry.entryDate,
          amount: entry.amount || 0,
        });
      } else if ((entry.signedAmount || 0) < 0) {
        credits.push({
          id: String(entry._id),
          date: entry.entryDate,
          amount: Math.abs(entry.signedAmount || 0),
        });
      } else if ((entry.signedAmount || 0) > 0) {
        adjustments.push(entry);
      }
    }

    const purchaseById = new Map(
      supplierPurchases.map((purchase) => [String(purchase._id), purchase]),
    );
    const allocated = allocateThisMonthFirst(
      [
        ...supplierPurchases.map((purchase) => ({
          id: String(purchase._id),
          date: purchase.purchaseDate,
          amount:
            (purchase.totalAmount || 0) +
            (purchase.freightAmount || 0) -
            (purchase.discountAmount || 0),
          kind: "invoice",
        })),
        ...adjustments.map((entry) => ({
          id: String(entry._id),
          date: entry.entryDate,
          amount: entry.signedAmount || entry.amount || 0,
          kind: "adjustment",
        })),
      ],
      credits,
    );

    const appliedByPayment = new Map();
    for (const app of allocated.applications || []) {
      if (!periodIds.has(app.paymentId)) continue;
      appliedByPayment.set(
        app.paymentId,
        roundMoney((appliedByPayment.get(app.paymentId) || 0) + app.amount),
      );
      const purchase = purchaseById.get(app.chargeId);
      if (!purchase) {
        paid.other += app.amount;
        continue;
      }
      const mt = purchase.materialType === "daig" ? "daig" : "scrap";
      paid[mt] += app.amount;
      const qty = Number(purchase.quantityKg) || 0;
      const payable =
        (purchase.totalAmount || 0) +
        (purchase.freightAmount || 0) -
        (purchase.discountAmount || 0);
      if (qty > 0 && payable > 0) {
        paidKg[mt] += qty * (app.amount / payable);
      }
    }

    for (const payment of periodPayments) {
      if (String(payment.supplier || "") !== sid) continue;
      const leftover = roundMoney(
        (payment.amount || 0) -
          (appliedByPayment.get(String(payment._id)) || 0),
      );
      if (leftover > 0.009) paid.other += leftover;
    }
  }

  return {
    scrap: roundMoney(paid.scrap),
    daig: roundMoney(paid.daig),
    other: roundMoney(paid.other),
    total: roundMoney(paid.scrap + paid.daig + paid.other),
    scrapKg: roundKg(paidKg.scrap),
    daigKg: roundKg(paidKg.daig),
    totalKg: roundKg(paidKg.scrap + paidKg.daig),
  };
}

module.exports = { create, list, getById, update, remove, getStock, getReport };
