"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { usePersistedDateRange } from "@/hooks/use-persisted-date-range";
import { useI18n } from "@/hooks/use-i18n";
import { cn } from "@/lib/utils";
import { todayInput } from "@/lib/date-range";

type DateRangeFilterProps = {
  className?: string;
  showAll?: boolean;
  showToday?: boolean;
  inputClassName?: string;
};

export function DateRangeFilter({
  className,
  showAll = false,
  showToday = false,
  inputClassName,
}: DateRangeFilterProps) {
  const { t } = useI18n();
  const id = useId();
  const fromId = `${id}-from`;
  const toId = `${id}-to`;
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
    setRange,
    isAll,
  } = usePersistedDateRange();
  // Until a button or field is used, a saved one-day range opens as "One date".
  const [choice, setChoice] = useState<boolean | null>(null);
  const oneDate = choice ?? (Boolean(dateFrom) && dateFrom === dateTo);

  function pickOneDate() {
    const day = dateTo || todayInput();
    setRange(day, day);
    setChoice(true);
  }

  return (
    <div className={cn("flex flex-wrap items-end gap-2", className)}>
      {showAll ? (
        <Button
          type="button"
          size="sm"
          variant={isAll ? "default" : "outline"}
          onClick={() => {
            setChoice(false);
            clearRange();
          }}
        >
          {t("common.all")}
        </Button>
      ) : null}
      {showToday ? (
        <Button
          type="button"
          size="sm"
          variant={isToday ? "default" : "outline"}
          onClick={setToday}
        >
          {t("common.today")}
        </Button>
      ) : null}
      <Button
        type="button"
        size="sm"
        variant={isThisMonth ? "default" : "outline"}
        onClick={() => {
          setChoice(false);
          setThisMonth();
        }}
      >
        {t("common.thisMonth")}
      </Button>
      <Button
        type="button"
        size="sm"
        variant={oneDate ? "default" : "outline"}
        aria-pressed={oneDate}
        onClick={() => (oneDate ? setChoice(false) : pickOneDate())}
      >
        {t("common.oneDate")}
      </Button>
      {oneDate ? (
        <div className="grid gap-1.5">
          <Label htmlFor={fromId}>{t("common.date")}</Label>
          <Input
            id={fromId}
            type="date"
            className={cn("w-auto", inputClassName)}
            value={dateFrom}
            onChange={(e) => setRange(e.target.value, e.target.value)}
          />
        </div>
      ) : (
        <>
          <div className="grid gap-1.5">
            <Label htmlFor={fromId}>{t("common.from")}</Label>
            <Input
              id={fromId}
              type="date"
              className={cn("w-auto", inputClassName)}
              value={dateFrom}
              onChange={(e) => {
                setChoice(false);
                setDateFrom(e.target.value);
              }}
              onInput={(e) => setDateFrom((e.target as HTMLInputElement).value)}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={toId}>{t("common.to")}</Label>
            <Input
              id={toId}
              type="date"
              className={cn("w-auto", inputClassName)}
              value={dateTo}
              onChange={(e) => {
                setChoice(false);
                setDateTo(e.target.value);
              }}
              onInput={(e) => setDateTo((e.target as HTMLInputElement).value)}
            />
          </div>
        </>
      )}
    </div>
  );
}
