/**
 * Write copilot tools.
 *
 * Two-phase on purpose. `prepare()` resolves names to records, validates the
 * arguments and builds the preview shown in the confirm card — it touches
 * nothing. `execute()` runs only after the user approves, and delegates to the
 * same service functions the normal screens call, so every ledger side-effect,
 * stock movement and duplicate guard behaves identically to a manual entry.
 *
 * The model can call `prepare` (by naming the tool) but has no way to reach
 * `execute`. That is the whole safety model: the AI fills the form, the human
 * presses the button.
 */

const customerService = require("../customers/customer.service");
const ledgerService = require("../ledger/ledger.service");
const purchaseService = require("../purchases/purchase.service");
const productionService = require("../production/production.service");
const expenseService = require("../expenses/expense.service");
const workerService = require("../workers/worker.service");
const builtyService = require("../builty/builty.service");
const claimService = require("../claims/claim.service");
const supplierService = require("../suppliers/supplier.service");
const productService = require("../products/product.service");
const salesmanService = require("../salesmen/salesman.service");
const partyGroupService = require("../party-groups/party-group.service");
const Builty = require("../builty/builty.model");
const Customer = require("../customers/customer.model");
const Supplier = require("../suppliers/supplier.model");
const inventoryService = require("../inventory/inventory.service");
const CustomerInstrument = require("../customers/customer-instrument.model");
const ProductionBatch = require("../production/production.model");
const Purchase = require("../purchases/purchase.model");
const PartyGroup = require("../party-groups/party-group.model");
const partyPriceService = require("../party-prices/party-product-price.service");
const PartyProductPrice = require("../party-prices/party-product-price.model");
const Product = require("../products/product.model");
const { EXPENSE_CATEGORIES } = require("../domain/mfg.constants");
const { resolve, explainFailure } = require("./copilot.resolve");

function httpError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function money(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/** Local YYYY-MM-DD — never UTC, or a late-evening entry lands on tomorrow. */
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

function asDate(value) {
  const str = String(value || "").trim();
  if (!str) return today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    throw httpError(`Date "${str}" must be in YYYY-MM-DD form`);
  }
  return str;
}

function positive(value, label) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw httpError(`${label} must be greater than 0`);
  return n;
}

function rs(n) {
  return `Rs ${money(n).toLocaleString("en-PK")}`;
}

/**
 * Resolve a name to a record, or abort with a message the model reads back and
 * turns into a question for the user.
 */
async function must(kind, query, label) {
  if (!String(query || "").trim()) throw httpError(`${label} is required`);
  const found = await resolve(kind, query);
  if (!found.ok) {
    const err = httpError(explainFailure(found));
    err.resolution = found;
    throw err;
  }
  return found;
}


/**
 * Resolve a product for a particular party, preferring ones they actually buy.
 *
 * The catalogue has many near-identical names ("Nissan sp", "Nissan Fr",
 * "Nissan TK20 sp"), and a plain name match picks between them on spelling
 * alone. A party usually buys the same few, so a remembered price or past
 * builty is better evidence than one more matching letter.
 */
async function resolveProductForParty(customerId, query) {
  try {
    const known = await PartyProductPrice.find({ customer: customerId })
      .populate("product", "name nameUr sku weightKg family isActive")
      .lean();
    const candidates = known.map((row) => row.product).filter((p) => p && p.isActive !== false);
    if (candidates.length) {
      const hit = await resolveAmong(candidates, query);
      if (hit) return { id: String(hit._id), label: hit.name, fromHistory: true };
    }
  } catch {
    // Fall through to the catalogue-wide search.
  }
  return must("product", query, "Product");
}

/** Exact or confident match within a short list of the party's own products. */
async function resolveAmong(products, query) {
  const { score } = require("./copilot.resolve");
  const ranked = products
    .map((p) => ({ p, s: Math.max(score(query, p.name), score(query, p.nameUr || ""), score(query, p.sku || "")) }))
    .filter((r) => r.s >= 70)
    .sort((a, b) => b.s - a.s);
  if (!ranked.length) return null;
  if (ranked.length === 1 || ranked[0].s - ranked[1].s >= 15) return ranked[0].p;
  return null;
}

/** Finished pieces on hand, keyed by product id. */
async function finishedStockMap() {
  try {
    const stock = await inventoryService.getFinishedStock({});
    return new Map((stock.items || []).map((i) => [String(i.productId || i.id), i.quantity]));
  } catch {
    return new Map();
  }
}

/** The most recent builty numbers, so the model can follow the house pattern. */
async function recentBuiltyNumbers(limit = 5) {
  const rows = await Builty.find({})
    .select("builtyNo")
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();
  return rows.map((r) => r.builtyNo).filter(Boolean);
}

const EXPENSE_CATEGORY_IDS = EXPENSE_CATEGORIES.map((c) => c.id);

const writeTools = [
  {
    name: "record_customer_payment",
    kind: "write",
    description:
      "Record money received from a party. Payments are not attached to a single builty — the system allocates each payment to this month's builties first, then older ones, then previous pending. Use this for cash, bank, cheque or online receipts.",
    input_schema: {
      type: "object",
      properties: {
        partyName: { type: "string", description: "Party name as the user said it" },
        amount: { type: "number", description: "Cash received in rupees" },
        paymentDate: { type: "string", description: "YYYY-MM-DD, defaults to today" },
        method: { enum: ["cash", "bank", "cheque", "online", "other"] },
        discountAmount: {
          type: "number",
          description: "Settlement discount given off the party's balance, if any",
        },
        notes: { type: "string" },
      },
      required: ["partyName", "amount"],
    },
    async prepare(input) {
      const party = await must("party", input.partyName, "Party");
      const amount = money(input.amount);
      const discount = money(input.discountAmount || 0);
      if (amount <= 0 && discount <= 0) {
        throw httpError("Enter a payment amount and/or a discount");
      }
      const { balance } = await customerService.getWithBalance(party.id);
      const date = asDate(input.paymentDate);
      const method = input.method || "cash";

      return {
        input: {
          customerId: party.id,
          amount,
          discountAmount: discount,
          paymentDate: date,
          method,
          notes: input.notes || "",
        },
        preview: {
          title: `Record payment from ${party.label}`,
          rows: [
            { label: "Party", value: party.label },
            { label: "Amount received", value: rs(amount) },
            ...(discount > 0 ? [{ label: "Discount given", value: rs(discount) }] : []),
            { label: "Method", value: method },
            { label: "Date", value: date },
            { label: "Balance before", value: rs(balance) },
            { label: "Balance after", value: rs(balance - amount - discount) },
          ],
          note: "The payment will be allocated automatically across unpaid builties.",
        },
      };
    },
    async execute(input, { force } = {}) {
      const result = await customerService.recordPayment(input.customerId, {
        amount: input.amount,
        discountAmount: input.discountAmount,
        paymentDate: input.paymentDate,
        method: input.method,
        notes: input.notes,
        confirmDuplicate: force === true,
      });
      return {
        summary: `Recorded ${rs(input.amount)} from the party. New balance ${rs(result.balance)}.`,
        resultType: "CustomerPayment",
        resultId: result.payment?._id || null,
      };
    },
  },

  {
    name: "record_supplier_payment",
    kind: "write",
    description: "Record a payment made to a supplier against their outstanding balance.",
    input_schema: {
      type: "object",
      properties: {
        supplierName: { type: "string" },
        amount: { type: "number" },
        paymentDate: { type: "string", description: "YYYY-MM-DD, defaults to today" },
        notes: { type: "string" },
      },
      required: ["supplierName", "amount"],
    },
    async prepare(input) {
      const supplier = await must("supplier", input.supplierName, "Supplier");
      const amount = money(positive(input.amount, "Amount"));
      const balance = await ledgerService.getBalance(supplier.id);
      const date = asDate(input.paymentDate);

      return {
        input: {
          supplierId: supplier.id,
          amount,
          entryDate: date,
          notes: input.notes || "",
        },
        preview: {
          title: `Pay supplier ${supplier.label}`,
          rows: [
            { label: "Supplier", value: supplier.label },
            { label: "Amount", value: rs(amount) },
            { label: "Date", value: date },
            { label: "We owe before", value: rs(balance) },
            { label: "We owe after", value: rs(balance - amount) },
          ],
        },
      };
    },
    async execute(input, { force } = {}) {
      const result = await ledgerService.recordPayment(input.supplierId, {
        amount: input.amount,
        entryDate: input.entryDate,
        notes: input.notes,
        confirmDuplicate: force === true,
      });
      return {
        summary: `Paid ${rs(input.amount)} to the supplier. Balance now ${rs(result.balance)}.`,
        resultType: "LedgerEntry",
        resultId: result.entry?._id || null,
      };
    },
  },

  {
    name: "create_purchase",
    kind: "write",
    description:
      "Record a raw material purchase (scrap or daig) from a supplier, in kilograms. This adds to raw stock and to what the factory owes the supplier.",
    input_schema: {
      type: "object",
      properties: {
        supplierName: { type: "string" },
        materialType: { enum: ["scrap", "daig"] },
        quantityKg: { type: "number", description: "Whole kilograms" },
        ratePerKg: { type: "number", description: "Rate per kg. Give this or totalAmount." },
        totalAmount: { type: "number", description: "Material total. Give this or ratePerKg." },
        freightAmount: { type: "number", description: "Freight / transport charge" },
        discountAmount: { type: "number", description: "Discount value: total discount or discount per kg, according to discountBasis" },
        discountBasis: { enum: ["total", "per_kg"], description: "Discount on total or discount per kg" },
        discountType: { enum: ["cash", "advance"] },
        amountPaid: { type: "number", description: "Paid at the time of purchase" },
        purchaseDate: { type: "string", description: "YYYY-MM-DD, defaults to today" },
        vehicleNo: { type: "string" },
        notes: { type: "string" },
      },
      required: ["supplierName", "materialType", "quantityKg"],
    },
    async prepare(input) {
      const supplier = await must("supplier", input.supplierName, "Supplier");
      const quantityKg = positive(input.quantityKg, "Quantity");
      if (!Number.isInteger(quantityKg)) {
        throw httpError("Quantity must be whole kilograms (no grams)");
      }
      const hasRate = Number(input.ratePerKg) > 0;
      const hasTotal = Number(input.totalAmount) > 0;
      if (!hasRate && !hasTotal) {
        throw httpError("Ask the user for the rate per kg or the total amount");
      }
      const materialType = input.materialType === "daig" ? "daig" : "scrap";
      const total = hasTotal ? money(input.totalAmount) : money(quantityKg * input.ratePerKg);
      const rate = hasRate ? money(input.ratePerKg) : money(total / quantityKg);
      const freight = money(input.freightAmount || 0);
      const discountBasis = input.discountBasis === "per_kg" ? "per_kg" : "total";
      const discountAmount = money(input.discountAmount || 0);
      const discount = discountBasis === "per_kg" ? money(discountAmount * quantityKg) : discountAmount;
      const paid = money(input.amountPaid || 0);
      const date = asDate(input.purchaseDate);

      return {
        input: {
          supplier: supplier.id,
          materialType,
          quantityKg,
          ratePerKg: rate,
          totalAmount: total,
          freightAmount: freight,
          discountAmount: discount,
          discountBasis,
          discountPerKg: discountBasis === "per_kg" ? discountAmount : 0,
          discountType: input.discountType || undefined,
          amountPaid: paid,
          purchaseDate: date,
          vehicleNo: input.vehicleNo || "",
          notes: input.notes || "",
        },
        preview: {
          title: `Purchase ${quantityKg} kg ${materialType} from ${supplier.label}`,
          rows: [
            { label: "Supplier", value: supplier.label },
            { label: "Material", value: materialType },
            { label: "Quantity", value: `${quantityKg} kg` },
            { label: "Rate", value: `${rs(rate)} / kg` },
            { label: "Material total", value: rs(total) },
            ...(freight > 0 ? [{ label: "Freight", value: rs(freight) }] : []),
            ...(discount > 0 ? [{ label: "Discount", value: `−${rs(discount)}` }] : []),
            { label: "Payable", value: rs(total + freight - discount) },
            ...(paid > 0 ? [{ label: "Paid now", value: rs(paid) }] : []),
            { label: "Balance", value: rs(total + freight - discount - paid) },
            { label: "Date", value: date },
          ],
          note: `${quantityKg} kg will be added to ${materialType} stock.`,
        },
      };
    },
    async execute(input, { force } = {}) {
      const purchase = await purchaseService.create({
        ...input,
        confirmDuplicate: force === true,
      });
      return {
        summary: `Purchase ${purchase.invoiceNo} recorded — ${input.quantityKg} kg ${input.materialType}.`,
        resultType: "Purchase",
        resultId: purchase._id,
      };
    },
  },

  {
    name: "record_production",
    kind: "write",
    description:
      "Record a completed production run for one product. Material consumed is calculated from the product's piece weight plus the furnace waste percentage, and the finished pieces are added to stock.",
    input_schema: {
      type: "object",
      properties: {
        productName: { type: "string" },
        quantity: { type: "number", description: "Pieces produced" },
        productionDate: { type: "string", description: "YYYY-MM-DD, defaults to today" },
        wastePercent: {
          type: "number",
          description: "Only if the user states it — otherwise the settings default is used",
        },
        notes: { type: "string" },
      },
      required: ["productName", "quantity"],
    },
    async prepare(input) {
      const match = await must("product", input.productName, "Product");
      const product = await Product.findById(match.id).lean();
      const quantity = Math.round(positive(input.quantity, "Quantity"));
      const date = asDate(input.productionDate);

      const weightKg = Number(product.weightKg);
      if (!Number.isFinite(weightKg) || weightKg <= 0) {
        throw httpError(
          `Product "${product.name}" has no piece weight set, so material use cannot be calculated. Tell the user to set the weight first.`
        );
      }

      const settingsService = require("../settings/settings.service");
      const wastePercent =
        input.wastePercent != null && input.wastePercent !== ""
          ? Number(input.wastePercent)
          : await settingsService.getWastePercentFor(product.family, new Date(date));

      const materialType =
        product.materialType || (product.family === "drum" ? "daig" : "scrap");
      const metalKg = Math.round(quantity * weightKg * 1000) / 1000;
      const wasteKg = Math.round(metalKg * (wastePercent / 100) * 1000) / 1000;
      const chargedKg = Math.round((metalKg + wasteKg) * 1000) / 1000;
      const stock = await purchaseService.getStock({ materialType });
      const available = stock.availableKg ?? stock.totalKg;

      return {
        input: {
          productId: match.id,
          quantity,
          productionDate: date,
          wastePercent,
          notes: input.notes || "",
        },
        preview: {
          title: `Produce ${quantity} × ${product.name}`,
          rows: [
            { label: "Product", value: product.name },
            { label: "Pieces", value: String(quantity) },
            { label: "Piece weight", value: `${weightKg} kg` },
            { label: "Metal in pieces", value: `${metalKg} kg` },
            { label: "Waste", value: `${wastePercent}% = ${wasteKg} kg` },
            { label: `${materialType} consumed`, value: `${chargedKg} kg` },
            { label: "Available before", value: `${available} kg` },
            { label: "Available after", value: `${Math.round((available - chargedKg) * 1000) / 1000} kg` },
            { label: "Date", value: date },
          ],
          note:
            available - chargedKg < 0
              ? `Warning: this takes ${materialType} stock negative.`
              : undefined,
        },
      };
    },
    async execute(input, { force } = {}) {
      const batch = await productionService.produce({
        ...input,
        confirmDuplicate: force === true,
      });
      return {
        summary: `Batch ${batch.batchNo} recorded — ${input.quantity} pieces.`,
        resultType: "ProductionBatch",
        resultId: batch._id,
      };
    },
  },

  {
    name: "create_expense",
    kind: "write",
    description:
      "Record a factory expense (not tied to a production batch) — electricity, LPG, paint, tools, maintenance, taxes, tour expenses and so on. For a worker's salary use pay_worker_salary instead.",
    input_schema: {
      type: "object",
      properties: {
        category: {
          enum: EXPENSE_CATEGORY_IDS,
          description: "Expense category id",
        },
        amount: { type: "number" },
        expenseDate: { type: "string", description: "YYYY-MM-DD, defaults to today" },
        title: { type: "string", description: "Short label, useful for 'other' expenses" },
        scope: {
          enum: ["hub", "drum", "common"],
          description: "Which line it belongs to. Default common (shared).",
        },
        quantity: { type: "number", description: "Optional purchased quantity" },
        quantityUnit: { type: "string", description: "kg, pcs, L …" },
        notes: { type: "string" },
      },
      required: ["category", "amount"],
    },
    async prepare(input) {
      const category = EXPENSE_CATEGORIES.find((c) => c.id === input.category);
      if (!category) {
        throw httpError(
          `"${input.category}" is not a valid expense category. Valid ids: ${EXPENSE_CATEGORY_IDS.join(", ")}`
        );
      }
      const amount = money(positive(input.amount, "Amount"));
      const date = asDate(input.expenseDate);
      const scope = ["hub", "drum", "common"].includes(input.scope) ? input.scope : "common";

      return {
        input: {
          category: category.id,
          amount,
          expenseDate: date,
          title: input.title || "",
          scope,
          quantity: input.quantity != null ? Number(input.quantity) : null,
          quantityUnit: input.quantityUnit || "kg",
          notes: input.notes || "",
        },
        preview: {
          title: `Record ${category.label} expense`,
          rows: [
            { label: "Category", value: `${category.groupLabel} → ${category.label}` },
            ...(input.title ? [{ label: "Title", value: input.title }] : []),
            { label: "Amount", value: rs(amount) },
            { label: "Scope", value: scope },
            ...(input.quantity != null
              ? [{ label: "Quantity", value: `${input.quantity} ${input.quantityUnit || "kg"}` }]
              : []),
            { label: "Date", value: date },
          ],
        },
      };
    },
    async execute(input, { force } = {}) {
      const expense = await expenseService.createOverhead({
        ...input,
        confirmDuplicate: force === true,
      });
      return {
        summary: `Expense of ${rs(input.amount)} recorded.`,
        resultType: "BatchExpense",
        resultId: expense._id,
      };
    },
  },

  {
    name: "pay_worker_salary",
    kind: "write",
    description:
      "Record a salary or wage payment to a named worker. This posts as a fixed_salary expense under the worker's scope.",
    input_schema: {
      type: "object",
      properties: {
        workerName: { type: "string" },
        amount: { type: "number" },
        payDate: { type: "string", description: "YYYY-MM-DD, defaults to today" },
        notes: { type: "string" },
      },
      required: ["workerName", "amount"],
    },
    async prepare(input) {
      const worker = await must("worker", input.workerName, "Worker");
      const amount = money(positive(input.amount, "Amount"));
      const date = asDate(input.payDate);

      return {
        input: { workerId: worker.id, amount, expenseDate: date, notes: input.notes || "" },
        preview: {
          title: `Pay ${worker.label}`,
          rows: [
            { label: "Worker", value: worker.label },
            { label: "Amount", value: rs(amount) },
            { label: "Date", value: date },
          ],
        },
      };
    },
    async execute(input, { force } = {}) {
      const { expense, worker } = await workerService.pay(input.workerId, {
        amount: input.amount,
        expenseDate: input.expenseDate,
        notes: input.notes,
        confirmDuplicate: force === true,
      });
      return {
        summary: `Paid ${rs(input.amount)} to ${worker.name}.`,
        resultType: "BatchExpense",
        resultId: expense._id,
      };
    },
  },

  {
    name: "create_builty",
    kind: "write",
    description:
      "Create a builty (sales invoice) for a party with one or more product lines. Leave the rate out when the user does not say one — the party's agreed rate is used automatically, and you are told which rate was applied. Each line is priced by rate per kg (the usual way) or as a fixed amount per piece.",
    input_schema: {
      type: "object",
      properties: {
        partyName: { type: "string" },
        builtyNo: { type: "string", description: "Builty number — ask the user if not given" },
        billNo: { type: "string" },
        builtyDate: { type: "string", description: "YYYY-MM-DD, defaults to today" },
        items: {
          type: "array",
          description: "Product lines on the builty",
          items: {
            type: "object",
            properties: {
              productName: { type: "string" },
              quantity: { type: "number", description: "Pieces" },
              ratePerKg: {
                type: "number",
                description: "Only when the user states a rate. Otherwise omit and the party's usual rate is used.",
              },
              fixedAmount: { type: "number", description: "Fixed price per piece instead" },
            },
            required: ["productName", "quantity"],
          },
        },
        discountAmount: { type: "number" },
        amountPaid: { type: "number", description: "Paid at the time of the builty" },
        notes: { type: "string" },
      },
      required: ["partyName", "builtyNo", "items"],
    },
    async prepare(input) {
      const party = await must("party", input.partyName, "Party");
      const builtyNo = String(input.builtyNo || "").trim();
      if (!builtyNo) {
        const recent = await recentBuiltyNumbers();
        throw httpError(
          `Ask the user for the builty number.${recent.length ? ` The last ones used were ${recent.join(", ")}.` : ""}`
        );
      }
      if (!Array.isArray(input.items) || input.items.length === 0) {
        throw httpError("Add at least one product line");
      }
      const date = asDate(input.builtyDate);
      const stock = await finishedStockMap();

      const lines = [];
      const rows = [];
      const applied = [];
      const short = [];
      let subtotal = 0;

      for (const raw of input.items) {
        const match = await resolveProductForParty(party.id, raw.productName);
        if (match.error) throw httpError(match.error);
        const product = await Product.findById(match.id).lean();
        const quantity = positive(raw.quantity, "Quantity");

        let hasRate = Number(raw.ratePerKg) > 0;
        let hasFixed = Number(raw.fixedAmount) > 0;
        let ratePerKg = hasRate ? money(raw.ratePerKg) : 0;
        let fixedAmount = hasFixed ? money(raw.fixedAmount) : 0;
        let source = "as given";

        // No rate stated: use what this party is normally charged, which is
        // remembered from their previous builties.
        if (!hasRate && !hasFixed) {
          const remembered = await partyPriceService
            .getOne(party.id, match.id)
            .catch(() => null);
          if (remembered?.pricingMode === "fixed" && remembered.unitPrice > 0) {
            hasFixed = true;
            fixedAmount = money(remembered.unitPrice);
            source = "party's usual fixed price";
          } else if (remembered?.ratePerKg > 0) {
            hasRate = true;
            ratePerKg = money(remembered.ratePerKg);
            source = "party's usual rate";
          } else {
            throw httpError(
              `"${product.name}" has no agreed rate for ${party.label} yet — ask the user for the rate per kg.`
            );
          }
        }

        const weightKg = Number(product.weightKg) || 0;
        if (hasRate && weightKg <= 0) {
          throw httpError(
            `"${product.name}" has no weight set, so a per-kg rate cannot be used. Ask for a fixed amount.`
          );
        }
        const unitPrice = hasRate ? money(weightKg * ratePerKg) : fixedAmount;
        const lineTotal = money(quantity * unitPrice);
        subtotal += lineTotal;

        lines.push({
          product: match.id,
          quantity,
          pricingMode: hasRate ? "rate_kg" : "fixed",
          ratePerKg: hasRate ? ratePerKg : 0,
          ...(hasFixed ? { fixedAmount } : {}),
        });

        rows.push({
          label: `${quantity} × ${product.name}`,
          value: hasRate
            ? `${rs(ratePerKg)}/kg × ${weightKg} kg = ${rs(lineTotal)}`
            : `${rs(unitPrice)} each = ${rs(lineTotal)}`,
        });
        if (source !== "as given") applied.push(`${product.name}: ${source}`);

        const onHand = stock.get(String(match.id));
        if (onHand != null && onHand < quantity) {
          short.push(`${product.name} (${onHand} in stock, ${quantity} going out)`);
        }
      }

      const discount = money(input.discountAmount || 0);
      const total = money(subtotal - discount);
      const paid = money(input.amountPaid || 0);

      const notes = [];
      if (applied.length) notes.push(`Rate taken from history — ${applied.join("; ")}.`);
      if (short.length) notes.push(`Short on stock: ${short.join("; ")}.`);
      notes.push("Finished stock will be reduced for each line.");

      return {
        input: {
          customer: party.id,
          builtyNo,
          billNo: input.billNo || "",
          builtyDate: date,
          items: lines,
          discountAmount: discount,
          amountPaid: paid,
          notes: input.notes || "",
        },
        preview: {
          title: `Builty ${builtyNo} for ${party.label}`,
          rows: [
            { label: "Party", value: party.label },
            { label: "Builty no", value: builtyNo },
            { label: "Date", value: date },
            ...rows,
            ...(discount > 0 ? [{ label: "Discount", value: `− ${rs(discount)}` }] : []),
            { label: "Total", value: rs(total) },
            ...(paid > 0 ? [{ label: "Paid now", value: rs(paid) }] : []),
          ],
          note: notes.join(" "),
        },
      };
    },
    async execute(input, { force } = {}) {
      // createBuilty returns { builty, summary, payments, claims } — not the
      // document itself.
      const { builty } = await builtyService.createBuilty({
        ...input,
        confirmDuplicate: force === true,
      });
      return {
        summary: `Builty ${builty.builtyNo} created for ${rs(builty.totalAmount)}.`,
        resultType: "Builty",
        resultId: builty._id,
      };
    },
  },

  {
    name: "create_claim",
    kind: "write",
    description:
      "Record a customer claim (return). Each line is either 'returned' — good pieces go back into finished stock — or 'rework', where the piece is melted again and the recovered metal returns to scrap or daig. The refund becomes a credit on the party's balance.",
    input_schema: {
      type: "object",
      properties: {
        partyName: { type: "string" },
        builtyNo: { type: "string", description: "Optional — the builty being claimed against" },
        claimDate: { type: "string", description: "YYYY-MM-DD, defaults to today" },
        items: {
          type: "array",
          items: {
            type: "object",
            properties: {
              productName: { type: "string" },
              quantity: { type: "number", description: "Pieces claimed" },
              disposition: {
                enum: ["returned", "rework"],
                description: "returned = resellable, rework = melt again",
              },
              recoveredKg: {
                type: "number",
                description: "For rework: metal recovered. Defaults to full piece weight.",
              },
              reason: { type: "string" },
              refundAmount: { type: "number", description: "Override the auto-calculated refund" },
            },
            required: ["productName", "quantity", "disposition"],
          },
        },
        notes: { type: "string" },
      },
      required: ["partyName", "items"],
    },
    async prepare(input) {
      const party = await must("party", input.partyName, "Party");
      if (!Array.isArray(input.items) || input.items.length === 0) {
        throw httpError("Add at least one claimed product");
      }
      const date = asDate(input.claimDate);

      let builtyId = null;
      let builtyLabel = null;
      if (input.builtyNo) {
        const builty = await Builty.findOne({
          builtyNo: String(input.builtyNo).trim(),
          customer: party.id,
        }).lean();
        if (!builty) {
          throw httpError(
            `No builty "${input.builtyNo}" found for ${party.label}. Ask the user to confirm the number, or leave it out.`
          );
        }
        builtyId = String(builty._id);
        builtyLabel = builty.builtyNo;
      }

      const items = [];
      const rows = [];
      for (const raw of input.items) {
        const match = await must("product", raw.productName, "Product");
        const product = await Product.findById(match.id).lean();
        const quantity = Math.round(positive(raw.quantity, "Quantity"));
        const disposition = raw.disposition === "rework" ? "rework" : "returned";
        const weightKg = Number(product.weightKg) || 0;

        if (disposition === "rework" && weightKg <= 0) {
          throw httpError(
            `"${product.name}" has no piece weight, so rework cannot work out the recovered metal. Tell the user to set the weight first.`
          );
        }

        items.push({
          product: match.id,
          quantity,
          disposition,
          reason: raw.reason || "",
          ...(raw.recoveredKg != null ? { recoveredKg: Number(raw.recoveredKg) } : {}),
          ...(raw.refundAmount != null ? { refundAmount: Number(raw.refundAmount) } : {}),
        });

        const effect =
          disposition === "returned"
            ? "back into finished stock"
            : `melted — about ${Math.round(weightKg * quantity * 1000) / 1000} kg metal recovered`;
        rows.push({ label: `${quantity} × ${product.name}`, value: effect });
      }

      return {
        input: {
          customer: party.id,
          builty: builtyId,
          claimDate: date,
          items,
          notes: input.notes || "",
        },
        preview: {
          title: `Claim from ${party.label}`,
          rows: [
            { label: "Party", value: party.label },
            ...(builtyLabel ? [{ label: "Against builty", value: builtyLabel }] : []),
            { label: "Date", value: date },
            ...rows,
          ],
          note: "The refund is worked out from what this party was charged, and posted as a credit on their balance.",
        },
      };
    },
    async execute(input, { force } = {}) {
      const claim = await claimService.create({ ...input, confirmDuplicate: force === true });
      return {
        summary: `Claim ${claim.claimNo} recorded — refund ${rs(claim.refundAmount)}.`,
        resultType: "Claim",
        resultId: claim._id,
      };
    },
  },

  {
    name: "create_party",
    kind: "write",
    description:
      "Add a new party (customer) to the system. Only use when the user explicitly wants a new party — if a name simply was not found, ask them first.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string" },
        phone: { type: "string" },
        city: { type: "string" },
        address: { type: "string" },
        groupName: { type: "string", description: "Party group to put them in" },
        notes: { type: "string" },
      },
      required: ["name"],
    },
    async prepare(input) {
      const name = String(input.name || "").trim();
      if (!name) throw httpError("Party name is required");

      const clash = await Customer.findOne({
        name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"),
      }).lean();
      if (clash) {
        throw httpError(
          `A party called "${clash.name}" already exists. Tell the user and ask whether they meant that one.`
        );
      }

      let group = null;
      if (input.groupName) group = await must("group", input.groupName, "Group");

      return {
        input: {
          name,
          phone: input.phone || "",
          city: input.city || "",
          address: input.address || "",
          group: group?.id || null,
          notes: input.notes || "",
        },
        preview: {
          title: `Add new party "${name}"`,
          rows: [
            { label: "Name", value: name },
            ...(input.phone ? [{ label: "Phone", value: input.phone }] : []),
            ...(input.city ? [{ label: "City", value: input.city }] : []),
            ...(input.address ? [{ label: "Address", value: input.address }] : []),
            ...(group ? [{ label: "Group", value: group.label }] : []),
          ],
        },
      };
    },
    async execute(input) {
      const customer = await customerService.create(input);
      return {
        summary: `Party "${customer.name}" added.`,
        resultType: "Customer",
        resultId: customer._id,
      };
    },
  },

  {
    name: "create_supplier",
    kind: "write",
    description: "Add a new supplier. Only when the user explicitly asks for a new one.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string" },
        nameUr: { type: "string", description: "Urdu spelling, if given" },
        phone: { type: "string" },
        address: { type: "string" },
        notes: { type: "string" },
      },
      required: ["name"],
    },
    async prepare(input) {
      const name = String(input.name || "").trim();
      if (!name) throw httpError("Supplier name is required");
      const clash = await Supplier.findOne({
        name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"),
      }).lean();
      if (clash) {
        throw httpError(
          `A supplier called "${clash.name}" already exists. Ask the user whether they meant that one.`
        );
      }
      return {
        input: {
          name,
          nameUr: input.nameUr || "",
          phone: input.phone || "",
          address: input.address || "",
          notes: input.notes || "",
        },
        preview: {
          title: `Add new supplier "${name}"`,
          rows: [
            { label: "Name", value: name },
            ...(input.nameUr ? [{ label: "Urdu name", value: input.nameUr }] : []),
            ...(input.phone ? [{ label: "Phone", value: input.phone }] : []),
          ],
        },
      };
    },
    async execute(input) {
      const supplier = await supplierService.create(input);
      return {
        summary: `Supplier "${supplier.name}" added.`,
        resultType: "Supplier",
        resultId: supplier._id,
      };
    },
  },

  {
    name: "create_product",
    kind: "write",
    description:
      "Add a new product to the catalogue. Piece weight is required — production and per-kg pricing are both calculated from it.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string" },
        family: { enum: ["hub", "drum", "other"] },
        weightKg: { type: "number", description: "Weight of one piece — required" },
        materialType: { enum: ["scrap", "daig"], description: "Required for family 'other'" },
        pricePerKg: { type: "number" },
        sku: { type: "string" },
        nameUr: { type: "string" },
        lowStockThreshold: { type: "number" },
      },
      required: ["name", "family", "weightKg"],
    },
    async prepare(input) {
      const name = String(input.name || "").trim();
      if (!name) throw httpError("Product name is required");
      const weightKg = positive(input.weightKg, "Weight (kg)");
      const family = ["hub", "drum", "other"].includes(input.family) ? input.family : "hub";
      if (family === "other" && !["scrap", "daig"].includes(input.materialType)) {
        throw httpError("Ask the user whether this 'other' product is made from scrap or daig");
      }
      const clash = await Product.findOne({
        name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"),
      }).lean();
      if (clash) {
        throw httpError(`A product called "${clash.name}" already exists.`);
      }
      const pricePerKg = Number(input.pricePerKg) > 0 ? money(input.pricePerKg) : 0;

      return {
        input: {
          name,
          family,
          weightKg,
          materialType: input.materialType,
          pricePerKg,
          sku: input.sku || "",
          nameUr: input.nameUr || "",
          lowStockThreshold: Number(input.lowStockThreshold) || 0,
        },
        preview: {
          title: `Add new product "${name}"`,
          rows: [
            { label: "Name", value: name },
            { label: "Family", value: family },
            { label: "Piece weight", value: `${weightKg} kg` },
            ...(input.materialType ? [{ label: "Material", value: input.materialType }] : []),
            ...(pricePerKg > 0
              ? [
                  { label: "Rate per kg", value: rs(pricePerKg) },
                  { label: "Selling price", value: rs(weightKg * pricePerKg) },
                ]
              : []),
          ],
        },
      };
    },
    async execute(input) {
      const product = await productService.create(input);
      return {
        summary: `Product "${product.name}" added.`,
        resultType: "Product",
        resultId: product._id,
      };
    },
  },

  {
    name: "create_worker",
    kind: "write",
    description: "Add a new factory worker so salaries can be paid to them.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string" },
        nameUr: { type: "string" },
        job: { type: "string", description: "e.g. molder, khrad, painter" },
        scope: { enum: ["hub", "drum", "common"], description: "Which line. Default common." },
        payType: { enum: ["weekly", "monthly", "per_unit"] },
        rate: { type: "number", description: "Usual pay amount or per-unit rate" },
      },
      required: ["name"],
    },
    async prepare(input) {
      const name = String(input.name || "").trim();
      if (!name) throw httpError("Worker name is required");
      const scope = ["hub", "drum", "common"].includes(input.scope) ? input.scope : "common";
      return {
        input: {
          name,
          nameUr: input.nameUr || "",
          job: input.job || "",
          scope,
          payType: input.payType || null,
          rate: Number(input.rate) > 0 ? money(input.rate) : null,
        },
        preview: {
          title: `Add worker "${name}"`,
          rows: [
            { label: "Name", value: name },
            ...(input.job ? [{ label: "Job", value: input.job }] : []),
            { label: "Scope", value: scope },
            ...(input.payType ? [{ label: "Pay type", value: input.payType }] : []),
            ...(Number(input.rate) > 0 ? [{ label: "Rate", value: rs(input.rate) }] : []),
          ],
        },
      };
    },
    async execute(input) {
      const worker = await workerService.create(input);
      return {
        summary: `Worker "${worker.name}" added.`,
        resultType: "Worker",
        resultId: worker._id,
      };
    },
  },

  {
    name: "create_salesman",
    kind: "write",
    description: "Add a new salesman so commission can be paid to them.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string" },
        phone: { type: "string" },
        notes: { type: "string" },
      },
      required: ["name"],
    },
    async prepare(input) {
      const name = String(input.name || "").trim();
      if (!name) throw httpError("Salesman name is required");
      return {
        input: { name, phone: input.phone || "", notes: input.notes || "" },
        preview: {
          title: `Add salesman "${name}"`,
          rows: [
            { label: "Name", value: name },
            ...(input.phone ? [{ label: "Phone", value: input.phone }] : []),
          ],
        },
      };
    },
    async execute(input) {
      const salesman = await salesmanService.create(input);
      return {
        summary: `Salesman "${salesman.name}" added.`,
        resultType: "Salesman",
        resultId: salesman._id,
      };
    },
  },

  {
    name: "create_party_group",
    kind: "write",
    description: "Create a new party group for organising customers.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string" },
        channel: { enum: ["power_engineering", "ik_engineering"] },
        notes: { type: "string" },
      },
      required: ["name"],
    },
    async prepare(input) {
      const name = String(input.name || "").trim();
      if (!name) throw httpError("Group name is required");
      return {
        input: { name, channel: input.channel, notes: input.notes || "" },
        preview: {
          title: `Create party group "${name}"`,
          rows: [
            { label: "Name", value: name },
            ...(input.channel ? [{ label: "Channel", value: input.channel }] : []),
          ],
        },
      };
    },
    async execute(input) {
      const group = await partyGroupService.create(input);
      return {
        summary: `Party group "${group.name}" created.`,
        resultType: "PartyGroup",
        resultId: group._id,
      };
    },
  },

  {
    name: "record_cheque_or_promise",
    kind: "write",
    description:
      "Record a cheque or a payment promise from a party, with the date it falls due. This does NOT add credit — when the date arrives it appears in the due list and the money is received manually.",
    input_schema: {
      type: "object",
      properties: {
        partyName: { type: "string" },
        kind: { enum: ["cheque", "promise"] },
        amount: { type: "number" },
        dueDate: { type: "string", description: "YYYY-MM-DD — when it is expected" },
        notes: { type: "string" },
      },
      required: ["partyName", "kind", "amount", "dueDate"],
    },
    async prepare(input) {
      const party = await must("party", input.partyName, "Party");
      const amount = money(positive(input.amount, "Amount"));
      const kind = input.kind === "promise" ? "promise" : "cheque";
      const dueDate = asDate(input.dueDate);

      return {
        input: { customerId: party.id, kind, amount, dueDate, notes: input.notes || "" },
        preview: {
          title: `Record ${kind} from ${party.label}`,
          rows: [
            { label: "Party", value: party.label },
            { label: "Type", value: kind },
            { label: "Amount", value: rs(amount) },
            { label: "Due date", value: dueDate },
          ],
          note: "No credit is added now — it will show in the due list on that date.",
        },
      };
    },
    async execute(input) {
      const instrument = await customerService.createInstrument(input.customerId, {
        kind: input.kind,
        amount: input.amount,
        dueDate: input.dueDate,
        notes: input.notes,
      });
      return {
        summary: `${input.kind === "promise" ? "Promise" : "Cheque"} of ${rs(input.amount)} recorded, due ${input.dueDate}.`,
        resultType: "CustomerInstrument",
        resultId: instrument._id,
      };
    },
  },
  {
    name: "create_builties",
    kind: "write",
    description:
      "Create SEVERAL builties in one go, for different parties or different builty numbers. Use when the user dictates more than one builty in a single breath. For a single builty use create_builty instead.",
    input_schema: {
      type: "object",
      properties: {
        builties: {
          type: "array",
          description: "Each entry is one complete builty",
          items: {
            type: "object",
            properties: {
              partyName: { type: "string" },
              builtyNo: { type: "string" },
              billNo: { type: "string" },
              builtyDate: { type: "string", description: "YYYY-MM-DD, defaults to today" },
              items: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    productName: { type: "string" },
                    quantity: { type: "number" },
                    ratePerKg: { type: "number" },
                    fixedAmount: { type: "number" },
                  },
                  required: ["productName", "quantity"],
                },
              },
              discountAmount: { type: "number" },
              amountPaid: { type: "number" },
              notes: { type: "string" },
            },
            required: ["partyName", "builtyNo", "items"],
          },
        },
      },
      required: ["builties"],
    },
    async prepare(input) {
      const list = Array.isArray(input.builties) ? input.builties : [];
      if (list.length === 0) throw httpError("Add at least one builty");
      if (list.length > 10) {
        throw httpError("Ten builties at a time is the limit — split the rest into another request");
      }

      const numbers = list.map((b) => String(b.builtyNo || "").trim());
      if (numbers.some((n) => !n)) throw httpError("Every builty needs its own number");
      const duplicated = numbers.find((n, i) => numbers.indexOf(n) !== i);
      if (duplicated) {
        throw httpError(`Builty number ${duplicated} is used twice — each one must be different`);
      }

      // Reuse the single-builty preparation so validation and pricing are
      // identical; the only difference is that several are shown at once.
      const single = writeTools.find((t) => t.name === "create_builty");
      const prepared = [];
      const rows = [];
      let grandTotal = 0;

      for (const entry of list) {
        const one = await single.prepare(entry);
        prepared.push(one.input);
        const total = one.preview.rows.find((r) => r.label === "Total")?.value || "";
        rows.push({ label: one.preview.title, value: total });
        grandTotal += one.input.items.reduce((sum, line) => {
          const price =
            line.pricingMode === "rate_kg" ? 0 : Number(line.fixedAmount || 0) * line.quantity;
          return sum + price;
        }, 0);
      }

      return {
        input: { builties: prepared },
        preview: {
          title: `Create ${prepared.length} builties`,
          rows,
          note: "Each one is saved separately and reduces finished stock for its own lines.",
        },
      };
    },
    async execute(input, { force } = {}) {
      const created = [];
      const failed = [];
      for (const entry of input.builties) {
        try {
          const { builty } = await builtyService.createBuilty({
            ...entry,
            confirmDuplicate: force === true,
          });
          created.push(builty.builtyNo);
        } catch (err) {
          // Keep going: one bad line should not block the rest, and the user
          // is told exactly which ones did not save.
          failed.push(`${entry.builtyNo} (${err.message})`);
        }
      }
      if (created.length === 0) {
        throw httpError(`No builties were saved. ${failed.join("; ")}`);
      }
      return {
        summary: failed.length
          ? `Created ${created.length}: ${created.join(", ")}. Failed: ${failed.join("; ")}`
          : `Created ${created.length} builties: ${created.join(", ")}.`,
        resultType: "Builty",
        resultId: null,
      };
    },
  },

  {
    name: "pay_salesman_commission",
    kind: "write",
    description: "Record a commission payment to a salesman.",
    input_schema: {
      type: "object",
      properties: {
        salesmanName: { type: "string" },
        amount: { type: "number" },
        payDate: { type: "string", description: "YYYY-MM-DD, defaults to today" },
        notes: { type: "string" },
      },
      required: ["salesmanName", "amount"],
    },
    async prepare(input) {
      const salesman = await must("salesman", input.salesmanName, "Salesman");
      const amount = money(positive(input.amount, "Amount"));
      const date = asDate(input.payDate);
      return {
        input: { salesmanId: salesman.id, amount, expenseDate: date, notes: input.notes || "" },
        preview: {
          title: `Pay commission to ${salesman.label}`,
          rows: [
            { label: "Salesman", value: salesman.label },
            { label: "Amount", value: rs(amount) },
            { label: "Date", value: date },
          ],
        },
      };
    },
    async execute(input) {
      const { expense, salesman } = await salesmanService.pay(input.salesmanId, {
        amount: input.amount,
        expenseDate: input.expenseDate,
        notes: input.notes,
      });
      return {
        summary: `Paid ${rs(input.amount)} commission to ${salesman.name}.`,
        resultType: "BatchExpense",
        resultId: expense._id,
      };
    },
  },

  {
    name: "record_party_adjustment",
    kind: "write",
    description:
      "Adjust a party's balance without money changing hands — opening/previous pending, or a correction. Positive increases what they owe, negative reduces it.",
    input_schema: {
      type: "object",
      properties: {
        partyName: { type: "string" },
        amount: {
          type: "number",
          description: "Positive = they owe more, negative = they owe less",
        },
        entryDate: { type: "string", description: "YYYY-MM-DD, defaults to today" },
        notes: { type: "string", description: "Why — this shows on the ledger" },
      },
      required: ["partyName", "amount"],
    },
    async prepare(input) {
      const party = await must("party", input.partyName, "Party");
      const amount = money(input.amount);
      if (!Number.isFinite(amount) || amount === 0) {
        throw httpError("Adjustment amount cannot be zero");
      }
      const { balance } = await customerService.getWithBalance(party.id);
      const date = asDate(input.entryDate);
      return {
        input: { customerId: party.id, amount, entryDate: date, notes: input.notes || "" },
        preview: {
          title: `Adjust ${party.label}'s balance`,
          rows: [
            { label: "Party", value: party.label },
            { label: amount > 0 ? "Owes more by" : "Owes less by", value: rs(Math.abs(amount)) },
            ...(input.notes ? [{ label: "Reason", value: input.notes }] : []),
            { label: "Date", value: date },
            { label: "Balance before", value: rs(balance) },
            { label: "Balance after", value: rs(balance + amount) },
          ],
        },
      };
    },
    async execute(input) {
      const result = await customerService.recordAdjustment(input.customerId, {
        amount: input.amount,
        entryDate: input.entryDate,
        notes: input.notes,
      });
      return {
        summary: `Balance adjusted by ${rs(input.amount)}.`,
        resultType: "CustomerLedgerEntry",
        resultId: result?.entry?._id || null,
      };
    },
  },

  {
    name: "record_supplier_adjustment",
    kind: "write",
    description:
      "Adjust what the factory owes a supplier without a payment — opening balance or a correction. Positive increases what we owe.",
    input_schema: {
      type: "object",
      properties: {
        supplierName: { type: "string" },
        amount: { type: "number", description: "Positive = we owe more, negative = less" },
        entryDate: { type: "string", description: "YYYY-MM-DD, defaults to today" },
        notes: { type: "string" },
      },
      required: ["supplierName", "amount"],
    },
    async prepare(input) {
      const supplier = await must("supplier", input.supplierName, "Supplier");
      const amount = money(input.amount);
      if (!Number.isFinite(amount) || amount === 0) {
        throw httpError("Adjustment amount cannot be zero");
      }
      const balance = await ledgerService.getBalance(supplier.id);
      const date = asDate(input.entryDate);
      return {
        input: { supplierId: supplier.id, amount, entryDate: date, notes: input.notes || "" },
        preview: {
          title: `Adjust ${supplier.label}'s balance`,
          rows: [
            { label: "Supplier", value: supplier.label },
            { label: amount > 0 ? "We owe more by" : "We owe less by", value: rs(Math.abs(amount)) },
            ...(input.notes ? [{ label: "Reason", value: input.notes }] : []),
            { label: "Date", value: date },
            { label: "We owe before", value: rs(balance) },
            { label: "We owe after", value: rs(balance + amount) },
          ],
        },
      };
    },
    async execute(input) {
      const result = await ledgerService.recordAdjustment(input.supplierId, {
        amount: input.amount,
        entryDate: input.entryDate,
        notes: input.notes,
      });
      return {
        summary: `Supplier balance adjusted by ${rs(input.amount)}.`,
        resultType: "LedgerEntry",
        resultId: result?.entry?._id || null,
      };
    },
  },

  {
    name: "receive_cheque_or_promise",
    kind: "write",
    description:
      "Mark a pending cheque or promise as received. This records the payment and credits the party — until this is done, no credit is added.",
    input_schema: {
      type: "object",
      properties: {
        partyName: { type: "string" },
        amount: {
          type: "number",
          description: "Which pending one, by amount. Needed when the party has several.",
        },
        receivedDate: { type: "string", description: "YYYY-MM-DD, defaults to today" },
        method: { enum: ["cash", "bank", "cheque", "online", "other"] },
      },
      required: ["partyName"],
    },
    async prepare(input) {
      const party = await must("party", input.partyName, "Party");
      const pending = await CustomerInstrument.find({
        customer: party.id,
        status: "pending",
      })
        .sort({ dueDate: 1 })
        .lean();

      if (!pending.length) {
        throw httpError(`${party.label} has no pending cheque or promise.`);
      }

      let target = pending[0];
      if (input.amount != null) {
        const wanted = money(input.amount);
        const hit = pending.find((i) => money(i.amount) === wanted);
        if (!hit) {
          const list = pending.map((i) => `${i.kind} ${rs(i.amount)}`).join(", ");
          throw httpError(`No pending entry of ${rs(wanted)}. Pending: ${list}. Ask which one.`);
        }
        target = hit;
      } else if (pending.length > 1) {
        const list = pending.map((i) => `${i.kind} ${rs(i.amount)} due ${asDate(i.dueDate.toISOString().slice(0, 10))}`).join("; ");
        throw httpError(`${party.label} has several pending: ${list}. Ask which one.`);
      }

      const date = asDate(input.receivedDate);
      return {
        input: {
          customerId: party.id,
          instrumentId: String(target._id),
          receivedDate: date,
          method: input.method,
        },
        preview: {
          title: `Receive ${target.kind} from ${party.label}`,
          rows: [
            { label: "Party", value: party.label },
            { label: "Type", value: target.kind },
            { label: "Amount", value: rs(target.amount) },
            { label: "Received on", value: date },
          ],
          note: "This records the payment and credits the party's balance.",
        },
      };
    },
    async execute(input, { force } = {}) {
      await customerService.receiveInstrument(input.customerId, input.instrumentId, {
        receivedDate: input.receivedDate,
        method: input.method,
        confirmDuplicate: force === true,
      });
      return {
        summary: "Cheque/promise received and credited.",
        resultType: "CustomerInstrument",
        resultId: input.instrumentId,
      };
    },
  },

  {
    name: "record_stock_adjustment",
    kind: "write",
    description:
      "Correct stock by hand after a physical count, breakage or a found item. Direction 'in' adds, 'out' removes.",
    input_schema: {
      type: "object",
      properties: {
        itemType: { enum: ["raw_scrap", "raw_daig", "finished_good"] },
        direction: { enum: ["in", "out"] },
        quantity: { type: "number", description: "kg for raw material, pieces for finished goods" },
        productName: { type: "string", description: "Required for finished goods" },
        movementDate: { type: "string", description: "YYYY-MM-DD, defaults to today" },
        notes: { type: "string", description: "Why — this shows on the stock ledger" },
      },
      required: ["itemType", "direction", "quantity"],
    },
    async prepare(input) {
      const quantity = positive(input.quantity, "Quantity");
      const direction = input.direction === "out" ? "out" : "in";
      const itemType = input.itemType;
      if (!["raw_scrap", "raw_daig", "finished_good"].includes(itemType)) {
        throw httpError("Item type must be raw_scrap, raw_daig or finished_good");
      }

      let product = null;
      if (itemType === "finished_good") {
        if (!input.productName) throw httpError("Ask the user which product this is");
        const match = await must("product", input.productName, "Product");
        product = await Product.findById(match.id).lean();
      }

      const unit = itemType === "finished_good" ? "pcs" : "kg";
      const date = asDate(input.movementDate);

      return {
        input: {
          itemType,
          direction,
          quantity,
          product: product?._id ? String(product._id) : undefined,
          movementDate: date,
          notes: input.notes || "Manual adjustment",
        },
        preview: {
          title: `Stock adjustment — ${direction === "in" ? "add" : "remove"} ${quantity} ${unit}`,
          rows: [
            { label: "Item", value: product ? product.name : itemType.replace("raw_", "") },
            { label: direction === "in" ? "Adding" : "Removing", value: `${quantity} ${unit}` },
            ...(input.notes ? [{ label: "Reason", value: input.notes }] : []),
            { label: "Date", value: date },
          ],
          note: "Adjustments are permanent entries on the stock ledger.",
        },
      };
    },
    async execute(input) {
      const movement = await inventoryService.createAdjustment(input);
      return {
        summary: `Stock adjusted — ${input.direction === "in" ? "added" : "removed"} ${input.quantity}.`,
        resultType: "StockMovement",
        resultId: movement?._id || null,
      };
    },
  },
  {
    name: "update_production",
    kind: "write",
    description:
      "Change a completed production run — the quantity made, the date, the waste percentage or the notes. Material consumption and finished stock are recalculated.",
    input_schema: {
      type: "object",
      properties: {
        batchNo: { type: "string", description: "Which batch to change" },
        quantity: { type: "number", description: "New piece count" },
        productionDate: { type: "string", description: "YYYY-MM-DD" },
        wastePercent: { type: "number" },
        notes: { type: "string" },
      },
      required: ["batchNo"],
    },
    async prepare(input) {
      const batch = await ProductionBatch.findOne({ batchNo: String(input.batchNo).trim() })
        .populate("outputs.product", "name weightKg")
        .lean();
      if (!batch) throw httpError(`No batch numbered "${input.batchNo}".`);
      if (batch.status !== "completed") {
        throw httpError(`Batch ${batch.batchNo} is ${batch.status}, so it cannot be edited this way.`);
      }

      const out = batch.outputs?.[0];
      const oldQty = Number(batch.goodUnits ?? out?.quantity ?? 0);
      const newQty =
        input.quantity != null ? Math.round(positive(input.quantity, "Quantity")) : oldQty;
      const oldKg = (batch.inputs || []).reduce((sum, i) => sum + (i.quantityKg || 0), 0);

      const changes = [];
      if (newQty !== oldQty) changes.push({ label: "Pieces", value: `${oldQty} → ${newQty}` });
      if (input.productionDate) {
        changes.push({
          label: "Date",
          value: `${asDate(batch.productionDate.toISOString().slice(0, 10))} → ${asDate(input.productionDate)}`,
        });
      }
      if (input.wastePercent != null) {
        changes.push({ label: "Waste %", value: String(input.wastePercent) });
      }
      if (input.notes !== undefined) changes.push({ label: "Notes", value: input.notes || "(cleared)" });
      if (!changes.length) throw httpError("Nothing to change — ask what should be different.");

      return {
        input: {
          batchId: String(batch._id),
          quantity: newQty,
          productionDate: input.productionDate,
          wastePercent: input.wastePercent,
          notes: input.notes,
        },
        preview: {
          title: `Update batch ${batch.batchNo}`,
          rows: [
            { label: "Product", value: out?.product?.name || "—" },
            ...changes,
            { label: "Material now", value: `${oldKg} kg` },
          ],
          note: "Material use and finished stock are recalculated from the new figures.",
        },
      };
    },
    async execute(input) {
      const batch = await productionService.updateProduce(input.batchId, {
        quantity: input.quantity,
        productionDate: input.productionDate,
        wastePercent: input.wastePercent,
        notes: input.notes,
      });
      return {
        summary: `Batch ${batch.batchNo} updated — ${input.quantity} pieces.`,
        resultType: "ProductionBatch",
        resultId: batch._id,
      };
    },
  },

  {
    name: "update_builty",
    kind: "write",
    description:
      "Change an existing builty — its date, bill number, discount or notes. To change the product lines, give the complete new list; it replaces the old one.",
    input_schema: {
      type: "object",
      properties: {
        builtyNo: { type: "string", description: "Which builty to change" },
        newBuiltyNo: { type: "string", description: "Only to renumber it" },
        billNo: { type: "string" },
        builtyDate: { type: "string", description: "YYYY-MM-DD" },
        items: {
          type: "array",
          description: "Complete replacement list of lines",
          items: {
            type: "object",
            properties: {
              productName: { type: "string" },
              quantity: { type: "number" },
              ratePerKg: { type: "number" },
              fixedAmount: { type: "number" },
            },
            required: ["productName", "quantity"],
          },
        },
        discountAmount: { type: "number" },
        notes: { type: "string" },
      },
      required: ["builtyNo"],
    },
    async prepare(input) {
      const builty = await Builty.findOne({ builtyNo: String(input.builtyNo).trim() })
        .populate("customer", "name")
        .populate("items.product", "name weightKg")
        .lean();
      if (!builty) throw httpError(`No builty numbered "${input.builtyNo}".`);

      const changes = [];
      const patch = {};

      if (input.newBuiltyNo) {
        patch.builtyNo = String(input.newBuiltyNo).trim();
        changes.push({ label: "Number", value: `${builty.builtyNo} → ${patch.builtyNo}` });
      }
      if (input.billNo !== undefined) {
        patch.billNo = input.billNo;
        changes.push({ label: "Bill no", value: input.billNo || "(cleared)" });
      }
      if (input.builtyDate) {
        patch.builtyDate = asDate(input.builtyDate);
        changes.push({ label: "Date", value: patch.builtyDate });
      }
      if (input.discountAmount != null) {
        patch.discountAmount = money(input.discountAmount);
        changes.push({ label: "Discount", value: rs(patch.discountAmount) });
      }
      if (input.notes !== undefined) {
        patch.notes = input.notes;
        changes.push({ label: "Notes", value: input.notes || "(cleared)" });
      }

      if (Array.isArray(input.items) && input.items.length) {
        const lines = [];
        for (const raw of input.items) {
          const match = await must("product", raw.productName, "Product");
          const product = await Product.findById(match.id).lean();
          const quantity = positive(raw.quantity, "Quantity");
          const hasRate = Number(raw.ratePerKg) > 0;
          const hasFixed = Number(raw.fixedAmount) > 0;
          if (!hasRate && !hasFixed) {
            throw httpError(`Ask for the rate or fixed amount for "${product.name}"`);
          }
          const weightKg = Number(product.weightKg) || 0;
          if (hasRate && weightKg <= 0) {
            throw httpError(`"${product.name}" has no weight — ask for a fixed amount.`);
          }
          const unitPrice = hasRate ? money(weightKg * raw.ratePerKg) : money(raw.fixedAmount);
          lines.push({
            product: match.id,
            quantity,
            pricingMode: hasRate ? "rate_kg" : "fixed",
            ratePerKg: hasRate ? money(raw.ratePerKg) : 0,
            ...(hasFixed ? { fixedAmount: money(raw.fixedAmount) } : {}),
          });
          changes.push({
            label: `${quantity} × ${product.name}`,
            value: rs(quantity * unitPrice),
          });
        }
        patch.items = lines;
      }

      if (!changes.length) throw httpError("Nothing to change — ask what should be different.");

      return {
        input: { builtyId: String(builty._id), patch },
        preview: {
          title: `Update builty ${builty.builtyNo}`,
          rows: [
            { label: "Party", value: builty.customer?.name || "" },
            { label: "Current total", value: rs(builty.totalAmount) },
            ...changes,
          ],
          note: patch.items
            ? "Replacing the lines also corrects the stock movements and the party's balance."
            : undefined,
        },
      };
    },
    async execute(input, { force } = {}) {
      const { builty } = await builtyService.updateBuilty(input.builtyId, {
        ...input.patch,
        confirmDuplicate: force === true,
      });
      return {
        summary: `Builty ${builty.builtyNo} updated — total ${rs(builty.totalAmount)}.`,
        resultType: "Builty",
        resultId: builty._id,
      };
    },
  },

  {
    name: "update_purchase",
    kind: "write",
    description:
      "Change a recorded purchase — quantity, rate, freight, date or vehicle. Raw stock and the supplier balance follow.",
    input_schema: {
      type: "object",
      properties: {
        invoiceNo: { type: "string", description: "Which purchase, by invoice number" },
        quantityKg: { type: "number" },
        ratePerKg: { type: "number" },
        freightAmount: { type: "number" },
        purchaseDate: { type: "string", description: "YYYY-MM-DD" },
        vehicleNo: { type: "string" },
        notes: { type: "string" },
      },
      required: ["invoiceNo"],
    },
    async prepare(input) {
      const purchase = await Purchase.findOne({ invoiceNo: String(input.invoiceNo).trim() })
        .populate("supplier", "name")
        .lean();
      if (!purchase) throw httpError(`No purchase with invoice "${input.invoiceNo}".`);

      const patch = {};
      const changes = [];
      if (input.quantityKg != null) {
        const q = positive(input.quantityKg, "Quantity");
        if (!Number.isInteger(q)) throw httpError("Quantity must be whole kilograms");
        patch.quantityKg = q;
        changes.push({ label: "Quantity", value: `${purchase.quantityKg} → ${q} kg` });
      }
      if (input.ratePerKg != null) {
        patch.ratePerKg = money(input.ratePerKg);
        changes.push({ label: "Rate", value: `${rs(purchase.ratePerKg)} → ${rs(patch.ratePerKg)} /kg` });
      }
      if (input.freightAmount != null) {
        patch.freightAmount = money(input.freightAmount);
        changes.push({ label: "Freight", value: rs(patch.freightAmount) });
      }
      if (input.purchaseDate) {
        patch.purchaseDate = asDate(input.purchaseDate);
        changes.push({ label: "Date", value: patch.purchaseDate });
      }
      if (input.vehicleNo !== undefined) {
        patch.vehicleNo = input.vehicleNo;
        changes.push({ label: "Vehicle", value: input.vehicleNo || "(cleared)" });
      }
      if (input.notes !== undefined) patch.notes = input.notes;
      if (!changes.length) throw httpError("Nothing to change — ask what should be different.");

      return {
        input: { purchaseId: String(purchase._id), patch },
        preview: {
          title: `Update purchase ${purchase.invoiceNo}`,
          rows: [
            { label: "Supplier", value: purchase.supplier?.name || "" },
            { label: "Material", value: purchase.materialType },
            ...changes,
          ],
          note: "Raw stock and the supplier balance are corrected to match.",
        },
      };
    },
    async execute(input) {
      const purchase = await purchaseService.update(input.purchaseId, input.patch);
      return {
        summary: `Purchase ${purchase.invoiceNo} updated.`,
        resultType: "Purchase",
        resultId: purchase._id,
      };
    },
  },

  {
    name: "update_product",
    kind: "write",
    description:
      "Change a product — its per-kg price, piece weight, low-stock threshold or name. Changing the weight affects future production and pricing, not past records.",
    input_schema: {
      type: "object",
      properties: {
        productName: { type: "string" },
        pricePerKg: { type: "number" },
        weightKg: { type: "number" },
        lowStockThreshold: { type: "number" },
        newName: { type: "string" },
        nameUr: { type: "string" },
        isActive: { type: "boolean" },
      },
      required: ["productName"],
    },
    async prepare(input) {
      const match = await must("product", input.productName, "Product");
      const p = await Product.findById(match.id).lean();

      const patch = {};
      const changes = [];
      if (input.pricePerKg != null) {
        patch.pricePerKg = money(input.pricePerKg);
        changes.push({ label: "Rate per kg", value: `${rs(p.pricePerKg)} → ${rs(patch.pricePerKg)}` });
        changes.push({
          label: "Selling price",
          value: rs((Number(input.weightKg) || p.weightKg || 0) * patch.pricePerKg),
        });
      }
      if (input.weightKg != null) {
        patch.weightKg = positive(input.weightKg, "Weight");
        changes.push({ label: "Piece weight", value: `${p.weightKg} → ${patch.weightKg} kg` });
      }
      if (input.lowStockThreshold != null) {
        patch.lowStockThreshold = Math.max(0, Number(input.lowStockThreshold) || 0);
        changes.push({ label: "Low stock alert at", value: String(patch.lowStockThreshold) });
      }
      if (input.newName) {
        patch.name = String(input.newName).trim();
        changes.push({ label: "Name", value: `${p.name} → ${patch.name}` });
      }
      if (input.nameUr !== undefined) patch.nameUr = input.nameUr;
      if (input.isActive !== undefined) {
        patch.isActive = Boolean(input.isActive);
        changes.push({ label: "Active", value: patch.isActive ? "yes" : "no" });
      }
      if (!changes.length) throw httpError("Nothing to change — ask what should be different.");

      return {
        input: { productId: match.id, patch },
        preview: {
          title: `Update product "${p.name}"`,
          rows: changes,
          note: input.weightKg != null
            ? "Past sales and production keep the weight they were recorded with."
            : undefined,
        },
      };
    },
    async execute(input) {
      const product = await productService.update(input.productId, input.patch);
      return {
        summary: `Product "${product.name}" updated.`,
        resultType: "Product",
        resultId: product._id,
      };
    },
  },

  {
    name: "update_party",
    kind: "write",
    description: "Change a party's details — phone, city, address, notes, or which group they belong to.",
    input_schema: {
      type: "object",
      properties: {
        partyName: { type: "string" },
        newName: { type: "string" },
        phone: { type: "string" },
        city: { type: "string" },
        address: { type: "string" },
        groupName: { type: "string", description: "Move them into this group" },
        notes: { type: "string" },
      },
      required: ["partyName"],
    },
    async prepare(input) {
      const party = await must("party", input.partyName, "Party");
      const current = await Customer.findById(party.id).lean();

      const patch = {};
      const changes = [];
      for (const [field, label] of [
        ["newName", "Name"],
        ["phone", "Phone"],
        ["city", "City"],
        ["address", "Address"],
        ["notes", "Notes"],
      ]) {
        if (input[field] !== undefined) {
          const key = field === "newName" ? "name" : field;
          patch[key] = input[field];
          changes.push({ label, value: input[field] || "(cleared)" });
        }
      }
      if (input.groupName) {
        const group = await must("group", input.groupName, "Group");
        patch.group = group.id;
        changes.push({ label: "Group", value: group.label });
      }
      if (!changes.length) throw httpError("Nothing to change — ask what should be different.");

      return {
        input: { customerId: party.id, patch },
        preview: {
          title: `Update party "${current.name}"`,
          rows: changes,
        },
      };
    },
    async execute(input) {
      const customer = await customerService.update(input.customerId, input.patch);
      return {
        summary: `Party "${customer.name}" updated.`,
        resultType: "Customer",
        resultId: customer._id,
      };
    },
  },

  {
    name: "update_supplier",
    kind: "write",
    description: "Change a supplier's details — phone, address, Urdu name or notes.",
    input_schema: {
      type: "object",
      properties: {
        supplierName: { type: "string" },
        newName: { type: "string" },
        nameUr: { type: "string" },
        phone: { type: "string" },
        address: { type: "string" },
        notes: { type: "string" },
      },
      required: ["supplierName"],
    },
    async prepare(input) {
      const supplier = await must("supplier", input.supplierName, "Supplier");
      const patch = {};
      const changes = [];
      for (const [field, label] of [
        ["newName", "Name"],
        ["nameUr", "Urdu name"],
        ["phone", "Phone"],
        ["address", "Address"],
        ["notes", "Notes"],
      ]) {
        if (input[field] !== undefined) {
          const key = field === "newName" ? "name" : field;
          patch[key] = input[field];
          changes.push({ label, value: input[field] || "(cleared)" });
        }
      }
      if (!changes.length) throw httpError("Nothing to change — ask what should be different.");
      return {
        input: { supplierId: supplier.id, patch },
        preview: { title: `Update supplier "${supplier.label}"`, rows: changes },
      };
    },
    async execute(input) {
      const supplier = await supplierService.update(input.supplierId, input.patch);
      return {
        summary: `Supplier "${supplier.name}" updated.`,
        resultType: "Supplier",
        resultId: supplier._id,
      };
    },
  },

  {
    name: "set_group_members",
    kind: "write",
    description:
      "Set which parties belong to a group. Pass the complete list — parties left out are removed from the group. A party can only be in one group.",
    input_schema: {
      type: "object",
      properties: {
        groupName: { type: "string" },
        partyNames: {
          type: "array",
          items: { type: "string" },
          description: "The full membership list after the change",
        },
      },
      required: ["groupName", "partyNames"],
    },
    async prepare(input) {
      const group = await must("group", input.groupName, "Group");
      const names = Array.isArray(input.partyNames) ? input.partyNames : [];
      if (!names.length) throw httpError("Name at least one party, or say to empty the group");

      const current = await partyGroupService.getWithMembers(group.id);
      const existing = new Set((current.parties || []).map((p) => p.name));

      const ids = [];
      const labels = [];
      for (const name of names) {
        const match = await must("party", name, "Party");
        ids.push(match.id);
        labels.push(match.label);
      }
      const removed = [...existing].filter((n) => !labels.some((l) => l.startsWith(n)));

      return {
        input: { groupId: group.id, partyIds: ids },
        preview: {
          title: `Set members of "${group.label}"`,
          rows: [
            { label: "Members after", value: labels.join(", ") },
            ...(removed.length ? [{ label: "Removed", value: removed.join(", ") }] : []),
          ],
          note: "Parties not listed are taken out of this group.",
        },
      };
    },
    async execute(input) {
      const group = await partyGroupService.setMembers(input.groupId, input.partyIds);
      return {
        summary: `Group updated — ${input.partyIds.length} parties.`,
        resultType: "PartyGroup",
        resultId: group?._id || input.groupId,
      };
    },
  },

  {
    name: "delete_record",
    kind: "write",
    description:
      "Permanently delete a builty, purchase or production run, undoing its stock and ledger effects. Only when the user clearly asks to delete something — never to 'fix' a figure, which is what the update tools are for.",
    input_schema: {
      type: "object",
      properties: {
        recordType: { enum: ["builty", "purchase", "production"] },
        reference: {
          type: "string",
          description: "Builty number, purchase invoice number, or batch number",
        },
      },
      required: ["recordType", "reference"],
    },
    async prepare(input) {
      const reference = String(input.reference || "").trim();
      if (!reference) throw httpError("Ask which record to delete");

      if (input.recordType === "builty") {
        const b = await Builty.findOne({ builtyNo: reference }).populate("customer", "name").lean();
        if (!b) throw httpError(`No builty numbered "${reference}".`);
        return {
          input: { recordType: "builty", id: String(b._id), reference },
          preview: {
            title: `Delete builty ${b.builtyNo}`,
            rows: [
              { label: "Party", value: b.customer?.name || "" },
              { label: "Date", value: asDate(b.builtyDate.toISOString().slice(0, 10)) },
              { label: "Total", value: rs(b.totalAmount) },
              { label: "Lines", value: String((b.items || []).length) },
            ],
            note: "Stock goes back, the invoice leaves the party's ledger, and payments are re-allocated. This cannot be undone.",
          },
        };
      }

      if (input.recordType === "purchase") {
        const p = await Purchase.findOne({ invoiceNo: reference }).populate("supplier", "name").lean();
        if (!p) throw httpError(`No purchase with invoice "${reference}".`);
        return {
          input: { recordType: "purchase", id: String(p._id), reference },
          preview: {
            title: `Delete purchase ${p.invoiceNo}`,
            rows: [
              { label: "Supplier", value: p.supplier?.name || "" },
              { label: "Material", value: `${p.quantityKg} kg ${p.materialType}` },
              { label: "Payable", value: rs((p.totalAmount || 0) + (p.freightAmount || 0)) },
            ],
            note: "Raw stock is reduced and the supplier balance corrected. This cannot be undone.",
          },
        };
      }

      const batch = await ProductionBatch.findOne({ batchNo: reference })
        .populate("outputs.product", "name")
        .lean();
      if (!batch) throw httpError(`No batch numbered "${reference}".`);
      return {
        input: { recordType: "production", id: String(batch._id), reference },
        preview: {
          title: `Delete batch ${batch.batchNo}`,
          rows: [
            { label: "Date", value: asDate(batch.productionDate.toISOString().slice(0, 10)) },
            { label: "Family", value: batch.family },
            {
              label: "Pieces",
              value: String((batch.outputs || []).reduce((s, o) => s + (o.quantity || 0), 0)),
            },
          ],
          note: "Material goes back to raw stock and the finished pieces are removed. This cannot be undone.",
        },
      };
    },
    async execute(input) {
      if (input.recordType === "builty") {
        await builtyService.removeBuilty(input.id);
      } else if (input.recordType === "purchase") {
        await purchaseService.remove(input.id);
      } else {
        await productionService.remove(input.id);
      }
      return {
        summary: `${input.recordType} ${input.reference} deleted.`,
        resultType: input.recordType,
        resultId: null,
      };
    },
  },
];

module.exports = { writeTools };
