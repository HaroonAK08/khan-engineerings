const mongoose = require("mongoose");

const customerLedgerSchema = new mongoose.Schema(
  {
    customer: { type: mongoose.Schema.Types.ObjectId, ref: "Customer", required: true, index: true },
    type: { type: String, enum: ["invoice", "payment", "adjustment"], required: true },
    amount: { type: Number, required: true, min: 0 },
    signedAmount: { type: Number, default: null },
    builty: { type: mongoose.Schema.Types.ObjectId, ref: "Builty", default: null },
    payment: { type: mongoose.Schema.Types.ObjectId, ref: "CustomerPayment", default: null },
    /** Set on the credit given for a cheque passed to a supplier. */
    instrument: { type: mongoose.Schema.Types.ObjectId, ref: "CustomerInstrument", default: null },
    entryDate: { type: Date, required: true, index: true },
    /** A discount given on the party's balance (an adjustment with a credit). */
    discount: { type: Boolean, default: false, index: true },
    notes: { type: String, trim: true, default: "" },
  },
  { timestamps: true }
);

module.exports = mongoose.model("CustomerLedgerEntry", customerLedgerSchema);
