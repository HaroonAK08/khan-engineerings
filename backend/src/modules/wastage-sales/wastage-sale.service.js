const WastageSale = require("./wastage-sale.model");

function error(message, statusCode = 400) { const e = new Error(message); e.statusCode = statusCode; return e; }
function date(value) { const d = new Date(value); if (Number.isNaN(d.getTime())) throw error("Date is invalid"); return d; }
function money(value, label) { const n = Number(value); if (!Number.isFinite(n) || n < 0) throw error(`${label} must be 0 or greater`); return Math.round(n * 100) / 100; }

async function list({ dateFrom, dateTo } = {}) {
  const filter = {};
  if (dateFrom || dateTo) {
    filter.saleDate = {};
    if (dateFrom) filter.saleDate.$gte = date(dateFrom);
    if (dateTo) { const d = date(dateTo); d.setHours(23, 59, 59, 999); filter.saleDate.$lte = d; }
  }
  return WastageSale.find(filter).sort({ saleDate: -1, createdAt: -1 }).lean();
}

async function create(data = {}) {
  const quantityKg = money(data.quantityKg, "Quantity");
  const enteredAmount = data.amount === undefined || data.amount === "" ? null : money(data.amount, "Amount");
  const enteredPricePerKg = data.pricePerKg === undefined || data.pricePerKg === "" ? null : money(data.pricePerKg, "Price per kg");
  if (quantityKg <= 0) throw error("Quantity must be greater than 0");
  const amount = enteredAmount !== null
    ? enteredAmount
    : roundMoney(quantityKg * (enteredPricePerKg || 0));
  const pricePerKg = enteredPricePerKg !== null
    ? enteredPricePerKg
    : quantityKg > 0 ? Math.round((amount / quantityKg) * 100) / 100 : 0;
  return WastageSale.create({ saleDate: date(data.saleDate || new Date()), quantityKg, amount, pricePerKg, notes: String(data.notes || "").trim() });
}

async function remove(id) {
  const row = await WastageSale.findById(id);
  if (!row) throw error("Wastage sale not found", 404);
  await row.deleteOne();
  return { ok: true };
}

module.exports = { list, create, remove };
