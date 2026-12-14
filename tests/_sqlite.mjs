// Test helper for v8.0.4: a D1 + KV stand-in backed by REAL SQLite (node:sqlite, Node 22+), so the new
// queries (GROUP BY, ON CONFLICT, IN lists, CASE) run against a real SQL engine instead of a regex fake.
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import worker from "../src/index.js";

export const results = [];
export function check(label, cond, extra) {
  results.push(!!cond);
  console.log((cond ? "PASS  " : "FAIL  ") + label + (cond || extra === undefined ? "" : "  -> " + (typeof extra === "string" ? extra : JSON.stringify(extra))));
}
export function summary(name) {
  const failed = results.filter((x) => !x).length;
  console.log("\n" + name + ": " + results.filter(Boolean).length + " passed, " + failed + " failed");
  if (failed) process.exit(1);
}

const clean = (p) => p.map((v) => (v === undefined ? null : typeof v === "boolean" ? (v ? 1 : 0) : v));
class Stmt {
  constructor(db, sql) { this.db = db; this.sql = sql; this.params = []; }
  bind(...p) { this.params = clean(p); return this; }
  async run() { const r = this.db.prepare(this.sql).run(...this.params); return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; }
  async first() { const r = this.db.prepare(this.sql).get(...this.params); return r ? { ...r } : null; }
  async all() { return { results: this.db.prepare(this.sql).all(...this.params).map((r) => ({ ...r })) }; }
  _sync() { return this.db.prepare(this.sql).run(...this.params); }
}
export function makeEnv(extra, config) {
  const db = new DatabaseSync(":memory:");
  db.exec(fs.readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  const kv = new Map();
  const D1 = {
    prepare: (sql) => new Stmt(db, sql),
    async batch(stmts) { db.exec("BEGIN"); try { for (const s of stmts) s._sync(); db.exec("COMMIT"); } catch (e) { db.exec("ROLLBACK"); throw e; } return stmts.map(() => ({ success: true })); },
    _raw: db,
  };
  const env = { CCv6_DB: D1, CCv6_DATA: { async get(k) { return kv.get(k) ?? null; }, async put(k, v) { kv.set(k, v); }, async delete(k) { kv.delete(k); } }, ...(extra || {}) };
  for (const [k, v] of Object.entries(config || {})) db.prepare("INSERT INTO config (key, value) VALUES (?, ?)").run(k, v);
  env._kv = kv;
  return env;
}
export const login = (env, token, session) => env._kv.set("session:" + token, JSON.stringify(session));

export async function call(env, path, { method = "GET", token, body, form } = {}) {
  const headers = {};
  if (token) headers.authorization = "Bearer " + token;
  let payload;
  if (form) { headers["content-type"] = "application/x-www-form-urlencoded"; payload = new URLSearchParams(form).toString(); }
  else if (method !== "GET" && method !== "HEAD") { headers["content-type"] = "application/json"; payload = JSON.stringify(body || {}); }
  const pending = [];
  const res = await worker.fetch(new Request("https://chat.example.sg" + path, { method, headers, body: payload }), env, { waitUntil: (p) => pending.push(p) });
  await Promise.all(pending);
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch (e) { data = null; }
  return { status: res.status, data, text };
}

// make the app's short pauses instant (anything <= 5 s); the 20 s request timeout is left alone
const realST = globalThis.setTimeout;
export function fastSleep() { globalThis.setTimeout = (fn, ms, ...a) => realST(fn, ms <= 5000 ? 0 : ms, ...a); }

export const goodJson = () =>
  JSON.stringify({
    breakdown: [
      { part: "Thought", points: 2, max: 2 }, { part: "Reason", points: 2, max: 2 }, { part: "Evidence", points: 1, max: 2 },
      { part: "Experience", points: 8, max: 12, subBreakdown: [{ label: "Relevance", points: 2, max: 2 }, { label: "5W1H Specificity", points: 3, max: 6 }, { label: "Authenticity / Personal Voice", points: 3, max: 4 }] },
      { part: "Suggestion", points: 2, max: 2 }, { part: "Grammar Accuracy", points: 2, max: 2 }, { part: "Vocabulary Range & Appropriateness", points: 1, max: 2 }, { part: "Fluency & Delivery", points: 2, max: 2 },
    ],
    feedback: "Nicely done.", suggestion: "Add more detail.",
    modelAnswer: new Array(90).fill("word").join(" ") + ".",
    modelAnswers: [new Array(90).fill("word").join(" ") + ".", new Array(90).fill("word").join(" ") + "."],
  });
const resp = (ok, status, bodyObj) => ({ ok, status, headers: { get: () => null }, text: async () => JSON.stringify(bodyObj || {}), json: async () => bodyObj || {} });
// A fetch stand-in. mode: "down" (every provider 500), "groq" (Groq answers), "resend" capture is added by tests.
export function makeFetch(state) {
  state.calls = [];
  return async (url, init) => {
    const u = String(url);
    const bodyText = init && typeof init.body === "string" ? init.body : "";
    state.calls.push({ url: u, body: bodyText });
    if (u.includes("api.resend.com")) return state.resend ? state.resend(init) : resp(true, 200, { id: "r1" });
    if (state.mode === "groq" && u.includes("groq.com")) {
      if (state.poison && bodyText.includes(state.poison)) return resp(false, 500, { error: "poisoned" });
      return resp(true, 200, { choices: [{ message: { content: goodJson() } }] });
    }
    return resp(false, 500, { error: "down" });
  };
}
export { worker };
