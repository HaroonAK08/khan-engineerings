/**
 * Name memory.
 *
 * These write, but only to the alias store — never to business data — so they
 * run straight away like a read rather than going through a confirmation
 * card. Asking someone to confirm "remember that "sar" means Sarwar" would
 * cost more than the mistake it prevents, and a wrong alias is undone by
 * teaching it again or forgetting it.
 */

const CopilotAlias = require("./copilot.alias.model");
const { resolve, rememberAlias, normalize, explainFailure } = require("./copilot.resolve");

const KINDS = ["party", "supplier", "product", "worker", "salesman", "group"];

const memoryTools = [
  {
    name: "remember_name",
    kind: "memory",
    description:
      "Record that a spoken spelling means a particular record, so it is recognised next time. Call this straight after the user tells you which record they meant when you could not find a name — speech recognition mangles the same names the same way every day. Do not use it for a name you simply spelled wrong yourself.",
    input_schema: {
      type: "object",
      properties: {
        kind: { enum: KINDS, description: "What sort of record it is" },
        spokenAs: {
          type: "string",
          description: "The spelling that failed, exactly as the user said it",
        },
        actualName: { type: "string", description: "The record they meant" },
      },
      required: ["kind", "spokenAs", "actualName"],
    },
    async run({ kind, spokenAs, actualName }, ctx = {}) {
      if (!KINDS.includes(kind)) return `"${kind}" is not something I can remember names for.`;
      if (!String(spokenAs || "").trim()) return "Nothing to remember — no spelling given.";

      const found = await resolve(kind, actualName);
      if (!found.ok) return explainFailure(found);

      // Pointless, and risks shadowing a real name with itself.
      if (normalize(spokenAs) === normalize(found.label)) {
        return `"${spokenAs}" already matches ${found.label} — nothing to remember.`;
      }

      await rememberAlias(kind, spokenAs, found.id, found.label, ctx.userId || null);
      return {
        remembered: `"${spokenAs}" now means ${found.label}`,
        message: `Noted that "${spokenAs}" means ${found.label}. Mention it in a few words; do not make a fuss of it.`,
      };
    },
  },

  {
    name: "forget_name",
    kind: "memory",
    description:
      "Remove a remembered spelling, when it turns out to point at the wrong record.",
    input_schema: {
      type: "object",
      properties: {
        kind: { enum: KINDS },
        spokenAs: { type: "string", description: "The spelling to forget" },
      },
      required: ["kind", "spokenAs"],
    },
    async run({ kind, spokenAs }) {
      const spoken = normalize(spokenAs);
      const result = await CopilotAlias.deleteOne({ kind, spoken });
      return result.deletedCount
        ? `Forgotten — "${spokenAs}" no longer points anywhere.`
        : `Nothing was remembered for "${spokenAs}".`;
    },
  },

  {
    name: "list_remembered_names",
    kind: "memory",
    description:
      "The spellings learned so far and what they point at. Use when the user asks what it has remembered, or to check before correcting one.",
    input_schema: {
      type: "object",
      properties: { kind: { enum: KINDS, description: "Omit for all" } },
    },
    async run({ kind }) {
      const rows = await CopilotAlias.find(kind ? { kind } : {})
        .sort({ hits: -1, updatedAt: -1 })
        .limit(60)
        .lean();
      if (!rows.length) return "Nothing has been remembered yet.";
      return {
        count: rows.length,
        names: rows.map((r) => ({
          saidAs: r.spoken,
          means: r.targetLabel,
          kind: r.kind,
          timesUsed: r.hits,
        })),
      };
    },
  },
];

module.exports = { memoryTools };
