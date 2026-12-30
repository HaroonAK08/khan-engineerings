/**
 * Gives parties credit for cheques passed to suppliers before the app did so
 * itself. Previews by default; pass --apply to write. Safe to run twice.
 */
require("dotenv").config();
const mongoose = require("mongoose");
const CustomerInstrument = require("../modules/customers/customer-instrument.model");
const CustomerLedgerEntry = require("../modules/customers/customer-ledger.model");
const customerService = require("../modules/customers/customer.service");
require("../modules/suppliers/supplier.model");
const { addChequeCredit } = require("../modules/customers/cheque-credit");

async function main() {
  const apply = process.argv.includes("--apply");
  // Connect directly: the app's connect helper may build indexes, and a preview must not write.
  await mongoose.connect(process.env.MONGODB_URI, { autoIndex: false, autoCreate: false });
  const credited = await CustomerLedgerEntry.distinct("instrument", { instrument: { $ne: null } });
  const cheques = await CustomerInstrument.find({
    status: "transferred",
    _id: { $nin: credited },
  })
    .populate("customer", "name")
    .populate("transfer.supplier", "name")
    .sort({ "transfer.transferDate": 1 });

  for (const c of cheques) {
    const date = c.transfer.transferDate;
    const supplierName = c.transfer.supplier?.name;
    console.log(
      `${date.toISOString().slice(0, 10)}  ${c.customer?.name}  -${c.amount}  Cheque transferred to ${supplierName}`
    );
    if (!apply) continue;
    c.depopulate("customer");
    await addChequeCredit(c, { supplierName, date });
    console.log(`  new balance ${await customerService.getBalance(c.customer)}`);
  }
  console.log(`${cheques.length} cheque(s) ${apply ? "credited" : "to credit. Nothing written; pass --apply"}`);
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error("Failed:", err.message);
  process.exit(1);
});
