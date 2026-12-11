/**
 * Anthropic API wrapper.
 *
 * Keeps every key/model/error concern in one place so the service can stay
 * about business logic. The client is created lazily: the server must start
 * normally when no key is configured, with the copilot simply reporting itself
 * as unavailable.
 */

const Anthropic = require("@anthropic-ai/sdk");

/** Sonnet is the default: strong tool-use at a workable per-message cost. */
const DEFAULT_MODEL = "claude-sonnet-5";
const DEFAULT_MAX_TOKENS = 2048;

let client = null;

function apiKey() {
  return process.env.ANTHROPIC_API_KEY || "";
}

function isConfigured() {
  return Boolean(apiKey());
}

function model() {
  return process.env.COPILOT_MODEL || DEFAULT_MODEL;
}

function getClient() {
  if (!isConfigured()) {
    const err = new Error(
      "The AI assistant is not configured on this server — ANTHROPIC_API_KEY is missing."
    );
    err.statusCode = 503;
    err.code = "COPILOT_NOT_CONFIGURED";
    throw err;
  }
  if (!client) {
    client = new Anthropic({ apiKey: apiKey(), maxRetries: 2, timeout: 60_000 });
  }
  return client;
}

/**
 * One turn. The system prompt is marked for caching — it is ~2.5k tokens and
 * identical on every request, so without this each message pays for it again.
 */
async function createMessage({ system, messages, tools, maxTokens }) {
  const anthropic = getClient();
  try {
    return await anthropic.messages.create({
      model: model(),
      max_tokens: Number(maxTokens) || DEFAULT_MAX_TOKENS,
      system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
      tools,
      messages,
    });
  } catch (err) {
    throw translateError(err);
  }
}

/** Turn SDK errors into something the office staff can act on. */
function translateError(err) {
  const status = err?.status || err?.statusCode;
  const out = new Error();
  out.code = "COPILOT_API_ERROR";

  if (status === 401) {
    out.message = "The AI key was rejected. Check ANTHROPIC_API_KEY on the server.";
    out.statusCode = 503;
  } else if (status === 429) {
    out.message = "The AI service is rate limited right now. Try again in a moment.";
    out.statusCode = 429;
  } else if (status === 400 && /credit|billing/i.test(err?.message || "")) {
    out.message = "The AI account is out of credit.";
    out.statusCode = 503;
  } else if (status >= 500 || err?.name === "APIConnectionError") {
    out.message = "Could not reach the AI service. Check the internet connection.";
    out.statusCode = 503;
  } else {
    out.message = err?.message || "The AI request failed.";
    out.statusCode = status || 500;
  }
  out.cause = err;
  return out;
}

module.exports = { isConfigured, createMessage, model, DEFAULT_MODEL };
