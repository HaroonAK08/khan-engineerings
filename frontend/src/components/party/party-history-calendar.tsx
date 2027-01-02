"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check, Loader2, Pencil, Printer, Trash2 } from "lucide-react";
import {
  apiError,
  formatDate,
  formatLedgerDate,
  formatMoney,
  listSuppliers,
  withSameDayConfirm,
} from "@/lib/materials-api";
import { confirmAction } from "@/lib/confirm-action";
import {
  deleteBuilty,
  deleteCustomerInstrument,
  deleteCustomerLedgerEntry,
  receiveCustomerInstrument,
  transferCustomerInstrument,
  recordCustomerPayment,
  updateCustomerInstrument,
  updateCustomerLedgerEntry,
  type CustomerInstrument,
  type CustomerLedgerEntry,
} from "@/lib/sales-api";
import { toDateInput, todayInput } from "@/lib/date-range";
import {
  instrumentIsDue,
  ledgerPaymentId,
  summarizeInstruments,
} from "@/lib/party-instruments";
import { downloadStatementExport } from "@/lib/reports-api";
import { Button } from "@/components/ui/button";
import { TallyCell, TallyHead } from "@/components/tally-check";
import { Card, CardContent } from "@/components/ui/card";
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
import { useI18n } from "@/hooks/use-i18n";
import { usePersistedDateRange } from "@/hooks/use-persisted-date-range";

type Props = {
  customerId: string;
  entries: CustomerLedgerEntry[];
  instruments: CustomerInstrument[];
  onChanged: () => void | Promise<void>;
};

type KhataRow = {
  entry: CustomerLedgerEntry;
  debit: number;
  credit: number;
  baqaya: number;
};

function isInternalNote(notes: string) {
  return /^Payment [a-f0-9]{24}$/i.test(notes.trim());
}

function builtyOf(e: CustomerLedgerEntry) {
  return e.builty && typeof e.builty === "object" ? e.builty : null;
}

function builtyIdOf(e: CustomerLedgerEntry) {
  if (!e.builty) return "";
  if (typeof e.builty === "string") return e.builty;
  return e.builty._id;
}

function roundMoney(n: number) {
  return Math.round(n * 100) / 100;
}

function dayKey(d: Date) {
  return toDateInput(d);
}

function entryTime(e: CustomerLedgerEntry) {
  return new Date(e.entryDate).getTime();
}

function formatBaqaya(baqaya: number) {
  const abs = formatMoney(Math.abs(baqaya));
  if (baqaya > 0.001) return abs;
  if (baqaya < -0.001) return `+ ${abs}`;
  return formatMoney(0);
}

function baqayaClass(baqaya: number) {
  if (baqaya > 0.001) return "text-amber-700 dark:text-amber-400";
  if (baqaya < -0.001) return "text-emerald-700 dark:text-emerald-400";
  return undefined;
}

function isCreditAdjustment(e: CustomerLedgerEntry) {
  return e.type === "adjustment" && (e.signedAmount ?? 0) < -0.001;
}

function claimCreditNo(notes?: string) {
  const match = String(notes || "").match(/Claim\s+(CLAIM-\d{8}-\d+)/);
  return match ? match[1] : "";
}

/** Classic khata: oldest → newest, baqaya after each line. */
function buildKhataRows(entries: CustomerLedgerEntry[]): KhataRow[] {
  const ordered = entries
    .slice()
    .sort((a, b) => entryTime(a) - entryTime(b) || a._id.localeCompare(b._id));

  const rows: KhataRow[] = [];
  let baqaya = 0;
  for (const e of ordered) {
    let debit = 0;
    let credit = 0;
    if (e.type === "payment") {
      credit = roundMoney(e.amount || 0);
      baqaya = roundMoney(baqaya - credit);
    } else if (e.type === "adjustment") {
      const signed = roundMoney(e.signedAmount ?? e.amount ?? 0);
      if (signed < 0) {
        credit = roundMoney(Math.abs(signed));
        baqaya = roundMoney(baqaya - credit);
      } else {
        debit = signed;
        baqaya = roundMoney(baqaya + debit);
      }
    } else {
      const b = builtyOf(e);
      debit = roundMoney(b?.totalAmount ?? e.amount ?? 0);
      baqaya = roundMoney(baqaya + debit);
    }
    rows.push({ entry: e, debit, credit, baqaya });
  }
  return rows;
}

export function PartyHistoryCalendar({
  customerId,
  entries,
  instruments = [],
  onChanged,
}: Props) {
  const { t } = useI18n();
  const router = useRouter();
  const {
    dateFrom,
    dateTo,
    setDateFrom,
    setDateTo,
    setThisMonth,
    setToday,
    clearRange,
    isThisMonth,
    isToday,
    isAll,
  } = usePersistedDateRange();

  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<CustomerLedgerEntry | null>(null);
  const [formAmount, setFormAmount] = useState("");
  const [formDate, setFormDate] = useState("");
  const [formNote, setFormNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [receiving, setReceiving] = useState<CustomerInstrument | null>(null);
  const [receiveDate, setReceiveDate] = useState(todayInput());
  const [receiveAmount, setReceiveAmount] = useState("");
  const [receiveMethod, setReceiveMethod] = useState("cash");
  const [receiveBusy, setReceiveBusy] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [transferring, setTransferring] = useState<CustomerInstrument | null>(
    null,
  );
  const [transferSupplier, setTransferSupplier] = useState("");
  const [transferDate, setTransferDate] = useState(todayInput());
  const [transferNotes, setTransferNotes] = useState("");
  const [transferBusy, setTransferBusy] = useState(false);
  const [suppliers, setSuppliers] = useState<
    Array<{ _id: string; name: string }>
  >([]);
  const [editInstOpen, setEditInstOpen] = useState(false);
  const [editingInst, setEditingInst] = useState<CustomerInstrument | null>(
    null,
  );
  const [instAmount, setInstAmount] = useState("");
  const [instRecorded, setInstRecorded] = useState("");
  const [instDue, setInstDue] = useState("");
  const [instNote, setInstNote] = useState("");
  const [instKind, setInstKind] = useState<"cheque" | "promise">("cheque");
  const [instBusy, setInstBusy] = useState(false);
  const [discountOpen, setDiscountOpen] = useState(false);
  const [discountAmount, setDiscountAmount] = useState("");
  const [discountReceived, setDiscountReceived] = useState("");
  const [discountDate, setDiscountDate] = useState(todayInput());
  const [discountNotes, setDiscountNotes] = useState("");
  const [discountBusy, setDiscountBusy] = useState(false);
  const [printing, setPrinting] = useState(false);

  async function handlePrint() {
    setPrinting(true);
    try {
      await downloadStatementExport(
        "customers",
        customerId,
        {
          format: "pdf",
          dateFrom: dateFrom || undefined,
          dateTo: dateTo || undefined,
        },
        { print: true },
      );
      toast.success(t("statements.downloadStarted"));
    } catch (err) {
      toast.error(apiError(err, t("statements.loadFailed")));
    } finally {
      setPrinting(false);
    }
  }

  const allRows = useMemo(() => buildKhataRows(entries), [entries]);

  const filteredRows = useMemo(() => {
    let list = allRows;
    if (dateFrom) {
      list = list.filter(
        (r) => dayKey(new Date(r.entry.entryDate)) >= dateFrom,
      );
    }
    if (dateTo) {
      list = list.filter((r) => dayKey(new Date(r.entry.entryDate)) <= dateTo);
    }
    return list
      .slice()
      .sort(
        (a, b) =>
          entryTime(a.entry) - entryTime(b.entry) ||
          a.entry._id.localeCompare(b.entry._id),
      );
  }, [allRows, dateFrom, dateTo]);

  /** Carry-forward بقایا from before dateFrom (khata opening). */
  const openingBalance = useMemo(() => {
    if (!dateFrom) return 0;
    const prior = allRows.filter(
      (r) => dayKey(new Date(r.entry.entryDate)) < dateFrom,
    );
    return prior.length ? prior[prior.length - 1].baqaya : 0;
  }, [allRows, dateFrom]);

  const totals = useMemo(() => {
    const totalDebit = roundMoney(
      filteredRows.reduce((s, r) => s + r.debit, 0),
    );
    const totalCredit = roundMoney(
      filteredRows.reduce((s, r) => s + r.credit, 0),
    );
    let closing: number;
    if (dateFrom) {
      closing = openingBalance;
      for (const r of filteredRows) {
        closing = roundMoney(closing + r.debit - r.credit);
      }
    } else {
      closing = filteredRows.length
        ? filteredRows[filteredRows.length - 1].baqaya
        : 0;
    }
    return { totalDebit, totalCredit, closing };
  }, [filteredRows, dateFrom, openingBalance]);

  const displayRows = useMemo(() => {
    if (!dateFrom) return filteredRows;
    let b = openingBalance;
    return filteredRows.map((r) => {
      b = roundMoney(b + r.debit - r.credit);
      return { ...r, baqaya: b };
    });
  }, [filteredRows, dateFrom, openingBalance]);

  // A transferred cheque with its own credit line is already in the ledger rows.
  const pendingInstruments = useMemo(() => {
    const credited = new Set(entries.map((e) => e.instrument).filter(Boolean));
    return instruments.filter(
      (i) =>
        i.status !== "received" &&
        i.status !== "bounced" &&
        !credited.has(i._id),
    );
  }, [instruments, entries]);
  // Bounced cheques are no longer pending, but the ledger should still say the
  // bank refused them and on which day.
  const bouncedInstruments = useMemo(
    () => instruments.filter((i) => i.status === "bounced"),
    [instruments],
  );
  const instrumentSummary = useMemo(
    () => summarizeInstruments(instruments),
    [instruments],
  );
  const receivedByPayment = useMemo(() => {
    const map = new Map<string, CustomerInstrument>();
    for (const i of instruments) {
      if (i.status !== "received" && !(i.receivedAmount || 0)) continue;
      for (const paymentId of i.receivedPayments || []) {
        map.set(String(paymentId), i);
      }
      if (i.payment) map.set(String(i.payment), i);
    }
    return map;
  }, [instruments]);
  const mixedRows = useMemo(() => {
    const ledgerItems = displayRows.map((row) => ({
      key: row.entry._id,
      sort: entryTime(row.entry),
      kind: "ledger" as const,
      row,
    }));
    const instItems = pendingInstruments.map((instrument) => ({
      key: instrument._id,
      sort: new Date(instrument.recordedDate).getTime() || 0,
      kind: "instrument" as const,
      instrument,
    }));
    const bouncedItems = bouncedInstruments.map((instrument) => ({
      key: `bounced-${instrument._id}`,
      sort:
        new Date(
          instrument.transfer?.bouncedDate || instrument.dueDate,
        ).getTime() || 0,
      kind: "bounced" as const,
      instrument,
    }));
    return [...ledgerItems, ...instItems, ...bouncedItems].sort(
      (a, b) => a.sort - b.sort || a.key.localeCompare(b.key),
    );
  }, [displayRows, pendingInstruments, bouncedInstruments]);

  const picked = displayRows.filter((r) => selected.has(r.entry._id));
  const pickedDebit = roundMoney(picked.reduce((s, r) => s + r.debit, 0));
  const pickedCredit = roundMoney(picked.reduce((s, r) => s + r.credit, 0));
  function toggleRow(id: string, on: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  const hasDateFilter = Boolean(dateFrom || dateTo);
  const showOpeningRow =
    Boolean(dateFrom) &&
    (displayRows.length > 0 || Math.abs(openingBalance) > 0.001);

  function openDiscountForm() {
    const due = Math.max(0, totals.closing);
    setDiscountAmount(due > 0 ? String(due) : "");
    setDiscountReceived("");
    setDiscountDate(todayInput());
    setDiscountNotes("");
    setDiscountOpen(true);
  }

  async function submitDiscount() {
    const discount = Number(discountAmount) || 0;
    const received = Number(discountReceived) || 0;
    if (discount <= 0 && received <= 0) {
      toast.error(t("customerDetail.enterPaymentOrDiscount"));
      return;
    }
    if (discount < 0 || received < 0) {
      toast.error(t("customerDetail.enterPaymentOrDiscount"));
      return;
    }
    if (!discountDate) {
      toast.error(t("customerDetail.pickDate"));
      return;
    }
    setDiscountBusy(true);
    try {
      const body = {
        amount: received,
        discountAmount: discount > 0 ? discount : undefined,
        paymentDate: discountDate,
        method: "cash",
        notes: discountNotes.trim() || undefined,
      };
      const { cancelled } = await withSameDayConfirm((confirmDuplicate) =>
        recordCustomerPayment(customerId, { ...body, confirmDuplicate }),
      );
      if (cancelled) return;
      toast.success(
        discount > 0
          ? t("customerDetail.paymentWithDiscountRecorded")
          : t("customerDetail.paymentRecorded"),
      );
      setDiscountOpen(false);
      await onChanged();
    } catch (err) {
      toast.error(apiError(err, t("customerDetail.paymentFailed")));
    } finally {
      setDiscountBusy(false);
    }
  }

  function rowDetail(e: CustomerLedgerEntry) {
    if (e.type === "payment") {
      return e.notes && !isInternalNote(e.notes)
        ? e.notes
        : t("customerDetail.khataPayment");
    }
    if (e.type === "adjustment") {
      if (e.instrument || e.discount) return e.notes;
      if (isCreditAdjustment(e)) {
        const no = claimCreditNo(e.notes);
        return no
          ? `${t("claims.partyCredit")} · ${no}`
          : t("claims.partyCredit");
      }
      return e.notes && !isInternalNote(e.notes)
        ? e.notes
        : t("customerDetail.previousPending");
    }
    const b = builtyOf(e);
    if (!b) return t("customerDetail.builtyHistory");
    const no = b.builtyNo || "—";
    return b.billNo ? `${no} · Bill: ${b.billNo}` : no;
  }

  function openEdit(e: CustomerLedgerEntry) {
    if (e.type === "invoice") {
      const bid = builtyIdOf(e);
      if (bid) router.push(`/dashboard/builty/${bid}/edit`);
      else toast.error(t("customerDetail.builtyMissing"));
      return;
    }
    setEditing(e);
    setFormDate(dayKey(new Date(e.entryDate)));
    setFormAmount(
      String(e.type === "adjustment" ? (e.signedAmount ?? e.amount) : e.amount),
    );
    setFormNote(e.notes && !isInternalNote(e.notes) ? e.notes : "");
    setDialogOpen(true);
  }

  async function saveEdit() {
    if (!editing) return;
    if (!formDate) {
      toast.error(t("customerDetail.pickDate"));
      return;
    }
    const amount = Number(formAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      toast.error(t("customerDetail.enterAmount"));
      return;
    }

    setSaving(true);
    try {
      await updateCustomerLedgerEntry(customerId, editing._id, {
        amount,
        entryDate: formDate,
        notes:
          formNote.trim() ||
          (editing.type === "adjustment"
            ? "Previous pending"
            : "Party payment"),
      });
      toast.success(t("customerDetail.entryUpdated"));
      setDialogOpen(false);
      await onChanged();
    } catch (err) {
      toast.error(apiError(err, t("customerDetail.entrySaveFailed")));
    } finally {
      setSaving(false);
    }
  }

  async function removeEntry() {
    if (!editing) return;
    const confirmMsg =
      editing.type === "payment"
        ? t("customerDetail.confirmDeletePayment")
        : t("customerDetail.confirmDeletePreviousPending");
    if (!(await confirmAction({ title: confirmMsg }))) return;
    setDeleting(true);
    try {
      await deleteCustomerLedgerEntry(customerId, editing._id);
      toast.success(t("customerDetail.entryDeleted"));
      setDialogOpen(false);
      await onChanged();
    } catch (err) {
      toast.error(apiError(err, t("customerDetail.entryDeleteFailed")));
    } finally {
      setDeleting(false);
    }
  }

  async function deleteDirect(e: CustomerLedgerEntry) {
    if (e.type === "invoice") {
      const bid = builtyIdOf(e);
      if (!bid) {
        toast.error(t("customerDetail.builtyMissing"));
        return;
      }
      if (
        !(await confirmAction({
          title: t("customerDetail.confirmDeleteBuilty"),
        }))
      )
        return;
      try {
        await deleteBuilty(bid);
        toast.success(t("customerDetail.entryDeleted"));
        await onChanged();
      } catch (err) {
        toast.error(apiError(err, t("customerDetail.entryDeleteFailed")));
      }
      return;
    }

    const confirmMsg =
      e.type === "payment"
        ? t("customerDetail.confirmDeletePayment")
        : t("customerDetail.confirmDeletePreviousPending");
    if (!(await confirmAction({ title: confirmMsg }))) return;
    try {
      await deleteCustomerLedgerEntry(customerId, e._id);
      toast.success(t("customerDetail.entryDeleted"));
      await onChanged();
    } catch (err) {
      toast.error(apiError(err, t("customerDetail.entryDeleteFailed")));
    }
  }

  function openReceive(instrument: CustomerInstrument) {
    setReceiving(instrument);
    setReceiveDate(todayInput());
    setReceiveAmount("");
    setReceiveMethod(instrument.kind === "cheque" ? "cheque" : "cash");
    setReceiveOpen(true);
  }

  function openEditInstrument(instrument: CustomerInstrument) {
    setEditingInst(instrument);
    setInstKind(instrument.kind);
    setInstAmount(String(instrument.amount));
    setInstRecorded(dayKey(new Date(instrument.recordedDate)));
    setInstDue(dayKey(new Date(instrument.dueDate)));
    setInstNote(instrument.notes || "");
    setEditInstOpen(true);
  }

  async function saveInstrument() {
    if (!editingInst) return;
    const amount = Number(instAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      toast.error(t("customerDetail.enterAmount"));
      return;
    }
    if (!instDue) {
      toast.error(t("customerDetail.pickDate"));
      return;
    }
    setInstBusy(true);
    try {
      await updateCustomerInstrument(customerId, editingInst._id, {
        kind: instKind,
        amount,
        recordedDate: instRecorded || instDue,
        dueDate: instDue,
        notes: instNote.trim() || undefined,
      });
      toast.success(t("customerDetail.entryUpdated"));
      setEditInstOpen(false);
      await onChanged();
    } catch (err) {
      toast.error(apiError(err, t("customerDetail.chequePromiseFailed")));
    } finally {
      setInstBusy(false);
    }
  }

  async function receiveNow() {
    if (!receiving) return;
    if (!receiveDate) {
      toast.error(t("customerDetail.pickDate"));
      return;
    }
    setReceiveBusy(true);
    try {
      const { cancelled } = await withSameDayConfirm((confirmDuplicate) =>
        receiveCustomerInstrument(customerId, receiving._id, {
          amount: receiveAmount ? Number(receiveAmount) : undefined,
          receivedDate: receiveDate,
          method: receiveMethod,
          confirmDuplicate,
        }),
      );
      if (cancelled) return;
      toast.success(t("customerDetail.receivedOk"));
      setReceiveOpen(false);
      await onChanged();
    } catch (err) {
      toast.error(apiError(err, t("customerDetail.receiveFailed")));
    } finally {
      setReceiveBusy(false);
    }
  }

  async function openTransfer(instrument: CustomerInstrument) {
    setTransferring(instrument);
    setTransferSupplier("");
    setTransferDate(todayInput());
    setTransferNotes("");
    setTransferOpen(true);
    try {
      setSuppliers(await listSuppliers({ active: "true" }));
    } catch (err) {
      toast.error(apiError(err, "Could not load suppliers."));
    }
  }

  async function transferNow() {
    if (!transferring || !transferSupplier || !transferDate) {
      toast.error("Select a supplier and transfer date.");
      return;
    }
    setTransferBusy(true);
    try {
      await withSameDayConfirm((confirmDuplicate) =>
        transferCustomerInstrument(customerId, transferring._id, {
          supplierId: transferSupplier,
          transferDate,
          notes: transferNotes.trim() || undefined,
          confirmDuplicate,
        }),
      );
      toast.success("Cheque transferred — party and supplier balances updated.");
      setTransferOpen(false);
      await onChanged();
    } catch (err) {
      toast.error(apiError(err, "Could not transfer cheque."));
    } finally {
      setTransferBusy(false);
    }
  }

  async function deleteInstrument(instrument: CustomerInstrument) {
    if (
      !(await confirmAction({
        title: t("customerDetail.confirmDeleteChequePromise"),
      }))
    )
      return;
    try {
      await deleteCustomerInstrument(customerId, instrument._id);
      toast.success(t("customerDetail.entryDeleted"));
      await onChanged();
    } catch (err) {
      toast.error(apiError(err, t("customerDetail.entryDeleteFailed")));
    }
  }

  function paymentMethodOf(e: CustomerLedgerEntry) {
    if (!e.payment || typeof e.payment === "string") return "";
    return e.payment.method || "";
  }

  function chequeCell(
    instrument: CustomerInstrument | null | undefined,
    paymentMethod?: string,
  ) {
    if (!instrument && paymentMethod !== "cheque") {
      return <span className="text-muted-foreground">—</span>;
    }
    if (!instrument) {
      return (
        <p className="text-xs font-medium">{t("customerDetail.kindCheque")}</p>
      );
    }
    const due =
      instrument.status === "pending" && instrumentIsDue(instrument.dueDate);
    return (
      <div
        className={
          due ? "animate-cheque-due rounded-md px-1.5 py-0.5" : undefined
        }
      >
        <p className="text-xs font-medium">
          {instrument.kind === "cheque"
            ? t("customerDetail.kindCheque")
            : t("customerDetail.kindPromise")}
        </p>
        <p className="font-data text-xs">{formatLedgerDate(instrument.dueDate)}</p>
        {(instrument.receivedAmount || 0) > 0 ? (
          <p className="font-data text-[11px] text-emerald-700 dark:text-emerald-400">
            {formatMoney(instrument.receivedAmount || 0)} received ·{" "}
            {formatMoney(
              Math.max(0, instrument.amount - (instrument.receivedAmount || 0)),
            )}{" "}
            left
          </p>
        ) : null}
        {instrument.status === "pending" ? (
          <p className="text-[11px] text-amber-700 dark:text-amber-400">
            {due
              ? t("customerDetail.chequePromiseDue")
              : t("customerDetail.unfulfilled")}
          </p>
        ) : instrument.status === "transferred" ? (
          <p className="text-[11px] text-blue-700 dark:text-blue-400">
            Transferred to{" "}
            {instrument.transfer?.supplier &&
            typeof instrument.transfer.supplier === "object"
              ? instrument.transfer.supplier.name
              : "supplier"}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardContent className="flex flex-col gap-4 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={isAll ? "default" : "outline"}
              onClick={clearRange}
            >
              {t("sal.filterAll")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={isToday ? "default" : "outline"}
              onClick={setToday}
            >
              {t("sal.filterToday")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={isThisMonth ? "default" : "outline"}
              onClick={setThisMonth}
            >
              {t("sal.filterThisMonth")}
            </Button>
            <div className="ms-auto flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="gap-1.5"
                disabled={printing}
                onClick={() => void handlePrint()}
              >
                {printing ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Printer className="size-3.5" />
                )}
                {t("common.print")}
              </Button>
              <Button type="button" size="sm" onClick={openDiscountForm}>
                {t("customerDetail.applyDiscount")}
              </Button>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="grid gap-1.5">
              <Label>{t("common.from")}</Label>
              <Input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label>{t("common.to")}</Label>
              <Input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label>{t("customerDetail.khataBaqaya")}</Label>
              <div className="flex h-9 items-center rounded-md border bg-muted/30 px-3">
                <span
                  className={`font-data text-base font-semibold ${baqayaClass(totals.closing) || ""}`}
                >
                  {formatBaqaya(totals.closing)}
                </span>
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label>{t("customerDetail.chequePromisePending")}</Label>
              <div
                className={`flex h-9 items-center rounded-md border px-3 ${
                  instrumentSummary.dueCount > 0
                    ? "animate-cheque-due border-amber-400/70"
                    : "bg-muted/30"
                }`}
              >
                <span className="font-data text-base font-semibold text-amber-700 dark:text-amber-400">
                  {formatMoney(instrumentSummary.pendingTotal)}
                </span>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {displayRows.length === 0 &&
      !showOpeningRow &&
      pendingInstruments.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-14">
            <p className="text-sm text-muted-foreground">
              {hasDateFilter
                ? t("sal.ledgerEmptyFiltered")
                : t("customerDetail.noLedger")}
            </p>
            {hasDateFilter ? (
              <Button type="button" variant="outline" onClick={clearRange}>
                {t("sal.filterAll")}
              </Button>
            ) : null}
          </CardContent>
        </Card>
      ) : (
        <Card className="min-w-0 overflow-clip py-0">
          <CardContent className="p-0">
            {/* Auto layout on purpose: columns grow to fit their values, so
                figures never overlap at high browser zoom. */}
            <HorizontalScroll>
              <Table containerClassName="overflow-visible">
                <TableHeader>
                  <TableRow>
                    <TallyHead label={t("customerDetail.selectRow")} />
                    <TableHead className="w-[10.5rem]">
                      {t("common.date")}
                    </TableHead>
                    <TableHead className="w-[9.5rem]">
                      {t("customerDetail.chequePromiseCol")}
                    </TableHead>
                    <TableHead className="min-w-[14rem]">
                      {t("exp.colDetail")}
                    </TableHead>
                    <TableHead className="w-[10rem] text-end">
                      {t("customerDetail.khataDebit")}
                    </TableHead>
                    <TableHead className="w-[10rem] text-end">
                      {t("customerDetail.khataCredit")}
                    </TableHead>
                    <TableHead className="w-[10rem] text-end">
                      {t("customerDetail.khataBaqaya")}
                    </TableHead>
                    <TableHead className="w-[9rem] text-end">
                      {t("exp.actions")}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {showOpeningRow ? (
                    <TableRow className="bg-muted/40 hover:bg-muted/50">
                      <TableCell />
                      <TableCell className="font-data whitespace-nowrap text-muted-foreground">
                        —
                      </TableCell>
                      <TableCell className="text-muted-foreground">—</TableCell>
                      <TableCell className="whitespace-normal">
                        <span className="text-sm text-muted-foreground">
                          {t("statements.opening")}
                        </span>
                      </TableCell>
                      <TableCell className="text-end text-muted-foreground">
                        —
                      </TableCell>
                      <TableCell className="text-end text-muted-foreground">
                        —
                      </TableCell>
                      <TableCell
                        className={`font-data text-end whitespace-nowrap font-medium ${baqayaClass(openingBalance) || ""}`}
                      >
                        {formatBaqaya(openingBalance)}
                      </TableCell>
                      <TableCell />
                    </TableRow>
                  ) : null}
                  {mixedRows.map((item) => {
                    if (item.kind === "bounced") {
                    const instrument = item.instrument;
                    const supplier = instrument.transfer?.supplier;
                    const supplierName =
                      supplier && typeof supplier === "object"
                        ? supplier.name
                        : "";
                    return (
                      <TableRow
                        key={item.key}
                        className="bg-rose-50 dark:bg-rose-950/30"
                      >
                        <TableCell />
                        <TableCell className="font-data whitespace-nowrap">
                          {formatLedgerDate(
                            instrument.transfer?.bouncedDate ||
                              instrument.dueDate,
                          )}
                        </TableCell>
                        <TableCell className="whitespace-normal">
                          <p className="text-xs font-medium text-destructive">
                            {t("customerDetail.chequeBounced")}
                          </p>
                        </TableCell>
                        <TableCell className="whitespace-normal">
                          <span className="text-sm font-medium text-destructive">
                            {t("customerDetail.kindCheque")}
                            {" · "}
                            {formatMoney(instrument.amount)}
                          </span>
                          <span className="mt-0.5 block text-xs text-muted-foreground">
                            {supplierName
                              ? t("customerDetail.bouncedFromSupplier", {
                                  name: supplierName,
                                })
                              : t("customerDetail.chequeBouncedHint")}
                          </span>
                        </TableCell>
                        <TableCell className="text-end text-muted-foreground">
                          —
                        </TableCell>
                        <TableCell className="text-end text-muted-foreground">
                          —
                        </TableCell>
                        <TableCell className="text-end text-muted-foreground">
                          —
                        </TableCell>
                        <TableCell />
                      </TableRow>
                    );
                  }
                                    if (item.kind === "instrument") {
                      const instrument = item.instrument;
                      const due = instrumentIsDue(instrument.dueDate);
                      return (
                        <TableRow
                          key={instrument._id}
                          className={
                            due
                              ? "animate-cheque-due"
                              : "bg-sky-50 dark:bg-sky-950/30"
                          }
                        >
                          <TableCell />
                          <TableCell className="font-data whitespace-nowrap">
                            {formatLedgerDate(instrument.recordedDate)}
                          </TableCell>
                          <TableCell className="whitespace-normal">
                            {chequeCell(instrument)}
                          </TableCell>
                          <TableCell className="whitespace-normal">
                            <span className="text-sm font-medium text-amber-800 dark:text-amber-300">
                              {instrument.kind === "cheque"
                                ? t("customerDetail.kindCheque")
                                : t("customerDetail.kindPromise")}
                              {" · "}
                              {formatMoney(instrument.amount)}
                            </span>
                            {instrument.notes ? (
                              <span className="mt-0.5 block text-xs text-muted-foreground">
                                {instrument.notes}
                              </span>
                            ) : (
                              <span className="mt-0.5 block text-xs text-muted-foreground">
                                {t("customerDetail.chequePromisePendingHint")}
                              </span>
                            )}
                          </TableCell>
                          <TableCell className="text-end text-muted-foreground">
                            —
                          </TableCell>
                          <TableCell className="text-end text-muted-foreground">
                            —
                          </TableCell>
                          <TableCell className="text-end text-muted-foreground">
                            —
                          </TableCell>
                          <TableCell className="text-end">
                            <div className="inline-flex justify-end gap-1">
                              {instrument.status === "pending" &&
                              instrument.kind === "cheque" ? (
                                <Button
                                  type="button"
                                  size="icon-sm"
                                  variant="outline"
                                  title="Transfer to supplier"
                                  aria-label="Transfer to supplier"
                                  onClick={() => void openTransfer(instrument)}
                                >
                                  →
                                </Button>
                              ) : null}
                              {instrument.status === "pending" ? (
                                <>
                                  <Button
                                    type="button"
                                    size="icon-sm"
                                    variant="outline"
                                    title={t("customerDetail.receiveNow")}
                                    aria-label={t("customerDetail.receiveNow")}
                                    onClick={() => openReceive(instrument)}
                                  >
                                    <Check className="size-3.5" />
                                  </Button>
                                  <Button
                                    type="button"
                                    size="icon-sm"
                                    variant="outline"
                                    title={t("common.edit")}
                                    aria-label={t("common.edit")}
                                    onClick={() => openEditInstrument(instrument)}
                                  >
                                    <Pencil className="size-3.5" />
                                  </Button>
                                  <Button
                                    type="button"
                                    size="icon-sm"
                                    variant="destructive"
                                    title={t("common.delete")}
                                    aria-label={t("common.delete")}
                                    onClick={() =>
                                      void deleteInstrument(instrument)
                                    }
                                  >
                                    <Trash2 className="size-3.5" />
                                  </Button>
                                </>
                              ) : null}
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    }

                    const row = item.row;
                    const e = row.entry;
                    const isPayment = e.type === "payment";
                    const isClaimCredit = isCreditAdjustment(e);
                    const isInvoice = e.type === "invoice";
                    const isCleared = Math.abs(row.baqaya) <= 0.001;
                    const invoiceBuiltyId = isInvoice ? builtyIdOf(e) : "";
                    const linkedInstrument = e.instrument
                      ? instruments.find((i) => i._id === e.instrument)
                      : receivedByPayment.get(ledgerPaymentId(e));
                    const openBuilty = () => {
                      if (!invoiceBuiltyId) {
                        toast.error(t("customerDetail.builtyMissing"));
                        return;
                      }
                      router.push(`/dashboard/builty/${invoiceBuiltyId}`);
                    };
                    return (
                      <TableRow
                        key={e._id}
                        tabIndex={isInvoice ? 0 : undefined}
                        className={[
                          isInvoice ? "cursor-pointer" : "",
                          isPayment || isClaimCredit
                            ? "bg-emerald-100 hover:bg-emerald-100/90 dark:bg-emerald-900/50 dark:hover:bg-emerald-900/60"
                            : isCleared
                              ? "bg-muted/40 hover:bg-muted/50"
                              : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        onClick={isInvoice ? openBuilty : undefined}
                        onKeyDown={
                          isInvoice
                            ? (ev) => {
                                if (ev.key === "Enter" || ev.key === " ") {
                                  ev.preventDefault();
                                  openBuilty();
                                }
                              }
                            : undefined
                        }
                      >
                        <TallyCell
                          checked={selected.has(e._id)}
                          onChange={(on) => toggleRow(e._id, on)}
                          label={t("customerDetail.selectRow")}
                        />
                        <TableCell className="font-data whitespace-nowrap">
                          {formatLedgerDate(e.entryDate)}
                        </TableCell>
                        <TableCell className="whitespace-normal">
                          {chequeCell(
                            linkedInstrument,
                            isPayment ? paymentMethodOf(e) : "",
                          )}
                        </TableCell>
                        <TableCell className="whitespace-normal">
                          <span
                            className={`text-sm ${isPayment || isClaimCredit ? "font-medium text-emerald-800 dark:text-emerald-300" : ""}`}
                          >
                            {rowDetail(e)}
                          </span>
                        </TableCell>
                        <TableCell className="font-data text-end whitespace-nowrap">
                          {row.debit > 0 ? formatMoney(row.debit) : "—"}
                        </TableCell>
                        <TableCell
                          className={`font-data text-end whitespace-nowrap ${
                            row.credit > 0
                              ? "font-semibold text-emerald-700 dark:text-emerald-400"
                              : ""
                          }`}
                        >
                          {row.credit > 0 ? formatMoney(row.credit) : "—"}
                        </TableCell>
                        <TableCell
                          className={`font-data text-end whitespace-nowrap font-medium ${baqayaClass(row.baqaya) || ""}`}
                        >
                          {formatBaqaya(row.baqaya)}
                        </TableCell>
                        <TableCell
                          className="text-end"
                          onClick={(ev) => ev.stopPropagation()}
                        >
                          {isClaimCredit && !e.discount ? null : (
                            <div className="inline-flex justify-end gap-1">
                              {/* A discount can only be deleted and given again. */}
                              {e.discount ? null : <Button
                                type="button"
                                size="icon-sm"
                                variant="outline"
                                title={t("common.edit")}
                                aria-label={t("common.edit")}
                                onClick={() => openEdit(e)}
                              >
                                <Pencil className="size-3.5" />
                              </Button>}
                              <Button
                                type="button"
                                size="icon-sm"
                                variant="destructive"
                                title={t("common.delete")}
                                aria-label={t("common.delete")}
                                onClick={() => void deleteDirect(e)}
                              >
                                <Trash2 className="size-3.5" />
                              </Button>
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
                <TableFooter>
                  <TableRow>
                    {/* The first cell is pinned while scrolling sideways, so it must
                        not span columns or it covers the totals. */}
                    <TableCell />
                    <TableCell className="font-semibold">
                      {t("customerDetail.totals")}
                    </TableCell>
                    <TableCell colSpan={2} />
                    <TableCell className="font-data text-end text-base font-semibold whitespace-nowrap">
                      {formatMoney(totals.totalDebit)}
                    </TableCell>
                    <TableCell className="font-data text-end text-base font-semibold whitespace-nowrap">
                      {formatMoney(totals.totalCredit)}
                    </TableCell>
                    <TableCell
                      className={`font-data text-end text-base font-semibold whitespace-nowrap ${baqayaClass(totals.closing) || ""}`}
                    >
                      {formatBaqaya(totals.closing)}
                    </TableCell>
                    <TableCell />
                  </TableRow>
                </TableFooter>
              </Table>
            </HorizontalScroll>
          </CardContent>
        </Card>
      )}

      {picked.length > 0 ? (
        <div className="fixed bottom-4 left-1/2 z-40 flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-wrap items-center gap-x-5 gap-y-1 rounded-xl border-2 border-primary bg-card px-4 py-3 shadow-xl">
          <span className="text-sm">
            {t("customerDetail.selectedRows")}: <b>{picked.length}</b>
          </span>
          <span className="text-sm">
            {t("customerDetail.khataDebit")}:{" "}
            <b className="font-data text-lg">{formatMoney(pickedDebit)}</b>
          </span>
          {pickedCredit ? (
            <>
              <span className="text-sm">
                {t("customerDetail.khataCredit")}:{" "}
                <b className="font-data text-lg">{formatMoney(pickedCredit)}</b>
              </span>
              <span className="text-sm">
                {t("customerDetail.selectedNet")}:{" "}
                <b className="font-data text-lg">{formatMoney(roundMoney(pickedDebit - pickedCredit))}</b>
              </span>
            </>
          ) : null}
          <Button type="button" size="sm" variant="outline" onClick={() => setSelected(new Set())}>
            {t("customerDetail.clearSelection")}
          </Button>
        </div>
      ) : null}

      <Dialog open={transferOpen} onOpenChange={setTransferOpen}>
        <DialogContent showCloseButton>
          <DialogHeader>
            <DialogTitle>Transfer cheque to supplier</DialogTitle>
            <DialogDescription>
              Transfer the full cheque amount (
              {transferring ? formatMoney(transferring.amount) : "—"}) as a
              supplier payment without counting it as cash.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="grid gap-1.5">
              <Label>Supplier</Label>
              <select
                className="h-9 rounded-lg border border-input bg-transparent px-2.5 text-sm dark:bg-input/30"
                value={transferSupplier}
                onChange={(e) => setTransferSupplier(e.target.value)}
              >
                <option value="">Select supplier</option>
                {suppliers.map((supplier) => (
                  <option key={supplier._id} value={supplier._id}>
                    {supplier.name}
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
              onClick={() => setTransferOpen(false)}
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
              Transfer cheque
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open);
          if (!open) setEditing(null);
        }}
      >
        <DialogContent showCloseButton>
          <DialogHeader>
            <DialogTitle>
              {editing?.type === "payment"
                ? t("customerDetail.editPayment")
                : t("customerDetail.editPreviousPending")}
            </DialogTitle>
            <DialogDescription>
              {editing ? rowDetail(editing) : ""}
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-3">
            <div className="flex flex-col gap-1.5">
              <Label>{t("exp.amount")}</Label>
              <Input
                type="number"
                min={0}
                step="0.01"
                value={formAmount}
                onChange={(e) => setFormAmount(e.target.value)}
                className="h-11 text-base"
                autoFocus
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>{t("common.date")}</Label>
              <Input
                type="date"
                value={formDate}
                onChange={(e) => setFormDate(e.target.value)}
                className="h-11"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>{t("exp.noteOptional")}</Label>
              <Input
                value={formNote}
                onChange={(e) => setFormNote(e.target.value)}
                className="h-11"
              />
            </div>
          </div>

          <DialogFooter className="gap-2 sm:justify-between">
            <Button
              type="button"
              variant="destructive"
              disabled={deleting || saving}
              onClick={() => void removeEntry()}
            >
              {deleting ? <Loader2 className="size-4 animate-spin" /> : null}
              {t("common.delete")}
            </Button>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setDialogOpen(false)}
              >
                {t("sal.cancel")}
              </Button>
              <Button
                type="button"
                disabled={saving || deleting}
                onClick={() => void saveEdit()}
              >
                {saving ? <Loader2 className="size-4 animate-spin" /> : null}
                {t("common.save")}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={receiveOpen}
        onOpenChange={(open) => {
          setReceiveOpen(open);
          if (!open) setReceiving(null);
        }}
      >
        <DialogContent showCloseButton>
          <DialogHeader>
            <DialogTitle>{t("customerDetail.receiveTitle")}</DialogTitle>
            <DialogDescription>
              {receiving
                ? `${receiving.kind === "cheque" ? t("customerDetail.kindCheque") : t("customerDetail.kindPromise")} · ${formatMoney(receiving.amount)} · ${formatDate(receiving.dueDate)}`
                : t("customerDetail.receiveDesc")}
            </DialogDescription>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {t("customerDetail.receiveDesc")}
          </p>
          <div className="grid gap-3">
            <div className="flex flex-col gap-1.5">
              <Label>Amount received now</Label>
              <Input
                type="number"
                min={0.01}
                max={
                  receiving
                    ? Math.max(
                        0,
                        receiving.amount - (receiving.receivedAmount || 0),
                      )
                    : undefined
                }
                step="0.01"
                value={receiveAmount}
                onChange={(e) => setReceiveAmount(e.target.value)}
                placeholder={
                  receiving
                    ? String(
                        Math.max(
                          0,
                          receiving.amount - (receiving.receivedAmount || 0),
                        ),
                      )
                    : "0"
                }
                className="h-11 font-data text-base"
              />
              <p className="text-xs text-muted-foreground">
                Remaining:{" "}
                {receiving
                  ? formatMoney(
                      Math.max(
                        0,
                        receiving.amount - (receiving.receivedAmount || 0),
                      ),
                    )
                  : "—"}
                . Leave blank for the full remaining amount.
              </p>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>{t("common.date")}</Label>
              <Input
                type="date"
                value={receiveDate}
                onChange={(e) => setReceiveDate(e.target.value)}
                className="h-11"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>{t("common.method")}</Label>
              <select
                className="h-11 rounded-lg border border-input bg-transparent px-2.5 text-sm dark:bg-input/30"
                value={receiveMethod}
                onChange={(e) => setReceiveMethod(e.target.value)}
              >
                <option value="cash">{t("common.cash")}</option>
                <option value="cheque">{t("common.cheque")}</option>
                <option value="online">{t("common.online")}</option>
              </select>
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setReceiveOpen(false)}
            >
              {t("sal.cancel")}
            </Button>
            <Button
              type="button"
              disabled={receiveBusy}
              onClick={() => void receiveNow()}
            >
              {receiveBusy ? <Loader2 className="size-4 animate-spin" /> : null}
              {t("customerDetail.receiveNow")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={editInstOpen}
        onOpenChange={(open) => {
          setEditInstOpen(open);
          if (!open) setEditingInst(null);
        }}
      >
        <DialogContent showCloseButton>
          <DialogHeader>
            <DialogTitle>{t("customerDetail.editChequePromise")}</DialogTitle>
            <DialogDescription>
              {t("customerDetail.chequePromiseDesc")}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="flex h-9 overflow-hidden rounded-lg border border-input">
              <button
                type="button"
                className={`flex-1 px-3 text-sm ${instKind === "cheque" ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}
                onClick={() => setInstKind("cheque")}
              >
                {t("customerDetail.kindCheque")}
              </button>
              <button
                type="button"
                className={`flex-1 px-3 text-sm ${instKind === "promise" ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}
                onClick={() => setInstKind("promise")}
              >
                {t("customerDetail.kindPromise")}
              </button>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>{t("exp.amount")}</Label>
              <Input
                type="number"
                min={0}
                step="0.01"
                value={instAmount}
                onChange={(e) => setInstAmount(e.target.value)}
                className="h-11 text-base"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>{t("common.date")}</Label>
              <Input
                type="date"
                value={instRecorded}
                onChange={(e) => setInstRecorded(e.target.value)}
                className="h-11"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>{t("customerDetail.dueDate")}</Label>
              <Input
                type="date"
                value={instDue}
                onChange={(e) => setInstDue(e.target.value)}
                className="h-11"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>{t("exp.noteOptional")}</Label>
              <Input
                value={instNote}
                onChange={(e) => setInstNote(e.target.value)}
                className="h-11"
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setEditInstOpen(false)}
            >
              {t("sal.cancel")}
            </Button>
            <Button
              type="button"
              disabled={instBusy}
              onClick={() => void saveInstrument()}
            >
              {instBusy ? <Loader2 className="size-4 animate-spin" /> : null}
              {t("common.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={discountOpen} onOpenChange={setDiscountOpen}>
        <DialogContent showCloseButton>
          <DialogHeader>
            <DialogTitle>{t("customerDetail.applyDiscount")}</DialogTitle>
            <DialogDescription>
              {t("customerDetail.applyDiscountDesc")}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="flex flex-col gap-1.5">
              <Label>{t("customerDetail.discountGiven")}</Label>
              <Input
                type="number"
                min={0}
                step="0.01"
                value={discountAmount}
                onChange={(e) => setDiscountAmount(e.target.value)}
                className="h-11 font-data text-base"
                placeholder="0"
                autoFocus
              />
              <p className="text-xs text-muted-foreground">
                {t("customerDetail.discountGivenHint")}
              </p>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>{t("customerDetail.amountReceived")}</Label>
              <Input
                type="number"
                min={0}
                step="0.01"
                value={discountReceived}
                onChange={(e) => setDiscountReceived(e.target.value)}
                className="h-11 font-data text-base"
                placeholder="0"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>{t("common.date")}</Label>
              <Input
                type="date"
                value={discountDate}
                onChange={(e) => setDiscountDate(e.target.value)}
                className="h-11"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>{t("exp.noteOptional")}</Label>
              <Input
                value={discountNotes}
                onChange={(e) => setDiscountNotes(e.target.value)}
                className="h-11"
              />
            </div>
            <p className="text-sm text-muted-foreground">
              {t("customerDetail.settlePreview", {
                due: formatMoney(Math.max(0, totals.closing)),
                received: formatMoney(
                  Math.max(0, Number(discountReceived) || 0),
                ),
                discount: formatMoney(Math.max(0, Number(discountAmount) || 0)),
                left: formatMoney(
                  Math.max(
                    0,
                    Math.max(0, totals.closing) -
                      Math.max(0, Number(discountReceived) || 0) -
                      Math.max(0, Number(discountAmount) || 0),
                  ),
                ),
              })}
            </p>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setDiscountOpen(false)}
            >
              {t("sal.cancel")}
            </Button>
            <Button
              type="button"
              disabled={discountBusy}
              onClick={() => void submitDiscount()}
            >
              {discountBusy ? (
                <Loader2 className="size-4 animate-spin" />
              ) : null}
              {t("common.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
