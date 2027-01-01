/**
 * Copilot orchestration.
 *
 * The loop: send the conversation to the model with the tool list → it either
 * answers in text (done) or asks for tools. Read tools run immediately and
 * their results go back for another pass. A write tool does NOT run; it is
 * prepared into a proposal, the loop stops, and the user gets a confirm card.
 * Only confirmProposal() actually writes, and only to the existing services.
 */

const crypto = require("crypto");
const { CopilotConversation, CopilotAudit } = require("./copilot.model");
const { toolDefinitions, getTool } = require("./copilot.tools");
const { withLookupLog, rememberAlias } = require("./copilot.resolve");
const { buildSystemPrompt } = require("./copilot.prompt");
const client = require("./copilot.client");
const tts = require("./copilot.tts");

/** Tool round-trips allowed in one user turn, before we stop and reply. */
const MAX_STEPS = 6;
/** Turns replayed to the model. Older ones stay stored but are not re-sent. */
const HISTORY_LIMIT = 40;
/**
 * Backstop on a single tool result. Each tool already limits its own rows, but
 * one oversized payload would otherwise sit in the conversation and be re-sent
 * on every later turn.
 */
const MAX_TOOL_RESULT_CHARS = 6000;
/** A full list the user asked for needs far more room than a summary. */
const MAX_DETAIL_RESULT_CHARS = 30000;

function capToolResult(text, limit = MAX_TOOL_RESULT_CHARS) {
  const str = String(text ?? "");
  if (str.length <= limit) return str;
  return `${str.slice(0, limit)}\n…trimmed. Narrow the request (a date range, a name, or a smaller limit) to see the rest.`;
}

function httpError(message, statusCode = 400, code) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (code) err.code = code;
  return err;
}

/** Flatten content blocks to the plain text shown in the transcript. */
function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();
}

/**
 * Pulls the model's "[ur] …" pronunciation line off a reply.
 *
 * Having the model write the Urdu script directly removes a round trip to the
 * transliteration service before speech can start, and it spells names far
 * better than a generic transliterator does.
 */
function splitSpeech(text) {
  const match = String(text || "").match(/^\s*\[ur\]\s*(.+)$/ms);
  if (!match) return { reply: text, speech: "" };

  const reply = text.slice(0, match.index).trim();
  const speech = match[1].trim();

  // The model sometimes writes a one-line gist instead of the whole reply,
  // which is heard as a different answer from the one on screen. Every figure
  // in the reply has to appear in the spoken line; when they do not, the line
  // is dropped and the reply is transliterated in full instead.
  if (coversSameFigures(reply, speech)) return { reply, speech };
  console.warn("Copilot: spoken line dropped as incomplete", {
    replyFigures: [...digitsOf(reply)].filter((n) => n.length >= 3),
    spokenFigures: [...digitsOf(speech)].filter((n) => n.length >= 3),
    spoken: speech.slice(0, 120),
  });
  return { reply, speech: "" };
}

/** Arabic-Indic digits read the same as Latin ones; compare them alike. */
function digitsOf(text) {
  const latin = String(text || "").replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (d) =>
    String(d.codePointAt(0) & 0xf)
  );
  return new Set((latin.match(/\d[\d,.]*\d|\d/g) || []).map((n) => n.replace(/[,.]/g, "")));
}

/**
 * Only amounts and quantities are checked — anything of three digits or more.
 * Small numbers are usually dates or counts, which Urdu commonly spells out
 * ("1 se 12 December" becomes words), and treating those as missing rejected
 * perfectly good lines.
 */
function coversSameFigures(reply, speech) {
  if (!speech) return false;
  const wanted = [...digitsOf(reply)].filter((n) => n.length >= 3);
  if (wanted.length === 0) return true;
  const spoken = digitsOf(speech);
  const found = wanted.filter((n) => spoken.has(n)).length;
  return found / wanted.length >= 0.8;
}

const { looksRomanUrdu } = require("./copilot.translit");

/** A miss older than this is unrelated to whatever is being said now. */
const NAME_MISS_TTL_MS = 10 * 60 * 1000;

/**
 * Turn "the name you gave did not match" plus "I meant this one" into an alias.
 *
 * The two happen on different turns — one asks, the next answers — so the miss
 * is held on the conversation until a record of the same kind is matched.
 * Doing it here rather than asking the assistant to record it is the
 * difference between always and sometimes.
 */
async function learnFromLookups(conv, lookups, userId) {
  const missed = lookups.filter((l) => !l.ok);
  const matched = lookups.filter((l) => l.ok && !l.viaAlias);

  const pending = conv.pendingNameMiss;
  const stillFresh =
    pending?.query && pending.at && Date.now() - pending.at.getTime() < NAME_MISS_TTL_MS;

  if (stillFresh) {
    const answer = matched.find((l) => l.kind === pending.kind);
    // Only when the user actually said something different; repeating the same
    // name back would teach a record to mean itself.
    if (answer && normalizeName(answer.query) !== normalizeName(pending.query)) {
      try {
        await rememberAlias(pending.kind, pending.query, answer.id, answer.label, userId);
      } catch {
        // Learning a name is never worth failing the user's actual request.
      }
      conv.pendingNameMiss = undefined;
      return;
    }
  }

  // Nothing resolved it this turn: hold the newest miss for the next one.
  if (missed.length) {
    const last = missed[missed.length - 1];
    conv.pendingNameMiss = { kind: last.kind, query: last.query, at: new Date() };
  }
}

function normalizeName(value) {
  return String(value || "").trim().toLowerCase().replace(/\s+/g, " ");
}

/** How many recent user turns to look at when guessing the language. */
const LANGUAGE_WINDOW = 6;

/**
 * Which language the user is working in.
 *
 * Looks across recent turns rather than only the last one: a reply like
 * "Usman Auto wala" carries no Urdu markers by itself, and judging on that
 * alone flipped the assistant into English mid-conversation.
 */
function conversationLanguage(conv) {
  const recent = [...conv.messages]
    .reverse()
    .filter((m) => m.role === "user" && m.text)
    .slice(0, LANGUAGE_WINDOW);

  if (recent.some((m) => /[\u0600-\u06ff]/.test(m.text))) return "urdu_script";
  if (recent.some((m) => looksRomanUrdu(m.text))) return "roman_urdu";
  return "english";
}

/**
 * Wording for the confirm prompt when the model gave no text of its own.
 * Matched to the conversation's language so the spoken reply does not switch
 * voice and accent partway through.
 */
function confirmFallback(conv) {
  switch (conversationLanguage(conv)) {
    case "roman_urdu":
      return { reply: "Tayyar hai, confirm karein.", speech: "تیار ہے، کنفرم کریں۔" };
    case "urdu_script":
      return { reply: "تیار ہے، کنفرم کریں۔", speech: "" };
    default:
      return { reply: "Ready — please confirm.", speech: "" };
  }
}

function titleFrom(message) {
  const clean = String(message || "").replace(/\s+/g, " ").trim();
  return clean.length > 60 ? `${clean.slice(0, 57)}…` : clean || "New chat";
}

async function loadConversation(userId, conversationId) {
  if (!conversationId) return null;
  const conv = await CopilotConversation.findOne({ _id: conversationId, owner: userId });
  if (!conv) throw httpError("Conversation not found", 404);
  return conv;
}


/**
 * Fields the Messages API accepts on each block it is sent back.
 *
 * Replies are stored exactly as the provider returned them, and providers add
 * their own fields — OpenRouter tags tool calls with `caller`, which Anthropic
 * rejects. Mongo also drops an empty `input: {}`, leaving a tool call without
 * the field the API requires. Either one makes the whole conversation
 * unusable, with no clue as to which message is at fault, so everything is
 * rebuilt from known fields before being replayed.
 */
const REPLAYABLE_FIELDS = {
  text: ["type", "text"],
  image: ["type", "source"],
  tool_use: ["type", "id", "name", "input"],
  tool_result: ["type", "tool_use_id", "content", "is_error"],
};

function replayableBlock(block) {
  if (!block || typeof block !== "object") return null;
  // Thinking can only be sent back when extended thinking is on, and the
  // provider sometimes returns one with no text at all.
  if (block.type === "thinking" || block.type === "redacted_thinking") return null;

  const fields = REPLAYABLE_FIELDS[block.type];
  if (!fields) return null;

  const out = {};
  for (const field of fields) {
    if (block[field] !== undefined && block[field] !== null) out[field] = block[field];
  }
  if (block.type === "tool_use" && typeof out.input !== "object") out.input = {};
  if (block.type === "text" && !String(out.text).trim()) return null;
  if (block.type === "tool_result" && out.content === undefined) out.content = "";
  return out;
}

/**
 * Rebuild a stored turn. Returns null for anything with nothing left to send,
 * such as a turn that was only a thinking block.
 */
function replayableMessage(message) {
  const { role, content } = message;
  if (typeof content === "string") {
    return content.trim() ? { role, content } : null;
  }
  if (!Array.isArray(content)) return null;
  const blocks = content.map(replayableBlock).filter(Boolean);
  return blocks.length ? { role, content: blocks } : null;
}

/** A result whose call was dropped is rejected, so drop those too. */
function dropOrphanToolResults(messages) {
  const calls = new Set();
  for (const m of messages) {
    if (!Array.isArray(m.content)) continue;
    for (const b of m.content) if (b.type === "tool_use") calls.add(b.id);
  }
  return messages
    .map((m) => {
      if (!Array.isArray(m.content)) return m;
      const blocks = m.content.filter(
        (b) => b.type !== "tool_result" || calls.has(b.tool_use_id)
      );
      return blocks.length ? { ...m, content: blocks } : null;
    })
    .filter(Boolean);
}

/**
 * Only the fields the API needs, trimmed to the replay window.
 *
 * A second cache breakpoint is placed on the last message so the conversation
 * so far is cached too, not just the system prompt and tool schemas. Tool
 * results are the bulk of a long conversation and were being re-sent at full
 * price on every turn; a cache read costs a tenth of that.
 *
 * Marking the newest message means each turn writes a small cache entry and
 * reads everything before it, which is the cheaper trade once a conversation
 * runs past a couple of exchanges.
 */
function replayMessages(conv) {
  const messages = dropOrphanToolResults(
    conv.messages
      .slice(-HISTORY_LIMIT)
      .map((m) => replayableMessage({ role: m.role, content: m.content }))
      .filter(Boolean)
  );

  const last = messages[messages.length - 1];
  if (!last) return messages;

  if (typeof last.content === "string") {
    last.content = [
      { type: "text", text: last.content, cache_control: { type: "ephemeral" } },
    ];
  } else if (Array.isArray(last.content) && last.content.length) {
    const tail = last.content[last.content.length - 1];
    // Blocks are stored as plain objects, so copy before marking.
    last.content = [
      ...last.content.slice(0, -1),
      { ...tail, cache_control: { type: "ephemeral" } },
    ];
  }
  return messages;
}

function recordUsage(conv, response) {
  conv.inputTokens += response?.usage?.input_tokens || 0;
  conv.outputTokens += response?.usage?.output_tokens || 0;
}

/**
 * Run one read tool. Any throw becomes a tool_result the model can recover
 * from — a failed lookup should make it ask a question, not crash the turn.
 */
/**
 * Run one read tool.
 *
 * A tool may hand back a `download` or a `navigation` alongside its text.
 * Those are lifted out here and acted on by the UI; only the text reaches the
 * model, which has no use for a URL.
 *
 * Any throw becomes a tool_result the model can recover from — a failed lookup
 * should make it ask a question, not crash the turn.
 */
async function runReadTool(tool, input, ctx) {
  try {
    const result = await tool.run(input || {}, ctx);
    if (typeof result === "string") {
      return { content: capToolResult(result), download: null, navigation: null };
    }
    if (result && (result.download || result.navigation)) {
      const { download, navigation, ...rest } = result;
      const content = rest.message || JSON.stringify(rest);
      return {
        content: capToolResult(content),
        download: download || null,
        navigation: navigation || null,
      };
    }
    const limit = input?.detail ? MAX_DETAIL_RESULT_CHARS : MAX_TOOL_RESULT_CHARS;
    return {
      content: capToolResult(JSON.stringify(result), limit),
      download: null,
      navigation: null,
    };
  } catch (err) {
    console.error(`Copilot read tool "${tool.name}" failed:`, err.message);
    return { content: `Error: ${err.message}`, download: null, navigation: null };
  }
}

/**
 * Main entry. Returns either a plain answer or an answer plus a proposal
 * awaiting confirmation.
 */
async function chat({ userId, conversationId, message, pageContext }) {
  const text = String(message || "").trim();
  if (!text) throw httpError("Type a message first");
  if (!client.isConfigured()) {
    throw httpError(
      "The AI assistant is not set up yet — add ANTHROPIC_API_KEY to the server environment.",
      503,
      "COPILOT_NOT_CONFIGURED"
    );
  }

  let conv = await loadConversation(userId, conversationId);
  if (!conv) {
    conv = new CopilotConversation({ owner: userId, title: titleFrom(text), messages: [] });
  }
  if (conv.pendingProposal) {
    // A new instruction supersedes an unanswered confirm card.
    conv.pendingProposal = null;
  }

  conv.messages.push({ role: "user", content: text, text });

  const system = buildSystemPrompt({ pageContext });
  const tools = toolDefinitions();
  let proposal = null;
  let reply = "";
  /** Urdu-script version of `reply`, when the model supplied one. */
  let speech = "";
  /** Files built during this turn, offered to the user as download buttons. */
  const downloads = [];
  /** Screen the user asked to be taken to, if any. */
  let navigation = null;

  const { log: lookups } = await withLookupLog(async () => {
  for (let step = 0; step < MAX_STEPS; step += 1) {
    const response = await client.createMessage({
      system,
      tools,
      messages: replayMessages(conv),
    });
    recordUsage(conv, response);

    const { reply: assistantText, speech: assistantSpeech } = splitSpeech(
      textOf(response.content)
    );
    conv.messages.push({
      role: "assistant",
      content: response.content,
      text: assistantText,
    });
    if (assistantText) {
      reply = assistantText;
      speech = assistantSpeech;
    }

    if (response.stop_reason !== "tool_use") break;

    const calls = response.content.filter((block) => block.type === "tool_use");
    const results = [];

    for (const call of calls) {
      const tool = getTool(call.name);
      if (!tool) {
        results.push({
          type: "tool_result",
          tool_use_id: call.id,
          content: `Error: "${call.name}" is not a known tool.`,
          is_error: true,
        });
        continue;
      }

      // Memory tools touch only the alias store, so like reads they run now
      // rather than waiting behind a confirmation card.
      if (tool.kind === "read" || tool.kind === "memory") {
        const { content, download, navigation: nav } = await runReadTool(tool, call.input, {
          userId,
        });
        if (download) downloads.push(download);
        // Last one wins: two navigations in a turn would fight each other.
        if (nav) navigation = nav;
        results.push({ type: "tool_result", tool_use_id: call.id, content });
        continue;
      }

      // Write tool: prepare only. A failure here (name not found, missing
      // rate) goes back as a tool_result so the model asks the user for it.
      try {
        const prepared = await tool.prepare(call.input || {});
        proposal = {
          proposalId: crypto.randomUUID(),
          tool: tool.name,
          input: prepared.input,
          preview: prepared.preview,
          toolUseId: call.id,
        };
        results.push({
          type: "tool_result",
          tool_use_id: call.id,
          content:
            "Prepared and shown to the user as a confirmation card. Nothing has been saved yet. Say briefly what is ready and ask them to confirm, then stop for this turn. If they then ask for a change — a different rate, quantity, date, party or line — call this tool again with the corrected arguments so a new card replaces the old one. Never say something has been changed without preparing it again; the card is the only thing that gets saved.",
        });
      } catch (err) {
        results.push({
          type: "tool_result",
          tool_use_id: call.id,
          content: `Error: ${err.message}`,
          is_error: true,
        });
      }
    }

    conv.messages.push({ role: "user", content: results, text: "" });

    if (proposal) {
      conv.pendingProposal = proposal;
      if (!reply) {
        // The model normally writes this line itself, in the user's language.
        // This is only a backstop, so it follows the conversation's language
        // rather than always answering in English.
        const fallback = confirmFallback(conv);
        reply = fallback.reply;
        speech = fallback.speech;
      }
      break;
    }
    speech = "";
  }

  });

  if (!reply && !proposal) {
    reply = "I could not work that out. Could you say it a different way?";
  }

  // A name the user has just settled is worth keeping, whatever else happened.
  await learnFromLookups(conv, lookups, userId);

  await conv.save();

  return {
    conversationId: String(conv._id),
    title: conv.title,
    reply,
    speech,
    downloads,
    navigation,
    proposal: proposal
      ? { proposalId: proposal.proposalId, tool: proposal.tool, preview: proposal.preview }
      : null,
    usage: { inputTokens: conv.inputTokens, outputTokens: conv.outputTokens },
  };
}

/**
 * The user pressed Confirm. This is the only path that writes, and it runs the
 * same service call the manual screen would.
 *
 * `force` re-submits past the same-day duplicate guard, after the user has
 * seen that warning and chosen to continue.
 */
async function confirmProposal({ userId, conversationId, proposalId, force }) {
  const conv = await loadConversation(userId, conversationId);
  const pending = conv?.pendingProposal;
  if (!pending || pending.proposalId !== proposalId) {
    throw httpError("That action is no longer pending — nothing was saved.", 409);
  }

  const tool = getTool(pending.tool);
  if (!tool || tool.kind !== "write") throw httpError("Unknown action", 400);

  const prompt = [...conv.messages].reverse().find((m) => m.role === "user" && m.text)?.text || "";

  let outcome;
  try {
    outcome = await tool.execute(pending.input, { force: force === true });
  } catch (err) {
    await CopilotAudit.create({
      owner: userId,
      conversation: conv._id,
      tool: pending.tool,
      prompt,
      input: pending.input,
      status: "failed",
      error: err.message,
    });

    // The same-day duplicate guard is a question, not a failure — keep the
    // proposal pending so the user can confirm again with force.
    if (err.code === "SAME_DAY_DUPLICATE") {
      const dupe = httpError(err.message, 409, "SAME_DAY_DUPLICATE");
      dupe.proposalId = pending.proposalId;
      throw dupe;
    }
    conv.pendingProposal = null;
    conv.messages.push({
      role: "user",
      content: `[System] The user confirmed, but saving failed: ${err.message}`,
      text: "",
    });
    await conv.save();
    throw err;
  }

  await CopilotAudit.create({
    owner: userId,
    conversation: conv._id,
    tool: pending.tool,
    prompt,
    input: pending.input,
    status: "executed",
    resultType: outcome.resultType || "",
    resultId: outcome.resultId || null,
    summary: outcome.summary || "",
  });

  conv.pendingProposal = null;
  conv.messages.push({
    role: "user",
    content: `[System] The user confirmed. Saved: ${outcome.summary}`,
    text: "",
  });
  conv.messages.push({ role: "assistant", content: outcome.summary, text: outcome.summary });
  await conv.save();

  return {
    conversationId: String(conv._id),
    saved: true,
    summary: outcome.summary,
    resultType: outcome.resultType,
    resultId: outcome.resultId ? String(outcome.resultId) : null,
  };
}

async function cancelProposal({ userId, conversationId, proposalId }) {
  const conv = await loadConversation(userId, conversationId);
  const pending = conv?.pendingProposal;
  if (!pending || pending.proposalId !== proposalId) {
    return { cancelled: true };
  }

  await CopilotAudit.create({
    owner: userId,
    conversation: conv._id,
    tool: pending.tool,
    input: pending.input,
    status: "cancelled",
  });

  conv.pendingProposal = null;
  const note = "Cancelled — nothing was saved.";
  conv.messages.push({ role: "user", content: `[System] The user cancelled.`, text: "" });
  conv.messages.push({ role: "assistant", content: note, text: note });
  await conv.save();

  return { cancelled: true, summary: note };
}

async function listConversations(userId) {
  const rows = await CopilotConversation.find({ owner: userId })
    .select("title updatedAt")
    .sort({ updatedAt: -1 })
    .limit(30)
    .lean();
  return rows.map((r) => ({ id: String(r._id), title: r.title, updatedAt: r.updatedAt }));
}

async function getConversation(userId, conversationId) {
  const conv = await loadConversation(userId, conversationId);
  return {
    id: String(conv._id),
    title: conv.title,
    messages: conv.messages
      .filter((m) => m.text)
      .map((m) => ({ role: m.role, text: m.text, createdAt: m.createdAt })),
    pendingProposal: conv.pendingProposal
      ? {
          proposalId: conv.pendingProposal.proposalId,
          tool: conv.pendingProposal.tool,
          preview: conv.pendingProposal.preview,
        }
      : null,
  };
}

async function removeConversation(userId, conversationId) {
  const conv = await loadConversation(userId, conversationId);
  await conv.deleteOne();
  return { deleted: true };
}

async function status() {
  const engines = await tts.engines();
  return {
    configured: client.isConfigured(),
    provider: client.provider(),
    model: client.model(),
    // Empty means requests go straight to the Anthropic API.
    baseUrl: client.baseURL(),
    neuralVoice: engines.edge || engines.piper,
    // False where every request needs a new connection, so the client sends
    // the whole reply at once instead of a request per sentence.
    chunkSpeech: tts.keepsConnectionsWarm(),
    // "edge" = Microsoft neural voices, "piper" = local model, "" = browser only.
    voiceEngine: engines.edge ? "edge" : engines.piper ? "piper" : "",
  };
}

module.exports = {
  chat,
  confirmProposal,
  cancelProposal,
  listConversations,
  getConversation,
  removeConversation,
  status,
};
