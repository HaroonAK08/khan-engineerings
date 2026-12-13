const mongoose = require("mongoose");

/**
 * One chat turn, stored in Anthropic content-block form so a conversation can
 * be replayed to the model verbatim. `content` is a string for plain text or an
 * array of blocks when the turn carries tool_use / tool_result.
 */
const messageSchema = new mongoose.Schema(
  {
    role: { type: String, enum: ["user", "assistant"], required: true },
    content: { type: mongoose.Schema.Types.Mixed, required: true },
    /** Plain-text mirror of `content`, for rendering the transcript cheaply */
    text: { type: String, default: "" },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

/**
 * A write the model has asked for but the user has not approved yet.
 * Nothing is written to the database while a proposal is pending — it only
 * holds the arguments and the human-readable preview shown in the confirm card.
 */
const pendingProposalSchema = new mongoose.Schema(
  {
    proposalId: { type: String, required: true },
    tool: { type: String, required: true },
    /** Arguments after entity resolution — this is what execute() will run */
    input: { type: mongoose.Schema.Types.Mixed, default: {} },
    /** Field rows rendered in the confirm card */
    preview: { type: mongoose.Schema.Types.Mixed, default: {} },
    /** Anthropic tool_use id, needed to close the turn when resolved */
    toolUseId: { type: String, default: "" },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const conversationSchema = new mongoose.Schema(
  {
    owner: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    title: { type: String, trim: true, default: "New chat" },
    messages: { type: [messageSchema], default: [] },
    pendingProposal: { type: pendingProposalSchema, default: null },
    /**
     * A name that could not be matched, kept until the user says which record
     * they meant — then the two are recorded together as an alias.
     */
    pendingNameMiss: {
      kind: { type: String, default: "" },
      query: { type: String, default: "" },
      at: { type: Date, default: null },
    },
    /** Cumulative token spend, so cost per conversation is visible */
    inputTokens: { type: Number, default: 0 },
    outputTokens: { type: Number, default: 0 },
  },
  { timestamps: true }
);

conversationSchema.index({ owner: 1, updatedAt: -1 });

/**
 * Every write the copilot performed, kept separately from the chat so it
 * survives conversation deletion. This is the record you check when a wrong
 * figure turns up in a ledger months later.
 */
const auditSchema = new mongoose.Schema(
  {
    owner: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    conversation: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CopilotConversation",
      default: null,
      index: true,
    },
    tool: { type: String, required: true, index: true },
    /** What the user actually typed or said that led here */
    prompt: { type: String, default: "" },
    input: { type: mongoose.Schema.Types.Mixed, default: {} },
    status: { type: String, enum: ["executed", "failed", "cancelled"], required: true },
    /** Collection + id of whatever was created, when the tool created something */
    resultType: { type: String, default: "" },
    resultId: { type: mongoose.Schema.Types.ObjectId, default: null },
    summary: { type: String, default: "" },
    error: { type: String, default: "" },
  },
  { timestamps: true }
);

auditSchema.index({ createdAt: -1 });

module.exports = {
  CopilotConversation: mongoose.model("CopilotConversation", conversationSchema),
  CopilotAudit: mongoose.model("CopilotAudit", auditSchema),
};
