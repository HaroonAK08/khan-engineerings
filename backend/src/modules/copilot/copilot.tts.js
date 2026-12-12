/**
 * Text-to-speech for assistant replies.
 *
 * Two engines, tried in order:
 *
 *   1. Edge — Microsoft's neural voices (ur-PK-UzmaNeural / AsadNeural) over a
 *      kept-open WebSocket. Free, no key, the most natural Urdu available at
 *      no cost, and about 400ms per reply once the socket is up. Needs
 *      internet.
 *   2. Piper — a local neural model. Noticeably more synthetic, but it runs
 *      offline, which the desktop build depends on.
 *
 * If neither is installed `isAvailable()` is false and the client falls back to
 * the browser's own synthesiser, so speech never hard-fails.
 *
 * Roman Urdu is converted to Urdu script first (see copilot.translit) — an Urdu
 * voice given Latin letters reads them as English, which is what made earlier
 * attempts sound wrong.
 */

const { spawn } = require("child_process");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { looksRomanUrdu, toUrduScript } = require("./copilot.translit");
const edgeVoice = require("./copilot.edge-voice");

const BACKEND_ROOT = path.resolve(__dirname, "../../..");
const VENV_BIN = path.join(BACKEND_ROOT, ".piper-venv", "bin");

const PYTHON = process.env.PIPER_PYTHON || path.join(VENV_BIN, "python");
const VOICES_DIR = process.env.PIPER_VOICES_DIR || path.join(BACKEND_ROOT, ".piper-voices");
const PIPER_VOICE_EN = process.env.PIPER_VOICE_EN || "en_US-amy-medium";
const PIPER_VOICE_UR = process.env.PIPER_VOICE_UR || "ur_PK-fasih-medium";

/** Uzma is female, Asad male — swap via env if the office prefers the other. */
const EDGE_VOICE_UR = process.env.EDGE_VOICE_UR || "ur-PK-UzmaNeural";
const EDGE_VOICE_EN = process.env.EDGE_VOICE_EN || "en-US-AriaNeural";

/** "edge" | "piper" | "auto" (default) */
const ENGINE_PREFERENCE = process.env.COPILOT_TTS_ENGINE || "auto";

const MAX_CHARS = 1200;
const TIMEOUT_MS = 20_000;

/**
 * Whether holding a socket open between requests actually pays off.
 *
 * On a long-running server it does: a reply costs about 600ms and splitting it
 * into sentences gets audio started sooner. On serverless each invocation can
 * land on a fresh instance with no socket, so every extra request pays another
 * connection — two to four seconds — and Microsoft throttles rapid
 * reconnections on top. There, one request for the whole reply is faster.
 */
function keepsConnectionsWarm() {
  if (process.env.COPILOT_TTS_CHUNKED) {
    return process.env.COPILOT_TTS_CHUNKED !== "false";
  }
  return !process.env.VERCEL && !process.env.AWS_LAMBDA_FUNCTION_NAME;
}

let engineCache = null;
/**
 * When Edge cannot be reached, stop trying for a while. Without this every
 * reply on an offline machine waits for a connection timeout before falling
 * back to the local voice.
 */
let edgeDownUntil = 0;
const EDGE_COOLDOWN_MS = 60_000;

async function exists(target) {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

/** Cached — only changes when something is installed and the server restarts. */
async function engines() {
  if (engineCache) return engineCache;
  const [python, piperVoice] = await Promise.all([
    exists(PYTHON),
    exists(path.join(VOICES_DIR, `${PIPER_VOICE_EN}.onnx`)),
  ]);
  // Edge ships as a dependency, so it is always present as code; whether it
  // can actually reach Microsoft is decided per request.
  engineCache = { edge: true, piper: python && piperVoice };
  return engineCache;
}

async function isAvailable() {
  const { edge, piper } = await engines();
  return edge || piper;
}

function isUrduScript(text) {
  return /[؀-ۿ]/.test(text);
}

/** Markdown is for the eye — "**50,000**" must not be read as "star star". */
function speakable(text) {
  return String(text || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>]/g, " ")
    .replace(/^\s*[-·•]\s*/gm, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_CHARS);
}

/**
 * Works out what is actually sent to the synthesiser, and in which language.
 * Roman Urdu becomes Urdu script here; everything else passes through.
 */
async function resolveSpeech(text) {
  if (isUrduScript(text)) return { spoken: text, urdu: true };
  if (looksRomanUrdu(text)) {
    const script = await toUrduScript(text);
    // Conversion is best effort — speaking the Roman text beats silence.
    if (script) return { spoken: script, urdu: true };
  }
  return { spoken: text, urdu: false };
}

/**
 * @returns {Promise<{ audio: Buffer, voice: string, engine: string, contentType: string }>}
 */
async function synthesize(rawText) {
  const text = speakable(rawText);
  if (!text) {
    const err = new Error("Nothing to say");
    err.statusCode = 400;
    throw err;
  }

  const { edge, piper } = await engines();
  if (!edge && !piper) {
    const err = new Error("Neural speech is not installed on this server");
    err.statusCode = 503;
    err.code = "TTS_UNAVAILABLE";
    throw err;
  }

  const { spoken, urdu } = await resolveSpeech(text);

  const edgeUsable = edge && Date.now() >= edgeDownUntil;
  const order = [];
  if (ENGINE_PREFERENCE !== "piper" && edgeUsable) order.push("edge");
  if (ENGINE_PREFERENCE !== "edge" && piper) order.push("piper");
  // Cooled-off Edge is still better than nothing when Piper is not installed.
  if (!order.length && edge && ENGINE_PREFERENCE !== "piper") order.push("edge");
  // An explicit preference for a missing engine still beats failing outright.
  if (!order.length) order.push(edge ? "edge" : "piper");

  let lastError = null;
  for (const engine of order) {
    try {
      return engine === "edge"
        ? await synthesizeEdge(spoken, urdu)
        : await synthesizePiper(spoken, urdu);
    } catch (err) {
      // Edge needs internet; on a dropped connection fall through to Piper.
      console.error(`Copilot TTS (${engine}) failed:`, err.message);
      lastError = err;
    }
  }
  throw lastError;
}

async function synthesizeEdge(text, urdu) {
  const voice = urdu ? EDGE_VOICE_UR : EDGE_VOICE_EN;
  try {
    const audio = await edgeVoice.synthesize(text, voice);
    edgeDownUntil = 0;
    return { audio, voice, engine: "edge", contentType: "audio/mpeg" };
  } catch (err) {
    edgeDownUntil = Date.now() + EDGE_COOLDOWN_MS;
    throw err;
  }
}

/**
 * Opens the voice sockets at startup so the first reply of the day is as fast
 * as the rest. Failure is fine — the first request will just connect then.
 */
async function warmUp() {
  const { edge } = await engines();
  if (!edge || ENGINE_PREFERENCE === "piper") return;
  await Promise.all([edgeVoice.warmUp(EDGE_VOICE_UR), edgeVoice.warmUp(EDGE_VOICE_EN)]);
}

async function synthesizePiper(text, urdu) {
  let voice = urdu ? PIPER_VOICE_UR : PIPER_VOICE_EN;
  if (urdu && !(await exists(path.join(VOICES_DIR, `${PIPER_VOICE_UR}.onnx`)))) {
    voice = PIPER_VOICE_EN;
  }
  const outFile = path.join(os.tmpdir(), `ke-tts-${crypto.randomUUID()}.wav`);
  try {
    await run(
      PYTHON,
      ["-m", "piper", "-m", voice, "--data-dir", VOICES_DIR, "-f", outFile],
      text
    );
    const audio = await fs.readFile(outFile);
    return { audio, voice, engine: "piper", contentType: "audio/wav" };
  } finally {
    fs.unlink(outFile).catch(() => {});
  }
}

/**
 * Spawn without a shell. `stdin` carries model output where the tool supports
 * it, so nothing untrusted is ever interpolated into a command line.
 */
function run(command, args, stdin = null) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: [stdin == null ? "ignore" : "pipe", "ignore", "pipe"],
    });

    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      const err = new Error("Speech generation timed out");
      err.statusCode = 504;
      reject(err);
    }, TIMEOUT_MS);

    child.stderr.on("data", (chunk) => {
      stderr = `${stderr}${chunk}`.slice(-2000);
    });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) return resolve();
      reject(new Error(`${path.basename(command)} failed: ${stderr.trim() || `exit ${code}`}`));
    });

    if (stdin != null) {
      child.stdin.on("error", () => {
        /* the close handler reports the real failure */
      });
      child.stdin.end(stdin, "utf8");
    }
  });
}

module.exports = {
  isAvailable,
  synthesize,
  isUrduScript,
  speakable,
  engines,
  warmUp,
  keepsConnectionsWarm,
};
