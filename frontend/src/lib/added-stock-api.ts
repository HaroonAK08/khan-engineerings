import { api } from "@/lib/api";

export type AddedStock = {
  _id: string;
  movementDate: string;
  quantity: number;
  notes: string;
  product: { _id: string; name: string } | null;
};

export type AddedStockInput = { product: string; quantity: number; date: string; notes?: string };

export async function listAddedStock() {
  const { data } = await api.get<{ entries: AddedStock[] }>("/inventory/added");
  return data.entries;
}

export async function saveAddedStock(body: AddedStockInput, id?: string | null) {
  if (id) await api.patch(`/inventory/added/${id}`, body);
  else await api.post("/inventory/added", body);
}

export async function deleteAddedStock(id: string) {
  await api.delete(`/inventory/added/${id}`);
}
