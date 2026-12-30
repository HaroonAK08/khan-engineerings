"use client";

import { useCallback, useEffect, useMemo, useState, useRef } from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  ArrowRightLeft,
  Check,
  Loader2,
  Pencil,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import {
  apiError,
  formatDate,
  formatMoney,
  listSuppliers,
  withSameDayConfirm,
} from "@/lib/materials-api";
import {
  createCustomerInstrument,
  deleteCustomerInstrument,
  listAllCustomerInstruments,
  listCustomers,
  receiveCustomerInstrument,
  bounceCustomerInstrument,
  transferCustomerInstrument,
  updateCustomerInstrument,
  type Customer,
  type CustomerInstrument,
} from "@/lib/sales-api";
import type { Supplier } from "@/types/materials";
import { confirmAction } from "@/lib/confirm-action";
import { calendarDay, thisMonthRange, todayInput } from "@/lib/date-range";
import { instrumentIsDue, instrumentIsOverdue } from "@/lib/party-instruments";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { HorizontalScroll } from "@/components/ui/horizontal-scroll";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

type StatusTab = "pending" | "due" | "transferred" | "received" | "bounced" | "all";

const TABS: Array<{ id: StatusTab; label: string }> = [
  { id: "pending", label: "In hand" },
  { id: "due", label: "Due now" },
  { id: "transferred", label: "Given to suppliers" },
  { id: "bounced", label: "Bounced" },
  { id: "received", label: "Received" },
  { id: "all", label: "All" },
];

type KindFilter = "" | "cheque" | "promise";

const KINDS: Array<{ id: KindFilter; label: string }> = [
  { id: "", label: "Cheques & promises" },
  { id: "cheque", label: "Cheques only" },
  { id: "promise", label: "Promises only" },
];

type DateField = "dueDate" | "recordedDate" | "settledDate";

const DATE_FIELDS: Array<{ id: DateField; label: string }> = [
  { id: "dueDate", label: "Cheque date (due)" },
  { id: "recordedDate", label: "Date recorded" },
  { id: "settledDate", label: "Date received / given" },
];

const SELECT_CLASS =
  "h-10 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm dark:bg-input/30";

const PAKISTANI_BANKS = [
  "Meezan Bank",
  "HBL",
  "UBL",
  "MCB Bank",
  "Bank Alfalah",
  "Allied Bank",
  "National Bank of Pakistan",
  "Faysal Bank",
  "Askari Bank",
  "Bank of Punjab",
  "JS Bank",
  "Standard Chartered Pakistan",
  "Soneri Bank",
  "Habib Metropolitan Bank",
  "Other",
];

function roundMoney(n: number) {
  return Math.round(n * 100) / 100;
}

function remainingOf(i: CustomerInstrument) {
  return roundMoney(Math.max(0, (i.amount || 0) - (i.receivedAmount || 0)));
}

function receivedOf(i: CustomerInstrument) {
  // Cheques received before partial receipts existed have no receivedAmount
  // saved; "received" always means the full amount came in.
  if (i.status === "received") return roundMoney(i.receivedAmount || i.amount || 0);
  return roundMoney(Math.min(i.amount || 0, i.receivedAmount || 0));
}

/** YYYY-MM-DD of the chosen date, or "" when the cheque has no such date yet. */
function dayOf(i: CustomerInstrument, field: DateField) {
  if (field === "settledDate") {
    return calendarDay(
      i.status === "transferred" ? i.transfer?.transferDate : i.receivedDate,
    );
  }
  return calendarDay(i[field]);
}

function customerOf(i: CustomerInstrument) {
  if (typeof i.customer === "string") return { id: i.customer, name: "—" };
  return { id: i.customer._id, name: i.customer.name };
}

function supplierOf(i: CustomerInstrument) {
  const s = i.transfer?.supplier;
  if (!s) return null;
  if (typeof s === "string") return { id: s, name: "Supplier" };
  return { id: s._id, name: s.name };
}

function StatusBadge({ instrument }: { instrument: CustomerInstrument }) {
  if (instrument.status === "pending") {
    if (instrumentIsOverdue(instrument.dueDate)) {
      return <Badge variant="destructive">Overdue</Badge>;
    }
    if (instrumentIsDue(instrument.dueDate)) {
      return (
        <Badge className="bg-amber-500 text-white hover:bg-amber-500">
          Due today
        </Badge>
      );
    }
    return <Badge variant="outline">Pending</Badge>;
  }
  if (instrument.status === "transferred") {
    return (
      <Badge className="bg-sky-600 text-white hover:bg-sky-600">
        Transferred
      </Badge>
    );
  }
  if (instrument.status === "received") {
    return (
      <Badge className="bg-emerald-600 text-white hover:bg-emerald-600">
        Received
      </Badge>
    );
  }
  if (instrument.status === "bounced") {
    return <Badge variant="destructive">Bounced</Badge>;
  }
  return (
    <Badge variant="secondary" className="capitalize">
      {instrument.status}
    </Badge>
  );
}

type FormState = {
  customerId: string;
  kind: "cheque" | "promise";
  chequeNo: string;
  bank: string;
  amount: string;
  recordedDate: string;
  dueDate: string;
  notes: string;
};

function emptyForm(): FormState {
  return {
    customerId: "",
    kind: "cheque",
    chequeNo: "",
    bank: "",
    amount: "",
    recordedDate: todayInput(),
    dueDate: todayInput(),
    notes: "",
  };
}

export default function ChequesPage() {
  const [instruments, setInstruments] = useState<CustomerInstrument[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [loading, setLoading] = useState(true);

  const [tab, setTab] = useState<StatusTab>("pending");
  const [kindFilter, setKindFilter] = useState<KindFilter>("");
  const [partyFilter, setPartyFilter] = useState("");
  const [partyFilterSearch, setPartyFilterSearch] = useState("");
  const [partyFilterOpen, setPartyFilterOpen] = useState(false);
  const [search, setSearch] = useState("");
  // Local, and "all dates" by default: the shared range defaults to this month,
  // which would hide overdue cheques from earlier months.
  const [dateField, setDateField] = useState<DateField>("dueDate");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<CustomerInstrument | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [partySearch, setPartySearch] = useState("");
  const [partyPickerOpen, setPartyPickerOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pendingRows, setPendingRows] = useState<FormState[]>([]);
  const addFormRef = useRef<HTMLDivElement>(null);

  const [receiving, setReceiving] = useState<CustomerInstrument | null>(null);
  const [receiveDate, setReceiveDate] = useState(todayInput());
  const [receiveAmount, setReceiveAmount] = useState("");
  const [receiveMethod, setReceiveMethod] = useState("cheque");
  const [receiveBusy, setReceiveBusy] = useState(false);

  const [transferring, setTransferring] = useState<CustomerInstrument | null>(
    null,
  );
  const [transferSupplier, setTransferSupplier] = useState("");
  const [transferDate, setTransferDate] = useState(todayInput());
  const [transferNotes, setTransferNotes] = useState("");
  const [transferBusy, setTransferBusy] = useState(false);

  const load = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true);
    try {
      const [rows, parties, sups] = await Promise.all([
        listAllCustomerInstruments(),
        listCustomers({ active: "true" }),
        listSuppliers({ active: "true" }),
      ]);
      setInstruments(rows);
      setCustomers(parties);
      setSuppliers(sups);
    } catch (err) {
      toast.error(apiError(err, "Could not load cheques."));
    } finally {
      if (!opts?.silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** Summary is over the kind/party/date filters but ignores the status tab. */
  const scoped = useMemo(
    () =>
      instruments.filter((i) => {
        if (kindFilter && i.kind !== kindFilter) return false;
        if (partyFilter && customerOf(i).id !== partyFilter) return false;
        if (!dateFrom && !dateTo) return true;
        const day = dayOf(i, dateField);
        return (
          Boolean(day) &&
          (!dateFrom || day >= dateFrom) &&
          (!dateTo || day <= dateTo)
        );
      }),
    [instruments, kindFilter, partyFilter, dateField, dateFrom, dateTo],
  );

  const summary = useMemo(() => {
    const sumRemaining = (list: CustomerInstrument[]) =>
      roundMoney(list.reduce((s, i) => s + remainingOf(i), 0));
    const sumReceived = (list: CustomerInstrument[]) =>
      roundMoney(list.reduce((s, i) => s + receivedOf(i), 0));
    const sumOriginal = (list: CustomerInstrument[]) =>
      roundMoney(list.reduce((s, i) => s + (i.amount || 0), 0));
    const pending = scoped.filter((i) => i.status === "pending");
    const due = pending.filter((i) => instrumentIsDue(i.dueDate));
    const transferred = scoped.filter((i) => i.status === "transferred");
    const bounced = scoped.filter((i) => i.status === "bounced");
    const received = scoped.filter((i) => i.status === "received");
    return {
      all: { count: scoped.length, total: sumOriginal(scoped) },
      partReceived: sumReceived(pending),
      pending: { count: pending.length, total: sumRemaining(pending) },
      due: { count: due.length, total: sumRemaining(due) },
      transferred: {
        count: transferred.length,
        total: sumOriginal(transferred),
      },
      bounced: { count: bounced.length, total: sumOriginal(bounced) },
      received: { count: received.length, total: sumReceived(received) },
    };
  }, [scoped]);

  const rows = useMemo(() => {
    const term = search.trim().toLowerCase();
    return scoped
      .filter((i) => {
        if (tab === "all") return true;
        if (tab === "due")
          return i.status === "pending" && instrumentIsDue(i.dueDate);
        return i.status === tab;
      })
      .filter((i) => {
        if (!term) return true;
        const hay = [
          customerOf(i).name,
          i.chequeNo || "",
          i.bank || "",
          i.notes || "",
          supplierOf(i)?.name || "",
          String(i.amount),
        ]
          .join(" ")
          .toLowerCase();
        return hay.includes(term);
      });
  }, [scoped, tab, search]);

  const rowsTotal = useMemo(
    () =>
      roundMoney(
        rows.reduce(
          (s, i) =>
            s +
            (i.status === "pending"
              ? remainingOf(i)
              : i.status === "received"
                ? receivedOf(i)
                : i.amount || 0),
          0,
        ),
      ),
    [rows],
  );

  const filteredPartyOptions = useMemo(() => {
    const term = partySearch.trim().toLowerCase();
    if (!term) return customers;
    return customers.filter((c) =>
      [c.name, c.phone].filter(Boolean).join(" ").toLowerCase().includes(term),
    );
  }, [customers, partySearch]);

  const filteredPartyFilterOptions = useMemo(() => {
    const term = partyFilterSearch.trim().toLowerCase();
    if (!term) return customers;
    return customers.filter((c) =>
      [c.name, c.phone].filter(Boolean).join(" ").toLowerCase().includes(term),
    );
  }, [customers, partyFilterSearch]);

  function selectedPartyName() {
    return (
      customers.find((c) => c._id === form.customerId)?.name || "Select party"
    );
  }
  function selectedFilterPartyName() {
    return customers.find((c) => c._id === partyFilter)?.name || "All parties";
  }
  function openAdd() {
    setEditing(null);
    setPendingRows([]);
    setPartySearch("");
    setPartyPickerOpen(false);
    setForm({ ...emptyForm(), customerId: partyFilter });
    setFormOpen(true);
    window.setTimeout(() => {
      addFormRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    }, 50);
  }

  function openEdit(i: CustomerInstrument) {
    setEditing(i);
    setPartySearch("");
    setPartyPickerOpen(false);
    setForm({
      customerId: customerOf(i).id,
      kind: i.kind,
      chequeNo: i.chequeNo || "",
      bank: i.bank || "",
      amount: String(i.amount),
      recordedDate: calendarDay(i.recordedDate) || todayInput(),
      dueDate: calendarDay(i.dueDate) || todayInput(),
      notes: i.notes || "",
    });
    setFormOpen(true);
  }

  function duplicateKey(row: FormState) {
    const party = row.customerId;
    if (row.kind === "cheque") {
      const number = row.chequeNo.trim().toLowerCase();
      return number ? `cheque|${party}|${number}` : "";
    }
    return `promise|${party}|${Number(row.amount) || 0}|${row.dueDate}`;
  }

  function validateFormRow(row: FormState) {
    const amount = Number(row.amount);
    if (!row.customerId) return "Select a party.";
    if (!Number.isFinite(amount) || amount <= 0)
      return "Enter an amount greater than 0.";
    if (!row.dueDate) return "Pick the cheque or promise due date.";
    return "";
  }

  function duplicateWarning(rows: FormState[]) {
    const keys = new Set<string>();
    for (const row of rows) {
      const key = duplicateKey(row);
      if (key && keys.has(key))
        return "Duplicate cheque/promise in the entries you are adding.";
      if (key) keys.add(key);
      const partyRows = instruments.filter(
        (i) => customerOf(i).id === row.customerId,
      );
      const duplicate = partyRows.some((i) =>
        row.kind === "cheque"
          ? Boolean(row.chequeNo.trim()) &&
            i.kind === "cheque" &&
            (i.chequeNo || "").trim().toLowerCase() ===
              row.chequeNo.trim().toLowerCase()
          : i.kind === "promise" &&
            i.amount === Number(row.amount) &&
            calendarDay(i.dueDate) === row.dueDate,
      );
      if (duplicate) return `This ${row.kind} already exists for this party.`;
    }
    return "";
  }

  async function saveForm(addAnother = false) {
    if (editing) {
      const error = validateFormRow(form);
      if (error) {
        toast.error(error);
        return;
      }
      const amount = Number(form.amount);
      setSaving(true);
      try {
        await updateCustomerInstrument(customerOf(editing).id, editing._id, {
          kind: form.kind,
          amount,
          recordedDate: form.recordedDate || todayInput(),
          dueDate: form.dueDate,
          notes: form.notes.trim() || undefined,
          chequeNo: form.kind === "cheque" ? form.chequeNo.trim() : "",
          bank: form.kind === "cheque" ? form.bank.trim() : "",
        });
        toast.success("Cheque updated.");
        setFormOpen(false);
        await load({ silent: true });
      } catch (err) {
        toast.error(apiError(err, "Could not save cheque."));
      } finally {
        setSaving(false);
      }
      return;
    }

    const currentError = validateFormRow(form);
    const rows =
      currentError && pendingRows.length > 0
        ? pendingRows
        : [...pendingRows, form];
    if (currentError && pendingRows.length === 0) {
      toast.error(currentError);
      return;
    }
    const duplicate = duplicateWarning(rows);
    if (duplicate) {
      toast.warning(duplicate);
      return;
    }
    if (addAnother) {
      if (currentError) {
        toast.error(currentError);
        return;
      }
      setPendingRows(rows);
      const partyId = form.customerId;
      setForm({ ...emptyForm(), customerId: partyId });
      setPartySearch("");
      setPartyPickerOpen(false);
      return;
    }
    setSaving(true);
    try {
      for (const row of rows) {
        await createCustomerInstrument(row.customerId, {
          kind: row.kind,
          amount: Number(row.amount),
          recordedDate: row.recordedDate || todayInput(),
          dueDate: row.dueDate,
          notes: row.notes.trim() || undefined,
          chequeNo: row.kind === "cheque" ? row.chequeNo.trim() : "",
          bank: row.kind === "cheque" ? row.bank.trim() : "",
        });
      }
      toast.success(
        `${rows.length} cheque${rows.length === 1 ? "" : "s"}/promise${rows.length === 1 ? "" : "s"} saved.`,
      );
      setPendingRows([]);
      setFormOpen(false);
      await load({ silent: true });
    } catch (err) {
      toast.error(apiError(err, "Could not save cheque entries."));
    } finally {
      setSaving(false);
    }
  }

  async function removeRow(i: CustomerInstrument) {
    if (
      !(await confirmAction({
        title: "Delete this cheque? This cannot be undone.",
      }))
    ) {
      return;
    }
    try {
      await deleteCustomerInstrument(customerOf(i).id, i._id);
      toast.success("Cheque deleted.");
      await load({ silent: true });
    } catch (err) {
      toast.error(apiError(err, "Could not delete cheque."));
    }
  }

  function openReceive(i: CustomerInstrument) {
    setReceiving(i);
    setReceiveDate(todayInput());
    setReceiveAmount("");
    setReceiveMethod(i.kind === "cheque" ? "cheque" : "cash");
  }

  async function receiveNow() {
    if (!receiving || !receiveDate) return;
    setReceiveBusy(true);
    try {
      const { cancelled } = await withSameDayConfirm((confirmDuplicate) =>
        receiveCustomerInstrument(customerOf(receiving).id, receiving._id, {
          amount: receiveAmount ? Number(receiveAmount) : undefined,
          receivedDate: receiveDate,
          method: receiveMethod,
          confirmDuplicate,
        }),
      );
      if (cancelled) return;
      toast.success("Marked as received — party balance updated.");
      setReceiving(null);
      await load({ silent: true });
    } catch (err) {
      toast.error(apiError(err, "Could not receive cheque."));
    } finally {
      setReceiveBusy(false);
    }
  }

  function openTransfer(i: CustomerInstrument) {
    setTransferring(i);
    setTransferSupplier("");
    setTransferDate(todayInput());
    setTransferNotes("");
  }

  async function transferNow() {
    if (!transferring) return;
    if (!transferSupplier || !transferDate) {
      toast.error("Select a supplier and transfer date.");
      return;
    }
    setTransferBusy(true);
    try {
      const { cancelled } = await withSameDayConfirm((confirmDuplicate) =>
        transferCustomerInstrument(
          customerOf(transferring).id,
          transferring._id,
          {
            supplierId: transferSupplier,
            transferDate,
            notes: transferNotes.trim() || undefined,
            confirmDuplicate,
          },
        ),
      );
      if (cancelled) return;
      toast.success("Cheque transferred — party and supplier balances updated.");
      setTransferring(null);
      await load({ silent: true });
    } catch (err) {
      toast.error(apiError(err, "Could not transfer cheque."));
    } finally {
      setTransferBusy(false);
    }
  }

  async function bounceNow(i: CustomerInstrument) {
    const supplier = supplierOf(i);
    const ok = window.confirm(
      `Mark this cheque bounced? ${formatMoney(i.amount)} will be owed again by the party ` +
        `and owed again to ${supplier ? supplier.name : "the supplier"}, because the bank ` +
        "refused it. The cheque moves to Bounced.",
    );
    if (!ok) return;
    try {
      await bounceCustomerInstrument(customerOf(i).id, i._id, {
        bouncedDate: todayInput(),
      });
      toast.success("Cheque bounced — party and supplier balances reversed.");
      await load({ silent: true });
    } catch (err) {
      toast.error(apiError(err, "Could not transfer cheque."));
    } finally {
      setTransferBusy(false);
    }
  }

  const itemWord =
    kindFilter === "cheque"
      ? "cheque"
      : kindFilter === "promise"
        ? "promise"
        : "entry";
  const countLabel = (n: number) =>
    `${n} ${n === 1 ? itemWord : itemWord === "entry" ? "entries" : `${itemWord}s`}`;

  const today = todayInput();
  const month = thisMonthRange();
  const isAllDates = !dateFrom && !dateTo;
  const isToday = dateFrom === today && dateTo === today;
  const isThisMonth = dateFrom === month.from && dateTo === month.to;
  const setRange = (from: string, to: string) => {
    setDateFrom(from);
    setDateTo(to);
  };
  const periodLabel = isAllDates
    ? "All dates"
    : `${DATE_FIELDS.find((f) => f.id === dateField)?.label}: ${
        dateFrom ? formatDate(dateFrom) : "start"
      } – ${dateTo ? formatDate(dateTo) : "onwards"}`;

  const cards = [
    {
      id: "pending" as const,
      label: "In hand",
      hint:
        summary.partReceived > 0
          ? `Still to collect. ${formatMoney(summary.partReceived)} already part-received.`
          : "Not received or given to a supplier yet",
      ...summary.pending,
      tone: "",
    },
    {
      id: "due" as const,
      label: "Due now",
      hint: "Part of In hand: date is today or has passed",
      ...summary.due,
      tone: summary.due.count > 0 ? "text-amber-700 dark:text-amber-400" : "",
    },
    {
      id: "received" as const,
      label: "Received",
      hint: "Full amount added to the party account",
      ...summary.received,
      tone: "text-emerald-700 dark:text-emerald-400",
    },
    {
      id: "transferred" as const,
      label: "Given to suppliers",
      hint: "Cheques passed on to pay a supplier",
      ...summary.transferred,
      tone: "text-sky-700 dark:text-sky-400",
    },
    {
      id: "bounced" as const,
      label: "Bounced",
      hint: "Bank refused them. Not counted as paid to the supplier",
      ...summary.bounced,
      tone: "text-destructive",
    },
  ];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-nameplate text-xl">Cheques & promises</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Cheques and payment promises from parties. Receive them into the
            party account, or give a cheque to a supplier.
          </p>
        </div>
        <Button type="button" size="lg" className="gap-2" onClick={openAdd}>
          <Plus className="size-5" />
          Add cheque
        </Button>
      </div>

      <div
        role="group"
        aria-label="Show cheques or promises"
        className="grid gap-2 sm:grid-cols-3"
      >
        {KINDS.map((k) => (
          <Button
            key={k.id}
            type="button"
            size="lg"
            className="h-12"
            variant={kindFilter === k.id ? "default" : "outline"}
            aria-pressed={kindFilter === k.id}
            onClick={() => setKindFilter(k.id)}
          >
            {k.label}
          </Button>
        ))}
      </div>

      <div className="grid gap-3">
        <button
          type="button"
          aria-pressed={tab === "all"}
          onClick={() => setTab("all")}
          className={`flex flex-wrap items-center justify-between gap-x-6 gap-y-1 rounded-xl border bg-card p-4 text-start transition-colors hover:bg-muted/50 ${
            tab === "all"
              ? "border-primary ring-2 ring-primary/30"
              : "border-border"
          }`}
        >
          <span>
            <span className="block text-base font-semibold">
              Total · {countLabel(summary.all.count)}
            </span>
            <span className="block text-sm text-muted-foreground">
              {periodLabel}
            </span>
          </span>
          <span className="font-data text-2xl font-semibold whitespace-nowrap text-primary">
            {formatMoney(summary.all.total)}
          </span>
        </button>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {cards.map((c) => (
            <button
              key={c.id}
              type="button"
              aria-pressed={tab === c.id}
              onClick={() => setTab(c.id)}
              className={`flex flex-col items-start rounded-xl border bg-card p-4 text-start transition-colors hover:bg-muted/50 ${
                tab === c.id
                  ? "border-primary ring-2 ring-primary/30"
                  : "border-border"
              }`}
            >
              <span className="text-base font-semibold">{c.label}</span>
              <span
                className={`font-data mt-1 text-xl font-semibold whitespace-nowrap ${c.tone}`}
              >
                {formatMoney(c.total)}
              </span>
              <span className="text-sm font-medium">{countLabel(c.count)}</span>
              <span className="mt-1 text-xs text-muted-foreground">
                {c.hint}
              </span>
            </button>
          ))}
        </div>
      </div>

      <Card>
        <CardContent className="flex flex-col gap-4 p-4">
          <div className="flex flex-wrap gap-2">
            {TABS.map((t) => (
              <Button
                key={t.id}
                type="button"
                size="sm"
                variant={tab === t.id ? "default" : "outline"}
                onClick={() => setTab(t.id)}
              >
                {t.label} ({summary[t.id].count})
              </Button>
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label>Search</Label>
              <div className="relative">
                <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Party, cheque no, bank, amount…"
                  className="h-10 ps-9"
                />
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label>Party</Label>
              <div className="relative">
                <button
                  type="button"
                  className={`${SELECT_CLASS} flex items-center justify-between text-start`}
                  onClick={() => setPartyFilterOpen((open) => !open)}
                >
                  <span
                    className={
                      partyFilter ? "text-foreground" : "text-muted-foreground"
                    }
                  >
                    {selectedFilterPartyName()}
                  </span>
                  <span className="text-muted-foreground">⌄</span>
                </button>
                {partyFilterOpen ? (
                  <div className="absolute inset-x-0 top-full z-50 mt-1 overflow-hidden rounded-lg border border-border bg-popover p-2 shadow-lg">
                    <Input
                      autoFocus
                      value={partyFilterSearch}
                      onChange={(e) => setPartyFilterSearch(e.target.value)}
                      placeholder="Type to search party…"
                      className="mb-2 h-9"
                    />
                    <div className="max-h-56 overflow-y-auto">
                      <button
                        type="button"
                        className={`block w-full rounded-md px-2 py-2 text-start text-sm hover:bg-muted ${!partyFilter ? "bg-muted font-medium" : ""}`}
                        onClick={() => {
                          setPartyFilter("");
                          setPartyFilterSearch("");
                          setPartyFilterOpen(false);
                        }}
                      >
                        All parties
                      </button>
                      {filteredPartyFilterOptions.map((c) => (
                        <button
                          key={c._id}
                          type="button"
                          className={`block w-full rounded-md px-2 py-2 text-start text-sm hover:bg-muted ${partyFilter === c._id ? "bg-muted font-medium" : ""}`}
                          onClick={() => {
                            setPartyFilter(c._id);
                            setPartyFilterSearch("");
                            setPartyFilterOpen(false);
                          }}
                        >
                          {c.name}
                          {c.phone ? (
                            <span className="ms-2 text-xs text-muted-foreground">
                              {c.phone}
                            </span>
                          ) : null}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="cheque-date-field">Filter by date</Label>
              <select
                id="cheque-date-field"
                className={SELECT_CLASS}
                value={dateField}
                onChange={(e) => setDateField(e.target.value as DateField)}
              >
                {DATE_FIELDS.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="cheque-date-from">From</Label>
              <Input
                id="cheque-date-from"
                type="date"
                className="h-10 w-auto"
                value={dateFrom}
                max={dateTo || undefined}
                onChange={(e) => setDateFrom(e.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="cheque-date-to">To</Label>
              <Input
                id="cheque-date-to"
                type="date"
                className="h-10 w-auto"
                value={dateTo}
                min={dateFrom || undefined}
                onChange={(e) => setDateTo(e.target.value)}
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant={isAllDates ? "default" : "outline"}
                onClick={() => setRange("", "")}
              >
                All dates
              </Button>
              <Button
                type="button"
                variant={isToday ? "default" : "outline"}
                onClick={() => setRange(today, today)}
              >
                Today
              </Button>
              <Button
                type="button"
                variant={isThisMonth ? "default" : "outline"}
                onClick={() => setRange(month.from, month.to)}
              >
                This month
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {loading ? (
        <div className="flex justify-center py-16">
          <Loader2 className="size-7 animate-spin text-primary" />
        </div>
      ) : rows.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-14 text-center">
            <p className="text-sm text-muted-foreground">
              No cheques match these filters.
            </p>
            <Button
              type="button"
              variant="outline"
              className="gap-2"
              onClick={openAdd}
            >
              <Plus className="size-4" />
              Add cheque
            </Button>
          </CardContent>
        </Card>
      ) : (
        <Card className="min-w-0 overflow-clip py-0">
          <CardContent className="p-0">
            <HorizontalScroll>
              <Table containerClassName="overflow-visible">
                <TableHeader>
                  <TableRow>
                    <TableHead>Cheque date</TableHead>
                    <TableHead>Party</TableHead>
                    <TableHead>Cheque no / bank</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="min-w-[12rem]">Where it went</TableHead>
                    <TableHead className="text-end">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((i) => {
                    const party = customerOf(i);
                    const supplier = supplierOf(i);
                    const pending = i.status === "pending";
                    return (
                      <TableRow
                        key={i._id}
                        className={
                          pending && instrumentIsDue(i.dueDate)
                            ? "bg-amber-50 dark:bg-amber-950/30"
                            : undefined
                        }
                      >
                        <TableCell className="font-data whitespace-nowrap">
                          {formatDate(i.dueDate)}
                          <span className="block text-[11px] text-muted-foreground">
                            Recorded {formatDate(i.recordedDate)}
                          </span>
                        </TableCell>
                        <TableCell className="font-medium">
                          <Link
                            href={`/dashboard/party/customers/${party.id}`}
                            className="hover:underline"
                          >
                            {party.name}
                          </Link>
                          {i.kind === "promise" ? (
                            <span className="block text-[11px] text-muted-foreground">
                              Promise
                            </span>
                          ) : null}
                        </TableCell>
                        <TableCell className="text-sm">
                          <span className="font-data">{i.chequeNo || "—"}</span>
                          {i.bank ? (
                            <span className="block text-xs text-muted-foreground">
                              {i.bank}
                            </span>
                          ) : null}
                        </TableCell>
                        <TableCell className="font-data text-right font-semibold whitespace-nowrap">
                          {formatMoney(
                            i.status === "pending"
                              ? remainingOf(i)
                              : i.status === "received"
                                ? receivedOf(i)
                                : i.amount,
                          )}
                          {i.receivedAmount ? (
                            <span className="block text-[11px] font-normal text-muted-foreground">
                              {formatMoney(receivedOf(i))} received
                              <br />
                              {formatMoney(remainingOf(i))} left
                            </span>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          <StatusBadge instrument={i} />
                        </TableCell>
                        <TableCell className="text-sm whitespace-normal">
                          {i.status === "transferred" && supplier ? (
                            <>
                              <Link
                                href={`/dashboard/suppliers/${supplier.id}`}
                                className="font-medium hover:underline"
                              >
                                → {supplier.name}
                              </Link>
                              {i.transfer?.transferDate ? (
                                <span className="block text-[11px] text-muted-foreground">
                                  {formatDate(i.transfer.transferDate)}
                                </span>
                              ) : null}
                            </>
                          ) : i.status === "bounced" ? (
                            <span className="text-destructive">
                              Bounced
                              {i.transfer?.bouncedDate
                                ? ` · ${formatDate(i.transfer.bouncedDate)}`
                                : ""}
                              {supplier ? ` · was for ${supplier.name}` : ""}
                            </span>
                          ) : i.status === "received" ? (
                            <span className="text-muted-foreground">
                              Party account
                              {i.receivedDate
                                ? ` · ${formatDate(i.receivedDate)}`
                                : ""}
                            </span>
                          ) : (
                            <span className="text-muted-foreground">
                              {i.notes || "In hand"}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="text-end">
                          {i.status === "transferred" && i.kind === "cheque" ? (
                            <div className="inline-flex justify-end gap-1">
                              <Button
                                type="button"
                                size="sm"
                                variant="destructive"
                                onClick={() => void bounceNow(i)}
                              >
                                Bounced
                              </Button>
                            </div>
                          ) : pending ? (
                            <div className="inline-flex justify-end gap-1">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="gap-1"
                                onClick={() => openReceive(i)}
                              >
                                <Check className="size-3.5" />
                                Receive
                              </Button>
                              {i.kind === "cheque" ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  className="gap-1"
                                  onClick={() => openTransfer(i)}
                                >
                                  <ArrowRightLeft className="size-3.5" />
                                  Transfer
                                </Button>
                              ) : null}
                              <Button
                                type="button"
                                size="icon-sm"
                                variant="outline"
                                title="Edit"
                                aria-label="Edit"
                                onClick={() => openEdit(i)}
                              >
                                <Pencil className="size-3.5" />
                              </Button>
                              <Button
                                type="button"
                                size="icon-sm"
                                variant="destructive"
                                title="Delete"
                                aria-label="Delete"
                                onClick={() => void removeRow(i)}
                              >
                                <Trash2 className="size-3.5" />
                              </Button>
                            </div>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              —
                            </span>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
                <TableFooter>
                  <TableRow>
                    {/* The first cell is pinned while scrolling sideways, so it
                        must not span columns or it covers the total. */}
                    <TableCell className="font-medium">
                      Total ({rows.length})
                    </TableCell>
                    <TableCell colSpan={2} />
                    <TableCell className="font-data text-right font-semibold">
                      {formatMoney(rowsTotal)}
                    </TableCell>
                    <TableCell colSpan={3} />
                  </TableRow>
                </TableFooter>
              </Table>
            </HorizontalScroll>
          </CardContent>
        </Card>
      )}

      <div ref={addFormRef} className="scroll-mt-4">
        {formOpen ? (
          <Card>
            <CardHeader className="flex flex-row items-start justify-between gap-4">
              <div>
                <CardTitle>
                  {editing
                    ? "Edit cheque or promise"
                    : "Add cheques and promises"}
                </CardTitle>
                <CardDescription>
                  Add multiple cheques or promises for the selected party
                  without reopening a dialog.
                </CardDescription>
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={() => setFormOpen(false)}
              >
                Close
              </Button>
            </CardHeader>
            <CardContent>
              {pendingRows.length > 0 ? (
                <div className="mb-5 rounded-lg border border-primary/20 bg-muted/30 p-3">
                  <p className="mb-2 font-data text-[10px] tracking-[0.12em] text-muted-foreground uppercase">
                    Entries waiting to save ({pendingRows.length})
                  </p>
                  {pendingRows.map((item, index) => (
                    <div
                      key={index}
                      className="flex items-center justify-between border-t py-2 text-sm"
                    >
                      <span>
                        {item.kind} ·{" "}
                        {customers.find((c) => c._id === item.customerId)
                          ?.name || "Party"}{" "}
                        · {formatMoney(Number(item.amount) || 0)}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          setPendingRows((rows) =>
                            rows.filter((_, i) => i !== index),
                          )
                        }
                      >
                        Remove
                      </Button>
                    </div>
                  ))}
                </div>
              ) : null}
              <div className="grid gap-3">
                <div className="grid gap-1.5">
                  <Label>Party</Label>
                  <div className="relative">
                    <button
                      type="button"
                      disabled={Boolean(editing)}
                      className={`${SELECT_CLASS} flex items-center justify-between text-start disabled:cursor-not-allowed disabled:opacity-60`}
                      onClick={() => setPartyPickerOpen((open) => !open)}
                    >
                      <span
                        className={
                          form.customerId
                            ? "text-foreground"
                            : "text-muted-foreground"
                        }
                      >
                        {selectedPartyName()}
                      </span>
                      <span className="text-muted-foreground">⌄</span>
                    </button>
                    {partyPickerOpen && !editing ? (
                      <div className="absolute inset-x-0 top-full z-50 mt-1 overflow-hidden rounded-lg border border-border bg-popover p-2 shadow-lg">
                        <Input
                          autoFocus
                          value={partySearch}
                          onChange={(e) => setPartySearch(e.target.value)}
                          placeholder="Type to search party…"
                          className="mb-2 h-9"
                        />
                        <div className="max-h-56 overflow-y-auto">
                          {filteredPartyOptions.length === 0 ? (
                            <p className="px-2 py-3 text-sm text-muted-foreground">
                              No party found.
                            </p>
                          ) : (
                            filteredPartyOptions.map((c) => (
                              <button
                                key={c._id}
                                type="button"
                                className={`block w-full rounded-md px-2 py-2 text-start text-sm hover:bg-muted ${form.customerId === c._id ? "bg-muted font-medium" : ""}`}
                                onClick={() => {
                                  setForm((f) => ({ ...f, customerId: c._id }));
                                  setPartySearch("");
                                  setPartyPickerOpen(false);
                                }}
                              >
                                {c.name}
                                {c.phone ? (
                                  <span className="ms-2 text-xs text-muted-foreground">
                                    {c.phone}
                                  </span>
                                ) : null}
                              </button>
                            ))
                          )}
                        </div>
                      </div>
                    ) : null}
                  </div>
                </div>
                <div className="flex h-9 overflow-hidden rounded-lg border border-input">
                  {(["cheque", "promise"] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      className={`flex-1 px-3 text-sm capitalize ${
                        form.kind === k
                          ? "bg-primary text-primary-foreground"
                          : "text-muted-foreground"
                      }`}
                      onClick={() => setForm((f) => ({ ...f, kind: k }))}
                    >
                      {k}
                    </button>
                  ))}
                </div>
                {form.kind === "cheque" ? (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="grid gap-1.5">
                      <Label>Cheque no</Label>
                      <Input
                        value={form.chequeNo}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, chequeNo: e.target.value }))
                        }
                      />
                    </div>
                    <div className="grid gap-1.5">
                      <Label>Bank</Label>
                      <select
                        className={SELECT_CLASS}
                        value={
                          PAKISTANI_BANKS.includes(form.bank)
                            ? form.bank
                            : form.bank
                              ? "Other"
                              : ""
                        }
                        onChange={(e) =>
                          setForm((f) => ({
                            ...f,
                            bank:
                              e.target.value === "Other" ? "" : e.target.value,
                          }))
                        }
                      >
                        <option value="">Select bank</option>
                        {PAKISTANI_BANKS.map((bank) => (
                          <option key={bank} value={bank}>
                            {bank}
                          </option>
                        ))}
                      </select>
                      {!PAKISTANI_BANKS.includes(form.bank) && form.bank ? (
                        <Input
                          value={form.bank}
                          onChange={(e) =>
                            setForm((f) => ({ ...f, bank: e.target.value }))
                          }
                          placeholder="Enter other bank"
                        />
                      ) : null}
                    </div>
                  </div>
                ) : null}
                <div className="grid gap-1.5">
                  <Label>Amount</Label>
                  <Input
                    type="number"
                    min={0}
                    step="0.01"
                    value={form.amount}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, amount: e.target.value }))
                    }
                    className="font-data text-base"
                    placeholder="0"
                  />
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="grid gap-1.5">
                    <Label>Received from party on</Label>
                    <Input
                      type="date"
                      value={form.recordedDate}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, recordedDate: e.target.value }))
                      }
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label>
                      {form.kind === "promise"
                        ? "Promise due date"
                        : "Cheque date"}
                    </Label>
                    <Input
                      type="date"
                      value={form.dueDate}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, dueDate: e.target.value }))
                      }
                    />
                  </div>
                </div>
                <div className="grid gap-1.5">
                  <Label>Notes</Label>
                  <Input
                    value={form.notes}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, notes: e.target.value }))
                    }
                  />
                </div>
              </div>
              <div className="mt-4 flex flex-wrap justify-end gap-2 border-t pt-4">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    const currentError = validateFormRow(form);
                    if (pendingRows.length > 0 && currentError) {
                      setForm({
                        ...emptyForm(),
                        customerId: pendingRows[0].customerId,
                      });
                      setPartySearch("");
                      setPartyPickerOpen(false);
                      return;
                    }
                    setPendingRows([]);
                    setFormOpen(false);
                  }}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={saving || Boolean(editing)}
                  onClick={() => void saveForm(true)}
                >
                  {saving ? <Loader2 className="size-4 animate-spin" /> : null}
                  Add another
                </Button>
                <Button
                  type="button"
                  disabled={saving}
                  onClick={() => void saveForm(false)}
                >
                  {saving ? <Loader2 className="size-4 animate-spin" /> : null}
                  Save
                </Button>
              </div>
            </CardContent>
          </Card>
        ) : null}
      </div>

      <Dialog
        open={Boolean(receiving)}
        onOpenChange={(o) => !o && setReceiving(null)}
      >
        <DialogContent showCloseButton>
          <DialogHeader>
            <DialogTitle>Receive cheque</DialogTitle>
            <DialogDescription>
              {receiving
                ? `${customerOf(receiving).name} · ${formatMoney(receiving.amount)}. This credits the party's account.`
                : ""}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="grid gap-1.5">
              <Label>Amount received now</Label>
              <Input
                type="number"
                min={0.01}
                max={receiving ? remainingOf(receiving) : undefined}
                step="0.01"
                value={receiveAmount}
                onChange={(e) => setReceiveAmount(e.target.value)}
                placeholder={receiving ? String(remainingOf(receiving)) : "0"}
                className="font-data text-base"
              />
              <p className="text-xs text-muted-foreground">
                Remaining:{" "}
                {receiving ? formatMoney(remainingOf(receiving)) : "—"}. Leave
                blank to receive the full remaining amount.
              </p>
            </div>
            <div className="grid gap-1.5">
              <Label>Received date</Label>
              <Input
                type="date"
                value={receiveDate}
                onChange={(e) => setReceiveDate(e.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label>Received as</Label>
              <select
                className={SELECT_CLASS}
                value={receiveMethod}
                onChange={(e) => setReceiveMethod(e.target.value)}
              >
                <option value="cheque">Cheque cleared</option>
                <option value="cash">Cash</option>
                <option value="online">Online</option>
              </select>
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setReceiving(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={receiveBusy}
              onClick={() => void receiveNow()}
            >
              {receiveBusy ? <Loader2 className="size-4 animate-spin" /> : null}
              Receive
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(transferring)}
        onOpenChange={(o) => !o && setTransferring(null)}
      >
        <DialogContent showCloseButton>
          <DialogHeader>
            <DialogTitle>Transfer cheque to supplier</DialogTitle>
            <DialogDescription>
              {transferring
                ? `${customerOf(transferring).name}'s cheque of ${formatMoney(transferring.amount)} will be recorded as a payment to the supplier. It is not counted as cash.`
                : ""}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="grid gap-1.5">
              <Label>Supplier</Label>
              <select
                className={SELECT_CLASS}
                value={transferSupplier}
                onChange={(e) => setTransferSupplier(e.target.value)}
              >
                <option value="">Select supplier</option>
                {suppliers.map((s) => (
                  <option key={s._id} value={s._id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label>Transfer date</Label>
              <Input
                type="date"
                value={transferDate}
                onChange={(e) => setTransferDate(e.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label>Notes</Label>
              <Input
                value={transferNotes}
                onChange={(e) => setTransferNotes(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setTransferring(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={transferBusy}
              onClick={() => void transferNow()}
            >
              {transferBusy ? (
                <Loader2 className="size-4 animate-spin" />
              ) : null}
              Transfer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
