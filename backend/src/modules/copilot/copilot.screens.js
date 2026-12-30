/**
 * Screens the assistant can take the user to.
 *
 * Mirrors the sidebar and the real page routes. Kept here rather than imported
 * from the frontend because the tool runs on the server; the panel only
 * receives an href to push.
 */

const SCREENS = [
  { id: "dashboard", href: "/dashboard", label: "Dashboard — production cost & profit" },
  { id: "party_margin", href: "/dashboard/finance/party-margin", label: "Party sale vs cost" },
  { id: "monthly_finance", href: "/dashboard/finance/monthly", label: "Monthly finance" },
  { id: "year_progress", href: "/dashboard/finance/year-progress", label: "Year progress" },
  { id: "assets", href: "/dashboard/finance/assets", label: "Assets" },
  { id: "overview", href: "/dashboard/overview", label: "Business overview" },

  { id: "inventory", href: "/dashboard/inventory", label: "Inventory — purchases" },
  { id: "finished_stock", href: "/dashboard/inventory/finished", label: "Finished stock" },
  { id: "old_inventory", href: "/dashboard/old-inventory", label: "Old inventory" },
  { id: "inventory_reports", href: "/dashboard/inventory/reports", label: "Inventory reports" },
  { id: "stock_alerts", href: "/dashboard/inventory/alerts", label: "Low stock alerts" },
  { id: "stock_movements", href: "/dashboard/inventory/movements", label: "Stock movements" },
  { id: "inventory_settings", href: "/dashboard/inventory/settings", label: "Inventory settings" },

  { id: "products", href: "/dashboard/products", label: "Products" },

  { id: "production", href: "/dashboard/production", label: "Production runs" },
  { id: "new_production", href: "/dashboard/production/new", label: "New production entry" },
  { id: "production_history", href: "/dashboard/production/history", label: "Production history" },
  { id: "production_by_product", href: "/dashboard/production/products", label: "Production by product" },
  { id: "production_costs", href: "/dashboard/production/costs", label: "Production costs" },
  { id: "production_reports", href: "/dashboard/production/reports", label: "Production reports" },

  { id: "warnings", href: "/dashboard/warnings", label: "Warnings — entries that may be wrong" },

  { id: "expenses", href: "/dashboard/expenses", label: "Expenses" },
  { id: "salaries", href: "/dashboard/expenses/salaries", label: "Salaries" },
  { id: "electricity", href: "/dashboard/expenses/electricity", label: "Electricity" },
  { id: "taxes", href: "/dashboard/expenses/taxes", label: "Taxes" },
  { id: "other_expenses", href: "/dashboard/expenses/other", label: "Other expenses" },

  { id: "parties", href: "/dashboard/party", label: "Parties" },
  { id: "party_groups", href: "/dashboard/party/groups", label: "Party groups" },

  { id: "builty", href: "/dashboard/builty", label: "Builty list" },
  { id: "new_builty", href: "/dashboard/builty/new", label: "New builty" },
  { id: "builty_history", href: "/dashboard/builty/history", label: "Builty history" },

  { id: "claims", href: "/dashboard/claims", label: "Claims" },
  { id: "cheques", href: "/dashboard/cheques", label: "Cheques — register, receive, transfer to supplier" },
  { id: "suppliers", href: "/dashboard/suppliers", label: "Suppliers" },
  { id: "supplier_records", href: "/dashboard/suppliers/records", label: "Supplier records" },
  { id: "salesmen", href: "/dashboard/salesmen", label: "Salesmen" },

  { id: "reports", href: "/dashboard/reports", label: "Reports hub" },
  { id: "receivables", href: "/dashboard/reports/receivables", label: "Receivables" },
  { id: "payables", href: "/dashboard/reports/payables", label: "Payables" },
  { id: "received", href: "/dashboard/reports/received", label: "Payments received" },
  { id: "paid", href: "/dashboard/reports/paid", label: "Payments made" },
  { id: "position", href: "/dashboard/reports/position", label: "Business position" },
  { id: "sales_report", href: "/dashboard/reports/sales", label: "Sales report" },
  { id: "statements", href: "/dashboard/reports/statements", label: "Statements" },
  { id: "yearly_report", href: "/dashboard/reports/yearly", label: "Yearly calendar" },

  { id: "history", href: "/dashboard/history", label: "History" },
  { id: "notes", href: "/dashboard/notes", label: "Notes" },
  { id: "settings", href: "/dashboard/settings", label: "Settings" },
  { id: "profile", href: "/dashboard/profile", label: "Profile" },
];

/** Record pages, reached by name rather than by a fixed route. */
const RECORD_PAGES = {
  party: { kind: "party", href: (id) => `/dashboard/party/customers/${id}` },
  supplier: { kind: "supplier", href: (id) => `/dashboard/suppliers/${id}` },
  salesman: { kind: "salesman", href: (id) => `/dashboard/salesmen/${id}` },
  worker: { kind: "worker", href: (id) => `/dashboard/expenses/salaries/${id}` },
  group: { kind: "group", href: (id) => `/dashboard/party/groups/${id}` },
};

const SCREEN_IDS = SCREENS.map((s) => s.id);
const RECORD_TYPES = Object.keys(RECORD_PAGES);

function findScreen(id) {
  return SCREENS.find((s) => s.id === id) || null;
}

/** Compact id→label list for the tool description. */
function screenList() {
  return SCREENS.map((s) => `${s.id} = ${s.label}`).join("; ");
}

module.exports = { SCREENS, SCREEN_IDS, RECORD_PAGES, RECORD_TYPES, findScreen, screenList };
