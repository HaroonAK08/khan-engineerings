import { api } from "@/lib/api";
import {
  cachedGet,
  invalidateReference,
  referenceKey,
} from "@/lib/reference-cache";
import type { BatchExpense } from "@/types/production";

export type PartyGroupRef = {
  _id: string;
  name: string;
};

export type Customer = {
  _id: string;
  name: string;
  phone: string;
  email: string;
  address: string;
  notes: string;
  group?: PartyGroupRef | string | null;
  isActive: boolean;
};

export type PartyGroupChannel = "power_engineering" | "ik_engineering";

export type PartyGroup = {
  _id: string;
  name: string;
  notes: string;
  channel?: PartyGroupChannel;
  isActive: boolean;
  partyCount?: number;
  parties?: Array<{
    _id: string;
    name: string;
    phone: string;
    isActive: boolean;
    balance?: number;
  }>;
};

export type Salesman = {
  _id: string;
  name: string;
  phone: string;
  notes: string;
  isActive: boolean;
  totalPaid?: number;
};

export type ProductRef = {
  _id: string;
  name: string;
  nameUr?: string;
  sku?: string;
  unitLabel?: string;
  weightKg?: number;
  standardCost?: number;
};

export type PricingMode = "rate_kg" | "fixed";
export type PriceBasis = "selling" | "casting_only";

export type BuiltyItem = {
  _id?: string;
  product: ProductRef | string;
  quantity: number;
  claimedQuantity?: number;
  pricingMode: PricingMode;
  priceBasis?: PriceBasis;
  ratePerKg: number;
  weightKg: number;
  unitPrice: number;
  lineTotal: number;
};

export type BuiltyClaim = {
  _id: string;
  claimNo: string;
  claimDate: string;
  status: string;
  refundAmount?: number;
  items: Array<{
    quantity: number;
    disposition: string;
    weightKg?: number | null;
    refundAmount?: number;
    product?: ProductRef | string;
  }>;
};

export type BuiltyRow = {
  _id: string;
  builtyNo: string;
  billNo?: string;
  builtyDate: string;
  customer: Customer | string;
  itemCount: number;
  itemDetails?: string[];
  notes: string;
  totalAmount: number;
  amountPaid: number;
  balance: number;
  paymentStatus: "unpaid" | "partial" | "paid";
};

export type Builty = {
  _id: string;
  builtyNo: string;
  billNo?: string;
  builtyDate: string;
  customer: Customer | string;
  warehouse?: string | { _id: string; name: string; code?: string } | null;
  items: BuiltyItem[];
  discountAmount?: number;
  totalAmount: number;
  amountPaid: number;
  balance: number;
  paymentStatus: "unpaid" | "partial" | "paid";
  notes: string;
};

export type BuiltySummary = {
  subtotal?: number;
  discountAmount?: number;
  totalAmount: number;
  amountPaid: number;
  balance: number;
  paymentStatus: "unpaid" | "partial" | "paid";
};

export type CustomerPayment = {
  _id: string;
  customer: Customer | string;
  builty: { _id: string; builtyNo: string; billNo?: string } | string | null;
  amount: number;
  discountAmount?: number;
  paymentDate: string;
  method: string;
  reference: string;
  notes: string;
};

export type CustomerInstrument = {
  _id: string;
  customer: string | { _id: string; name: string };
  kind: "cheque" | "promise";
  amount: number;
  receivedAmount?: number;
  receivedPayments?: string[];
  recordedDate: string;
  dueDate: string;
  notes: string;
  chequeNo?: string;
  bank?: string;
  status: "pending" | "received" | "transferred" | "bounced" | "cancelled";
  receivedDate?: string | null;
  payment?: string | null;
  transfer?: {
    supplier?: string | { _id: string; name: string } | null;
    ledgerEntry?: string | null;
    transferDate?: string | null;
    bouncedDate?: string | null;
    notes?: string;
  } | null;
};

export type CustomerLedgerEntry = {
  _id: string;
  type: "invoice" | "payment" | "adjustment";
  amount: number;
  signedAmount?: number | null;
  builty?:
    | string
    | {
        _id: string;
        builtyNo: string;
        billNo?: string;
        totalAmount?: number;
        builtyDate?: string;
      }
    | null;
  payment?: string | { _id: string; amount: number; method?: string } | null;
  /** Set on the credit given for a cheque passed to a supplier. */
  instrument?: string | null;
  entryDate: string;
  notes: string;
};

export type SalesReport = {
  period?: { from: string | null; to: string | null };
  group?: { id: string; name: string } | null;
  party?: { id: string; name: string; phone?: string } | null;
  totals: {
    orderCount: number;
    totalSales: number;
    grossSales?: number;
    salesReturns?: number;
    grossUnits?: number;
    returnedUnits?: number;
    /** Paid so far on these orders, on any date. */
    totalPaid: number;
    /** Money that came in during the period. */
    moneyReceived?: number;
    outstanding: number;
    hubUnits?: number;
    drumUnits?: number;
    otherUnits?: number;
    totalUnits?: number;
    hubSales?: number;
    drumSales?: number;
    otherSales?: number;
    partyCount?: number;
    groupCount?: number;
  };
  records?: Array<{
    orderId: string;
    orderNo: string;
    billNo?: string;
    invoiceNo: string;
    customer: string;
    customerId?: string;
    groupId?: string;
    orderDate: string;
    dueDate?: string | null;
    totalAmount: number;
    amountPaid: number;
    balance: number;
    paymentStatus: string;
    href?: string;
  }>;
  outstanding: Array<{
    orderId: string;
    orderNo: string;
    billNo?: string;
    invoiceNo: string;
    customer: string;
    customerId?: string;
    groupId?: string;
    orderDate: string;
    dueDate?: string | null;
    totalAmount: number;
    amountPaid: number;
    balance: number;
    paymentStatus: string;
    href?: string;
  }>;
  topCustomers: Array<{
    customerId: string;
    name: string;
    groupId?: string;
    orderCount: number;
    totalSales: number;
    totalPaid: number;
    outstanding: number;
  }>;
  byGroup?: Array<{
    groupId: string;
    name: string;
    partyCount: number;
    orderCount: number;
    totalSales: number;
    totalPaid: number;
    outstanding: number;
  }>;
  byProduct?: Array<{
    productId: string;
    name: string;
    family: "hub" | "drum" | "other";
    quantity: number;
    avgUnitPrice: number;
    revenue: number;
  }>;
  whoOwes: Array<{
    customerId: string;
    name: string;
    balance: number;
    invoices: number;
  }>;
};

export async function listCustomers(params?: {
  q?: string;
  active?: string;
  group?: string;
}) {
  return cachedGet(referenceKey("customers", params), async () => {
    const { data } = await api.get<{ customers: Customer[] }>("/customers", {
      params,
    });
    return data.customers;
  });
}

export async function listPartyGroups(params?: {
  q?: string;
  active?: string;
  channel?: PartyGroupChannel;
}) {
  return cachedGet(referenceKey("party-groups", params), async () => {
    const { data } = await api.get<{ groups: PartyGroup[] }>("/party-groups", {
      params,
    });
    return data.groups;
  });
}

export async function getPartyGroup(id: string) {
  const { data } = await api.get<{ group: PartyGroup }>(`/party-groups/${id}`);
  return data.group;
}

export async function getPartyGroupLedgers(id: string) {
  const { data } = await api.get<{
    group: PartyGroup;
    ledgers: Record<string, CustomerLedgerEntry[]>;
    instruments?: Record<string, CustomerInstrument[]>;
  }>(`/party-groups/${id}/ledgers`);
  return {
    ...data,
    instruments: data.instruments || {},
  };
}

export async function createPartyGroup(body: {
  name: string;
  notes?: string;
  channel?: PartyGroupChannel;
  partyIds?: string[];
  isActive?: boolean;
}) {
  // Writes change this list — drop the shared reference cache.
  invalidateReference("party-groups");
  const { data } = await api.post<{ group: PartyGroup }>("/party-groups", body);
  return data.group;
}

export async function updatePartyGroup(
  id: string,
  body: {
    name?: string;
    notes?: string;
    channel?: PartyGroupChannel;
    partyIds?: string[];
    isActive?: boolean;
  },
) {
  // Writes change this list — drop the shared reference cache.
  invalidateReference("party-groups");
  const { data } = await api.patch<{ group: PartyGroup }>(
    `/party-groups/${id}`,
    body,
  );
  return data.group;
}

export async function deletePartyGroup(id: string) {
  // Writes change this list — drop the shared reference cache.
  invalidateReference("party-groups");
  await api.delete(`/party-groups/${id}`);
}

export function customerGroupId(customer: Customer | null | undefined) {
  if (!customer?.group) return "";
  return typeof customer.group === "string"
    ? customer.group
    : customer.group._id;
}

export function customerGroupName(customer: Customer | null | undefined) {
  if (!customer?.group) return "";
  return typeof customer.group === "string" ? "" : customer.group.name;
}

export async function getCustomer(id: string) {
  const { data } = await api.get<{
    customer: Customer;
    balance: number;
    previousPending: number;
    stats: {
      orderCount: number;
      totalSales: number;
      totalPaid: number;
      totalDue?: number;
      claimCredit?: number;
      creditHeld?: number;
    };
  }>(`/customers/${id}`);
  return data;
}

export type PartyProductPrice = {
  customer: string;
  product: string;
  pricingMode: PricingMode;
  ratePerKg: number;
  unitPrice: number;
  updatedAt?: string | null;
};

export async function getPartyProductPrice(
  customerId: string,
  productId: string,
) {
  const { data } = await api.get<{ price: PartyProductPrice | null }>(
    `/customers/${customerId}/product-prices/${productId}`,
  );
  return data.price;
}

export async function listPartyProductPrices(customerId: string) {
  const { data } = await api.get<{ prices: PartyProductPrice[] }>(
    `/customers/${customerId}/product-prices`,
  );
  return data.prices;
}

export async function createCustomer(body: Partial<Customer>) {
  // Writes change this list — drop the shared reference cache.
  invalidateReference("customers");
  const { data } = await api.post<{ customer: Customer }>("/customers", body);
  return data.customer;
}

export async function updateCustomer(id: string, body: Partial<Customer>) {
  // Writes change this list — drop the shared reference cache.
  invalidateReference("customers");
  const { data } = await api.patch<{ customer: Customer }>(
    `/customers/${id}`,
    body,
  );
  return data.customer;
}

export async function deleteCustomer(id: string) {
  // Writes change this list — drop the shared reference cache.
  invalidateReference("customers");
  await api.delete(`/customers/${id}`);
}

export async function getCustomerLedger(id: string) {
  const { data } = await api.get<{
    entries: CustomerLedgerEntry[];
    balance: number;
    instruments?: CustomerInstrument[];
  }>(`/customers/${id}/ledger`);
  return { ...data, instruments: data.instruments || [] };
}

export async function updateCustomerLedgerEntry(
  customerId: string,
  entryId: string,
  body: { amount?: number; entryDate?: string; notes?: string },
) {
  const { data } = await api.patch<{
    entry: CustomerLedgerEntry;
    balance: number;
  }>(`/customers/${customerId}/ledger/${entryId}`, body);
  return data;
}

export async function deleteCustomerLedgerEntry(
  customerId: string,
  entryId: string,
) {
  const { data } = await api.delete<{ balance: number }>(
    `/customers/${customerId}/ledger/${entryId}`,
  );
  return data;
}

export async function recordCustomerAdjustment(
  id: string,
  body: { amount: number; entryDate: string; notes?: string },
) {
  const { data } = await api.post<{
    entry: CustomerLedgerEntry;
    balance: number;
    previousPending: number;
    stats?: {
      orderCount: number;
      totalSales: number;
      totalPaid: number;
      totalDue?: number;
    };
  }>(`/customers/${id}/adjustments`, body);
  return data;
}

/**
 * Cheques and promises falling due.
 *
 * Both the banner (dashboard layout) and the bell (topbar) ask for this on
 * every page, and each was issuing its own request — measured at ×4 per page
 * load. Cached so they share one.
 */
export async function listDueCustomerInstruments() {
  return cachedGet("instruments-due", async () => {
    const { data } = await api.get<{ instruments: CustomerInstrument[] }>(
      "/customers/instruments/due",
    );
    return data.instruments || [];
  });
}

export async function createCustomerInstrument(
  customerId: string,
  body: {
    kind: "cheque" | "promise";
    amount: number;
    recordedDate: string;
    dueDate: string;
    notes?: string;
    chequeNo?: string;
    bank?: string;
  },
) {
  invalidateReference("instruments-due");
  const { data } = await api.post<{ instrument: CustomerInstrument }>(
    `/customers/${customerId}/instruments`,
    body,
  );
  return data.instrument;
}

export type InstrumentFilter = {
  status?: CustomerInstrument["status"];
  kind?: CustomerInstrument["kind"];
  customer?: string;
  q?: string;
  dateFrom?: string;
  dateTo?: string;
};

/** All cheques and promises across every party — the cheque register. */
export async function listAllCustomerInstruments(params?: InstrumentFilter) {
  const { data } = await api.get<{ instruments: CustomerInstrument[] }>(
    "/customers/instruments",
    { params },
  );
  return data.instruments || [];
}

export async function updateCustomerInstrument(
  customerId: string,
  instrumentId: string,
  body: {
    kind?: "cheque" | "promise";
    amount?: number;
    recordedDate?: string;
    dueDate?: string;
    notes?: string;
    chequeNo?: string;
    bank?: string;
  },
) {
  invalidateReference("instruments-due");
  const { data } = await api.patch<{ instrument: CustomerInstrument }>(
    `/customers/${customerId}/instruments/${instrumentId}`,
    body,
  );
  return data.instrument;
}

export async function receiveCustomerInstrument(
  customerId: string,
  instrumentId: string,
  body: {
    amount?: number;
    receivedDate: string;
    method?: string;
    notes?: string;
    confirmDuplicate?: boolean;
  },
) {
  invalidateReference("instruments-due");
  const { data } = await api.post<{
    instrument: CustomerInstrument;
    payment: CustomerPayment;
    receivedNow: number;
    receivedAmount: number;
    remainingAmount: number;
    balance: number;
  }>(`/customers/${customerId}/instruments/${instrumentId}/receive`, body);
  return data;
}

export async function bounceCustomerInstrument(
  customerId: string,
  instrumentId: string,
  body: { bouncedDate?: string; notes?: string } = {},
) {
  invalidateReference("instruments-due");
  const { data } = await api.post<{ instrument: CustomerInstrument }>(
    `/customers/${customerId}/instruments/${instrumentId}/bounce`,
    body,
  );
  return data.instrument;
}

export async function transferCustomerInstrument(
  customerId: string,
  instrumentId: string,
  body: {
    supplierId: string;
    transferDate: string;
    notes?: string;
    confirmDuplicate?: boolean;
  },
) {
  invalidateReference("instruments-due");
  const { data } = await api.post<{
    instrument: CustomerInstrument;
    entry: { _id: string };
    balance: number;
  }>(`/customers/${customerId}/instruments/${instrumentId}/transfer`, body);
  return data;
}
export async function deleteCustomerInstrument(
  customerId: string,
  instrumentId: string,
) {
  invalidateReference("instruments-due");
  await api.delete(`/customers/${customerId}/instruments/${instrumentId}`);
}

export async function recordCustomerPayment(
  id: string,
  body: {
    amount: number;
    discountAmount?: number;
    paymentDate: string;
    method?: string;
    notes?: string;
    reference?: string;
    confirmDuplicate?: boolean;
  },
) {
  const { data } = await api.post<{
    payment: CustomerPayment;
    balance: number;
    previousPending: number;
    stats: {
      orderCount: number;
      totalSales: number;
      totalPaid: number;
      totalDue?: number;
      claimCredit?: number;
      creditHeld?: number;
    };
    discountApplied?: number;
  }>(`/customers/${id}/payments`, body);
  return data;
}

export async function listSalesmen(params?: { q?: string; active?: string }) {
  return cachedGet(referenceKey("salesmen", params), async () => {
    const { data } = await api.get<{ salesmen: Salesman[] }>("/salesmen", {
      params,
    });
    return data.salesmen;
  });
}

export async function getSalesman(id: string) {
  const { data } = await api.get<{ salesman: Salesman }>(`/salesmen/${id}`);
  return data.salesman;
}

export async function createSalesman(body: Partial<Salesman>) {
  // Writes change this list — drop the shared reference cache.
  invalidateReference("salesmen");
  const { data } = await api.post<{ salesman: Salesman }>("/salesmen", body);
  return data.salesman;
}

export async function updateSalesman(id: string, body: Partial<Salesman>) {
  // Writes change this list — drop the shared reference cache.
  invalidateReference("salesmen");
  const { data } = await api.patch<{ salesman: Salesman }>(
    `/salesmen/${id}`,
    body,
  );
  return data.salesman;
}

export async function paySalesman(
  id: string,
  body: {
    expenseDate: string;
    amount: number;
    notes?: string;
  },
) {
  const { data } = await api.post<{
    expense: BatchExpense;
    salesman: Salesman;
  }>(`/salesmen/${id}/pay`, body);
  return data;
}

export async function listSalesmanPayments(params?: {
  dateFrom?: string;
  dateTo?: string;
  salesmanId?: string;
}) {
  const { data } = await api.get<{ payments: BatchExpense[] }>(
    "/salesmen/payments",
    {
      params,
    },
  );
  return data.payments;
}

export type BuiltyPage = {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  hasMore: boolean;
  returned: number;
  all?: boolean;
};

export type ListBuiltiesParams = {
  q?: string;
  customer?: string;
  paymentStatus?: string;
  dateFrom?: string;
  dateTo?: string;
  page?: number;
  limit?: number;
  sortBy?: string;
  sortDir?: "asc" | "desc";
  /** Opt out of paging where a screen needs the whole range (day grouping, pickers). */
  all?: boolean;
};

/** Paginated builty list — rows plus the page metadata the server sends. */
export async function listBuiltiesPage(
  params?: ListBuiltiesParams,
  signal?: AbortSignal,
) {
  const { data } = await api.get<{ builties: BuiltyRow[]; page?: BuiltyPage }>(
    "/builty",
    {
      params,
      signal,
    },
  );
  return { rows: data.builties, page: data.page };
}

/** Rows only — for callers that do not page. */
export async function listBuilties(
  params?: ListBuiltiesParams,
  signal?: AbortSignal,
) {
  const { rows } = await listBuiltiesPage(params, signal);
  return rows;
}

export async function getBuilty(id: string) {
  const { data } = await api.get<{
    builty: Builty;
    summary: BuiltySummary;
    payments: CustomerPayment[];
    claims?: BuiltyClaim[];
  }>(`/builty/${id}`);
  return data;
}

export type BuiltyLineInput = {
  product: string;
  quantity: number;
  pricingMode: PricingMode;
  priceBasis?: PriceBasis;
  ratePerKg?: number;
  fixedAmount?: number;
  weightKg?: number;
};

export async function createBuilty(body: {
  builtyNo: string;
  billNo?: string;
  customer: string;
  builtyDate: string;
  warehouse?: string;
  items: BuiltyLineInput[];
  discountAmount?: number;
  amountPaid?: number;
  method?: string;
  notes?: string;
  confirmDuplicate?: boolean;
}) {
  const { data } = await api.post<{ builty: Builty; summary: BuiltySummary }>(
    "/builty",
    body,
  );
  return data;
}

export async function updateBuilty(
  id: string,
  body: Partial<{
    builtyNo: string;
    billNo: string;
    customer: string;
    builtyDate: string;
    warehouse: string;
    notes: string;
    items: BuiltyLineInput[];
    discountAmount: number;
    paymentStatus: "unpaid" | "partial" | "paid";
    amountPaid: number;
    paymentGiven: number;
    method: string;
    paymentDate: string;
    paymentNotes: string;
  }>,
) {
  const { data } = await api.patch<{
    builty: Builty;
    summary: BuiltySummary;
    payments: CustomerPayment[];
  }>(`/builty/${id}`, body);
  return data;
}

export async function recordBuiltyPayment(
  id: string,
  body: {
    amount: number;
    paymentDate: string;
    method?: string;
    notes?: string;
    reference?: string;
  },
) {
  const { data } = await api.post<{
    builty: Builty;
    summary: BuiltySummary;
    payments: CustomerPayment[];
  }>(`/builty/${id}/payments`, body);
  return data;
}

export async function updateBuiltyPayment(
  id: string,
  paymentId: string,
  body: {
    amount?: number;
    paymentDate?: string;
    method?: string;
    notes?: string;
    reference?: string;
  },
) {
  const { data } = await api.patch<{
    builty: Builty;
    summary: BuiltySummary;
    payments: CustomerPayment[];
  }>(`/builty/${id}/payments/${paymentId}`, body);
  return data;
}

export async function deleteBuiltyPayment(id: string, paymentId: string) {
  const { data } = await api.delete<{
    builty: Builty;
    summary: BuiltySummary;
    payments: CustomerPayment[];
  }>(`/builty/${id}/payments/${paymentId}`);
  return data;
}

export async function deleteBuilty(id: string) {
  await api.delete(`/builty/${id}`);
}

export async function getSalesReport(
  params?: {
    dateFrom?: string;
    dateTo?: string;
    groupId?: string;
    customerId?: string;
  },
  signal?: AbortSignal,
) {
  const { data } = await api.get<{ report: SalesReport }>("/builty/reports", {
    signal,
    params,
  });
  return data.report;
}

export function customerName(customer: Customer | string | null | undefined) {
  if (!customer) return "—";
  if (typeof customer === "string") return customer;
  return customer.name;
}

export function paymentStatusLabel(
  status: string | null | undefined,
  t: (key: "orders.unpaid" | "orders.partial" | "orders.paid") => string,
) {
  if (status === "paid") return t("orders.paid");
  if (status === "partial") return t("orders.partial");
  return t("orders.unpaid");
}

export function productName(product: BuiltyItem["product"] | null | undefined) {
  if (!product) return "—";
  if (typeof product === "string") return product;
  return product.name;
}
