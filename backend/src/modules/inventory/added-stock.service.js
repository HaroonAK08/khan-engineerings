/**
 * Finished pieces typed straight into new-year stock. Unlike production, no
 * scrap or daig is used. Each entry is one stock movement, so editing or
 * deleting it changes stock by exactly that much.
 */
const mongoose = require("mongoose");
const StockMovement = require("./movement.model");
const Product = require("../products/product.model");
const inventoryService = require("./inventory.service");
const { PREVIOUS_YEAR } = require("../domain/previous-year");

const REF_TYPE = "manual_stock";

function httpError(message, statusCode) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

async function clean(data) {
  const quantity = Math.round(Number(data.quantity));
  if (!Number.isFinite(quantity) || quantity <= 0) throw httpError("Quantity must be greater than 0", 400);
  const movementDate = new Date(data.date || Date.now());
  if (Number.isNaN(movementDate.getTime())) throw httpError("Date is invalid", 400);
  if (movementDate.getUTCFullYear() <= PREVIOUS_YEAR) {
    throw httpError(`Use ${PREVIOUS_YEAR} corrections for ${PREVIOUS_YEAR} dates`, 400);
  }
  if (!mongoose.isValidObjectId(data.product)) throw httpError("Product is required", 400);
  const product = await Product.findById(data.product).select("defaultWarehouse").lean();
  if (!product) throw httpError("Product not found", 404);
  const warehouse = product.defaultWarehouse || (await inventoryService.getDefaultWarehouse())._id;
  return { product: product._id, warehouse, quantity, movementDate, notes: String(data.notes || "").trim() };
}

async function list() {
  return StockMovement.find({ refType: REF_TYPE })
    .sort({ movementDate: -1, createdAt: -1 })
    .populate("product", "name")
    .lean();
}

async function create(data) {
  return StockMovement.create({
    ...(await clean(data)),
    itemType: "finished_good",
    direction: "in",
    reason: "adjustment",
    unit: "pcs",
    refType: REF_TYPE,
  });
}

/** Only entries made on the Add stock screen can be changed here. */
async function find(id) {
  const entry = mongoose.isValidObjectId(id) && (await StockMovement.findOne({ _id: id, refType: REF_TYPE }));
  if (!entry) throw httpError("Stock entry not found", 404);
  return entry;
}

async function update(id, data) {
  const entry = await find(id);
  entry.set(await clean(data));
  return entry.save();
}

async function remove(id) {
  await (await find(id)).deleteOne();
  return { ok: true };
}

module.exports = { list, create, update, remove };
