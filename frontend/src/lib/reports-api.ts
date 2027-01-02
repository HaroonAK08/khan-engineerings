import { api } from "@/lib/api";

export type StatementLine = {
  id: string;
  date: string;
  type: string;
  reference: string;
  builtyNo?: string;
  billNo?: string;
  paymentId?: string;
  debit: number;
  credit: number;
  balance: number;
  notes: string;
};

export type CombinedReportRow =
  | Array<string | number>
  | {
      cells: Array<string | number>;
      bold?: boolean;
      bg?: string;
    };

export type Statement = {
  party: {
    id: string;
    name: string;
    phone: string;
    email: string;
    address: string;
    type: "customer" | "supplier";
  };
  period: { from: string | null; to: string | null };
  openingBalance: number;
  closingBalance: number;
  periodBalance: number;
  lines: StatementLine[];
};

export type GroupStatementParty = {
  partyId: string;
  name: string;
  phone: string;
  openingBalance: number;
  closingBalance: number;
  periodBalance: number;
  lineCount: number;
};

export type GroupStatement = {
  group: { id: string; name: string } | null;
  period: { from: string | null; to: string | null };
  openingBalance: number;
  closingBalance: number;
  periodBalance: number;
  parties: GroupStatementParty[];
};

export async function getCustomerStatement(
  id: string,
  params?: { dateFrom?: string; dateTo?: string },
) {
  const { data } = await api.get<{ statement: Statement }>(
    `/reports/statements/customers/${id}`,
    { params },
  );
  return data.statement;
}

export async function getSupplierStatement(
  id: string,
  params?: { dateFrom?: string; dateTo?: string },
) {
  const { data } = await api.get<{ statement: Statement }>(
    `/reports/statements/suppliers/${id}`,
    { params },
  );
  return data.statement;
}

export async function getGroupStatement(
  id: string,
  params?: { dateFrom?: string; dateTo?: string },
) {
  const { data } = await api.get<{ statement: GroupStatement }>(
    `/reports/statements/groups/${id}`,
    { params },
  );
  return data.statement;
}

export async function getCustomersOverviewStatement(params?: {
  dateFrom?: string;
  dateTo?: string;
}) {
  const { data } = await api.get<{ statement: GroupStatement }>(
    "/reports/statements/customers-overview",
    { params },
  );
  return data.statement;
}

export type MoneyRecord = {
  id: string;
  type: string;
  date: string;
  reference: string;
  partyId: string;
  partyName: string;
  partyPhone?: string;
  materialType?: string;
  discountAmount?: number;
  products?: string[];
  totalAmount: number;
  amountPaid: number;
  balance: number;
  href: string;
};

export type MoneyPartyRollup = {
  partyId: string;
  name: string;
  phone?: string;
  groupId?: string;
  balance: number;
  recordCount: number;
};

export type MoneyGroupRollup = {
  groupId: string;
  name: string;
  balance: number;
  recordCount: number;
  partyCount: number;
};

export type ReceivablesReport = {
  period: { from: string | null; to: string | null };
  group?: { id: string; name: string } | null;
  party?: { id: string; name: string } | null;
  totals: {
    totalReceivable: number;
    totalAdvance?: number;
    partyCount: number;
    groupCount?: number;
    recordCount: number;
  };
  byParty: MoneyPartyRollup[];
  byGroup?: MoneyGroupRollup[];
  /** Khata entries with each party's running balance. */
  records: KhataRecord[];
  /** Running balance per party. Absent on older backends. */
  summary?: {
    rows: Array<PartySummaryTotals & { partyId: string; name: string }>;
    totals: PartySummaryTotals;
  };
};

export type KhataRecord = {
  id: string;
  type: "opening" | "previous_pending" | "builty" | "payment" | "cheque" | "return" | "discount";
  date: string | null;
  reference: string;
  partyId: string;
  partyName: string;
  debit: number;
  credit: number;
  balance: number;
  products?: string[];
  href: string;
};

export type PartySummaryTotals = {
  opening: number;
  billed: number;
  received: number;
  credits: number;
  left: number;
};

export type PayablesReport = {
  period: { from: string | null; to: string | null };
  totals: {
    opening: number;
    billed: number;
    totalPaid: number;
    credits: number;
    totalPayable: number;
    totalAdvance: number;
    paymentCount: number;
    supplierCount: number;
    recordCount: number;
  };
  bySupplier: {
    partyId: string;
    name: string;
    phone: string;
    opening: number;
    billed: number;
    paid: number;
    credits: number;
    balance: number;
    recordCount: number;
  }[];
  /** Khata lines, newest first. */
  records: {
    id: string;
    type: "purchase" | "previous_pending" | "payment" | "return";
    date: string;
    reference: string;
    materialType: string;
    discountAmount: number;
    debit: number;
    credit: number;
    balance: number;
    partyId: string;
    partyName: string;
    href: string;
  }[];
};

export async function getReceivablesReport(
  params?: {
    dateFrom?: string;
    dateTo?: string;
    groupId?: string;
    customerId?: string;
  },
  signal?: AbortSignal,
) {
  const { data } = await api.get<{ report: ReceivablesReport }>(
    "/reports/receivables",
    { signal, params },
  );
  return data.report;
}

export type MonthlyReceivablesRow = {
  id: string;
  name: string;
  months: Record<string, number>;
  total: number;
};

export type MonthlyReceivablesReport = {
  year: number;
  asOf?: string;
  period: { from: string; to: string };
  group?: { id: string; name: string } | null;
  mode: "group" | "party";
  months: Array<{ key: string; label: string }>;
  rows: MonthlyReceivablesRow[];
  totals: {
    months: Record<string, number>;
    total: number;
    rowCount: number;
  };
};

export async function getMonthlyReceivablesReport(
  params?: {
    date?: string;
    year?: string | number;
    groupId?: string;
  },
  signal?: AbortSignal,
) {
  const { data } = await api.get<{ report: MonthlyReceivablesReport }>(
    "/reports/monthly-receivables",
    { signal, params },
  );
  return data.report;
}

export type ReceivedRecord = {
  id: string;
  type: string;
  date: string;
  reference: string;
  method: string;
  notes?: string;
  partyId: string;
  partyName: string;
  partyPhone?: string;
  groupId?: string;
  builtyId?: string;
  amount: number;
  href: string;
};

export type ReceivedPartyRollup = {
  partyId: string;
  name: string;
  phone?: string;
  groupId?: string;
  amount: number;
  recordCount: number;
};

export type ReceivedGroupRollup = {
  groupId: string;
  name: string;
  amount: number;
  recordCount: number;
  partyCount: number;
};

export type ReceivedReport = {
  period: { from: string | null; to: string | null };
  group?: { id: string; name: string } | null;
  party?: { id: string; name: string } | null;
  totals: {
    totalReceived: number;
    partyCount: number;
    groupCount?: number;
    recordCount: number;
  };
  byParty: ReceivedPartyRollup[];
  byGroup?: ReceivedGroupRollup[];
  records: ReceivedRecord[];
};

export async function getReceivedReport(
  params?: {
    dateFrom?: string;
    dateTo?: string;
    groupId?: string;
    customerId?: string;
  },
  signal?: AbortSignal,
) {
  const { data } = await api.get<{ report: ReceivedReport }>(
    "/reports/received",
    { signal, params },
  );
  return data.report;
}

export type PaidRecord = {
  id: string;
  type: string;
  date: string;
  reference: string;
  notes?: string;
  partyId: string;
  partyName: string;
  partyPhone?: string;
  amount: number;
  href: string;
};

export type PaidSupplierRollup = {
  partyId: string;
  name: string;
  phone?: string;
  amount: number;
  balance: number;
  recordCount: number;
};

export type PaidReport = {
  period: { from: string | null; to: string | null };
  party?: { id: string; name: string } | null;
  totals: {
    totalPaid: number;
    totalLeft: number;
    supplierCount: number;
    recordCount: number;
  };
  bySupplier: PaidSupplierRollup[];
  records: PaidRecord[];
};

export async function getPaidReport(
  params?: {
    dateFrom?: string;
    dateTo?: string;
    supplierId?: string;
  },
  signal?: AbortSignal,
) {
  const { data } = await api.get<{ report: PaidReport }>("/reports/paid", {
    signal,
    params,
  });
  return data.report;
}

export async function getPayablesReport(
  params?: { dateFrom?: string; dateTo?: string },
  signal?: AbortSignal,
) {
  const { data } = await api.get<{ report: PayablesReport }>(
    "/reports/payables",
    { signal, params },
  );
  return data.report;
}

export type PositionMoneyBlock = {
  total: number;
  partyCount?: number;
  supplierCount?: number;
};

export type PositionStockBlock = {
  units?: number;
  kg?: number;
  rate?: number;
  value?: number;
  mfgValue?: number;
  saleValue?: number;
};

export type PositionReport = {
  period: { from: string; to: string; asOf: string };
  totals: {
    totalReceivable: number;
    totalPayable: number;
    creditHeld: number;
    rawValue: number;
    finishedMfg: number;
    finishedSale: number;
    assetsTotal: number;
    assetsIncreased: number;
  };
  receivable: { total: number; partyCount: number };
  payable: { total: number; supplierCount: number };
  creditHeld: {
    total: number;
    partyCount: number;
    parties: Array<{ partyId: string; name: string; amount: number }>;
  };
  inventory: {
    scrap: { kg: number; rate: number; value: number };
    daig: { kg: number; rate: number; value: number };
    rawValue: number;
    hub: { units: number; mfgValue: number; saleValue: number };
    drum: { units: number; mfgValue: number; saleValue: number };
    finished: { units: number; mfgValue: number; saleValue: number };
  };
  assets: {
    total: number;
    itemCount: number;
    increased: number;
    newItemCount: number;
    added: Array<{
      id: string;
      name: string;
      category: string;
      quantity: number;
      price: number;
      value: number;
      date: string;
    }>;
  };
};

export async function getPositionReport(
  params?: { dateFrom?: string; dateTo?: string },
  signal?: AbortSignal,
) {
  const { data } = await api.get<{ report: PositionReport }>(
    "/reports/position",
    { signal, params },
  );
  return data.report;
}

type NetValueBalance = { id: string; name: string; amount: number };

export type NetValueReport = {
  date: string;
  receivable: number;
  chequesPassed: number;
  finished: { units: number; value: number };
  scrap: { kg: number; rate: number; value: number };
  daig: { kg: number; rate: number; value: number };
  rawValue: number;
  payable: number;
  partyAdvance: number;
  supplierAdvance: number;
  netValue: number;
  parties: NetValueBalance[];
  suppliers: NetValueBalance[];
};

export async function getNetValueReport(date: string, signal?: AbortSignal) {
  const { data } = await api.get<{ report: NetValueReport }>(
    "/reports/net-value",
    { signal, params: { date } },
  );
  return data.report;
}

export type ExportKind =
  | "sales"
  | "purchases"
  | "production"
  | "expenses"
  | "inventory"
  | "finance"
  | "receivables"
  | "monthly-receivables"
  | "received"
  | "paid"
  | "payables"
  | "position";

export const COMBINED_REPORT_MODULES: Array<{ id: ExportKind; label: string }> =
  [
    { id: "position", label: "Company position" },
    { id: "sales", label: "Sales" },
    { id: "purchases", label: "Purchases" },
    { id: "production", label: "Production" },
    { id: "expenses", label: "Expenses" },
    { id: "inventory", label: "Inventory" },
    { id: "finance", label: "Finance" },
    { id: "receivables", label: "Receivables" },
    { id: "received", label: "Received" },
    { id: "payables", label: "Payables" },
  ];

export async function downloadReportExport(
  kind: ExportKind,
  params: Record<string, string | undefined> & { format: "pdf" },
) {
  const { format, ...rest } = params;
  const query: Record<string, string> = { format };
  Object.entries(rest).forEach(([k, v]) => {
    if (v) query[k] = v;
  });
  const { data } = await api.get(`/reports/export/${kind}`, {
    params: query,
    responseType: "blob",
  });
  triggerDownload(data as Blob, `${kind}-report.pdf`);
}

export async function downloadFullReport(params: {
  format: "pdf" | "xlsx";
  modules?: ExportKind[];
  dateFrom?: string;
  dateTo?: string;
  summaryOnly?: boolean;
  language?: "en" | "ur";
}) {
  const query: Record<string, string> = { format: params.format };
  if (params.modules?.length) query.modules = params.modules.join(",");
  if (params.dateFrom) query.dateFrom = params.dateFrom;
  if (params.dateTo) query.dateTo = params.dateTo;
  if (params.summaryOnly) query.summaryOnly = "1";
  if (params.language) query.language = params.language;
  const { data } = await api.get("/reports/export/full", {
    params: query,
    responseType: "blob",
    timeout: 90_000,
  });
  const ext = params.format === "xlsx" ? "xlsx" : "pdf";
  const base = params.summaryOnly ? "full-report-totals" : "full-report";
  triggerDownload(data as Blob, `${base}.${ext}`);
}

export type HandoutAudience = "party" | "group" | "supplier" | "builty";

export async function getHandoutPreview(params: {
  audience: HandoutAudience;
  id: string;
  language?: "en" | "ur";
  dateFrom?: string;
  dateTo?: string;
}) {
  const query: Record<string, string> = {
    audience: params.audience,
    id: params.id,
  };
  if (params.dateFrom) query.dateFrom = params.dateFrom;
  if (params.dateTo) query.dateTo = params.dateTo;
  if (params.language) query.language = params.language;
  const { data } = await api.get<{ report: CombinedReportPreview }>(
    "/reports/handout",
    {
      params: query,
      timeout: 90_000,
    },
  );
  return data.report;
}

export async function downloadHandout(params: {
  audience: HandoutAudience;
  id: string;
  format: "pdf" | "xlsx";
  language?: "en" | "ur";
  dateFrom?: string;
  dateTo?: string;
  filename?: string;
}) {
  const query: Record<string, string> = {
    audience: params.audience,
    id: params.id,
    format: params.format,
  };
  if (params.dateFrom) query.dateFrom = params.dateFrom;
  if (params.dateTo) query.dateTo = params.dateTo;
  if (params.language) query.language = params.language;
  const { data } = await api.get("/reports/export/handout", {
    params: query,
    responseType: "blob",
    timeout: 90_000,
  });
  const ext = params.format === "xlsx" ? "xlsx" : "pdf";
  triggerDownload(data as Blob, `${params.filename || "statement"}.${ext}`);
}

export async function downloadCustomReport(params: {
  format: "pdf" | "xlsx";
  modules: ExportKind[];
  dateFrom?: string;
  dateTo?: string;
  summaryOnly?: boolean;
  language?: "en" | "ur";
}) {
  const query: Record<string, string> = {
    format: params.format,
    modules: params.modules.join(","),
  };
  if (params.dateFrom) query.dateFrom = params.dateFrom;
  if (params.dateTo) query.dateTo = params.dateTo;
  if (params.summaryOnly) query.summaryOnly = "1";
  if (params.language) query.language = params.language;
  const { data } = await api.get("/reports/export/custom", {
    params: query,
    responseType: "blob",
    timeout: 90_000,
  });
  const ext = params.format === "xlsx" ? "xlsx" : "pdf";
  const base = params.summaryOnly ? "custom-report-totals" : "custom-report";
  triggerDownload(data as Blob, `${base}.${ext}`);
}

export type CombinedReportSection = {
  id: string;
  title: string;
  heading: string;
  columns: string[];
  rows: CombinedReportRow[];
  subsections?: Array<{
    heading: string;
    columns: string[];
    rows: CombinedReportRow[];
  }> | null;
  meta: Record<string, string | number>;
};

export type CombinedReportPreview = {
  title: string;
  period: string;
  modules: string[];
  summaryOnly?: boolean;
  sections: CombinedReportSection[];
};

export async function getCombinedReportPreview(params: {
  modules?: ExportKind[];
  dateFrom?: string;
  dateTo?: string;
  summaryOnly?: boolean;
  language?: "en" | "ur";
}) {
  const query: Record<string, string> = {};
  if (params.modules?.length) query.modules = params.modules.join(",");
  if (params.dateFrom) query.dateFrom = params.dateFrom;
  if (params.dateTo) query.dateTo = params.dateTo;
  if (params.summaryOnly) query.summaryOnly = "1";
  if (params.language) query.language = params.language;
  const { data } = await api.get<{ report: CombinedReportPreview }>(
    "/reports/preview",
    {
      params: query,
      timeout: 90_000,
    },
  );
  return data.report;
}

export async function downloadStatementExport(
  type: "customers" | "suppliers",
  id: string,
  params: { format: "pdf"; dateFrom?: string; dateTo?: string },
  opts?: { print?: boolean },
) {
  const query: Record<string, string> = { format: params.format };
  if (params.dateFrom) query.dateFrom = params.dateFrom;
  if (params.dateTo) query.dateTo = params.dateTo;
  const { data } = await api.get(`/reports/export/statements/${type}/${id}`, {
    params: query,
    responseType: "blob",
  });
  const blob = data as Blob;
  if (opts?.print && typeof window !== "undefined") {
    const url = URL.createObjectURL(blob);
    const win = window.open(url, "_blank");
    if (!win) {
      triggerDownload(blob, `${type}-statement.pdf`);
    }
  } else {
    triggerDownload(blob, `${type}-statement.pdf`);
  }
}

export async function downloadGroupStatementExport(
  id: string,
  params: { format: "pdf"; dateFrom?: string; dateTo?: string },
) {
  const query: Record<string, string> = { format: params.format };
  if (params.dateFrom) query.dateFrom = params.dateFrom;
  if (params.dateTo) query.dateTo = params.dateTo;
  const { data } = await api.get(`/reports/export/statements/groups/${id}`, {
    params: query,
    responseType: "blob",
  });
  triggerDownload(data as Blob, "group-statement.pdf");
}

export async function downloadCustomersOverviewExport(params: {
  format: "pdf";
  dateFrom?: string;
  dateTo?: string;
}) {
  const query: Record<string, string> = { format: params.format };
  if (params.dateFrom) query.dateFrom = params.dateFrom;
  if (params.dateTo) query.dateTo = params.dateTo;
  const { data } = await api.get(
    "/reports/export/statements/customers-overview",
    {
      params: query,
      responseType: "blob",
    },
  );
  triggerDownload(data as Blob, "customers-overview-statement.pdf");
}

export type YearlyCalendarMode =
  "party" | "group" | "supplier" | "inventory" | "cash";
export type YearlyDateMode = "single" | "range";
export type YearlyInventoryFamily = "all" | "hub" | "drum";

export type YearlyCalendarRow = {
  id: string;
  name: string;
  href?: string;
  unit?: "money" | "kg" | "pcs";
  months: Record<string, number>;
  total: number;
};

export type YearlyCalendarReport = {
  year: number;
  mode: YearlyCalendarMode;
  inventoryFamily?: YearlyInventoryFamily;
  dateMode: YearlyDateMode;
  asOf: string;
  dayOfMonth?: number | null;
  period: { from: string; to: string };
  amountKind: "receivable" | "payable" | "inventory" | "cash";
  valueKind?: "flow" | "snapshot";
  months: Array<{ key: string; label: string }>;
  rows: YearlyCalendarRow[];
  totals: {
    months: Record<string, number>;
    total: number;
    rowCount: number;
  };
};

export async function getYearlyCalendarReport(
  params?: {
    year?: number | string;
    mode?: YearlyCalendarMode;
    dateMode?: YearlyDateMode;
    date?: string;
    dateFrom?: string;
    dateTo?: string;
    family?: YearlyInventoryFamily;
  },
  signal?: AbortSignal,
) {
  const { data } = await api.get<{ report: YearlyCalendarReport }>(
    "/reports/yearly",
    { signal, params, timeout: 60_000 },
  );
  return data.report;
}

export async function downloadYearlyCalendarExport(params: {
  format?: "pdf" | "xlsx";
  year: number | string;
  mode?: YearlyCalendarMode;
  dateMode?: YearlyDateMode;
  date?: string;
  dateFrom?: string;
  dateTo?: string;
  family?: YearlyInventoryFamily;
}) {
  const query: Record<string, string> = {
    format: params.format || "pdf",
    year: String(params.year),
  };
  if (params.mode) query.mode = params.mode;
  if (params.dateMode) query.dateMode = params.dateMode;
  if (params.date) query.date = params.date;
  if (params.dateFrom) query.dateFrom = params.dateFrom;
  if (params.dateTo) query.dateTo = params.dateTo;
  if (params.family) query.family = params.family;
  const { data } = await api.get("/reports/export/yearly", {
    params: query,
    responseType: "blob",
    timeout: 60_000,
  });
  triggerDownload(data as Blob, `yearly-${params.mode || "party"}.pdf`);
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
