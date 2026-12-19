const mongoose = require("mongoose");

const wastageSaleSchema = new mongoose.Schema({
  saleDate: { type: Date, required: true, index: true },
  quantityKg: { type: Number, required: true, min: 0 },
  amount: { type: Number, required: true, min: 0 },
  pricePerKg: { type: Number, required: true, min: 0 },
  notes: { type: String, trim: true, default: "" },
}, { timestamps: true });

module.exports = mongoose.model("WastageSale", wastageSaleSchema);
