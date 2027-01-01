/**
 * A party cheque passed to a supplier settles two accounts at once: what we owe
 * the supplier (a supplier payment) and what the party owes us (this credit).
 * It is an adjustment, not a CustomerPayment, because no cash was received.
 */
const CustomerLedgerEntry = require("./customer-ledger.model");

function syncParty(customerId) {
  const builtyService = require("../builty/builty.service");
  return builtyService.syncCustomerBuiltyPaymentStatuses(customerId);
}

async function addChequeCredit(instrument, { supplierName, date }) {
  const existing = await CustomerLedgerEntry.findOne({ instrument: instrument._id });
  if (existing) return existing;
  const entry = await CustomerLedgerEntry.create({
    customer: instrument.customer,
    type: "adjustment",
    amount: instrument.amount,
    signedAmount: -instrument.amount,
    instrument: instrument._id,
    entryDate: date,
    notes: `Cheque transferred to ${supplierName || "supplier"}`,
  });
  await syncParty(instrument.customer);
  return entry;
}

async function removeChequeCredit(instrumentId) {
  const entry = await CustomerLedgerEntry.findOneAndDelete({ instrument: instrumentId });
  if (entry) await syncParty(entry.customer);
}

async function moveChequeCredit(instrumentId, date) {
  const entry = await CustomerLedgerEntry.findOneAndUpdate(
    { instrument: instrumentId },
    { $set: { entryDate: date } }
  );
  if (entry) await syncParty(entry.customer);
}

/**
 * Cheques passed on to suppliers count as money received from the party, though
 * no cash came in. A bounce removes the entry, so it drops out again.
 */
const CHEQUE_CREDITS = { type: "adjustment", instrument: { $ne: null } };

module.exports = { CHEQUE_CREDITS, addChequeCredit, removeChequeCredit, moveChequeCredit };
