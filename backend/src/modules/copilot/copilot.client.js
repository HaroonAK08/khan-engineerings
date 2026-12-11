/**
 * Anthropic API wrapper.
 *
 * Keeps every key/model/error concern in one place so the service can stay
 * about business logic. The client is created lazily: the server must start
 * normally when no key is configured, with the copilot simply reporting itself
 * as unavailable.
 */

const Anthropic = require("@anthropic-ai/sdk");

/**
 * Two providers, so the same code can run against a local gateway during
 * development and a paid OpenRouter account in production without edits.
 *
 *   anthropic  — ANTHROPIC_API_KEY, optionally through ANTHROPIC_BASE_URL.
 *   openrouter — OPENROUTER_API_KEY. Model ids are namespaced there
 *                ("anthropic/claude-haiku-5.5"), which is why each provider
 *                carries its own model setting.
 *
 * COPILOT_PROVIDER forces one; the default picks OpenRouter in production and
 * the Anthropic key everywhere else.
 */
const OPENROUTER_URL = "https://openrouter.ai/api";
const DEFAULT_MODEL = "claude-sonnet-5";
const DEFAULT_OPENROUTER_MODEL = "anthropic/claude-haiku-5.5";
const DEFAULT_MAX_TOKENS = 2048;

let client = null;
/** Rebuild the client when the resolved provider changes. */
let clientProvider = null;

function resolveProvider() {
  const forced = (process.env.COPILOT_PROVIDER || "").trim().toLowerCase();
  if (forced === "anthropic" || forced === "openrouter") return forced;

  const hasOpenRouter = Boolean(process.env.OPENROUTER_API_KEY);
  const hasAnthropic = Boolean(process.env.ANTHROPIC_API_KEY);

  if (process.env.NODE_ENV === "production" && hasOpenRouter) return "openrouter";
  if (hasAnthropic) return "anthropic";
  return hasOpenRouter ? "openrouter" : "anthropic";
}

function providerConfig() {
  const provider = resolveProvider();
  if (provider === "openrouter") {
    return {
      provider,
      apiKey: process.env.OPENROUTER_API_KEY || "",
      baseURL: process.env.OPENROUTER_BASE_URL || OPENROUTER_URL,
      model: process.env.OPENROUTER_MODEL || DEFAULT_OPENROUTER_MODEL,
    };
  }
  return {
    provider,
    apiKey: process.env.ANTHROPIC_API_KEY || "",
    baseURL: process.env.ANTHROPIC_BASE_URL || "",
    model: process.env.COPILOT_MODEL || DEFAULT_MODEL,
  };
}

function isConfigured() {
  return Boolean(providerConfig().apiKey);
}

function model() {
  return providerConfig().model;
}

function provider() {
  return providerConfig().provider;
}

/** Empty means requests go straight to the Anthropic API. */
function baseURL() {
  return providerConfig().baseURL;
}

function getClient() {
  const cfg = providerConfig();
  if (!cfg.apiKey) {
    const err = new Error(
      cfg.provider === "openrouter"
        ? "The AI assistant is not configured — OPENROUTER_API_KEY is missing."
        : "The AI assistant is not configured — ANTHROPIC_API_KEY is missing."
    );
    err.statusCode = 503;
    err.code = "COPILOT_NOT_CONFIGURED";
    throw err;
  }
  if (!client || clientProvider !== cfg.provider) {
    client = new Anthropic({
      apiKey: cfg.apiKey,
      ...(cfg.baseURL ? { baseURL: cfg.baseURL } : {}),
      maxRetries: 2,
      timeout: 60_000,
    });
    clientProvider = cfg.provider;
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
      model: providerConfig().model,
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
    const cfg = providerConfig();
    out.message =
      cfg.provider === "openrouter"
        ? "The AI key was rejected by OpenRouter. Check OPENROUTER_API_KEY on the server."
        : cfg.baseURL
          ? `The AI key was rejected by ${cfg.baseURL}. Check ANTHROPIC_API_KEY and ANTHROPIC_BASE_URL on the server.`
          : "The AI key was rejected by the Anthropic API. Check ANTHROPIC_API_KEY — a real key starts with sk-ant-, and a gateway key only works when ANTHROPIC_BASE_URL points at that gateway.";
    out.statusCode = 503;
  } else if (status === 429) {
    out.message = "The AI service is rate limited right now. Try again in a moment.";
    out.statusCode = 429;
  } else if (status === 402 || /credit|billing/i.test(err?.message || "")) {
    out.message = providerConfig().baseURL.includes("openrouter")
      ? "The OpenRouter account has no credit left. Add credits at openrouter.ai/settings/credits — a key's spending limit is a cap, not a balance."
      : "The AI account is out of credit.";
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

module.exports = { isConfigured, createMessage, model, baseURL, provider, DEFAULT_MODEL };
