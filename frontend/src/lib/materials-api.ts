import { api } from "@/lib/api";
import {
  cachedGet,
  invalidateReference,
  referenceKey,
} from "@/lib/reference-cache";
import { openDuplicateConfirm } from "@/lib/duplicate-confirm";
import { useLocaleStore } from "@/stores/locale-store";
import type {
  LedgerEntry,
  Purchase,
  PurchaseReport,
  StockSummary,
  Supplier,
} from "@/types/materials";

export function apiError(err: unknown, fallback: string) {
  if (err && typeof err === "object" && "response" in err) {
    const data = (err as { response?: { data?: { message?: string } } })
      .response?.data;
    return data?.message ?? fallback;
  }
  return fallback;
}

export function isSameDayDuplicate(err: unknown): boolean {
  if (!err || typeof err !== "object" || !("response" in err)) return false;
  const response = (
    err as {
      response?: {
        status?: number;
        data?: { code?: string; message?: string };
      };
    }
  ).response;
  if (response?.data?.code === "SAME_DAY_DUPLICATE") return true;
  if (
    response?.status === 409 &&
    /duplicate .* on the same day/i.test(response?.data?.message || "")
  ) {
    return true;
  }
  return false;
}

export function confirmSameDayDuplicate(err: unknown): Promise<boolean> {
  const raw = apiError(
    err,
    "Trying to create a duplicate entry on the same day.",
  );
  const message = raw
    .replace(/\s*Do you want to continue\??\s*$/i, "")
    .replace(/\s*OK\s*=\s*continue.*$/i, "")
    .trim();

  return openDuplicateConfirm(
    message || "Trying to create a duplicate entry on the same day.",
  );
}

export async function withSameDayConfirm<T>(
  run: (confirmDuplicate: boolean) => Promise<T>,
): Promise<
  { result: T; cancelled: false } | { result: null; cancelled: true }
> {
  try {
    return { result: await run(false), cancelled: false };
  } catch (err) {
    if (!isSameDayDuplicate(err)) throw err;
    if (!(await confirmSameDayDuplicate(err)))
      return { result: null, cancelled: true };
    return { result: await run(true), cancelled: false };
  }
}

export async function listSuppliers(params?: { q?: string; active?: string }) {
  return cachedGet(referenceKey("suppliers", params), async () => {
    const { data } = await api.get<{ suppliers: Supplier[] }>("/suppliers", {
      params,
    });
    return data.suppliers;
  });
}

export async function getSupplier(id: string) {
  const { data } = await api.get<{
    supplier: Supplier;
    balance: number;
    previousPending?: number;
    stats?: {
      purchaseCount: number;
      totalPurchases: number;
      totalPaid: number;
      totalDue: number;
      totalDiscount?: number;
      discountedPurchases?: number;
      totalKg?: number;
    };
  }>(`/suppliers/${id}`);
  return data;
}

export async function createSupplier(body: Partial<Supplier>) {
  // Writes change this list — drop the shared reference cache.
  invalidateReference("suppliers");
  const { data } = await api.post<{ supplier: Supplier }>("/suppliers", body);
  return data.supplier;
}

export async function updateSupplier(id: string, body: Partial<Supplier>) {
  // Writes change this list — drop the shared reference cache.
  invalidateReference("suppliers");
  const { data } = await api.patch<{ supplier: Supplier }>(
    `/suppliers/${id}`,
    body,
  );
  return data.supplier;
}

export async function deleteSupplier(id: string) {
  // Writes change this list — drop the shared reference cache.
  invalidateReference("suppliers");
  await api.delete(`/suppliers/${id}`);
}

export async function listPurchases(params?: {
  supplier?: string;
  dateFrom?: string;
  dateTo?: string;
  q?: string;
}) {
  const { data } = await api.get<{ purchases: Purchase[] }>("/purchases", {
    params,
  });
  return data.purchases;
}

export async function createPurchase(body: {
  supplier: string;
  materialType?: "scrap" | "daig";
  quantityKg: number;
  ratePerKg?: number;
  totalAmount?: number;
  freightAmount?: number;
  discountAmount?: number;
  discountBasis?: "total" | "per_kg";
  discountPerKg?: number;
  discountPercent?: number;
  discountType?: "cash" | "advance";
  discountNotes?: string;
  amountPaid?: number;
  vehicleNo?: string;
  purchaseDate: string;
  invoiceNo?: string;
  notes?: string;
  confirmDuplicate?: boolean;
}) {
  const { data } = await api.post<{ purchase: Purchase }>("/purchases", body);
  return data.purchase;
}

export async function updatePurchase(
  id: string,
  body: Partial<{
    supplier: string;
    materialType: "scrap" | "daig";
    quantityKg: number;
    ratePerKg: number;
    totalAmount: number;
    freightAmount: number;
    discountAmount?: number;
    discountBasis?: "total" | "per_kg";
    discountPerKg?: number;
    discountPercent?: number;
    discountType?: "cash" | "advance";
    discountNotes?: string;
    amountPaid: number;
    vehicleNo: string;
    purchaseDate: string;
    invoiceNo: string;
    notes: string;
  }>,
) {
  const { data } = await api.patch<{ purchase: Purchase }>(
    `/purchases/${id}`,
    body,
  );
  return data.purchase;
}

export async function deletePurchase(id: string) {
  await api.delete(`/purchases/${id}`);
}

export async function getStock() {
  const { data } = await api.get<{ stock: StockSummary }>("/inventory/stock");
  return data.stock;
}

export async function getPurchaseReport(
  params?: {
    dateFrom?: string;
    dateTo?: string;
    supplier?: string;
  },
  signal?: AbortSignal,
) {
  const { data } = await api.get<{ report: PurchaseReport }>(
    "/purchases/reports",
    { signal, params },
  );
  return data.report;
}

export async function getLedger(supplierId: string) {
  const { data } = await api.get<{ entries: LedgerEntry[]; balance: number }>(
    `/suppliers/${supplierId}/ledger`,
  );
  return data;
}

export async function getAllSupplierLedger() {
  const { data } = await api.get<{ entries: LedgerEntry[] }>(
    "/suppliers/ledger/all",
  );
  return data.entries;
}

export async function recordPayment(
  supplierId: string,
  body: {
    amount: number;
    entryDate?: string;
    notes?: string;
    method?: "cash" | "cheque" | "online" | "bank" | "other";
    sourceInstrument?: string;
    sourceParty?: string;
    purchaseId?: string;
    appliesTo?: string;
    confirmDuplicate?: boolean;
  },
) {
  const { data } = await api.post<{ entry: LedgerEntry; balance: number }>(
    `/suppliers/${supplierId}/ledger/payments`,
    body,
  );
  return data;
}

export async function updateLedgerEntry(
  supplierId: string,
  entryId: string,
  body: Partial<{ amount: number; entryDate: string; notes: string }>,
) {
  const { data } = await api.patch<{ entry: LedgerEntry; balance: number }>(
    `/suppliers/${supplierId}/ledger/${entryId}`,
    body,
  );
  return data;
}

export async function deleteLedgerEntry(supplierId: string, entryId: string) {
  const { data } = await api.delete<{ balance: number }>(
    `/suppliers/${supplierId}/ledger/${entryId}`,
  );
  return data;
}

export async function recordAdjustment(
  supplierId: string,
  body: { amount: number; entryDate?: string; notes?: string },
) {
  const { data } = await api.post<{ entry: LedgerEntry; balance: number }>(
    `/suppliers/${supplierId}/ledger/adjustments`,
    body,
  );
  return data;
}

export function formatMoney(n: number) {
  return new Intl.NumberFormat(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n);
}

export function formatKg(n: number) {
  return new Intl.NumberFormat(undefined, {
    minimumFractionDigits: 0,
    maximumFractionDigits: 3,
  }).format(n);
}

/**
 * Compact display date, e.g. "Nov 15, 26".
 *
 * A 2-digit year keeps dense ledger tables on one line. With the low-vision
 * font floor in globals.css a monospace "Nov 15, 2026" needs ~165px, which
 * overflowed the date column and collided with the next one.
 */
export function formatDate(value: string) {
  return new Date(value).toLocaleDateString(undefined, {
    year: "2-digit",
    month: "short",
    day: "numeric",
  });
}

/** For ledger rows: the year is left out when it is the current one. */
export function formatLedgerDate(value: string) {
  const date = new Date(value);
  return date.toLocaleDateString(undefined, {
    year:
      date.getFullYear() === new Date().getFullYear() ? undefined : "2-digit",
    month: "short",
    day: "numeric",
  });
}

export function supplierName(supplier: Purchase["supplier"]) {
  if (!supplier) return "—";
  if (typeof supplier === "string") return supplier;
  const isUrdu = useLocaleStore.getState().locale === "ur";
  if (isUrdu && supplier.nameUr?.trim()) return supplier.nameUr.trim();
  return supplier.name;
}
