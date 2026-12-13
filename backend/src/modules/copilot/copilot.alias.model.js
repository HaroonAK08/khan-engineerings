const mongoose = require("mongoose");

/**
 * Spellings the office actually says, mapped to the record they mean.
 *
 * Speech recognition mangles names — a worker called Sarwar comes through as
 * "s a r" or "answer" — and the same mangling repeats every day. Rather than
 * guessing at fuzzy matches, a correction is recorded once and recognised
 * from then on.
 *
 * Deliberately a separate collection: it is a hint for name matching, not
 * business data, and deleting all of it costs nothing but the learning.
 */
const aliasSchema = new mongoose.Schema(
  {
    /** party | supplier | product | worker | salesman | group */
    kind: { type: String, required: true, index: true },
    /** What was said, normalised for comparison. */
    spoken: { type: String, required: true },
    /**
     * The same spelling with spaces removed.
     *
     * A name spelled out loud arrives either way — "s a r" one turn, "sar" the
     * next, depending on how it was transcribed — and they should both find
     * the record that was taught.
     */
    tight: { type: String, required: true, index: true },
    /** The record it turned out to mean. */
    target: { type: mongoose.Schema.Types.ObjectId, required: true },
    /** Kept for display, so a stale alias can be read without a join. */
    targetLabel: { type: String, default: "" },
    /** How often it has been used, for pruning and for picking a winner. */
    hits: { type: Number, default: 1 },
    lastUsedAt: { type: Date, default: Date.now },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);

// One meaning per spelling per kind; teaching it again updates the target.
aliasSchema.index({ kind: 1, spoken: 1 }, { unique: true });

module.exports = mongoose.model("CopilotAlias", aliasSchema);
