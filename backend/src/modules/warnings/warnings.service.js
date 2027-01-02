const mongoose = require("mongoose");
const Builty = require("../builty/builty.model");
const builtyService = require("../builty/builty.service");
const Claim = require("../claims/claim.model");
const Customer = require("../customers/customer.model");
const CustomerInstrument = require("../customers/customer-instrument.model");
const CustomerLedgerEntry = require("../customers/customer-ledger.model");
const CustomerPayment = require("../customers/customer-payment.model");
const BatchExpense = require("../expenses/expense.model");
const StockMovement = require("../inventory/movement.model");
const Warehouse = require("../inventory/warehouse.model");
const inventoryService = require("../inventory/inventory.service");
const LedgerEntry = require("../ledger/ledger.model");
const ProductionBatch = require("../production/production.model");
const Product = require("../products/product.model");
const Purchase = require("../purchases/purchase.model");
const purchaseService = require("../purchases/purchase.service");
const Salesman = require("../salesmen/salesman.model");
const Supplier = require("../suppliers/supplier.model");
const Worker = require("../workers/worker.model");
const WarningHidden = require("./warning-hidden.model");
const { pakistanToday } = require("../../utils/pakistan-today");
const { findWarnings } = require("./find-warnings");

function httpError(message, statusCode) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

const load = (Model, fields, filter = {}) => Model.find(filter).select(fields).lean();

async function getWarnings() {
  const [
    customers, suppliers, products, workers, salesmen, builties, payments, instruments,
    partyEntries, supplierEntries, claims, claimMovements, purchases, expenses, batches,
    finished, raw, oldWarehouse, hiddenRefs,
  ] = await Promise.all([
    load(Customer, "name"),
    load(Supplier, "name"),
    load(Product, "name"),
    load(Worker, "name"),
    load(Salesman, "name"),
    load(Builty, "builtyNo customer builtyDate totalAmount items.product items.quantity items.unitPrice items.priceBasis"),
    load(CustomerPayment, "customer amount paymentDate method notes"),
    load(CustomerInstrument, "customer amount status transfer", { status: "transferred" }),
    load(CustomerLedgerEntry, "type amount builty instrument"),
    load(LedgerEntry, "sourceInstrument", { sourceInstrument: { $ne: null } }),
    load(Claim, "claimNo customer claimDate status refundAmount ledgerEntry items.disposition items.recoveredKg"),
    load(StockMovement, "refId", { refType: "claim" }),
    load(Purchase, "supplier materialType quantityKg ratePerKg totalAmount purchaseDate"),
    load(BatchExpense, "category amount expenseDate title notes worker salesman batch stage"),
    load(ProductionBatch, "batchNo productionDate"),
    inventoryService.getFinishedStock(),
    purchaseService.getStock(),
    Warehouse.findOne({ code: "OLD" }).select("_id").lean(),
    WarningHidden.distinct("ref"),
  ]);

  const rawStock = ["scrap", "daig"].map((material) => {
    const row = raw.byMaterial?.[material];
    return { material, kg: row?.availableKg ?? row?.totalKg ?? 0 };
  });

  return findWarnings(
    {
      customers, suppliers, products, workers, salesmen, builties, payments, instruments,
      partyEntries, supplierEntries, claims, claimMovements, purchases, expenses, batches,
      rawStock, hiddenRefs,
      finishedStock: finished.items.map((r) => ({
        ...r,
        isOldStock: Boolean(oldWarehouse) && String(r.warehouseId) === String(oldWarehouse._id),
      })),
    },
    pakistanToday()
  );
}

async function hide(ref) {
  const value = typeof ref === "string" ? ref.trim() : "";
  if (!value || value.length > 200) throw httpError("Invalid warning", 400);
  await WarningHidden.updateOne({ ref: value }, { $set: { ref: value } }, { upsert: true });
}

async function unhide(ref) {
  await WarningHidden.deleteOne({ ref: String(ref || "") });
}

/** Only payments whose party no longer exists; normal ones are edited on the party's page. */
async function getOrphanPayment(paymentId) {
  const payment = mongoose.isValidObjectId(paymentId)
    ? await CustomerPayment.findById(paymentId)
    : null;
  if (!payment) throw httpError("Payment not found", 404);
  if (await Customer.exists({ _id: payment.customer })) {
    throw httpError("This payment's party still exists. Edit it on the party's page", 400);
  }
  return payment;
}

/** Gives a deleted party's payment to another party, so it lowers that party's balance. */
async function movePayment(paymentId, customerId) {
  const payment = await getOrphanPayment(paymentId);
  const customer = mongoose.isValidObjectId(customerId)
    ? await Customer.findById(customerId).select("_id")
    : null;
  if (!customer) throw httpError("Party not found", 404);

  // The ledger entry goes first: if saving the payment fails, a retry reuses it.
  await CustomerLedgerEntry.updateMany(
    { payment: payment._id, discount: true },
    { $set: { customer: customer._id } }
  );
  // A discount given with no money has no payment line to move.
  if (payment.amount > 0) await CustomerLedgerEntry.updateOne(
    { payment: payment._id, discount: { $ne: true } },
    {
      $set: {
        customer: customer._id,
        type: "payment",
        amount: payment.amount,
        builty: null,
        entryDate: payment.paymentDate,
        notes: payment.notes || "Party payment",
      },
    },
    { upsert: true }
  );
  payment.customer = customer._id;
  payment.builty = null;
  await payment.save();
  await builtyService.syncCustomerBuiltyPaymentStatuses(customer._id);
}

async function removePayment(paymentId) {
  const payment = await getOrphanPayment(paymentId);
  if (payment.discountAllocations?.length) {
    await builtyService.reverseSettlementDiscount(payment.discountAllocations);
  }
  await CustomerLedgerEntry.deleteMany({ payment: payment._id });
  await payment.deleteOne();
}

/**
 * Orders look paid because the party's money is spread over them automatically,
 * so a repeated one can go: the money stays on the party's account.
 */
async function removeDuplicateOrder(builtyId) {
  const report = await getWarnings();
  const listed = report.checks
    .find((c) => c.id === "duplicateOrders")
    .items.some((item) => item.orders.some((o) => o.id === builtyId));
  if (!listed) throw httpError("This order is not listed as a duplicate", 400);
  if (await Claim.exists({ builty: builtyId, status: { $ne: "cancelled" } })) {
    throw httpError("This order has a claim. Delete or cancel the claim first", 409);
  }
  await builtyService.removeBuilty(builtyId);
}

module.exports = { getWarnings, hide, unhide, movePayment, removePayment, removeDuplicateOrder };
