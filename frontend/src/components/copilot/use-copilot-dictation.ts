"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { isSpeechSupported, VoiceRecognizer } from "@/lib/voice/speech";
import { applyVocabularyRewrites } from "@/lib/voice/smart-speech";
import {
  getVoiceGrammarPhrases,
  subscribeVoiceModel,
} from "@/lib/voice/voice-model";

/**
 * Dictation for the assistant composer.
 *
 * Unlike the voice-entry panel, nothing here parses intent — the transcript is
 * just text for the model. Only the speech engine's own mishearings are
 * repaired (brand names, "builty", units), using the catalogue-trained grammar
 * so product and party names come through intact.
 */
/**
 * Silence after speech that ends the turn. Short enough to feel responsive,
 * long enough to survive a pause for thought mid-sentence.
 */
const SILENCE_MS = 3000;
/** Longer grace before the first word, so tapping then thinking is fine. */
const FIRST_WORD_MS = 8000;

export function useCopilotDictation({
  onComplete,
  onIdle,
}: {
  /** Called once when the user stops, with everything they said. */
  onComplete: (text: string) => void;
  /**
   * Called when listening timed out without catching a word — the user walked
   * away or changed their mind. Hands-free mode uses this to switch itself off
   * instead of re-opening the microphone forever.
   */
  onIdle?: () => void;
}) {
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const [supported, setSupported] = useState(true);

  const recognizer = useRef<VoiceRecognizer | null>(null);
  /** Assigned once the recognizer is built; re-arms the silence countdown. */
  const armSilenceRef = useRef<((ms: number) => void) | null>(null);
  const finalText = useRef("");
  const silenceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Set by start(); called when the silence timer runs out. */
  const autoStop = useRef<(() => void) | null>(null);
  /** Kept in refs so the recognizer's handlers never close over stale ones. */
  const onCompleteRef = useRef(onComplete);
  const onIdleRef = useRef(onIdle);

  useEffect(() => {
    onCompleteRef.current = onComplete;
    onIdleRef.current = onIdle;
  }, [onComplete, onIdle]);

  useEffect(() => {
    setSupported(isSpeechSupported());
    if (!isSpeechSupported()) return undefined;

    const voice = new VoiceRecognizer();
    recognizer.current = voice;
    voice.setLang("en-US");
    voice.setGrammarPhrases(getVoiceGrammarPhrases());

    // The trained model refreshes when the catalogue changes.
    const unsubscribe = subscribeVoiceModel((model) => {
      voice.setGrammarPhrases(model?.phrases || getVoiceGrammarPhrases());
    });

    const armSilence = (ms: number) => {
      if (silenceTimer.current) clearTimeout(silenceTimer.current);
      silenceTimer.current = setTimeout(() => {
        silenceTimer.current = null;
        autoStop.current?.();
      }, ms);
    };

    voice.setHandlers({
      onInterim: (text) => {
        setInterim(text);
        armSilence(SILENCE_MS);
      },
      onFinal: (text) => {
        finalText.current = `${finalText.current} ${text}`.trim();
        setInterim("");
        armSilence(SILENCE_MS);
      },
      onError: () => {
        if (silenceTimer.current) clearTimeout(silenceTimer.current);
        silenceTimer.current = null;
        setListening(false);
        setInterim("");
      },
      onEnd: () => setListening(false),
    });

    armSilenceRef.current = armSilence;

    return () => {
      unsubscribe();
      if (silenceTimer.current) clearTimeout(silenceTimer.current);
      silenceTimer.current = null;
      voice.stop(true);
      recognizer.current = null;
    };
  }, []);

  const stop = useCallback(
    ({ emit = true }: { emit?: boolean } = {}) => {
      if (silenceTimer.current) clearTimeout(silenceTimer.current);
      silenceTimer.current = null;
      autoStop.current = null;
      recognizer.current?.stop(true);
      setListening(false);
      setInterim("");

      const spoken = applyVocabularyRewrites(finalText.current);
      finalText.current = "";
      if (emit && spoken) onCompleteRef.current(spoken);
      return spoken;
    },
    []
  );

  /**
   * `waitForever` keeps the microphone open until something is actually said,
   * instead of closing after the usual grace period. Hands-free uses it so the
   * assistant stays ready between turns without the user tapping again;
   * detecting speech with recognition itself is far more reliable than
   * watching the microphone level for it.
   */
  const start = useCallback(
    ({ waitForever = false }: { waitForever?: boolean } = {}) => {
      if (!recognizer.current) return;
      finalText.current = "";
      setInterim("");
      setListening(true);
      // Stopping on silence sends whatever was said, exactly as a second tap
      // on the mic would.
      autoStop.current = () => {
        const spoken = stop();
        if (!spoken) onIdleRef.current?.();
      };
      if (!waitForever) armSilenceRef.current?.(FIRST_WORD_MS);
      recognizer.current.start();
    },
    [stop]
  );

  const toggle = useCallback(() => {
    if (listening) stop();
    else start();
  }, [listening, start, stop]);

  return { supported, listening, interim, start, stop, toggle };
}
