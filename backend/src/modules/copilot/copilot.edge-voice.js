/**
 * Microsoft neural voices over a kept-open WebSocket.
 *
 * Spawning the `edge-tts` CLI per reply cost about 2 seconds, nearly all of it
 * process start plus a fresh TLS/WebSocket handshake. Holding the socket open
 * between replies brings that down to roughly 400ms, which is the difference
 * between the assistant feeling slow and feeling immediate.
 *
 * One connection per voice, created on demand. Microsoft drops idle sockets,
 * so a failed send retires the connection and retries once on a new one.
 */

const { MsEdgeTTS, OUTPUT_FORMAT } = require("msedge-tts");

const FORMAT = OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3;
const SYNTH_TIMEOUT_MS = 15_000;
/** Retire a socket after this long unused, rather than discover it is dead. */
const IDLE_MS = 4 * 60 * 1000;

/** voice -> { tts, lastUsed, queue } */
const connections = new Map();

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    }),
  ]);
}

function close(entry) {
  try {
    entry?.tts?.close?.();
  } catch {
    /* already gone */
  }
}

function retire(voice) {
  const entry = connections.get(voice);
  connections.delete(voice);
  close(entry);
}

async function connect(voice) {
  const tts = new MsEdgeTTS();
  await withTimeout(tts.setMetadata(voice, FORMAT), SYNTH_TIMEOUT_MS, "Voice connect");
  return { tts, lastUsed: Date.now(), queue: Promise.resolve() };
}

async function getConnection(voice) {
  const existing = connections.get(voice);
  if (existing && Date.now() - existing.lastUsed < IDLE_MS) return existing;
  if (existing) retire(voice);

  const entry = await connect(voice);
  connections.set(voice, entry);
  return entry;
}

function collect(audioStream) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    audioStream.on("data", (chunk) => chunks.push(chunk));
    audioStream.on("end", () => resolve(Buffer.concat(chunks)));
    audioStream.on("error", reject);
  });
}

async function send(entry, text) {
  const { audioStream } = await entry.tts.toStream(text);
  const audio = await withTimeout(collect(audioStream), SYNTH_TIMEOUT_MS, "Speech generation");
  if (!audio.length) throw new Error("Edge returned empty audio");
  return audio;
}

/**
 * One request at a time per socket — two overlapping `toStream` calls on the
 * same connection interleave their audio. The panel generates one chunk ahead,
 * so this does come up.
 */
function enqueue(entry, task) {
  const run = entry.queue.then(task, task);
  // Keep the chain alive even when a task rejects.
  entry.queue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

/**
 * @returns {Promise<Buffer>} MP3 audio
 */
async function synthesize(text, voice) {
  for (const attempt of [0, 1]) {
    const entry = await getConnection(voice);
    try {
      const audio = await enqueue(entry, () => send(entry, text));
      entry.lastUsed = Date.now();
      return audio;
    } catch (err) {
      // A dropped socket looks like a send failure; rebuild it and try again.
      retire(voice);
      if (attempt === 1) throw err;
    }
  }
  throw new Error("Speech generation failed");
}

/** Opens the socket ahead of the first reply so that one is not slow either. */
async function warmUp(voice) {
  try {
    await getConnection(voice);
    return true;
  } catch {
    return false;
  }
}

function shutdown() {
  for (const voice of [...connections.keys()]) retire(voice);
}

module.exports = { synthesize, warmUp, shutdown, FORMAT };
