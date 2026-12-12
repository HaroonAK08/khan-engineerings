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
/**
 * Retire a socket after this long unused, rather than discover it is dead.
 *
 * Microsoft drops idle connections well inside a minute, and the first send on
 * a dead one fails mid-stream rather than cleanly, so this is deliberately
 * shorter than their timeout. Reconnecting costs about a second; falling back
 * to the local voice costs the whole point of using Edge.
 */
const IDLE_MS = 30 * 1000;
/** A stale socket burns one attempt, so allow more than one retry. */
const ATTEMPTS = 3;
/**
 * How often to replace an idle socket in the background.
 *
 * Reconnecting on demand costs two to five seconds, and Microsoft throttles
 * rapid reconnections so repeated ones get slower. Doing it on a timer instead
 * means a reply always finds a live socket and pays the warm price.
 */
const REFRESH_MS = 20 * 1000;

let refreshTimer = null;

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
  return { tts, lastUsed: Date.now(), queue: Promise.resolve(), inFlight: 0 };
}

/**
 * Replace sockets that have gone quiet, before they are needed. Runs detached:
 * a failure here is retried on the next tick and never reaches a request.
 */
function startRefresher() {
  if (refreshTimer) return;
  refreshTimer = setInterval(() => {
    for (const [voice, entry] of connections) {
      // Closing a socket mid-request fails that request with a truncated
      // stream, so a connection with work on it is never touched.
      if (entry.inFlight > 0) continue;
      if (Date.now() - entry.lastUsed < REFRESH_MS) continue;
      retire(voice);
      connect(voice)
        .then((fresh) => {
          // Only adopt it if nothing reconnected in the meantime.
          if (!connections.has(voice)) connections.set(voice, fresh);
          else close(fresh);
        })
        .catch(() => {});
    }
  }, REFRESH_MS);
  // Never hold the process open for this.
  refreshTimer.unref?.();
}

async function getConnection(voice) {
  const existing = connections.get(voice);
  if (existing && Date.now() - existing.lastUsed < IDLE_MS) return existing;
  if (existing) retire(voice);

  const entry = await connect(voice);
  connections.set(voice, entry);
  startRefresher();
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
  // Marked busy for the whole exchange, and touched up front so a long
  // synthesis is never mistaken for an idle socket.
  entry.inFlight += 1;
  entry.lastUsed = Date.now();
  try {
    const { audioStream } = await entry.tts.toStream(text);
    const audio = await withTimeout(collect(audioStream), SYNTH_TIMEOUT_MS, "Speech generation");
    if (!audio.length) throw new Error("Edge returned empty audio");
    return audio;
  } finally {
    entry.inFlight -= 1;
    entry.lastUsed = Date.now();
  }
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
  let lastError = null;
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const entry = await getConnection(voice);
    try {
      const audio = await enqueue(entry, () => send(entry, text));
      entry.lastUsed = Date.now();
      return audio;
    } catch (err) {
      // A dropped socket surfaces as a mid-stream failure, not a clean close;
      // rebuild and try again rather than giving up on the good voice.
      retire(voice);
      lastError = err;
    }
  }
  throw lastError || new Error("Speech generation failed");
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
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
  for (const voice of [...connections.keys()]) retire(voice);
}

module.exports = { synthesize, warmUp, shutdown, FORMAT };
