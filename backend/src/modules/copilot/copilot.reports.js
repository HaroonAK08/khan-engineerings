/**
 * Report catalogue for the copilot.
 *
 * Nothing here generates a file. Each entry maps a plain-language request onto
 * one of the export endpoints the Reports screens already use, so the copilot
 * produces exactly the same Excel and PDF documents the rest of the app does
 * rather than a second, divergent implementation.
 */

/** Reports that take no subject beyond a date range. */
const SIMPLE_REPORTS = {
  sales: { path: "sales", label: "Sales" },
  purchases: { path: "purchases", label: "Purchases" },
  production: { path: "production", label: "Production" },
  expenses: { path: "expenses", label: "Expenses" },
  inventory: { path: "inventory", label: "Inventory" },
  finance: { path: "finance", label: "Finance" },
  receivables: { path: "receivables", label: "Receivables (who owes us)" },
  monthly_receivables: { path: "monthly-receivables", label: "Monthly receivables" },
  received: { path: "received", label: "Payments received" },
  paid: { path: "paid", label: "Payments made" },
  payables: { path: "payables", label: "Payables (what we owe)" },
  position: { path: "position", label: "Business position" },
  yearly: { path: "yearly", label: "Yearly calendar" },
  all_parties_statement: {
    path: "statements/customers-overview",
    label: "All parties statement",
  },
  full: { path: "full", label: "Full business report" },
};

/** Reports about one named record. */
const SUBJECT_REPORTS = {
  party_statement: { kind: "party", path: "statements/customers", label: "Party statement" },
  supplier_statement: {
    kind: "supplier",
    path: "statements/suppliers",
    label: "Supplier statement",
  },
  group_statement: { kind: "group", path: "statements/groups", label: "Group statement" },
};

/** Sections available to the pick-and-mix report. */
const CUSTOM_MODULES = [
  "position",
  "sales",
  "purchases",
  "production",
  "expenses",
  "inventory",
  "finance",
  "receivables",
  "payables",
];

const REPORT_IDS = [
  ...Object.keys(SIMPLE_REPORTS),
  ...Object.keys(SUBJECT_REPORTS),
  "custom",
];

/** One line per report so the model can match a spoken request to an id. */
function catalogueText() {
  const simple = Object.entries(SIMPLE_REPORTS).map(([id, r]) => `${id} (${r.label})`);
  const subject = Object.entries(SUBJECT_REPORTS).map(
    ([id, r]) => `${id} (${r.label} — needs subjectName)`
  );
  return [...simple, ...subject, `custom (pick sections: ${CUSTOM_MODULES.join(", ")})`].join(
    "; "
  );
}

module.exports = {
  SIMPLE_REPORTS,
  SUBJECT_REPORTS,
  CUSTOM_MODULES,
  REPORT_IDS,
  catalogueText,
};
