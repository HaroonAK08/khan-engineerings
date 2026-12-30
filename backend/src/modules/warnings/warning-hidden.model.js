const mongoose = require("mongoose");

/** An odd-looking entry that someone confirmed is correct. */
const warningHiddenSchema = new mongoose.Schema(
  { ref: { type: String, required: true, unique: true } },
  { timestamps: true }
);

module.exports = mongoose.model("WarningHidden", warningHiddenSchema);
