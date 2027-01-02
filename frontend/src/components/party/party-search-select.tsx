"use client";

import { useEffect, useRef, useState } from "react";
import { Search } from "lucide-react";
import { useI18n } from "@/hooks/use-i18n";
import type { Customer } from "@/lib/sales-api";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/** Party picker with a search box; matches name, phone or address. */
export function PartySearchSelect({
  parties,
  value,
  onChange,
}: {
  parties: Customer[];
  value: string;
  onChange: (id: string) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const selected = parties.find((p) => p._id === value);
  const q = search.trim().toLowerCase();
  const filtered = parties.filter(
    (p) => !q || [p.name, p.phone, p.address].some((v) => v?.toLowerCase().includes(q))
  );

  useEffect(() => {
    if (!open) return;
    function onDocClick(e: MouseEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open]);

  return (
    <div ref={rootRef} className="overflow-hidden rounded-lg border border-input">
      <button
        type="button"
        className="flex min-h-11 w-full items-center px-3 py-2.5 text-left text-base hover:bg-muted/50"
        onClick={() => {
          setOpen((v) => !v);
          setSearch("");
        }}
      >
        <span className={cn("truncate", !selected && "text-muted-foreground")}>
          {selected?.name || t("claims.select")}
        </span>
      </button>
      {open && (
        <div className="border-t border-border bg-card">
          <div className="relative border-b border-border p-2">
            <Search className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="h-11 pl-9"
              placeholder={t("claims.searchParty")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              // Enter would otherwise submit the surrounding form.
              onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
              autoFocus
            />
          </div>
          <div className="max-h-56 overflow-y-auto">
            {filtered.length === 0 ? (
              <p className="px-3 py-4 text-center text-sm text-muted-foreground">{t("claims.noPartyMatch")}</p>
            ) : (
              filtered.map((p) => (
                <button
                  key={p._id}
                  type="button"
                  className={cn("flex w-full px-3 py-2.5 text-left text-base hover:bg-muted", value === p._id && "bg-muted")}
                  onClick={() => {
                    onChange(p._id);
                    setOpen(false);
                  }}
                >
                  {p.name}
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
