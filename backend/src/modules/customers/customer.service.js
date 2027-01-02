const mongoose = require("mongoose");
const Customer = require("./customer.model");
const CustomerLedgerEntry = require("./customer-ledger.model");
const CustomerPayment = require("./customer-payment.model");
const CustomerInstrument = require("./customer-instrument.model");
const LedgerEntry = require("../ledger/ledger.model");
const Builty = require("../builty/builty.model");
const PartyGroup = require("../party-groups/party-group.model");
const {
  CHEQUE_CREDITS,
  addChequeCredit,
  removeChequeCredit,
} = require("./cheque-credit");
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

async function resolveGroupId(value) {
  if (value === null || value === "" || value === undefined) return null;
  const id = String(value).trim();
  if (!mongoose.Types.ObjectId.isValid(id)) throw httpError("Invalid party group", 400);
  const group = await PartyGroup.findById(id).select("_id");
  if (!group) throw httpError("Party group not found", 404);
  return group._id;
}

async function create(data) {
  const name = data.name?.trim();
  if (!name) throw httpError("Name is required", 400);
  const group =
    data.group !== undefined ? await resolveGroupId(data.group) : null;
  return Customer.create({
    name,
    phone: data.phone?.trim() || "",
    email: data.email?.trim().toLowerCase() || "",
    city: data.city?.trim() || "",
    address: data.address?.trim() || "",
    notes: data.notes?.trim() || "",
    group,
    isActive: data.isActive !== undefined ? Boolean(data.isActive) : true,
  });
}

async function list({ q, active, group } = {}) {
  const filter = {};
  if (active === "true" || active === true) filter.isActive = true;
  if (active === "false" || active === false) filter.isActive = false;
  if (group === "none") filter.group = null;
  else if (group && mongoose.Types.ObjectId.isValid(group)) filter.group = group;
  if (q?.trim()) {
    const term = q.trim();
    filter.$or = [
      { name: new RegExp(term, "i") },
      { phone: new RegExp(term, "i") },
      { email: new RegExp(term, "i") },
    ];
  }
  return Customer.find(filter).populate("group", "name").sort({ name: 1 });
}

async function getById(id) {
  const customer = await Customer.findById(id).populate("group", "name");
  if (!customer) throw httpError("Customer not found", 404);
  return customer;
}

async function getBalance(customerId) {
  const entries = await CustomerLedgerEntry.find({ customer: customerId });
  let balance = 0;
  for (const e of entries) {
    if (e.type === "invoice") balance += e.amount;
    else if (e.type === "payment") balance -= e.amount;
    else if (e.type === "adjustment") balance += e.signedAmount ?? 0;
  }
  return Math.round(balance * 100) / 100;
}

async function getWithBalance(id) {
  const customer = await getById(id);
  const balance = await getBalance(id);
  const [builtyStats, previousPendingAgg, paidAgg] = await Promise.all([
    Builty.aggregate([
      { $match: { customer: customer._id } },
      {
        $group: {
          _id: null,
          orderCount: { $sum: 1 },
          totalSales: { $sum: "$totalAmount" },
        },
      },
    ]),
    CustomerLedgerEntry.aggregate([
      {
        $match: {
          customer: customer._id,
          type: "adjustment",
          signedAmount: { $gt: 0 },
        },
      },
      { $group: { _id: null, total: { $sum: "$signedAmount" } } },
    ]),
    CustomerLedgerEntry.aggregate([
      { $match: { customer: customer._id, $or: [{ type: "payment" }, CHEQUE_CREDITS] } },
      { $group: { _id: null, total: { $sum: "$amount" } } },
    ]),
  ]);
  const previousPending = roundMoney(previousPendingAgg[0]?.total || 0);
  const totalPaid = roundMoney(paidAgg[0]?.total || 0);
  const totalSales = roundMoney(builtyStats[0]?.totalSales || 0);
  const Claim = require("../claims/claim.model");
  const claimCreditAgg = await Claim.aggregate([
    { $match: { customer: customer._id, status: { $ne: "cancelled" } } },
    { $group: { _id: null, total: { $sum: "$refundAmount" } } },
  ]);
  const claimCredit = roundMoney(claimCreditAgg[0]?.total || 0);
  return {
    customer,
    balance,
    previousPending,
    stats: {
      orderCount: builtyStats[0]?.orderCount || 0,
      totalSales,
      totalPaid,
      claimCredit,
      creditHeld: roundMoney(Math.max(0, -balance)),
      totalDue: roundMoney(previousPending + totalSales),
    },
  };
}

async function listLedger(customerId) {
  await getById(customerId);
  const entries = await CustomerLedgerEntry.find({ customer: customerId })
    .populate("builty", "builtyNo billNo totalAmount builtyDate")
    .populate("payment", "amount method paymentDate notes")
    .sort({ entryDate: -1, createdAt: -1 });
  const [balance, instruments] = await Promise.all([
    getBalance(customerId),
    CustomerInstrument.find({ customer: customerId })
      .populate("transfer.supplier", "name nameUr")
      .sort({ dueDate: 1, createdAt: 1 }),
  ]);
  return { entries, balance, instruments };
}

function roundMoney(n) {
  return Math.round(n * 100) / 100;
}

function parseDate(value, label = "Date") {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw httpError(`${label} is invalid`, 400);
  return d;
}

async function recordAdjustment(customerId, { amount, entryDate, notes }) {
  await getById(customerId);
  const n = Number(amount);
  if (!Number.isFinite(n) || n === 0) {
    throw httpError("Adjustment amount must be non-zero", 400);
  }

  const signed = roundMoney(n);
  const entry = await CustomerLedgerEntry.create({
    customer: customerId,
    type: "adjustment",
    amount: Math.abs(signed),
    signedAmount: signed,
    builty: null,
    entryDate: parseDate(entryDate || new Date(), "Entry date"),
    notes: notes?.trim() || "Previous pending",
  });

  return getWithBalance(customerId).then(async (detail) => {
    const builtyService = require("../builty/builty.service");
    await builtyService.syncCustomerBuiltyPaymentStatuses(customerId);
    return {
      entry,
      balance: detail.balance,
      previousPending: detail.previousPending,
      stats: detail.stats,
    };
  });
}

async function recordPayment(customerId, data = {}) {
  const { paymentDate, method, notes, reference } = data;
  const customer = await getById(customerId);
  const cash = roundMoney(Number(data.amount) || 0);
  const discountWanted = roundMoney(Number(data.discountAmount) || 0);
  if ((!Number.isFinite(cash) || cash < 0) || (!Number.isFinite(discountWanted) || discountWanted < 0)) {
    throw httpError("Payment and discount must be valid amounts", 400);
  }
  if (cash <= 0 && discountWanted <= 0) {
    throw httpError("Enter payment received and/or discount", 400);
  }

  const allowed = new Set(["cash", "cheque", "online", "bank", "other"]);
  const payMethod = allowed.has(method) ? method : "cash";
  const date = parseDate(paymentDate || new Date(), "Payment date");

  if (cash > 0 && !wantsConfirmDuplicate(data)) {
    const { start, end } = dayRange(date);
    const existing = await CustomerPayment.findOne({
      customer: customerId,
      amount: cash,
      paymentDate: { $gte: start, $lte: end },
    })
      .select("_id")
      .lean();
    if (existing) {
      const err = sameDayDuplicateError(
        `Trying to create a duplicate payment entry on the same day for "${customer.name}" (${cash}). Do you want to continue?`
      );
      err.existingId = existing._id;
      throw err;
    }
  }

  const builtyService = require("../builty/builty.service");

  const noteParts = [];
  if (notes?.trim()) noteParts.push(notes.trim());
  else noteParts.push("Party payment");

  const payment = await CustomerPayment.create({
    customer: customerId,
    builty: null,
    amount: cash,
    discountAmount: discountWanted,
    paymentDate: date,
    method: payMethod,
    reference: reference?.trim() || "",
    notes: noteParts.join(" · "),
  });

  if (cash > 0) {
    await CustomerLedgerEntry.create({
      customer: customerId,
      type: "payment",
      amount: cash,
      builty: null,
      payment: payment._id,
      entryDate: date,
      notes: payment.notes || `Payment ${payment._id}`,
    });
  }

  // The discount is its own khata line: it changes the balance, not any builty.
  if (discountWanted > 0) {
    await CustomerLedgerEntry.create({
      customer: customerId,
      type: "adjustment",
      amount: discountWanted,
      signedAmount: -discountWanted,
      discount: true,
      payment: payment._id,
      entryDate: date,
      notes: notes?.trim() ? `Discount given · ${notes.trim()}` : "Discount given",
    });
  }

  await builtyService.syncCustomerBuiltyPaymentStatuses(customerId);

  const detail = await getWithBalance(customerId);
  return {
    payment,
    balance: detail.balance,
    previousPending: detail.previousPending,
    stats: detail.stats,
    discountApplied: discountWanted,
  };
}

async function updateLedgerEntry(customerId, entryId, data) {
  await getById(customerId);
  const entry = await CustomerLedgerEntry.findOne({ _id: entryId, customer: customerId });
  if (!entry) throw httpError("Ledger entry not found", 404);
  if (entry.type === "invoice") {
    throw httpError("Edit this builty from builty history", 400);
  }
  if (entry.instrument) {
    throw httpError("This credit comes from a transferred cheque. Change it from the supplier's ledger", 400);
  }

  if (entry.discount) {
    throw httpError("To change a discount, delete it and give it again", 400);
  }

  if (data.amount !== undefined) {
    const n = Number(data.amount);
    if (entry.type === "payment") {
      if (!Number.isFinite(n) || n <= 0) {
        throw httpError("Payment amount must be greater than 0", 400);
      }
      entry.amount = roundMoney(n);
      entry.signedAmount = null;
    } else {
      if (!Number.isFinite(n) || n === 0) {
        throw httpError("Adjustment amount must be non-zero", 400);
      }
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

  if (entry.type === "payment" && entry.payment) {
    const payment = await CustomerPayment.findById(entry.payment);
    if (payment) {
      payment.amount = entry.amount;
      payment.paymentDate = entry.entryDate;
      if (data.notes !== undefined) {
        payment.notes = entry.notes || "Party payment";
      }
      await payment.save();
    }
  }

  const builtyService = require("../builty/builty.service");
  await builtyService.syncCustomerBuiltyPaymentStatuses(customerId);

  const populated = await CustomerLedgerEntry.findById(entry._id)
    .populate("builty", "builtyNo billNo totalAmount builtyDate")
    .populate("payment", "amount method paymentDate notes");
  const balance = await getBalance(customerId);
  return { entry: populated, balance };
}

async function removeLedgerEntry(customerId, entryId) {
  await getById(customerId);
  const entry = await CustomerLedgerEntry.findOne({ _id: entryId, customer: customerId });
  if (!entry) throw httpError("Ledger entry not found", 404);
  if (entry.type === "invoice") {
    throw httpError("Delete this builty from builty history", 400);
  }
  if (entry.instrument) {
    throw httpError("This credit comes from a transferred cheque. Delete the supplier payment or mark the cheque bounced", 400);
  }

  if (entry.discount && entry.payment) {
    const payment = await CustomerPayment.findById(entry.payment);
    if (payment && !(payment.amount > 0)) await CustomerPayment.deleteOne({ _id: payment._id });
    else if (payment) await CustomerPayment.updateOne({ _id: payment._id }, { discountAmount: 0 });
  }

  if (entry.type === "payment" && entry.payment) {
    const payment = await CustomerPayment.findById(entry.payment);
    if (payment) {
      const builtyService = require("../builty/builty.service");
      if (Array.isArray(payment.discountAllocations) && payment.discountAllocations.length) {
        await builtyService.reverseSettlementDiscount(payment.discountAllocations);
      }
      await CustomerLedgerEntry.deleteMany({ payment: payment._id, discount: true });
      await CustomerPayment.deleteOne({ _id: payment._id });
      const linkedInstrument = await CustomerInstrument.findOne({
        $or: [{ payment: payment._id }, { receivedPayments: payment._id }],
      });
      if (linkedInstrument) {
        const nextReceived = roundMoney(
          Math.max(0, (linkedInstrument.receivedAmount || 0) - (payment.amount || 0)),
        );
        linkedInstrument.receivedAmount = nextReceived;
        linkedInstrument.receivedPayments = (linkedInstrument.receivedPayments || []).filter(
          (id) => String(id) !== String(payment._id),
        );
        linkedInstrument.status = "pending";
        linkedInstrument.receivedDate = null;
        linkedInstrument.payment = linkedInstrument.receivedPayments.at(-1) || null;
        await linkedInstrument.save();
      }
    }
  }
  await entry.deleteOne();

  const builtyService = require("../builty/builty.service");
  await builtyService.syncCustomerBuiltyPaymentStatuses(customerId);
  const balance = await getBalance(customerId);
  return { balance };
}

async function update(id, data) {
  const customer = await Customer.findById(id);
  if (!customer) throw httpError("Customer not found", 404);
  if (data.name !== undefined) {
    const name = data.name.trim();
    if (!name) throw httpError("Name is required", 400);
    customer.name = name;
  }
  if (data.phone !== undefined) customer.phone = data.phone.trim();
  if (data.email !== undefined) customer.email = data.email.trim().toLowerCase();
  if (data.city !== undefined) customer.city = data.city.trim();
  if (data.address !== undefined) customer.address = data.address.trim();
  if (data.notes !== undefined) customer.notes = data.notes.trim();
  if (data.isActive !== undefined) customer.isActive = Boolean(data.isActive);
  if (data.group !== undefined) customer.group = await resolveGroupId(data.group);
  await customer.save();
  return Customer.findById(customer._id).populate("group", "name");
}

async function remove(id) {
  const customer = await getById(id);
  const builtyCount = await Builty.countDocuments({ customer: id });
  if (builtyCount > 0) {
    throw httpError("Cannot delete party with builties. Deactivate instead.", 409);
  }
  // Deleting the party used to leave its payments behind, still counted as cash.
  const Claim = require("../claims/claim.model");
  const history = await Promise.all([
    CustomerPayment.exists({ customer: id }),
    CustomerLedgerEntry.exists({ customer: id }),
    CustomerInstrument.exists({ customer: id }),
    Claim.exists({ customer: id }),
  ]);
  if (history.some(Boolean)) {
    throw httpError(
      "Cannot delete party with payments, ledger entries, cheques or claims. Deactivate instead.",
      409
    );
  }
  await customer.deleteOne();
  return { ok: true };
}

async function listInstruments(customerId) {
  await getById(customerId);
  return CustomerInstrument.find({ customer: customerId }).sort({ dueDate: 1, createdAt: 1 });
}

async function listDueInstruments() {
  const { pakistanToday } = require("../../utils/pakistan-today");
  const end = new Date(`${pakistanToday()}T23:59:59.999Z`);
  return CustomerInstrument.find({
    status: "pending",
    dueDate: { $lte: end },
  })
    .populate("customer", "name")
    .sort({ dueDate: 1, createdAt: 1 })
    .lean();
}

async function createInstrument(customerId, data = {}) {
  await getById(customerId);
  const kind = data.kind === "promise" ? "promise" : data.kind === "cheque" ? "cheque" : null;
  if (!kind) throw httpError("Kind must be cheque or promise", 400);
  const n = roundMoney(Number(data.amount));
  if (!Number.isFinite(n) || n <= 0) {
    throw httpError("Amount must be greater than 0", 400);
  }
  const instrument = await CustomerInstrument.create({
    customer: customerId,
    kind,
    amount: n,
    recordedDate: parseDate(data.recordedDate || new Date(), "Recorded date"),
    dueDate: parseDate(data.dueDate, "Cheque/promise date"),
    notes: data.notes?.trim() || "",
    chequeNo: kind === "cheque" ? String(data.chequeNo || "").trim() : "",
    bank: kind === "cheque" ? String(data.bank || "").trim() : "",
    status: "pending",
  });
  return instrument;
}

const INSTRUMENT_STATUSES = ["pending", "received", "transferred", "bounced", "cancelled"];

/** Every cheque/promise across all parties, for the cheque register screen. */
async function listAllInstruments({ status, kind, customer, q, dateFrom, dateTo } = {}) {
  const filter = {};
  if (INSTRUMENT_STATUSES.includes(status)) filter.status = status;
  if (kind === "cheque" || kind === "promise") filter.kind = kind;
  if (customer && mongoose.Types.ObjectId.isValid(customer)) filter.customer = customer;
  if (dateFrom || dateTo) {
    filter.dueDate = {};
    if (dateFrom) filter.dueDate.$gte = parseDate(dateFrom, "dateFrom");
    if (dateTo) {
      const end = parseDate(dateTo, "dateTo");
      end.setHours(23, 59, 59, 999);
      filter.dueDate.$lte = end;
    }
  }
  if (q?.trim()) {
    const term = new RegExp(q.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    const parties = await Customer.find({ name: term }).select("_id").lean();
    filter.$or = [
      { chequeNo: term },
      { bank: term },
      { notes: term },
      { customer: { $in: parties.map((p) => p._id) } },
    ];
  }
  return CustomerInstrument.find(filter)
    .populate("customer", "name")
    .populate("transfer.supplier", "name nameUr")
    .sort({ dueDate: 1, createdAt: 1 })
    .lean();
}

async function updateInstrument(customerId, instrumentId, data = {}) {
  await getById(customerId);
  const row = await CustomerInstrument.findOne({ _id: instrumentId, customer: customerId });
  if (!row) throw httpError("Cheque/promise not found", 404);
  if (row.status !== "pending") {
    throw httpError("Only a pending cheque/promise can be edited", 400);
  }
  if ((row.receivedAmount || 0) > 0 && data.amount !== undefined) {
    throw httpError("A partially received cheque cannot have its original amount edited", 400);
  }
  if (data.kind === "cheque" || data.kind === "promise") row.kind = data.kind;
  if (data.amount !== undefined) {
    const n = roundMoney(Number(data.amount));
    if (!Number.isFinite(n) || n <= 0) {
      throw httpError("Amount must be greater than 0", 400);
    }
    row.amount = n;
  }
  if (data.recordedDate !== undefined) {
    row.recordedDate = parseDate(data.recordedDate, "Recorded date");
  }
  if (data.dueDate !== undefined) {
    row.dueDate = parseDate(data.dueDate, "Cheque/promise date");
  }
  if (data.notes !== undefined) row.notes = String(data.notes).trim();
  if (data.chequeNo !== undefined) row.chequeNo = String(data.chequeNo).trim();
  if (data.bank !== undefined) row.bank = String(data.bank).trim();
  await row.save();
  return row;
}

async function receiveInstrument(customerId, instrumentId, data = {}) {
  await getById(customerId);
  const row = await CustomerInstrument.findOne({ _id: instrumentId, customer: customerId });
  if (!row) throw httpError("Cheque/promise not found", 404);
  if (row.status !== "pending") {
    throw httpError("This cheque/promise is already fully received or transferred", 400);
  }

  const originalAmount = roundMoney(Number(row.amount) || 0);
  const alreadyReceived = roundMoney(Number(row.receivedAmount) || 0);
  const remaining = roundMoney(originalAmount - alreadyReceived);
  if (remaining <= 0) throw httpError("This cheque/promise is already fully received", 400);

  const requested = data.amount === undefined || data.amount === ""
    ? remaining
    : roundMoney(Number(data.amount));
  if (!Number.isFinite(requested) || requested <= 0) {
    throw httpError("Received amount must be greater than 0", 400);
  }
  if (requested > remaining) {
    throw httpError(`Received amount cannot exceed the remaining ${remaining}`, 400);
  }

  const method = data.method || (row.kind === "cheque" ? "cheque" : "cash");
  const result = await recordPayment(customerId, {
    amount: requested,
    paymentDate: data.receivedDate || data.paymentDate || new Date(),
    method,
    notes:
      data.notes?.trim() ||
      row.notes ||
      (row.kind === "cheque" ? "Cheque received" : "Promise received"),
    confirmDuplicate: data.confirmDuplicate,
  });

  const newReceivedAmount = roundMoney(alreadyReceived + requested);
  row.receivedAmount = newReceivedAmount;
  row.receivedPayments = [...(row.receivedPayments || []), result.payment._id];
  row.receivedDate = parseDate(
    data.receivedDate || data.paymentDate || new Date(),
    "Received date",
  );
  row.payment = result.payment._id;
  if (newReceivedAmount >= originalAmount) row.status = "received";
  await row.save();
  return {
    instrument: row,
    payment: result.payment,
    receivedNow: requested,
    receivedAmount: newReceivedAmount,
    remainingAmount: roundMoney(originalAmount - newReceivedAmount),
    balance: result.balance,
    previousPending: result.previousPending,
    stats: result.stats,
  };
}

async function transferInstrument(customerId, instrumentId, data = {}) {
  const customer = await getById(customerId);
  const row = await CustomerInstrument.findOne({ _id: instrumentId, customer: customerId });
  if (!row) throw httpError("Cheque/promise not found", 404);
  if (row.kind !== "cheque") throw httpError("Only cheques can be transferred", 400);
  if (row.status !== "pending") throw httpError("Only a pending cheque can be transferred", 400);
  if ((row.receivedAmount || 0) > 0) {
    throw httpError("A partially received cheque cannot be transferred", 400);
  }
  if (!data.supplierId || !mongoose.isValidObjectId(data.supplierId)) {
    throw httpError("A valid supplier is required", 400);
  }

  const ledgerService = require("../ledger/ledger.service");
  const transferDate = parseDate(data.transferDate || new Date(), "Transfer date");
  const result = await ledgerService.recordPayment(data.supplierId, {
    amount: row.amount,
    entryDate: transferDate,
    method: "cheque",
    sourceInstrument: row._id,
    sourceParty: customer._id,
    notes:
      data.notes?.trim() ||
      `Cheque transferred from ${customer.name}`,
    confirmDuplicate: data.confirmDuplicate,
  });

  row.status = "transferred";
  row.transfer = {
    supplier: data.supplierId,
    ledgerEntry: result.entry._id,
    transferDate,
    notes: data.notes?.trim() || "",
  };
  try {
    await row.save();
    const supplier = await require("../suppliers/supplier.service").getById(data.supplierId);
    await addChequeCredit(row, { supplierName: supplier.name, date: transferDate });
  } catch (err) {
    // Both accounts move together or not at all.
    await removeChequeCredit(row._id);
    await CustomerInstrument.updateOne(
      { _id: row._id },
      { $set: { status: "pending" }, $unset: { transfer: "" } }
    );
    await LedgerEntry.deleteOne({ _id: result.entry._id });
    await ledgerService.syncSupplierPurchaseBalances(data.supplierId);
    throw err;
  }

  return { instrument: row, entry: result.entry, balance: result.balance };
}

/**
 * The bank refused a cheque already passed to a supplier. Removes the supplier
 * payment and the party credit it created and marks the cheque bounced, so we owe
 * the supplier and the party owes us again. The cheque stays bounced — it is not back in hand.
 */
async function bounceInstrument(customerId, instrumentId, data = {}) {
  const row = await CustomerInstrument.findOne({ _id: instrumentId, customer: customerId });
  if (!row) throw httpError("Cheque/promise not found", 404);
  if (row.kind !== "cheque") throw httpError("Only a cheque can bounce", 400);
  if (row.status !== "transferred") {
    throw httpError("Only a cheque given to a supplier can be marked bounced", 400);
  }

  const supplierId = row.transfer?.supplier;
  const ledgerEntryId = row.transfer?.ledgerEntry;
  if (!supplierId || !ledgerEntryId) {
    throw httpError("This cheque has no supplier payment to reverse", 400);
  }

  const ledgerService = require("../ledger/ledger.service");
  const entry = await LedgerEntry.findOne({ _id: ledgerEntryId, supplier: supplierId });
  if (entry) await entry.deleteOne();
  await ledgerService.syncSupplierPurchaseBalances(supplierId);
  await removeChequeCredit(row._id);

  row.status = "bounced";
  row.transfer.bouncedDate = parseDate(data.bouncedDate || new Date(), "Bounced date");
  if (data.notes?.trim()) row.transfer.notes = data.notes.trim();
  await row.save();

  const balance = await ledgerService.getBalance(supplierId);
  return { instrument: row, balance };
}

async function removeInstrument(customerId, instrumentId) {
  await getById(customerId);
  const row = await CustomerInstrument.findOne({ _id: instrumentId, customer: customerId });
  if (!row) throw httpError("Cheque/promise not found", 404);
  if (row.status !== "pending") {
    throw httpError("Only a pending cheque/promise can be deleted", 400);
  }
  await row.deleteOne();
  return { ok: true };
}

module.exports = {
  create,
  list,
  getById,
  getWithBalance,
  getBalance,
  listLedger,
  recordAdjustment,
  recordPayment,
  updateLedgerEntry,
  removeLedgerEntry,
  listInstruments,
  listDueInstruments,
  listAllInstruments,
  createInstrument,
  updateInstrument,
  receiveInstrument,
  transferInstrument,
  bounceInstrument,
  removeInstrument,
  update,
  remove,
};
