"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/hooks/use-i18n";

/**
 * Table scroller with left/right buttons that appear only when the content is
 * wider than the screen. Rows scroll inside it (hence the max height) so the
 * table header can stay pinned: a sideways scroller captures sticky children.
 *
 * Tables inside are compact (`.dense-table` in globals.css) to fit more rows,
 * and text wraps before the table is allowed to scroll sideways.
 *
 * The buttons stick to the bottom of the page scroller, so ancestors in between
 * must use `overflow-clip`, not `overflow-hidden`. Their negative offsets cancel
 * the padding of <main> in the dashboard layout.
 */
export function HorizontalScroll({ children }: { children: React.ReactNode }) {
  const { t } = useI18n();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [canLeft, setCanLeft] = useState(false);
  const [canRight, setCanRight] = useState(false);

  const update = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    // In RTL (Urdu) scrollLeft runs from 0 down to -max.
    const rtl = getComputedStyle(el).direction === "rtl";
    const fromLeft = rtl ? max + el.scrollLeft : el.scrollLeft;
    setCanLeft(max > 1 && fromLeft > 1);
    setCanRight(max > 1 && fromLeft < max - 1);
  }, []);

  useEffect(() => {
    const observer = new ResizeObserver(update);
    if (scrollerRef.current) observer.observe(scrollerRef.current);
    if (contentRef.current) observer.observe(contentRef.current);
    return () => observer.disconnect();
  }, [update]);

  const scroll = (direction: 1 | -1) => {
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollBy({
      left: direction * el.clientWidth * 0.6,
      behavior: "smooth",
    });
  };

  return (
    <>
      <div
        ref={scrollerRef}
        className="dense-table max-h-[calc(100svh-8rem)] overflow-auto [&_[data-slot=table-header]]:sticky [&_[data-slot=table-header]]:top-0 [&_[data-slot=table-header]]:z-20 [&_[data-slot=table-header]]:bg-card [&_[data-slot=table-header]]:shadow-sm"
        onScroll={update}
      >
        <div ref={contentRef} className="w-full min-w-min">
          {children}
        </div>
      </div>
      {canLeft || canRight ? (
        <div
          dir="ltr"
          className="sticky -bottom-3 z-30 flex justify-center gap-2 border-t bg-card p-1 sm:-bottom-4 lg:-bottom-6"
        >
          <Button
            type="button"
            size="sm"
            className="h-7"
            disabled={!canLeft}
            onClick={() => scroll(-1)}
          >
            <ChevronLeft className="size-5" />
            {t("common.scrollLeft")}
          </Button>
          <Button
            type="button"
            size="sm"
            className="h-7"
            disabled={!canRight}
            onClick={() => scroll(1)}
          >
            {t("common.scrollRight")}
            <ChevronRight className="size-5" />
          </Button>
        </div>
      ) : null}
    </>
  );
}
