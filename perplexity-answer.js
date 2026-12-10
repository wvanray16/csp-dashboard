/* Web-grounded answers via the Perplexity Agent API (POST https://api.perplexity.ai/v1/agent).

   - The key comes ONLY from the PERPLEXITY_API_KEY environment variable (never hardcoded or logged).
   - `effort` picks a Perplexity-managed configuration (model + web search + limits). It replaces the
     older `preset` parameter, which the SDK marks deprecated. Override with PERPLEXITY_EFFORT
     (fast | low | medium | high | xhigh | ultra). "low" = everyday questions with current info + citations.
   - Multi-turn: pass the previous call's `responseId` as `previousResponseId`.

   CLI smoke test:  node perplexity-answer.js "What did the Fed decide at its last meeting?" */
import Perplexity from "@perplexity-ai/perplexity_ai";
import { fileURLToPath } from "url";

const EFFORT = process.env.PERPLEXITY_EFFORT || "low";
const TIMEOUT_MS = 60_000;
export const MAX_QUESTION_CHARS = 1000;

const INSTRUCTIONS =
  "You help students of a cash-secured-put options course. Answer concisely using current, " +
  "source-backed information and cite your sources. This is education, not personalized financial advice.";

/** Error carrying an HTTP status the server can pass straight to the client. */
export class AnswerError extends Error {
  constructor(message, status = 502, retryAfter = null) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

let _client = null;
export const isConfigured = () => Boolean(process.env.PERPLEXITY_API_KEY);

function client() {
  if (!isConfigured()) throw new AnswerError("PERPLEXITY_API_KEY is not set on the server", 503);
  // The SDK reads PERPLEXITY_API_KEY itself; retries (2) and exponential backoff are its defaults.
  return (_client ??= new Perplexity({ timeout: TIMEOUT_MS }));
}

/* Source list for the UI: URL citations from the answer text first (what the model actually leaned on),
   falling back to the raw search results when the model attached no annotations. De-duplicated by URL. */
function collectSources(output) {
  const out = new Map();
  const add = (url, title) => { if (url && !out.has(url)) out.set(url, { url, title: title || url }); };
  for (const item of output) {
    if (item.type !== "message") continue;
    for (const part of item.content ?? []) for (const a of part.annotations ?? []) add(a.url, a.title);
  }
  if (!out.size) for (const item of output) if (item.type === "search_results") for (const r of item.results ?? []) add(r.url, r.title);
  return [...out.values()];
}

export async function askWeb(question, { previousResponseId } = {}) {
  const q = String(question ?? "").trim();
  if (!q) throw new AnswerError("pass a question", 400);
  if (q.length > MAX_QUESTION_CHARS) throw new AnswerError(`question is too long (max ${MAX_QUESTION_CHARS} characters)`, 400);

  let r;
  try {
    r = await client().responses.create({
      effort: EFFORT,
      input: q,
      instructions: INSTRUCTIONS,
      ...(previousResponseId ? { previous_response_id: previousResponseId } : {}),
    });
  } catch (err) {
    if (err instanceof AnswerError) throw err;
    if (err instanceof Perplexity.RateLimitError)       // 429 — surface Retry-After so callers can honor it
      throw new AnswerError("Perplexity is rate limiting requests — try again shortly", 429, err.headers?.["retry-after"] ?? null);
    if (err instanceof Perplexity.AuthenticationError)  // bad/revoked key: operator problem, not the student's
      throw new AnswerError("Perplexity rejected the server's API key (401) — rotate PERPLEXITY_API_KEY", 502);
    if (err instanceof Perplexity.APIError) throw new AnswerError(`Perplexity API error ${err.status ?? ""}`.trim(), 502);
    throw new AnswerError(`Could not reach Perplexity: ${err.message}`, 502);
  }

  if (r.status && r.status !== "completed") throw new AnswerError(`Perplexity response ${r.status}`, 502);
  return {
    answer: r.output_text ?? "",
    sources: collectSources(r.output ?? []),
    responseId: r.id,
    model: r.model,
    costUsd: r.usage?.cost?.total_cost ?? null,
  };
}

// CLI: node perplexity-answer.js "question"  — prints the answer and sources, never the key.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const q = process.argv.slice(2).join(" ");
  askWeb(q).then((a) => {
    console.log(a.answer);
    console.log("\nSources:");
    for (const s of a.sources) console.log(` - ${s.title}  ${s.url}`);
    console.log(`\n[model=${a.model} effort=${EFFORT} cost=$${a.costUsd ?? "?"} id=${a.responseId}]`);
  }).catch((e) => { console.error(`${e.status ?? ""} ${e.message}`.trim()); process.exit(1); });
}
