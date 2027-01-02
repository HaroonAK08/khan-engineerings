/**
 * Discounts are khata lines: credits on the party's balance that touch no
 * builty. Sales and profit figures therefore take them off here.
 */
const CustomerLedgerEntry = require("./customer-ledger.model");
const Builty = require("../builty/builty.model");
require("../products/product.model");

const roundMoney = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** How a party's sales divide between hub, drum and other, as fractions. */
async function familyShares(customerIds) {
  const rows = await Builty.aggregate([
    { $match: { customer: { $in: customerIds } } },
    { $unwind: "$items" },
    { $lookup: { from: "products", localField: "items.product", foreignField: "_id", as: "p" } },
    {
      $group: {
        _id: { customer: "$customer", family: { $arrayElemAt: ["$p.family", 0] } },
        amount: { $sum: "$items.lineTotal" },
      },
    },
  ]);
  const byCustomer = new Map();
  for (const row of rows) {
    const id = String(row._id.customer);
    const family = ["drum", "other"].includes(row._id.family) ? row._id.family : "hub";
    const totals = byCustomer.get(id) || { hub: 0, drum: 0, other: 0 };
    totals[family] += row.amount || 0;
    byCustomer.set(id, totals);
  }
  return byCustomer;
}

/** Same shape as claim lines, so both come off sales the same way. */
async function listPeriodLines(from, to, { customer } = {}) {
  const filter = { discount: true };
  if (customer) filter.customer = customer;
  if (from || to) {
    filter.entryDate = {};
    if (from) filter.entryDate.$gte = from;
    if (to) filter.entryDate.$lte = to;
  }
  const entries = await CustomerLedgerEntry.find(filter)
    .populate({ path: "customer", select: "name group", populate: { path: "group", select: "name" } })
    .lean();
  if (!entries.length) return [];
  const shares = await familyShares(entries.map((e) => e.customer?._id).filter(Boolean));

  return entries.flatMap((entry) => {
    const id = entry.customer?._id ? String(entry.customer._id) : "";
    const share = shares.get(id) || { hub: 1, drum: 0, other: 0 };
    const total = share.hub + share.drum + share.other;
    const amount = roundMoney(entry.amount);
    const drum = total > 0 ? roundMoney((amount * share.drum) / total) : 0;
    const other = total > 0 ? roundMoney((amount * share.other) / total) : 0;
    return [
      ["hub", roundMoney(amount - drum - other)],
      ["drum", drum],
      ["other", other],
    ]
      .filter(([, refund]) => refund)
      .map(([family, refund]) => ({
        customerId: id,
        customerName: entry.customer?.name || "",
        groupId: entry.customer?.group?._id || null,
        groupName: entry.customer?.group?.name || "",
        entryDate: entry.entryDate,
        family,
        quantity: 0,
        kg: 0,
        refund,
        mfgLoss: 0,
      }));
  });
}

async function totalForPeriod(from, to, options) {
  const lines = await listPeriodLines(from, to, options);
  return roundMoney(lines.reduce((sum, line) => sum + line.refund, 0));
}

module.exports = { listPeriodLines, totalForPeriod };
