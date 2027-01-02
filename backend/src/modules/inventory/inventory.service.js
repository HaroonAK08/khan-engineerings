const StockMovement = require("./movement.model");
const ProductCategory = require("./category.model");
const ProductSize = require("./size.model");
const Warehouse = require("./warehouse.model");
const Product = require("../products/product.model");
const purchaseService = require("../purchases/purchase.service");
const ProductionBatch = require("../production/production.model");
const {
  ACTIVE_STOCK_ITEM_TYPE_IDS,
  materialTypeToItemType,
} = require("../domain/mfg.constants");
const {
  dayRange,
  wantsConfirmDuplicate,
  sameDayDuplicateError,
} = require("../../utils/sameDay");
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

function parseDayEnd(value, label = "Date") {
  const raw = String(value || "").slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (m) {
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999);
  }
  const d = parseDate(value, label);
  d.setHours(23, 59, 59, 999);
  return d;
}

function parseMovementDate(value) {
  if (!value) return new Date();
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return new Date(value.getFullYear(), value.getMonth(), value.getDate(), 12, 0, 0, 0);
  }
  const raw = String(value).slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (m) {
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0, 0);
  }
  return parseDate(value, "movementDate");
}

function roundQty(n) {
  return Math.round(n * 1000) / 1000;
}

async function getDefaultWarehouse() {
  let wh = await Warehouse.findOne({ isDefault: true, isActive: true });
  if (!wh) wh = await Warehouse.findOne({ code: "MAIN", isActive: true });
  if (!wh) wh = await Warehouse.findOne({ isActive: true, code: { $ne: "OLD" } }).sort({ createdAt: 1 });
  if (!wh) {
    wh = await Warehouse.create({
      name: "Main Warehouse",
      code: "MAIN",
      location: "",
      isDefault: true,
      isActive: true,
    });
  } else if (!wh.isDefault) {
    await Warehouse.updateMany({}, { $set: { isDefault: false } });
    wh.isDefault = true;
    if (!wh.code) wh.code = "MAIN";
    await wh.save();
  }
  return wh;
}

async function getOldWarehouse() {
  let wh = await Warehouse.findOne({ code: "OLD", isActive: true });
  if (!wh) {
    wh = await Warehouse.findOne({ name: /^old inventory$/i, isActive: true });
  }
  if (!wh) {
    wh = await Warehouse.create({
      name: "Old Inventory",
      code: "OLD",
      location: "Legacy / previous stock",
      isDefault: false,
      isActive: true,
    });
  } else if (wh.code !== "OLD") {
    wh.code = "OLD";
    await wh.save();
  }
  return wh;
}

async function ensureStockWarehouses() {
  const [newWh, oldWh] = await Promise.all([getDefaultWarehouse(), getOldWarehouse()]);
  return { newWarehouse: newWh, oldWarehouse: oldWh };
}

async function recordMovement(data) {
  const quantity = Number(data.quantity);
  if (!Number.isFinite(quantity) || quantity <= 0) return null;

  const movementDate = parseMovementDate(
    data.movementDate || data.movementDate
  );
  const refType = data.refType || data.refType || "";
  const refId = data.refId || data.refId || null;

  return StockMovement.create({
    itemType: data.itemType,
    direction: data.direction,
    reason: data.reason,
    quantity: roundQty(quantity),
    unit:
      data.unit ||
      (data.itemType === "finished_good" ? "pcs" : "kg"),
    product: data.product || null,
    warehouse: data.warehouse || null,
    refType,
    refId,
    movementDate,
    notes: data.notes || "",
  });
}

async function deleteMovementsByRef(refType, refId) {
  if (!refId) return;
  await StockMovement.deleteMany({
    $or: [
      { refType, refId },
      { refType: refType, refId },
    ],
  });
}

/** Called when a raw material purchase is created */
async function onPurchaseCreated(purchase) {
  const wh = await getDefaultWarehouse();
  const materialType = purchase.materialType || "scrap";
  const itemType = materialTypeToItemType(materialType);
  await recordMovement({
    itemType,
    direction: "in",
    reason: "purchase",
    quantity: purchase.quantityKg,
    unit: "kg",
    warehouse: wh._id,
    refType: "purchase",
    refId: purchase._id,
    movementDate: purchase.purchaseDate,
    notes: purchase.invoiceNo
      ? `Invoice ${purchase.invoiceNo}`
      : `${materialType} purchase`,
  });
}

async function onPurchaseUpdated(purchase) {
  await deleteMovementsByRef("purchase", purchase._id);
  await onPurchaseCreated(purchase);
}

async function onPurchaseDeleted(purchaseId) {
  await deleteMovementsByRef("purchase", purchaseId);
}

/** Called when a production batch is created (legacy one-shot batches) */
async function onBatchCreated(batch) {
  const wh =
    (batch.product?.defaultWarehouse && { _id: batch.product.defaultWarehouse }) ||
    (await getDefaultWarehouse());

  const productId = batch.product?._id || batch.product;
  const netConsumed = Math.max(0, batch.inputScrapKg - batch.returnedScrapKg);

  if (netConsumed > 0) {
    await recordMovement({
      itemType: "raw_scrap",
      direction: "out",
      reason: "production_consume",
      quantity: netConsumed,
      unit: "kg",
      warehouse: wh._id,
      refType: "production",
      refId: batch._id,
      movementDate: batch.productionDate,
      notes: `Batch ${batch.batchNo} net consume`,
    });
  }

  if (batch.goodUnits > 0) {
    await recordMovement({
      itemType: "finished_good",
      direction: "in",
      reason: "production_output",
      quantity: batch.goodUnits,
      unit: "pcs",
      product: productId,
      warehouse: wh._id,
      refType: "production",
      refId: batch._id,
      movementDate: batch.productionDate,
      notes: `Batch ${batch.batchNo} good units`,
    });
  }
}

/** Phase B: consume furnace inputs when batch starts */
async function onBatchInputsConsumed(batch) {
  const wh = await getDefaultWarehouse();
  for (const inp of batch.inputs || []) {
    if (!inp.quantityKg || inp.quantityKg <= 0) continue;
    const materialType = inp.materialType === "daig" ? "daig" : "scrap";
    await recordMovement({
      itemType: materialTypeToItemType(materialType),
      direction: "out",
      reason: "production_consume",
      quantity: inp.quantityKg,
      unit: "kg",
      warehouse: wh._id,
      refType: "production",
      refId: batch._id,
      movementDate: batch.productionDate,
      notes: `Batch ${batch.batchNo} ${materialType} input`,
    });
  }
}

async function onTurningBreakage() {
  // Breakage no longer returns to a reusable pool.
}

function finishedLinesFromBatch(batch) {
  const lines = [];
  for (const p of batch.outputProgress || []) {
    const qty = Number(p.finishedQty || p.goodAfterTurning || 0);
    if (qty > 0 && p.product) lines.push({ product: p.product, qty });
  }
  if (lines.length) return lines;
  for (const o of batch.outputs || []) {
    const qty = Number(o.quantity || 0);
    if (qty > 0 && o.product) lines.push({ product: o.product, qty });
  }
  if (lines.length) return lines;
  const qty = Number(batch.goodUnits || 0);
  if (qty > 0 && batch.product) lines.push({ product: batch.product, qty });
  return lines;
}

async function onBatchFinished(batch) {
  if (batch.previousYear) return;
  const wh = await getDefaultWarehouse();
  const date = batch.productionDate || new Date();
  for (const line of finishedLinesFromBatch(batch)) {
    const product = await Product.findById(line.product);
    const warehouseId = product?.defaultWarehouse || wh._id;
    await recordMovement({
      itemType: "finished_good",
      direction: "in",
      reason: "production_output",
      quantity: line.qty,
      unit: "pcs",
      product: line.product,
      warehouse: warehouseId,
      refType: "production",
      refId: batch._id,
      movementDate: date,
      notes: `Batch ${batch.batchNo || batch._id} finished`,
    });
  }
}

async function onBatchDeleted(batchId) {
  await deleteMovementsByRef("production", batchId);
}

async function crudList(Model, { q, active } = {}, nameField = "name") {
  const filter = {};
  if (active === "true" || active === true) filter.isActive = true;
  if (active === "false" || active === false) filter.isActive = false;
  if (q?.trim()) filter[nameField] = new RegExp(q.trim(), "i");
  return Model.find(filter).sort({ name: 1 });
}

async function createCategory(data) {
  const name = data.name?.trim();
  if (!name) throw httpError("Name is required", 400);
  return ProductCategory.create({
    name,
    description: data.description?.trim() || "",
    isActive: data.isActive !== undefined ? Boolean(data.isActive) : true,
  });
}

async function updateCategory(id, data) {
  const row = await ProductCategory.findById(id);
  if (!row) throw httpError("Category not found", 404);
  if (data.name !== undefined) {
    const name = data.name.trim();
    if (!name) throw httpError("Name is required", 400);
    row.name = name;
  }
  if (data.description !== undefined) row.description = data.description.trim();
  if (data.isActive !== undefined) row.isActive = Boolean(data.isActive);
  await row.save();
  return row;
}

async function removeCategory(id) {
  const inUse = await Product.countDocuments({ category: id });
  if (inUse > 0) throw httpError("Category is used by products. Deactivate instead.", 409);
  const row = await ProductCategory.findById(id);
  if (!row) throw httpError("Category not found", 404);
  await row.deleteOne();
  return { ok: true };
}

async function createSize(data) {
  const name = data.name?.trim();
  if (!name) throw httpError("Name is required", 400);
  return ProductSize.create({
    name,
    code: data.code?.trim() || "",
    description: data.description?.trim() || "",
    isActive: data.isActive !== undefined ? Boolean(data.isActive) : true,
  });
}

async function updateSize(id, data) {
  const row = await ProductSize.findById(id);
  if (!row) throw httpError("Size not found", 404);
  if (data.name !== undefined) {
    const name = data.name.trim();
    if (!name) throw httpError("Name is required", 400);
    row.name = name;
  }
  if (data.code !== undefined) row.code = data.code.trim();
  if (data.description !== undefined) row.description = data.description.trim();
  if (data.isActive !== undefined) row.isActive = Boolean(data.isActive);
  await row.save();
  return row;
}

async function removeSize(id) {
  const inUse = await Product.countDocuments({ size: id });
  if (inUse > 0) throw httpError("Size is used by products. Deactivate instead.", 409);
  const row = await ProductSize.findById(id);
  if (!row) throw httpError("Size not found", 404);
  await row.deleteOne();
  return { ok: true };
}

async function createWarehouse(data) {
  const name = data.name?.trim();
  if (!name) throw httpError("Name is required", 400);
  if (data.isDefault) {
    await Warehouse.updateMany({}, { $set: { isDefault: false } });
  }
  return Warehouse.create({
    name,
    code: data.code?.trim() || "",
    location: data.location?.trim() || "",
    isDefault: Boolean(data.isDefault),
    isActive: data.isActive !== undefined ? Boolean(data.isActive) : true,
  });
}

async function updateWarehouse(id, data) {
  const row = await Warehouse.findById(id);
  if (!row) throw httpError("Warehouse not found", 404);
  if (data.name !== undefined) {
    const name = data.name.trim();
    if (!name) throw httpError("Name is required", 400);
    row.name = name;
  }
  if (data.code !== undefined) row.code = data.code.trim();
  if (data.location !== undefined) row.location = data.location.trim();
  if (data.isDefault !== undefined) {
    if (data.isDefault) await Warehouse.updateMany({}, { $set: { isDefault: false } });
    row.isDefault = Boolean(data.isDefault);
  }
  if (data.isActive !== undefined) row.isActive = Boolean(data.isActive);
  await row.save();
  return row;
}

async function removeWarehouse(id) {
  const row = await Warehouse.findById(id);
  if (!row) throw httpError("Warehouse not found", 404);
  if (row.isDefault) throw httpError("Cannot delete the default warehouse", 409);
  const inUse = await Product.countDocuments({ defaultWarehouse: id });
  if (inUse > 0) throw httpError("Warehouse is assigned to products. Deactivate instead.", 409);
  await row.deleteOne();
  return { ok: true };
}

/**
 * Average realised price per product / family across all sales. Unbounded by
 * design (it is an all-time average) and identical for every caller within a
 * request, so it is memoised per request.
 */
async function avgSoldPrices() {
  return memo("inventory:avgSoldPrices", computeAvgSoldPrices);
}

async function computeAvgSoldPrices() {
  const Builty = require("../builty/builty.model");
  const { withNetLineTotal } = require("../../utils/builty-discount");
  const rows = await Builty.aggregate([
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
      },
    },
  ]);

  const byProduct = new Map();
  const byFamily = {
    hub: { revenue: 0, units: 0 },
    drum: { revenue: 0, units: 0 },
    other: { revenue: 0, units: 0 },
  };
  for (const row of rows) {
    const pid = row._id?.productId ? String(row._id.productId) : "";
    const family = ["hub", "drum", "other"].includes(row._id?.family)
      ? row._id.family
      : "hub";
    const units = Number(row.units) || 0;
    const revenue = Number(row.revenue) || 0;
    if (pid && units > 0) {
      byProduct.set(pid, revenue / units);
    }
    byFamily[family].revenue += revenue;
    byFamily[family].units += units;
  }

  return {
    byProduct,
    familyAvg: {
      hub: byFamily.hub.units > 0 ? byFamily.hub.revenue / byFamily.hub.units : 0,
      drum: byFamily.drum.units > 0 ? byFamily.drum.revenue / byFamily.drum.units : 0,
      other: byFamily.other.units > 0 ? byFamily.other.revenue / byFamily.other.units : 0,
    },
  };
}

async function getFinishedStock(options = {}) {
  const { warehouse, category, q, asOf } = options;
  const key = `inventory:finished:${warehouse || ""}|${category || ""}|${q || ""}|${asOf || ""}`;
  return memo(key, () => computeFinishedStock({ warehouse, category, q, asOf }));
}

async function computeFinishedStock({ warehouse, category, q, asOf } = {}) {
  const mongoose = require("mongoose");
  const match = { itemType: "finished_good" };

  if (warehouse) {
    if (!mongoose.isValidObjectId(warehouse)) throw httpError("Invalid warehouse", 400);
    match.warehouse = new mongoose.Types.ObjectId(warehouse);
  }

  if (asOf) {
    match.movementDate = { $lte: parseDayEnd(asOf, "asOf") };
  }

  const balances = await StockMovement.aggregate([
    { $match: match },
    {
      $group: {
        _id: { product: "$product", warehouse: "$warehouse" },
        qtyIn: {
          $sum: { $cond: [{ $eq: ["$direction", "in"] }, "$quantity", 0] },
        },
        qtyOut: {
          $sum: { $cond: [{ $eq: ["$direction", "out"] }, "$quantity", 0] },
        },
      },
    },
    {
      $project: {
        product: "$_id.product",
        warehouse: "$_id.warehouse",
        quantity: { $subtract: ["$qtyIn", "$qtyOut"] },
      },
    },
    { $match: { quantity: { $ne: 0 } } },
    {
      $lookup: {
        from: "products",
        localField: "product",
        foreignField: "_id",
        as: "productDoc",
      },
    },
    { $unwind: { path: "$productDoc", preserveNullAndEmptyArrays: true } },
    {
      $lookup: {
        from: "warehouses",
        localField: "warehouse",
        foreignField: "_id",
        as: "warehouseDoc",
      },
    },
    { $unwind: { path: "$warehouseDoc", preserveNullAndEmptyArrays: true } },
    {
      $lookup: {
        from: "productcategories",
        localField: "productDoc.category",
        foreignField: "_id",
        as: "categoryDoc",
      },
    },
    { $unwind: { path: "$categoryDoc", preserveNullAndEmptyArrays: true } },
    {
      $lookup: {
        from: "productsizes",
        localField: "productDoc.size",
        foreignField: "_id",
        as: "sizeDoc",
      },
    },
    { $unwind: { path: "$sizeDoc", preserveNullAndEmptyArrays: true } },
  ]);

  const sold = await avgSoldPrices();
  const roundMoney = (n) => Math.round((Number(n) || 0) * 100) / 100;

  let rows = balances.map((row) => {
    const qty = roundQty(row.quantity);
    const standardCost = Number(row.productDoc?.standardCost) || 0;
    const catalogSelling = Number(row.productDoc?.sellingPrice) || 0;
    const pricePerKg = Number(row.productDoc?.pricePerKg) || 0;
    const weightKg = Number(row.productDoc?.weightKg) || 0;
    const catalogPrice =
      catalogSelling > 0
        ? catalogSelling
        : weightKg > 0 && pricePerKg > 0
          ? roundMoney(weightKg * pricePerKg)
          : 0;
    const pid = row.product ? String(row.product) : "";
    const family = ["hub", "drum", "other"].includes(row.productDoc?.family)
      ? row.productDoc.family
      : "hub";
    const productSold = pid ? sold.byProduct.get(pid) : 0;
    const familySold = sold.familyAvg[family] || 0;
    const salePrice = roundMoney(
      productSold > 0 ? productSold : familySold > 0 ? familySold : catalogPrice
    );
    return {
      productId: row.product,
      name: row.productDoc?.name || "Unknown",
      sku: row.productDoc?.sku || "",
      family: row.productDoc?.family || null,
      unitLabel: row.productDoc?.unitLabel || "pcs",
      lowStockThreshold: row.productDoc?.lowStockThreshold || 0,
      standardCost,
      sellingPrice: salePrice,
      weightKg,
      mfgValue: roundMoney(qty * standardCost),
      saleValue: roundMoney(qty * salePrice),
      category: row.categoryDoc ? { id: row.categoryDoc._id, name: row.categoryDoc.name } : null,
      size: row.sizeDoc
        ? { id: row.sizeDoc._id, name: row.sizeDoc.name, code: row.sizeDoc.code }
        : null,
      warehouseId: row.warehouse,
      warehouseName: row.warehouseDoc?.name || "—",
      quantity: qty,
      isLow:
        (row.productDoc?.lowStockThreshold || 0) > 0 &&
        row.quantity <= (row.productDoc?.lowStockThreshold || 0),
    };
  });

  if (category) {
    rows = rows.filter((r) => String(r.category?.id) === String(category));
  }
  if (q?.trim()) {
    const term = q.trim().toLowerCase();
    rows = rows.filter(
      (r) => r.name.toLowerCase().includes(term) || r.sku.toLowerCase().includes(term)
    );
  }

  rows.sort((a, b) => a.name.localeCompare(b.name));

  const totalUnits = rows.reduce((s, r) => s + r.quantity, 0);
  const hubRows = rows.filter((r) => r.family === "hub");
  const drumRows = rows.filter((r) => r.family === "drum");
  const otherRows = rows.filter((r) => r.family === "other");
  const hubUnits = hubRows.reduce((s, r) => s + r.quantity, 0);
  const drumUnits = drumRows.reduce((s, r) => s + r.quantity, 0);
  const sumField = (list, key) =>
    Math.round(list.reduce((s, r) => s + (Number(r[key]) || 0), 0) * 100) / 100;

  return {
    items: rows,
    totalUnits: roundQty(totalUnits),
    hubUnits: roundQty(hubUnits),
    drumUnits: roundQty(drumUnits),
    otherUnits: roundQty(otherRows.reduce((s, r) => s + r.quantity, 0)),
    skuCount: rows.length,
    values: {
      hubMfg: sumField(hubRows, "mfgValue"),
      hubSale: sumField(hubRows, "saleValue"),
      drumMfg: sumField(drumRows, "mfgValue"),
      drumSale: sumField(drumRows, "saleValue"),
      otherMfg: sumField(otherRows, "mfgValue"),
      otherSale: sumField(otherRows, "saleValue"),
      finishedMfg: sumField(rows, "mfgValue"),
      finishedSale: sumField(rows, "saleValue"),
    },
  };
}

async function getRawStockAsOf(asOf) {
  const end = parseDayEnd(asOf, "asOf");

  const rows = await StockMovement.aggregate([
    {
      $match: {
        itemType: { $in: ["raw_scrap", "raw_daig"] },
        movementDate: { $lte: end },
      },
    },
    {
      $group: {
        _id: "$itemType",
        qtyIn: {
          $sum: { $cond: [{ $eq: ["$direction", "in"] }, "$quantity", 0] },
        },
        qtyOut: {
          $sum: { $cond: [{ $eq: ["$direction", "out"] }, "$quantity", 0] },
        },
      },
    },
  ]);

  const byType = { raw_scrap: 0, raw_daig: 0 };
  for (const row of rows) {
    byType[row._id] = roundQty((row.qtyIn || 0) - (row.qtyOut || 0));
  }

  const scrap = {
    material: "scrap",
    materialType: "scrap",
    unit: "kg",
    availableKg: byType.raw_scrap,
    totalKg: byType.raw_scrap,
  };
  const daig = {
    material: "daig",
    materialType: "daig",
    unit: "kg",
    availableKg: byType.raw_daig,
    totalKg: byType.raw_daig,
  };

  return {
    ...scrap,
    scrapKg: scrap.availableKg,
    daigKg: daig.availableKg,
    byMaterial: { scrap, daig },
  };
}

/**
 * Low-stock alerts. Accepts already-loaded figures so a caller that has just
 * computed finished and raw stock does not pay for them twice; called with no
 * arguments it loads them itself.
 */
async function getAlerts({ finished, raw: preloadedRaw } = {}) {
  const [finishedStock, raw] = await Promise.all([
    finished || getFinishedStock(),
    preloadedRaw || purchaseService.getStock(),
  ]);
  const items = finishedStock.items;
  const alerts = items.filter((i) => i.isLow);
  const scrap = raw.byMaterial?.scrap || raw;
  const daig = raw.byMaterial?.daig;
  const scrapLow = (scrap.availableKg ?? scrap.totalKg) <= 0;
  const daigLow = daig ? (daig.availableKg ?? daig.totalKg) <= 0 : false;
  const rawAlerts = [];
  if (scrapLow) {
    rawAlerts.push({
      material: "scrap",
      availableKg: scrap.availableKg ?? scrap.totalKg,
      message: "Raw scrap stock is empty or depleted",
    });
  }
  if (daigLow) {
    rawAlerts.push({
      material: "daig",
      availableKg: daig.availableKg ?? daig.totalKg,
      message: "Raw daig stock is empty or depleted",
    });
  }
  return {
    finished: alerts,
    raw: rawAlerts[0] || null,
    rawMaterials: rawAlerts,
    count: alerts.length + rawAlerts.length,
  };
}

const MOVEMENT_SORT_FIELDS = {
  movementDate: "movementDate",
  quantity: "quantity",
  itemType: "itemType",
  reason: "reason",
  direction: "direction",
  createdAt: "createdAt",
};

const MOVEMENT_PAGE_SIZE = 100;
const MOVEMENT_MAX_PAGE_SIZE = 500;

/**
 * Stock movement ledger, paginated.
 *
 * This previously returned a bare `.limit(500)` with no total, so the screen
 * silently showed a truncated ledger. It now reports `total` alongside the rows
 * so the UI can say how many records exist.
 */
async function listMovements(query = {}) {
  const { itemType, product, warehouse, dateFrom, dateTo, reason } = query;
  const filter = {};
  if (itemType) filter.itemType = itemType;
  if (product) filter.product = product;
  if (warehouse) filter.warehouse = warehouse;
  if (reason) filter.reason = reason;
  if (dateFrom || dateTo) {
    filter.movementDate = {};
    if (dateFrom) filter.movementDate.$gte = parseDate(dateFrom, "dateFrom");
    if (dateTo) {
      const end = parseDate(dateTo, "dateTo");
      end.setHours(23, 59, 59, 999);
      filter.movementDate.$lte = end;
    }
  }

  const sortField = MOVEMENT_SORT_FIELDS[query.sortBy] || "movementDate";
  const sortDir = String(query.sortDir).toLowerCase() === "asc" ? 1 : -1;
  const sort =
    sortField === "createdAt"
      ? { createdAt: sortDir, _id: sortDir }
      : { [sortField]: sortDir, createdAt: sortDir, _id: sortDir };

  const requestedSize = Number(query.limit ?? query.pageSize);
  const pageSize = Math.min(
    MOVEMENT_MAX_PAGE_SIZE,
    Math.max(
      1,
      Number.isFinite(requestedSize) && requestedSize > 0 ? requestedSize : MOVEMENT_PAGE_SIZE
    )
  );
  const requestedPage = Number(query.page);
  const page = Number.isFinite(requestedPage) && requestedPage > 0 ? Math.floor(requestedPage) : 1;

  const [movements, total] = await Promise.all([
    StockMovement.find(filter)
      .populate("product", "name sku")
      .populate("warehouse", "name code")
      .sort(sort)
      .skip((page - 1) * pageSize)
      .limit(pageSize),
    StockMovement.countDocuments(filter),
  ]);

  return {
    movements,
    page: {
      page,
      pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
      hasMore: page * pageSize < total,
      returned: movements.length,
    },
  };
}

async function createAdjustment(data) {
  const quantity = Number(data.quantity);
  if (!Number.isFinite(quantity) || quantity <= 0) {
    throw httpError("Quantity must be greater than 0", 400);
  }
  if (!["in", "out"].includes(data.direction)) {
    throw httpError("Direction must be in or out", 400);
  }
  if (!ACTIVE_STOCK_ITEM_TYPE_IDS.includes(data.itemType)) {
    throw httpError("Invalid item type", 400);
  }
  if (data.itemType === "finished_good" && !data.product) {
    throw httpError("Product is required for finished goods", 400);
  }

  const movementDate = parseMovementDate(data.movementDate || new Date());
  let warehouseId = data.warehouse;
  if (!warehouseId) {
    const wh = await getDefaultWarehouse();
    warehouseId = wh._id;
  }

  if (!wantsConfirmDuplicate(data)) {
    const { start, end } = dayRange(movementDate);
    const existing = await StockMovement.findOne({
      refType: { $in: ["", null] },
      refId: null,
      itemType: data.itemType,
      direction: data.direction,
      product: data.product || null,
      warehouse: warehouseId,
      reason: { $in: ["adjustment", null] },
      movementDate: { $gte: start, $lte: end },
    })
      .select("_id")
      .lean();
    if (existing) {
      const err = sameDayDuplicateError(
        "Trying to create another inventory adjustment of the same type on the same day. Do you want to continue?"
      );
      err.existingId = existing._id;
      throw err;
    }
  }

  return recordMovement({
    itemType: data.itemType,
    direction: data.direction,
    reason: data.reason === "transfer_in" || data.reason === "transfer_out" ? data.reason : "adjustment",
    quantity,
    unit: data.itemType === "finished_good" ? "pcs" : "kg",
    product: data.product || null,
    warehouse: warehouseId,
    movementDate,
    notes: data.notes?.trim() || "Manual adjustment",
  });
}

async function getOverview() {
  // Raw and finished stock are loaded once and handed to getAlerts, which
  // previously re-derived both of them independently.
  const [raw, finished, movementCount] = await Promise.all([
    purchaseService.getStock(),
    getFinishedStock(),
    StockMovement.countDocuments(),
  ]);
  const alerts = await getAlerts({ finished, raw });

  return {
    raw,
    finished: {
      totalUnits: finished.totalUnits,
      hubUnits: finished.hubUnits ?? 0,
      drumUnits: finished.drumUnits ?? 0,
      skuCount: finished.skuCount,
    },
    alerts: { count: alerts.count },
    movementCount,
  };
}

async function getInventoryReport({ asOf, dateFrom, dateTo } = {}) {
  const now = new Date();
  const asOfValue =
    asOf ||
    `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const asOfEnd = parseDayEnd(asOfValue, "asOf");

  const monthStart = dateFrom
    ? parseDate(dateFrom, "dateFrom")
    : new Date(asOfEnd.getFullYear(), asOfEnd.getMonth(), 1);
  const monthEnd = dateTo
    ? (() => {
        const end = parseDate(dateTo, "dateTo");
        end.setHours(23, 59, 59, 999);
        return end;
      })()
    : asOfEnd;

  const produced = await ProductionBatch.aggregate([
    {
      $match: {
        productionDate: { $gte: monthStart, $lte: monthEnd },
        status: { $ne: "cancelled" },
      },
    },
    {
      $group: {
        _id: "$product",
        batchCount: { $sum: 1 },
        goodUnits: { $sum: "$goodUnits" },
        rejectedUnits: { $sum: "$rejectedUnits" },
        netConsumedKg: { $sum: { $subtract: ["$inputScrapKg", "$returnedScrapKg"] } },
      },
    },
    {
      $lookup: {
        from: "products",
        localField: "_id",
        foreignField: "_id",
        as: "product",
      },
    },
    { $unwind: { path: "$product", preserveNullAndEmptyArrays: true } },
    { $sort: { goodUnits: -1 } },
  ]);

  const [raw, finished] = await Promise.all([
    getRawStockAsOf(asOfValue),
    getFinishedStock({ asOf: asOfValue }),
  ]);

  const producedTotals = produced.reduce(
    (acc, row) => {
      acc.goodUnits += row.goodUnits || 0;
      acc.rejectedUnits += row.rejectedUnits || 0;
      acc.batchCount += row.batchCount || 0;
      acc.netConsumedKg += row.netConsumedKg || 0;
      return acc;
    },
    { goodUnits: 0, rejectedUnits: 0, batchCount: 0, netConsumedKg: 0 }
  );

  return {
    asOf: asOfEnd,
    period: { from: monthStart, to: monthEnd },
    raw: {
      ...raw,
      scrapKg: raw.scrapKg ?? raw.byMaterial?.scrap?.availableKg ?? raw.availableKg ?? 0,
      daigKg: raw.daigKg ?? raw.byMaterial?.daig?.availableKg ?? 0,
    },
    finishedStock: {
      totalUnits: finished.totalUnits,
      hubUnits: finished.hubUnits ?? 0,
      drumUnits: finished.drumUnits ?? 0,
      skuCount: finished.skuCount,
      items: finished.items,
      values: finished.values || {
        hubMfg: 0,
        hubSale: 0,
        drumMfg: 0,
        drumSale: 0,
        finishedMfg: 0,
        finishedSale: 0,
      },
    },
    producedThisPeriod: {
      totals: {
        ...producedTotals,
        netConsumedKg: roundQty(producedTotals.netConsumedKg),
      },
      byProduct: produced.map((row) => ({
        productId: row._id,
        name: row.product?.name || "Unknown",
        family: row.product?.family || "hub",
        batchCount: row.batchCount,
        goodUnits: row.goodUnits,
        rejectedUnits: row.rejectedUnits,
        netConsumedKg: roundQty(row.netConsumedKg || 0),
      })),
    },
    lowStock: finished.items.filter((i) => i.isLow),
  };
}

async function writeFinishedSale(builty) {
  const wh = builty.warehouse || (await getDefaultWarehouse())._id;
  const date = builty.builtyDate || new Date();
  await deleteMovementsByRef("builty", builty._id);
  await deleteMovementsByRef("builty_edit", builty._id);
  await deleteMovementsByRef("builty_delete", builty._id);
  for (const line of builty.items || []) {
    await recordMovement({
      itemType: "finished_good",
      direction: "out",
      reason: "sale",
      quantity: line.quantity,
      unit: "pcs",
      product: line.product,
      warehouse: wh,
      refType: "builty",
      refId: builty._id,
      movementDate: date,
      notes: `Builty ${builty.builtyNo || builty._id}`,
    });
  }
}

/** Metal that came back into raw stock from reworked claims. */
async function claimReturnedKg(materialType) {
  const [row] = await StockMovement.aggregate([
    {
      $match: {
        itemType: materialTypeToItemType(materialType),
        direction: "in",
        reason: "claim_return",
      },
    },
    { $group: { _id: null, kg: { $sum: "$quantity" } } },
  ]);
  return roundQty(row?.kg || 0);
}

/** Rebuild finished-goods ledger from production + builties + claims so as-of dates match documents. */
async function rebuildFinishedGoodsLedger() {
  const Builty = require("../builty/builty.model");
  const Claim = require("../claims/claim.model");
  const wh = await getDefaultWarehouse();

  await StockMovement.deleteMany({
    itemType: "finished_good",
    reason: { $in: ["production_output", "sale", "claim_return"] },
  });
  await StockMovement.deleteMany({
    itemType: "finished_good",
    reason: "adjustment",
    notes: { $regex: /^Builty / },
  });

  const docs = [];
  let productionIn = 0;
  const batches = await ProductionBatch.find({ status: "completed" }).lean();
  for (const batch of batches) {
    if (batch.previousYear) continue;
    const date = parseMovementDate(batch.productionDate);
    for (const line of finishedLinesFromBatch(batch)) {
      docs.push({
        itemType: "finished_good",
        direction: "in",
        reason: "production_output",
        quantity: roundQty(line.qty),
        unit: "pcs",
        product: line.product,
        warehouse: wh._id,
        refType: "production",
        refId: batch._id,
        movementDate: date,
        notes: `Batch ${batch.batchNo || batch._id} finished`,
      });
      productionIn += line.qty;
    }
  }

  const builties = await Builty.find().lean();
  let saleOut = 0;
  for (const builty of builties) {
    const date = parseMovementDate(builty.builtyDate);
    const warehouse = builty.warehouse || wh._id;
    for (const line of builty.items || []) {
      const qty = Number(line.quantity) || 0;
      if (qty <= 0) continue;
      docs.push({
        itemType: "finished_good",
        direction: "out",
        reason: "sale",
        quantity: roundQty(qty),
        unit: "pcs",
        product: line.product,
        warehouse,
        refType: "builty",
        refId: builty._id,
        movementDate: date,
        notes: `Builty ${builty.builtyNo || builty._id}`,
      });
      saleOut += qty;
    }
  }

  const claims = await Claim.find({ status: { $ne: "cancelled" } }).lean();
  let claimIn = 0;
  for (const claim of claims) {
    const date = parseMovementDate(claim.claimDate);
    for (const item of claim.items || []) {
      if (claim.previousYear || item.disposition !== "returned") continue;
      const qty = Number(item.quantity) || 0;
      if (qty <= 0) continue;
      docs.push({
        itemType: "finished_good",
        direction: "in",
        reason: "claim_return",
        quantity: roundQty(qty),
        unit: "pcs",
        product: item.product,
        warehouse: wh._id,
        refType: "claim",
        refId: claim._id,
        movementDate: date,
        notes: `Claim ${claim.claimNo} returned to finished goods`,
      });
      claimIn += qty;
    }
  }

  if (docs.length) {
    await StockMovement.insertMany(docs, { ordered: false });
  }

  const asOf = await getFinishedStock({});
  return {
    productionIn,
    saleOut,
    claimIn,
    hubUnits: asOf.hubUnits,
    drumUnits: asOf.drumUnits,
    totalUnits: asOf.totalUnits,
  };
}

/** Backfill purchases that predate stock movements, then rebuild finished goods. */
async function syncHistoryFromExisting() {
  const Purchase = require("../purchases/purchase.model");
  const purchases = await Purchase.find();
  let purchaseSynced = 0;
  for (const p of purchases) {
    const exists = await StockMovement.findOne({
      $or: [
        { refType: "purchase", refId: p._id },
        { refType: "purchase", refId: p._id },
      ],
    });
    if (!exists) {
      await onPurchaseCreated(p);
      purchaseSynced += 1;
    }
  }

  const finished = await rebuildFinishedGoodsLedger();
  return { purchaseSynced, ...finished };
}

module.exports = {
  claimReturnedKg,
  getDefaultWarehouse,
  getOldWarehouse,
  ensureStockWarehouses,
  recordMovement,
  deleteMovementsByRef,
  onPurchaseCreated,
  onPurchaseUpdated,
  onPurchaseDeleted,
  onBatchCreated,
  onBatchInputsConsumed,
  onTurningBreakage,
  onBatchFinished,
  onBatchDeleted,
  writeFinishedSale,
  rebuildFinishedGoodsLedger,
  crudList,
  createCategory,
  updateCategory,
  removeCategory,
  createSize,
  updateSize,
  removeSize,
  createWarehouse,
  updateWarehouse,
  removeWarehouse,
  getFinishedStock,
  getRawStockAsOf,
  getAlerts,
  listMovements,
  createAdjustment,
  getOverview,
  getInventoryReport,
  syncHistoryFromExisting,
  ProductCategory,
  ProductSize,
  Warehouse,
};
