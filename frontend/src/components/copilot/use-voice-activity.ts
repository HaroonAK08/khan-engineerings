"use client";

import { useCallback, useEffect, useRef } from "react";

/**
 * Notices when the user starts talking, so they can cut the assistant off by
 * speaking instead of reaching for the mic button.
 *
 * Speech recognition cannot be left running during playback — it would
 * transcribe the assistant's own voice. This listens on a separate microphone
 * stream opened with echo cancellation, which removes what the speakers are
 * playing, and only watches the loudness. Recognition starts afterwards, on
 * real speech.
 */

/** Above the room's own noise floor, in RMS over a 0–1 signal. */
const SPEECH_MARGIN = 0.018;
/** Sustained for this long, so a cough or a door does not interrupt. */
const SPEECH_MS = 220;
/** Ignore the first moment of playback, when levels settle. */
const SETTLE_MS = 400;

export function useVoiceActivity() {
  const streamRef = useRef<MediaStream | null>(null);
  const contextRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const stopRef = useRef<(() => void) | null>(null);

  const stop = useCallback(() => {
    if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    stopRef.current = null;
    for (const track of streamRef.current?.getTracks() ?? []) track.stop();
    streamRef.current = null;
    void contextRef.current?.close().catch(() => {});
    contextRef.current = null;
  }, []);

  useEffect(() => () => stop(), [stop]);

  /**
   * Watch until the user speaks, then call `onSpeech` once and stop.
   * Resolves to false where the microphone is unavailable, so the caller can
   * fall back to its usual behaviour.
   */
  const watch = useCallback(
    async (onSpeech: () => void) => {
      stop();
      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        return false;
      }

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: false,
          },
        });
      } catch {
        // Permission refused, or no microphone.
        return false;
      }

      streamRef.current = stream;
      const AudioContextCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioContextCtor) {
        stop();
        return false;
      }

      const context = new AudioContextCtor();
      contextRef.current = context;
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      context.createMediaStreamSource(stream).connect(analyser);

      const samples = new Float32Array(analyser.fftSize);
      const startedAt = performance.now();
      let loudSince: number | null = null;
      /** Rolling floor, so a noisy workshop does not trigger constantly. */
      let floor = 0.01;

      stopRef.current = onSpeech;

      const tick = () => {
        if (!contextRef.current) return;
        analyser.getFloatTimeDomainData(samples);

        let sum = 0;
        for (const v of samples) sum += v * v;
        const level = Math.sqrt(sum / samples.length);
        const now = performance.now();

        if (now - startedAt < SETTLE_MS) {
          floor = Math.max(floor, level);
          rafRef.current = requestAnimationFrame(tick);
          return;
        }

        if (level > floor + SPEECH_MARGIN) {
          loudSince ??= now;
          if (now - loudSince >= SPEECH_MS) {
            const fire = stopRef.current;
            stop();
            fire?.();
            return;
          }
        } else {
          loudSince = null;
          // Drift towards quiet so the floor tracks the room.
          floor += (level - floor) * 0.02;
        }
        rafRef.current = requestAnimationFrame(tick);
      };

      rafRef.current = requestAnimationFrame(tick);
      return true;
    },
    [stop]
  );

  return { watch, stop };
}
