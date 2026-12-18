"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  Download,
  FileSpreadsheet,
  FileText,
  Loader2,
  Mic,
  ScrollText,
  Send,
  Sparkles,
  Trash2,
  TriangleAlert,
  Volume2,
  VolumeX,
} from "lucide-react";
import { toast } from "sonner";
import { apiError, isSameDayDuplicate } from "@/lib/materials-api";
import {
  cancelCopilotProposal,
  confirmCopilotProposal,
  downloadCopilotReport,
  getCopilotStatus,
  sendCopilotMessage,
  type CopilotDownload,
  type CopilotProposal,
} from "@/lib/copilot-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { useCopilotDictation } from "./use-copilot-dictation";
import { useCopilotSpeech } from "./use-copilot-speech";
import { useVoiceActivity } from "./use-voice-activity";

type ChatLine = {
  id: string;
  role: "user" | "assistant";
  text: string;
  downloads?: CopilotDownload[];
};

/** Human label for the screen the user is on, sent as context with each message. */
function pageLabel(pathname: string | null) {
  if (!pathname) return null;
  const map: Array<[string, string]> = [
    ["/dashboard/builty", "Builty"],
    ["/dashboard/party", "Parties"],
    ["/dashboard/suppliers", "Suppliers"],
    ["/dashboard/production", "Production"],
    ["/dashboard/inventory", "Inventory"],
    ["/dashboard/expenses/salaries", "Salaries"],
    ["/dashboard/expenses", "Expenses"],
    ["/dashboard/claims", "Claims"],
    ["/dashboard/cheques", "Cheques"],
    ["/dashboard/reports", "Reports"],
    ["/dashboard/products", "Products"],
  ];
  const hit = map.find(([href]) => pathname === href || pathname.startsWith(`${href}/`));
  return hit ? hit[1] : null;
}

/**
 * Builties are what this is used for all day, so the empty panel offers that
 * one thing rather than a menu. The message is Roman Urdu because the
 * assistant answers in whatever language it is addressed in, and that is the
 * language the shop floor works in.
 */
const NEW_BUILTY_PROMPT = "Nayi builty banani hai";

let lineId = 0;
function nextId() {
  lineId += 1;
  return `line-${lineId}`;
}

/** A built report, with its own progress and error state. */
function ReportDownload({ file }: { file: CopilotDownload }) {
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    try {
      await downloadCopilotReport(file);
    } catch (err) {
      toast.error(apiError(err, "Could not build that report."));
    } finally {
      setBusy(false);
    }
  }

  const Icon = file.format === "pdf" ? FileText : FileSpreadsheet;

  return (
    <button
      type="button"
      onClick={save}
      disabled={busy}
      className="mt-2 flex w-full items-center gap-3 rounded-lg border border-border px-3 py-2 text-start text-sm hover:bg-muted disabled:opacity-60"
    >
      <Icon className="size-5 shrink-0 text-primary" />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{file.label}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {file.period} · {file.format.toUpperCase()}
        </span>
      </span>
      {busy ? (
        <Loader2 className="size-4 shrink-0 animate-spin" />
      ) : (
        <Download className="size-4 shrink-0" />
      )}
    </button>
  );
}

export function CopilotPanel({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [lines, setLines] = useState<ChatLine[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [proposal, setProposal] = useState<CopilotProposal | null>(null);
  const [confirming, setConfirming] = useState(false);
  /** Set when the server reports a same-day duplicate; a second confirm forces it. */
  const [duplicateWarning, setDuplicateWarning] = useState<string | null>(null);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [neuralVoice, setNeuralVoice] = useState(false);
  const [chunkSpeech, setChunkSpeech] = useState(true);
  /**
   * Set when the mic is opened by tapping it, and kept on between turns so the
   * conversation can continue without reaching for the button each time.
   */
  const [handsFree, setHandsFree] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open || configured !== null) return;
    getCopilotStatus()
      .then((s) => {
        setConfigured(s.configured);
        setNeuralVoice(Boolean(s.neuralVoice));
        setChunkSpeech(s.chunkSpeech !== false);
      })
      .catch(() => setConfigured(false));
  }, [open, configured]);

  useEffect(() => {
    if (!open) return;
    setTimeout(() => inputRef.current?.focus(), 80);
    // Opening the panel is a tap, so it stands as the gesture that lets audio
    // play later. Listening still waits for the microphone button — opening
    // the assistant to read something should not switch the microphone on.
    speech.unlock();
    // speech.unlock is stable; re-running on anything else would interrupt a
    // reply being read out.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  /**
   * Keep the newest content in view.
   *
   * Three things change the transcript's height: new messages, a reply or card
   * rendering, and the live transcript growing word by word while the user
   * speaks. A ResizeObserver catches size changes but not text replaced inside
   * an existing bubble, so a MutationObserver watches the subtree as well.
   * Both scroll on the next frame, once layout has settled.
   *
   * Following stops while the user is reading further up, and resumes when
   * they come back to the bottom or anything new arrives.
   */
  const stickToBottom = useRef(true);
  const scrollToEnd = useCallback(() => {
    const view = scrollRef.current;
    if (!view) return;
    stickToBottom.current = true;
    requestAnimationFrame(() => {
      view.scrollTop = view.scrollHeight;
    });
  }, []);

  useEffect(() => {
    const view = scrollRef.current;
    const content = contentRef.current;
    if (!view || !content) return undefined;

    const atBottom = () => view.scrollHeight - view.scrollTop - view.clientHeight < 80;
    const onScroll = () => {
      stickToBottom.current = atBottom();
    };

    let frame = 0;
    const follow = () => {
      if (!stickToBottom.current) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        view.scrollTop = view.scrollHeight;
      });
    };

    view.addEventListener("scroll", onScroll, { passive: true });
    const resize = new ResizeObserver(follow);
    resize.observe(content);
    const mutate = new MutationObserver(follow);
    mutate.observe(content, { childList: true, subtree: true, characterData: true });
    follow();

    return () => {
      cancelAnimationFrame(frame);
      view.removeEventListener("scroll", onScroll);
      resize.disconnect();
      mutate.disconnect();
    };
    // Re-attached on every open: the sheet builds fresh nodes each time, and an
    // observer left on the old ones silently stops following.
  }, [open]);


  const speech = useCopilotSpeech({ neural: neuralVoice, chunked: chunkSpeech });
  const voiceActivity = useVoiceActivity();

  const push = useCallback(
    (role: ChatLine["role"], text: string, downloads?: CopilotDownload[]) => {
      setLines((prev) => [...prev, { id: nextId(), role, text, downloads }]);
    },
    []
  );

  const send = useCallback(
    async (raw: string) => {
      const text = raw.trim();
      if (!text || busy) return;

      speech.stop();
      push("user", text);
      setInput("");
      setProposal(null);
      setDuplicateWarning(null);
      setBusy(true);
      try {
        const res = await sendCopilotMessage({
          message: text,
          conversationId,
          pageContext: pageLabel(pathname),
        });
        setConversationId(res.conversationId);
        if (res.reply) {
          push("assistant", res.reply, res.downloads?.length ? res.downloads : undefined);
          // Urdu script when the assistant supplied it, so the voice does not
          // have to go through transliteration before it can start.
          speech.speak(res.speech?.trim() || res.reply);
        }
        setProposal(res.proposal);

        // "take me to X" — go there, and get out of the way so they can see it.
        if (res.navigation?.href) {
          router.push(res.navigation.href);
          onOpenChange(false);
        }
      } catch (err) {
        push("assistant", apiError(err, "Could not reach the assistant."));
      } finally {
        setBusy(false);
      }
    },
    [busy, conversationId, pathname, push, speech, router, onOpenChange]
  );

  // Speaking is a shortcut for typing and pressing send: stop the mic and the
  // sentence goes straight to the assistant. The confirm card is still the
  // gate for anything that writes, so a misheard word cannot save by itself.
  const dictation = useCopilotDictation({
    // Anything already typed stays in front of what was spoken, so half-typing
    // a message and finishing it out loud does not drop the typed part.
    onComplete: (spoken) => void send([input.trim(), spoken].filter(Boolean).join(" ")),
    // Silence just hands back to the level watcher, which waits indefinitely
    // without holding speech recognition open.
    onIdle: () => undefined,
  });

  // Never leave the microphone live behind a closed panel. Depends on the two
  // stable values rather than the hook object, which is new on every render.
  const { listening: micLive, stop: stopMic, start: startMic } = dictation;

  // Anything new pulls the view back down, even after reading further up.
  useEffect(() => {
    scrollToEnd();
  }, [lines.length, proposal, busy, micLive, scrollToEnd]);

  /**
   * Hands-free: speaking is what opens the microphone.
   *
   * Rather than holding speech recognition open and timing out, a cheap
   * microphone stream watches the level and starts recognition only when the
   * user actually speaks. That covers both waiting between turns and talking
   * over a reply, and it does not expire, so the assistant stays ready for as
   * long as hands-free is on.
   *
   * The stream is opened with echo cancellation, so the assistant's own voice
   * does not trigger it. It stays shut while a confirmation card is up, since
   * that turn needs a decision rather than a sentence.
   */
  const assistantSpeaking = speech.speaking;

  // Never leave the microphone or the voice running behind a closed panel.
  const stopSpeech = speech.stop;
  useEffect(() => {
    if (open) return;
    if (micLive) stopMic({ emit: false });
    stopSpeech();
    setHandsFree(false);
  }, [open, micLive, stopMic, stopSpeech]);

  const { watch: watchForSpeech, stop: stopWatching } = voiceActivity;
  useEffect(() => {
    // A waiting card does not stop it: saying "rate 300 kar do" is how a card
    // gets corrected, so the microphone has to stay ready.
    if (!open || !handsFree || micLive || busy) {
      stopWatching();
      return undefined;
    }

    // While a reply is being read out, recognition cannot run — it would
    // transcribe the assistant. Only here is the microphone level used, to
    // notice the user talking over it.
    if (assistantSpeaking) {
      void watchForSpeech(() => {
        stopSpeech();
        startMic();
      });
      return () => stopWatching();
    }

    // Otherwise recognition itself does the listening, which is what detects
    // speech reliably. It waits indefinitely rather than closing after a few
    // seconds of quiet.
    stopWatching();
    const timer = setTimeout(() => startMic({ waitForever: true }), 300);
    return () => clearTimeout(timer);
  }, [
    open,
    handsFree,
    micLive,
    busy,
    assistantSpeaking,
    watchForSpeech,
    stopWatching,
    stopSpeech,
    startMic,
  ]);

  async function confirm(force = false) {
    if (!proposal || !conversationId) return;
    setConfirming(true);
    try {
      const res = await confirmCopilotProposal({
        conversationId,
        proposalId: proposal.proposalId,
        force,
      });
      setProposal(null);
      setDuplicateWarning(null);
      push("assistant", res.summary);
      speech.speak(res.summary);
      toast.success(res.summary);
    } catch (err) {
      if (isSameDayDuplicate(err)) {
        // Keep the card open — the user decides whether this really is a duplicate.
        setDuplicateWarning(apiError(err, "This looks like a duplicate entry."));
      } else {
        const message = apiError(err, "Could not save that.");
        setProposal(null);
        push("assistant", message);
        toast.error(message);
      }
    } finally {
      setConfirming(false);
    }
  }

  async function cancel() {
    if (!proposal || !conversationId) return;
    const current = proposal;
    setProposal(null);
    setDuplicateWarning(null);
    push("assistant", "Cancelled — nothing was saved.");
    try {
      await cancelCopilotProposal({
        conversationId,
        proposalId: current.proposalId,
      });
    } catch {
      /* the card is already gone from the UI; nothing was written either way */
    }
  }

  function reset() {
    setHandsFree(false);
    speech.stop();
    setLines([]);
    setConversationId(null);
    setProposal(null);
    setDuplicateWarning(null);
    setInput("");
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
        {/* pe-14 keeps these clear of the sheet's own close button, which is
            absolutely positioned at top-3 right-3. */}
        <SheetHeader className="flex-row items-center justify-between border-b py-3 ps-4 pe-14">
          <SheetTitle className="flex items-center gap-2 text-base">
            <Sparkles className="size-4 text-primary" />
            Assistant
          </SheetTitle>
          <div className="flex items-center gap-1">
            {speech.available && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={speech.enabled ? "Turn off spoken replies" : "Read replies aloud"}
                aria-pressed={speech.enabled}
                title={speech.enabled ? "Spoken replies on" : "Read replies aloud"}
                onClick={() => {
                  speech.unlock();
                  speech.toggle();
                }}
              >
                {speech.enabled ? (
                  <Volume2 className={cn("size-4", speech.speaking && "text-primary")} />
                ) : (
                  <VolumeX className="size-4 text-muted-foreground" />
                )}
              </Button>
            )}
            {lines.length > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Start a new chat"
                title="Start a new chat"
                onClick={reset}
              >
                <Trash2 className="size-4" />
              </Button>
            )}
          </div>
        </SheetHeader>

        <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-4">
          <div ref={contentRef} className="space-y-3">
          {configured === false && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
              The assistant is not set up on the server yet. Add{" "}
              <code className="font-mono text-xs">ANTHROPIC_API_KEY</code> to the backend
              environment and restart it.
            </div>
          )}

          {lines.length === 0 && configured !== false && (
            <div className="space-y-4 pt-2">
              <button
                type="button"
                onClick={() => {
                  speech.unlock();
                  void send(NEW_BUILTY_PROMPT);
                }}
                className="flex w-full items-center gap-3 rounded-lg border-2 border-primary/50 bg-primary/5 px-4 py-3 text-start hover:bg-primary/10"
              >
                <ScrollText className="size-5 shrink-0 text-primary" />
                <span className="min-w-0">
                  <span className="block text-sm font-semibold">New builty</span>
                  <span className="block text-xs text-muted-foreground">
                    Party, builty number, product and quantity — the rate is filled in
                  </span>
                </span>
              </button>

              <p className="text-xs text-muted-foreground">
                Or just ask — stock, balances, sales, payments, reports.
              </p>
            </div>
          )}

          {lines.map((line) => (
            <div key={line.id} className={cn(line.role === "user" && "flex flex-col items-end")}>
              <div
                className={cn(
                  "max-w-[85%] whitespace-pre-wrap rounded-lg px-3 py-2 text-sm",
                  line.role === "user"
                    ? "ms-auto bg-primary text-primary-foreground"
                    : "bg-muted"
                )}
              >
                {line.text}
              </div>
              {line.downloads?.map((file) => (
                <ReportDownload key={`${line.id}-${file.url}`} file={file} />
              ))}
            </div>
          ))}

          {dictation.listening && (
            <div className="ms-auto max-w-[85%] rounded-lg border border-dashed border-primary/60 px-3 py-2 text-sm text-muted-foreground">
              {dictation.interim || "Listening…"}
            </div>
          )}

          {busy && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Thinking…
            </div>
          )}

          {proposal && (
            <div className="rounded-lg border-2 border-primary/50 bg-card p-3">
              <p className="mb-2 text-sm font-semibold">{proposal.preview.title}</p>
              <dl className="space-y-1">
                {proposal.preview.rows.map((row, i) => (
                  <div key={`${row.label}-${i}`} className="flex justify-between gap-3 text-sm">
                    <dt className="text-muted-foreground">{row.label}</dt>
                    <dd className="text-end font-medium">{row.value}</dd>
                  </div>
                ))}
              </dl>
              {proposal.preview.note && (
                <p className="mt-2 text-xs text-muted-foreground">{proposal.preview.note}</p>
              )}
              {handsFree && (
                <p className="mt-2 text-xs text-muted-foreground">
                  Say a change, or confirm.
                </p>
              )}

              {duplicateWarning && (
                <div className="mt-3 flex gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
                  <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600" />
                  <span>{duplicateWarning}</span>
                </div>
              )}

              <div className="mt-3 flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  className="flex-1"
                  disabled={confirming}
                  onClick={() => confirm(Boolean(duplicateWarning))}
                >
                  {confirming && <Loader2 className="size-4 animate-spin" />}
                  {duplicateWarning ? "Save anyway" : "Confirm & save"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={confirming}
                  onClick={cancel}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}
          </div>
        </div>

        <form
          className="flex items-center gap-2 border-t p-3"
          onSubmit={(e) => {
            e.preventDefault();
            speech.unlock();
            setHandsFree(false);
            void send(input);
          }}
        >
          <Input
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={
              dictation.listening
                ? "Listening — stop speaking and it sends"
                : handsFree
                  ? "Hands-free — just speak"
                  : "Ask or tell me what to record…"
            }
            disabled={busy || dictation.listening || configured === false}
            autoComplete="off"
          />
          {dictation.supported && (
            <Button
              type="button"
              size="icon-sm"
              variant={dictation.listening ? "default" : "outline"}
              className={cn(
                "relative shrink-0",
                dictation.listening && "bg-red-500 text-white hover:bg-red-500/90",
                // Hands-free but not listening yet: the mic is about to reopen.
                !dictation.listening && handsFree && "border-red-400 text-red-500"
              )}
              disabled={busy || configured === false}
              aria-label={dictation.listening ? "Send now" : "Speak"}
              aria-pressed={dictation.listening || handsFree}
              title={
                dictation.listening
                  ? "Send now (or just stop speaking)"
                  : speech.speaking
                    ? "Interrupt and speak"
                    : handsFree
                      ? "Hands-free on — tap to speak now"
                      : "Speak"
              }
              onClick={() => {
                // Inside the tap, so a later reply is allowed to play on mobile.
                speech.unlock();
                if (dictation.listening) {
                  // Send what has been said so far and end the session.
                  setHandsFree(false);
                  dictation.stop();
                  return;
                }
                // Cut the assistant off mid-sentence and listen straight away —
                // waiting for it to finish before you can speak is the slowest
                // part of a back-and-forth.
                speech.stop();
                setHandsFree(true);
                dictation.start();
              }}
            >
              <Mic className="size-4" />
              {dictation.listening && (
                <span className="absolute inset-0 animate-ping rounded-[inherit] bg-red-400/40" />
              )}
            </Button>
          )}
          <Button
            type="submit"
            size="icon-sm"
            disabled={busy || !input.trim() || configured === false}
            aria-label="Send"
          >
            <Send className="size-4" />
          </Button>
        </form>
      </SheetContent>
    </Sheet>
  );
}
