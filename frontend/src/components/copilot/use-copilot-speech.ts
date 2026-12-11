"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { fetchCopilotSpeech } from "@/lib/copilot-api";

/**
 * Speaks the assistant's replies aloud.
 *
 * Prefers the server's neural voice, which sounds far better than the
 * browser's own synthesiser and has a real Urdu voice. Falls back to browser
 * speech where the server has no engine installed. Either way it is free — the
 * AI key is only ever spent on understanding text.
 *
 * The reply is spoken sentence by sentence: the first one starts playing while
 * the rest are still being generated, so a long answer does not sit silent for
 * several seconds. Each request takes about 1.5s on the server, almost all of
 * it the round trip to Microsoft.
 *
 * Off by default and remembered per browser: a factory office does not want
 * every reply read out loud without asking.
 */

const STORAGE_KEY = "ke-copilot-speak-v1";

/**
 * The first chunk is kept short so audio starts quickly; later ones are longer
 * because they are generated while the previous chunk is still playing.
 */
const FIRST_CHUNK = 90;
const MAX_CHUNK = 220;
/** How far ahead of playback to generate. 1 keeps audio ready without bursts. */
const PREFETCH = 1;

/** Urdu/Arabic script needs an Urdu voice; Roman Urdu reads better in English. */
function isUrduScript(text: string) {
  return /[؀-ۿ]/.test(text);
}

function supported() {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

/**
 * Markdown markers are for the eye, not the ear — "**50,000**" must not be
 * read as "star star fifty thousand".
 */
function speakable(text: string) {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>]/g, " ")
    .replace(/^\s*[-·•]\s*/gm, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Sentence-sized pieces. Sentences are merged until the chunk would exceed its
 * budget, so playback is not choppy but the first chunk still starts early.
 */
function splitForSpeech(text: string) {
  const sentences = text.split(/(?<=[.!?۔؟])\s+/).filter(Boolean);
  const chunks: string[] = [];
  let current = "";

  for (const sentence of sentences) {
    if (!current) {
      current = sentence;
      continue;
    }
    const budget = chunks.length === 0 ? FIRST_CHUNK : MAX_CHUNK;
    if (`${current} ${sentence}`.length > budget) {
      chunks.push(current);
      current = sentence;
    } else {
      current = `${current} ${sentence}`;
    }
  }
  if (current) chunks.push(current);
  return chunks.length ? chunks : [text];
}

function pickVoice(urdu: boolean) {
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  const wanted = urdu ? ["ur-PK", "ur", "hi-IN"] : ["en-US", "en-GB", "en"];
  for (const tag of wanted) {
    const hit = voices.find((v) => v.lang?.toLowerCase().startsWith(tag.toLowerCase()));
    if (hit) return hit;
  }
  return null;
}

export function useCopilotSpeech({ neural }: { neural: boolean }) {
  const [enabled, setEnabled] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [available, setAvailable] = useState(false);

  const enabledRef = useRef(false);
  const neuralRef = useRef(neural);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const urlsRef = useRef<string[]>([]);
  const controllersRef = useRef<AbortController[]>([]);
  /**
   * Bumped on every new utterance and on stop. Async callbacks compare against
   * it and bail out, so a cancelled reply can never resume playing later.
   */
  const runRef = useRef(0);

  useEffect(() => {
    neuralRef.current = neural;
    // Neural speech works even where the browser has no synthesiser at all.
    if (neural) setAvailable(true);
  }, [neural]);

  useEffect(() => {
    if (!supported()) return undefined;
    setAvailable(true);
    try {
      if (window.localStorage.getItem(STORAGE_KEY) === "1") {
        setEnabled(true);
        enabledRef.current = true;
      }
    } catch {
      /* private mode — just stay off */
    }
    // Chrome populates the voice list asynchronously.
    const warm = () => window.speechSynthesis.getVoices();
    warm();
    window.speechSynthesis.addEventListener?.("voiceschanged", warm);
    return () => window.speechSynthesis.removeEventListener?.("voiceschanged", warm);
  }, []);

  const releaseAudio = useCallback(() => {
    for (const controller of controllersRef.current) controller.abort();
    controllersRef.current = [];

    const audio = audioRef.current;
    audioRef.current = null;
    if (audio) {
      // Detach first. Clearing the source fires an `error` event, and with the
      // handler still attached that re-triggered the fallback and spoke the
      // whole reply a second time.
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }

    for (const url of urlsRef.current) URL.revokeObjectURL(url);
    urlsRef.current = [];
  }, []);

  useEffect(() => () => releaseAudio(), [releaseAudio]);

  const stop = useCallback(() => {
    runRef.current += 1;
    releaseAudio();
    if (supported()) window.speechSynthesis.cancel();
    setSpeaking(false);
  }, [releaseAudio]);

  /** Browser synthesiser — the fallback path. */
  const speakInBrowser = useCallback((clean: string, run: number) => {
    if (!supported() || run !== runRef.current) {
      setSpeaking(false);
      return;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(clean);
    const urdu = isUrduScript(clean);
    const voice = pickVoice(urdu);
    if (voice) utterance.voice = voice;
    utterance.lang = voice?.lang || (urdu ? "ur-PK" : "en-US");
    utterance.onend = () => {
      if (run === runRef.current) setSpeaking(false);
    };
    utterance.onerror = () => {
      if (run === runRef.current) setSpeaking(false);
    };
    setSpeaking(true);
    window.speechSynthesis.speak(utterance);
  }, []);

  const speak = useCallback(
    (text: string) => {
      if (!enabledRef.current) return;
      const clean = speakable(text);
      if (!clean) return;

      stop();
      const run = runRef.current;
      setSpeaking(true);

      if (!neuralRef.current) {
        speakInBrowser(clean, run);
        return;
      }

      const chunks = splitForSpeech(clean);
      const pending = new Map<number, Promise<string | null>>();

      const request = (index: number) => {
        if (index >= chunks.length || pending.has(index)) return;
        const controller = new AbortController();
        controllersRef.current.push(controller);
        pending.set(index, fetchCopilotSpeech(chunks[index], controller.signal));
      };

      // Prime the first chunk plus the look-ahead window.
      for (let i = 0; i <= PREFETCH; i += 1) request(i);

      const playFrom = async (index: number): Promise<void> => {
        if (run !== runRef.current) return;
        if (index >= chunks.length) {
          setSpeaking(false);
          releaseAudio();
          return;
        }

        const url = await pending.get(index);
        if (run !== runRef.current) {
          if (url) URL.revokeObjectURL(url);
          return;
        }

        // Only the first chunk falls back to the browser: switching voices
        // halfway through a reply sounds worse than dropping the rest.
        if (!url) {
          if (index === 0) speakInBrowser(clean, run);
          else setSpeaking(false);
          return;
        }

        urlsRef.current.push(url);
        request(index + 1 + PREFETCH);

        const audio = new Audio(url);
        audioRef.current = audio;
        audio.onended = () => {
          if (run !== runRef.current) return;
          audio.onended = null;
          audio.onerror = null;
          void playFrom(index + 1);
        };
        audio.onerror = () => {
          if (run !== runRef.current) return;
          audio.onended = null;
          audio.onerror = null;
          if (index === 0) speakInBrowser(clean, run);
          else setSpeaking(false);
        };
        try {
          await audio.play();
        } catch {
          if (run !== runRef.current) return;
          if (index === 0) speakInBrowser(clean, run);
          else setSpeaking(false);
        }
      };

      void playFrom(0);
    },
    [releaseAudio, speakInBrowser, stop]
  );

  const toggle = useCallback(() => {
    setEnabled((prev) => {
      const next = !prev;
      enabledRef.current = next;
      if (!next) stop();
      try {
        window.localStorage.setItem(STORAGE_KEY, next ? "1" : "0");
      } catch {
        /* preference just will not persist */
      }
      return next;
    });
  }, [stop]);

  return { available, enabled, speaking, speak, stop, toggle };
}
