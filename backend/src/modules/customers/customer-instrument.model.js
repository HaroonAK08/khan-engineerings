const mongoose = require("mongoose");

const instrumentSchema = new mongoose.Schema(
  {
    customer: { type: mongoose.Schema.Types.ObjectId, ref: "Customer", required: true, index: true },
    kind: { type: String, enum: ["cheque", "promise"], required: true },
    amount: { type: Number, required: true, min: 0 },
    /** Cumulative amount actually received; the cheque remains pending until this reaches amount. */
    receivedAmount: { type: Number, min: 0, default: 0 },
    receivedPayments: [{ type: mongoose.Schema.Types.ObjectId, ref: "CustomerPayment" }],
    recordedDate: { type: Date, required: true, index: true },
    dueDate: { type: Date, required: true, index: true },
    notes: { type: String, trim: true, default: "" },
    chequeNo: { type: String, trim: true, default: "" },
    bank: { type: String, trim: true, default: "" },
    status: {
      type: String,
      enum: ["pending", "received", "transferred", "bounced", "cancelled"],
      default: "pending",
      index: true,
    },
    receivedDate: { type: Date, default: null },
    payment: { type: mongoose.Schema.Types.ObjectId, ref: "CustomerPayment", default: null },
    /** Supplier payment created when this whole cheque is endorsed. */
    transfer: {
      supplier: { type: mongoose.Schema.Types.ObjectId, ref: "Supplier", default: null },
      ledgerEntry: { type: mongoose.Schema.Types.ObjectId, ref: "LedgerEntry", default: null },
      transferDate: { type: Date, default: null },
      /** Set when the bank refused the cheque after it was given to a supplier. */
      bouncedDate: { type: Date, default: null },
      notes: { type: String, trim: true, default: "" },
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model("CustomerInstrument", instrumentSchema);
