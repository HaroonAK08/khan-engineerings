/**
 * Roman Urdu → Urdu script, for speech only.
 *
 * The neural Urdu voice is trained on Urdu script. Feeding it Roman Urdu
 * ("main theek hoon") makes it read Latin letters, which is why the accent
 * sounded wrong no matter which voice was selected. Converting to script first
 * is what actually produces Urdu pronunciation.
 *
 * The on-screen reply is left in Roman — this conversion only feeds the
 * synthesiser.
 *
 * Uses Google Input Tools, which this app already relies on for the Urdu
 * phonetic inputs (frontend/src/app/api/transliterate). It is an undocumented
 * endpoint, so every failure path falls back to speaking the Roman text.
 */

/**
 * Roman Urdu function words. Deliberately grammar words rather than nouns:
 * they appear in almost every Urdu sentence and almost never in English ones,
 * so a plain English reply is not dragged into Urdu by a stray loan word.
 */
const URDU_MARKERS = new Set([
  "hai", "hain", "hay", "hoon", "hun", "ho", "tha", "thi", "the", "thay",
  "kya", "kyun", "kyunki", "kiya", "aap", "ap", "main", "mein", "mai", "me",
  "mujhe", "mujhay", "tum", "hum", "yeh", "ye", "woh", "wo", "us", "is",
  "ka", "ki", "ke", "ko", "se", "par", "aur", "ya", "nahi", "nahin", "nai",
  "haan", "han", "ji", "bhi", "to", "toh", "abhi", "aaj", "kal", "phir",
  "sab", "kuch", "koi", "kaun", "kitna", "kitne", "kitni", "kaise", "kahan",
  "acha", "achha", "theek", "thik", "shukar", "bhai", "sahab", "sahib",
  "karna", "karo", "karein", "kare", "kar", "dena", "diya", "liya", "lena",
  "raha", "rahi", "rahe", "gaya", "gayi", "gaye", "hua", "hui", "huay",
  "chahiye", "chahte", "chahta", "sakta", "sakti", "sakte", "jata", "jati",
  "hazaar", "hazar", "lakh", "rupay", "rupaye", "paisa", "paise",
  "kam", "zyada", "thoda", "bohot", "bahut", "bht",
  "assalam", "alaikum", "walaikum", "inshallah", "mashallah", "shukriya",
  "nahiin", "waqt", "din", "mahina", "mahine", "saal", "pehle", "baad",
  // Imperatives and particles the office actually dictates in — without these
  // a sentence like "Usman ke liye builty bnao" read as English.
  "bnao", "banao", "bana", "banado", "bna", "karo", "kardo", "krdo", "kardein",
  "dedo", "dena", "dijiye", "laga", "lagao", "lagado", "lagwa",
  "dikhao", "dikha", "batao", "bata", "batado", "likho", "likh",
  "nikalo", "nikal", "dalo", "daldo", "daal", "bhejo", "suno", "dekho", "dekh",
  "jiska", "jiske", "jiski", "liye", "wala", "wali", "walay", "wale",
  "sath", "tak", "hoga", "hogi", "honge", "chahie", "lagta", "lagti",
  "kitne", "sara", "sari", "naya", "nayi", "purana", "purani",
]);

/** Replies repeat a lot ("Cancelled — nothing was saved"); don't re-fetch. */
const cache = new Map();
const CACHE_LIMIT = 200;

/** Google starts returning partial output on very long input. */
const CHUNK_CHARS = 150;
const FETCH_TIMEOUT_MS = 6000;

function words(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * True when a Latin-script string is Roman Urdu rather than English.
 * Requires both an absolute and a proportional signal, so "Scrap stock is low"
 * stays English while "stock kitna hai" does not.
 */
function looksRomanUrdu(text) {
  const list = words(text);
  if (list.length < 2) return false;
  let hits = 0;
  for (const w of list) if (URDU_MARKERS.has(w)) hits += 1;
  if (hits === 0) return false;
  const ratio = hits / list.length;
  return hits >= 3 || (hits >= 2 && ratio >= 0.15);
}

/**
 * Google Input Tools silently truncates at a Latin comma — it returns only the
 * text before it. The Urdu comma (،) does not, and is the correct punctuation
 * for Urdu anyway, so commas are swapped before sending. Everything else
 * tested ( . ! ? - : ; ) passes through untouched.
 *
 * This keeps the whole reply to a single round trip. Google answers in about
 * 1.6s whatever the length, so splitting would multiply the wait.
 */
function commaSafe(text) {
  // The space matters: "hoon،" is transliterated as one odd token, while
  // "hoon ،" keeps the word boundary and converts correctly.
  return text.replace(/\s*,\s*/g, " ، ");
}

/** Only newlines still need splitting — the API treats them as end of input. */
const SEPARATOR = /(\n+)/;

/** Split one word-run so no request exceeds the length Google handles well. */
function splitByLength(text) {
  if (text.length <= CHUNK_CHARS) return [text];
  const out = [];
  let current = "";
  for (const word of text.split(/\s+/)) {
    if (current && `${current} ${word}`.length > CHUNK_CHARS) {
      out.push(current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
  }
  if (current) out.push(current);
  return out;
}

async function transliterateChunk(text) {
  const url = new URL("https://inputtools.google.com/request");
  url.searchParams.set("text", text);
  url.searchParams.set("itc", "ur-t-i0-und");
  url.searchParams.set("num", "1");
  url.searchParams.set("cp", "0");
  url.searchParams.set("cs", "1");
  url.searchParams.set("ie", "utf-8");
  url.searchParams.set("oe", "utf-8");
  url.searchParams.set("app", "demopage");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!Array.isArray(data) || data[0] !== "SUCCESS") return null;
    const out = data[1]?.[0]?.[1]?.[0];
    return typeof out === "string" && out.trim() ? out : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * @returns {Promise<string|null>} Urdu script, or null to speak the original.
 */
async function toUrduScript(text) {
  const source = String(text || "").trim();
  if (!source) return null;

  const cached = cache.get(source);
  if (cached !== undefined) return cached;

  // Odd indices are the separators, which pass straight through.
  const parts = source.split(SEPARATOR);

  // Every piece is independent, so they go out together rather than one after
  // another — a six-segment reply was costing six sequential round trips.
  const plan = parts.map((part, i) => {
    if (i % 2 === 1 || !/[A-Za-z]/.test(part)) return { literal: part };
    return {
      leading: part.match(/^\s*/)[0],
      trailing: part.match(/\s*$/)[0],
      pieces: splitByLength(commaSafe(part.trim())),
    };
  });

  const results = await Promise.all(
    plan.map((entry) =>
      entry.literal !== undefined
        ? entry.literal
        : Promise.all(entry.pieces.map(transliterateChunk)).then((converted) =>
            // Half-converted text would be read half in Urdu, half in Latin —
            // worse than not converting at all.
            converted.some((piece) => !piece)
              ? null
              : `${entry.leading}${converted.join(" ")}${entry.trailing}`
          )
    )
  );

  if (results.some((piece) => piece === null)) return remember(source, null);
  const out = results;

  const joined = out.join("").trim();
  return remember(source, joined || null);
}

function remember(key, value) {
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value);
  cache.set(key, value);
  return value;
}

module.exports = { looksRomanUrdu, toUrduScript };
