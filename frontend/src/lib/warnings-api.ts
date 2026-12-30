import { api } from "@/lib/api";

export type WarningItem = {
  key: string;
  name: string;
  note?: string;
  date?: string;
  otherDate?: string;
  amount?: number;
  /** What the party's ledger holds, when it differs from the order. */
  other?: number;
  price?: number;
  usual?: number;
  quantity?: number;
  unit?: string;
  missing?: "both" | "credit" | "stock";
  href?: string;
  /** Both orders of a possible duplicate. */
  orders?: Array<{ id: string; no: string; date: string }>;
  /** Present on odd-looking entries, which can be marked correct. */
  ref?: string;
};

export type WarningCheckId =
  | "missingElectricity"
  | "negativeStock"
  | "incompleteClaims"
  | "deletedParty"
  | "chequeOneSided"
  | "orderLedger"
  | "salePrices"
  | "purchasePrices"
  | "duplicateOrders"
  | "duplicatePayments"
  | "duplicatePurchases"
  | "duplicateExpenses"
  | "futureDates";

export type WarningCheck = {
  id: WarningCheckId;
  /** `error` is definitely wrong; `check` only looks odd. */
  level: "error" | "check";
  items: WarningItem[];
};

export type WarningsReport = {
  today: string;
  errors: number;
  toCheck: number;
  checks: WarningCheck[];
  hidden: Array<WarningItem & { checkId: WarningCheckId }>;
};

export async function getWarnings(signal?: AbortSignal) {
  const { data } = await api.get<{ report: WarningsReport }>("/warnings", { signal });
  return data.report;
}

export async function setWarningHidden(ref: string, hidden: boolean) {
  await api.post(hidden ? "/warnings/hide" : "/warnings/unhide", { ref });
}

/** Gives a deleted party's payment to a party that still exists. */
export async function moveDeletedPartyPayment(paymentId: string, customer: string) {
  await api.post(`/warnings/payments/${paymentId}/move`, { customer });
}

export async function removeDeletedPartyPayment(paymentId: string) {
  await api.delete(`/warnings/payments/${paymentId}`);
}

/** Works even when the order shows as paid; the money stays on the party's account. */
export async function removeDuplicateOrder(orderId: string) {
  await api.delete(`/warnings/duplicate-orders/${orderId}`);
}
