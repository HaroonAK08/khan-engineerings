/**
 * Name → record resolution for copilot tool arguments.
 *
 * The model is never asked to produce an ObjectId. It passes the name the way
 * the user said it ("al noor", "javed khrad", "hub 12 kg") and this module
 * finds the record. When the match is not clearly a single record the caller
 * gets the candidate list back and asks the user which one, rather than
 * guessing — a wrong party on a payment is expensive to unwind.
 */

const Customer = require("../customers/customer.model");
const Supplier = require("../suppliers/supplier.model");
const Product = require("../products/product.model");
const Worker = require("../workers/worker.model");
const Salesman = require("../salesmen/salesman.model");
const PartyGroup = require("../party-groups/party-group.model");

/** Strip punctuation, collapse spaces, keep Urdu codepoints. */
function normalize(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[()[\]{}.,/\\_-]+/g, " ")
    .replace(/[^a-z0-9؀-ۿ\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokens(value) {
  return normalize(value).split(" ").filter(Boolean);
}

/**
 * 0–100. Tiers are deliberately far apart so an exact match can never be
 * beaten by a long partial one.
 */
function score(query, candidate) {
  const q = normalize(query);
  const c = normalize(candidate);
  if (!q || !c) return 0;
  if (q === c) return 100;
  if (c.startsWith(q)) return 85;
  if (c.includes(q)) return 70;

  const qTokens = tokens(q);
  const cTokens = tokens(c);
  if (!qTokens.length) return 0;

  let hits = 0;
  for (const qt of qTokens) {
    if (cTokens.some((ct) => ct === qt || ct.startsWith(qt) || qt.startsWith(ct))) {
      hits += 1;
    }
  }
  if (!hits) return 0;
  // Every query word found somewhere in the name is a strong signal.
  const coverage = hits / qTokens.length;
  return Math.round(coverage * 60);
}

/** Highest score across a record's searchable names (English + Urdu + sku). */
function bestScore(query, fields) {
  return fields.reduce((best, field) => Math.max(best, score(query, field)), 0);
}

const MIN_SCORE = 40;
/** A top match this far ahead of the runner-up is treated as unambiguous. */
const DECISIVE_GAP = 15;

function rank(query, rows, toFields, toLabel) {
  const scored = rows
    .map((row) => ({
      id: String(row._id),
      label: toLabel(row),
      score: bestScore(query, toFields(row).filter(Boolean)),
    }))
    .filter((row) => row.score >= MIN_SCORE)
    .sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));

  return scored.slice(0, 6);
}

/**
 * @returns {{ ok: true, id, label } | { ok: false, reason: "not_found"|"ambiguous", candidates }}
 */
function decide(query, matches, kind) {
  if (!matches.length) {
    return { ok: false, reason: "not_found", kind, query, candidates: [] };
  }
  const [top, next] = matches;
  if (top.score === 100 || !next || top.score - next.score >= DECISIVE_GAP) {
    return { ok: true, id: top.id, label: top.label, score: top.score };
  }
  return { ok: false, reason: "ambiguous", kind, query, candidates: matches };
}

async function resolveCustomer(query) {
  const rows = await Customer.find({ isActive: { $ne: false } })
    .select("name city phone")
    .lean();
  const matches = rank(
    query,
    rows,
    (r) => [r.name, r.city, r.phone],
    (r) => (r.city ? `${r.name} (${r.city})` : r.name)
  );
  return decide(query, matches, "party");
}

async function resolveSupplier(query) {
  const rows = await Supplier.find({ isActive: { $ne: false } })
    .select("name nameUr phone")
    .lean();
  const matches = rank(
    query,
    rows,
    (r) => [r.name, r.nameUr, r.phone],
    (r) => r.name
  );
  return decide(query, matches, "supplier");
}

async function resolveProduct(query) {
  const rows = await Product.find({ isActive: { $ne: false } })
    .select("name nameUr sku family weightKg")
    .lean();
  const matches = rank(
    query,
    rows,
    (r) => [r.name, r.nameUr, r.sku],
    (r) => (r.weightKg ? `${r.name} (${r.weightKg} kg)` : r.name)
  );
  return decide(query, matches, "product");
}

async function resolveWorker(query) {
  const rows = await Worker.find({ isActive: { $ne: false } })
    .select("name nameUr job")
    .lean();
  const matches = rank(
    query,
    rows,
    (r) => [r.name, r.nameUr, r.job],
    (r) => (r.job ? `${r.name} — ${r.job}` : r.name)
  );
  return decide(query, matches, "worker");
}

async function resolveSalesman(query) {
  const rows = await Salesman.find({ isActive: { $ne: false } }).select("name phone").lean();
  const matches = rank(query, rows, (r) => [r.name, r.phone], (r) => r.name);
  return decide(query, matches, "salesman");
}

async function resolveGroup(query) {
  const rows = await PartyGroup.find({ isActive: { $ne: false } }).select("name").lean();
  const matches = rank(query, rows, (r) => [r.name], (r) => r.name);
  return decide(query, matches, "group");
}

const RESOLVERS = {
  party: resolveCustomer,
  customer: resolveCustomer,
  supplier: resolveSupplier,
  product: resolveProduct,
  worker: resolveWorker,
  salesman: resolveSalesman,
  group: resolveGroup,
};

async function resolve(kind, query) {
  const fn = RESOLVERS[kind];
  if (!fn) throw new Error(`No resolver for "${kind}"`);
  if (!String(query || "").trim()) {
    return { ok: false, reason: "not_found", kind, query: "", candidates: [] };
  }
  return fn(query);
}

/**
 * Turns a failed resolution into the sentence the model reads back. Phrased as
 * an instruction because it is returned as a tool_result, not shown to the user.
 */
function explainFailure(result) {
  if (result.reason === "not_found") {
    return `No ${result.kind} matches "${result.query}". Tell the user it was not found and ask them to confirm the name. Do not invent one.`;
  }
  const list = result.candidates.map((c) => `- ${c.label}`).join("\n");
  return `"${result.query}" matches more than one ${result.kind}:\n${list}\nAsk the user which one they mean. Do not pick for them.`;
}

module.exports = {
  normalize,
  score,
  resolve,
  resolveCustomer,
  resolveSupplier,
  resolveProduct,
  resolveWorker,
  resolveSalesman,
  resolveGroup,
  explainFailure,
};
