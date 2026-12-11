"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * The panel pulls in the chat stack, so it is only loaded once the user opens
 * it — the launcher button itself ships on every dashboard page.
 */
const CopilotPanel = dynamic(
  () => import("./copilot-panel").then((m) => m.CopilotPanel),
  { ssr: false }
);

export function CopilotLauncher() {
  const [open, setOpen] = useState(false);
  /** Stays true after the first open so the panel keeps its conversation. */
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    if (open) setMounted(true);
  }, [open]);

  // Ctrl/Cmd + K opens the assistant from anywhere.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((prev) => !prev);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      <Button
        type="button"
        size="icon-lg"
        className="fixed bottom-5 end-5 z-40 rounded-full shadow-lg"
        aria-label="Open assistant"
        title="Assistant (Ctrl+K)"
        onClick={() => setOpen(true)}
      >
        <Sparkles className="size-5" />
      </Button>

      {mounted && <CopilotPanel open={open} onOpenChange={setOpen} />}
    </>
  );
}
