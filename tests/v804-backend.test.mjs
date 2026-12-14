// v8.0.4 backend: durable AI statistics + fallback warning, automatic re-mark job, weekly digest.
// Runs the real Worker against a real SQLite database (see _sqlite.mjs).
import { makeEnv, login, call, fastSleep, makeFetch, check, summary, worker } from "./_sqlite.mjs";
import { __resetAiStatsForTests, runScheduled, runAutoRemark, runDigestTick, collectDigest, renderDigest, digestPupilLabel, sanitizeAutoRemarkSettings, sanitizeDigestSettings, flushAiStats } from "../src/index.js";

const realLog = console.log;
console.log = (...a) => { if (typeof a[0] === "string" && a[0].startsWith("[ai-attempt]")) return; realLog(...a); };
fastSleep();

const HOUR = 3600000, DAY = 86400000;
const sql = (env) => env.CCv6_DB._raw;
const cfg = (env, k) => { const r = sql(env).prepare("SELECT value FROM config WHERE key = ?").get(k); return r ? JSON.parse(r.value) : null; };
const setCfg = (env, k, v) => sql(env).prepare("INSERT INTO config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, typeof v === "string" ? v : JSON.stringify(v));
const sub = (env, id) => { const r = sql(env).prepare("SELECT * FROM submissions WHERE id = ?").get(id); return r ? { ...r, rounds: JSON.parse(r.rounds) } : null; };
const A = (t) => ({ text: t });
const ANSWERS = [A("I think they are cleaning the room together and it looks fun"), A("Last week I helped my mum clean the kitchen because it was very messy"), A("I learned that teamwork makes chores faster and I suggest we do it every week")];

function setup(extraEnv) {
  __resetAiStatsForTests(); // the pending-count buffer is per Worker isolate; keep scenarios apart
  const env = makeEnv(Object.assign({ GROQ_API_KEY: "q1" }, extraEnv || {}));
  login(env, "admin", { name: "palpatine", role: "teacher", isSuperAdmin: true, createdAt: Date.now() });
  login(env, "t5", { name: "mrslim", role: "teacher", isSuperAdmin: false, assignedClasses: ["5IG"], createdAt: Date.now() });
  login(env, "t6", { name: "mrslam", role: "teacher", isSuperAdmin: false, assignedClasses: ["6HA"], createdAt: Date.now() });
  login(env, "pup", { name: "Jovan Tan", pupilClass: "5IG", role: "pupil", createdAt: Date.now() });
  return env;
}
async function topicId(env) { return (await call(env, "/api/topics", { token: "pup" })).data.topics[0].id; }
async function submit(env, token, mode) {
  const st = { mode };
  const prev = globalThis.fetch;
  void prev;
  const r = await call(env, "/api/submit", { method: "POST", token, body: { topicId: await topicId(env), mode: "single", answers: ANSWERS } });
  return r;
}
function insertSub(env, o) {
  const rounds = o.rounds || [{ unit: "q1", question: "Q1", answer: { text: "a" }, score: 15, max: 25, breakdown: [], markedBy: "groq", modelAnswer: "x" }, { unit: "q2q3", questions: ["Q2", "Q3"], answers: [{ text: "b" }, { text: "c" }], score: 15, max: 25, breakdown: [], markedBy: "groq", modelAnswers: ["x", "y"] }];
  sql(env).prepare("INSERT INTO submissions (id, pupil_name, pupil_class, topic_id, topic_title, mode, rounds, final_score, max_score, practice, grading_degraded, repeated_ideas_penalty, archived, flagged, created_at, leaderboard_counted, reviewed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,0,0,?,?,?,?)")
    .run(o.id, o.name, o.cls, "t", o.topic || "Helping Others", "single", JSON.stringify(rounds), o.score == null ? 15 : o.score, 25, o.practice ? 1 : 0, o.degraded ? 1 : 0, o.flagged ? 1 : 0, o.at, o.counted ? 1 : 0, o.reviewedAt || null);
}
const FB = (extra) => Object.assign({ unit: "q1", question: "Q1", answer: { text: "a" }, score: 5, max: 25, breakdown: [], markedBy: "fallback" }, extra || {});
const OK = (extra) => Object.assign({ unit: "q2q3", questions: ["Q2", "Q3"], answers: [{ text: "b" }, { text: "c" }], score: 15, max: 25, breakdown: [], markedBy: "groq", modelAnswers: ["x", "y"] }, extra || {});
const seedStats = (env, rows) => { sql(env).exec("CREATE TABLE IF NOT EXISTS ai_stats (bucket INTEGER NOT NULL, metric TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (bucket, metric))"); for (const [bucket, metric, n] of rows) sql(env).prepare("INSERT INTO ai_stats (bucket, metric, n) VALUES (?,?,?) ON CONFLICT(bucket, metric) DO UPDATE SET n = n + excluded.n").run(bucket, metric, n); };
const nowBucket = () => Math.floor(Date.now() / HOUR);

// =====================================================================
// 1. AI statistics: recorded from real marking, aggregated, warned on
// =====================================================================
{
  const env = setup();
  const st = { mode: "groq" };
  globalThis.fetch = makeFetch(st);
  const r = await submit(env, "pup");
  check("1.1 submit works with Groq answering", r.status === 200 && r.data.record.rounds.every((x) => x.markedBy === "groq"), r.text.slice(0, 120));

  const h = await call(env, "/api/teacher/ai-health", { token: "admin" });
  check("1.2 AI Health still lists provider candidates (old behaviour kept)", Array.isArray(h.data.candidates) && h.data.candidates.length >= 1);
  check("1.3 two marked parts counted, both by groq", h.data.stats.available && h.data.stats.day.units === 2 && h.data.stats.day.markers.length === 1 && h.data.stats.day.markers[0].marker === "groq" && h.data.stats.day.markers[0].share === 100, h.data.stats && h.data.stats.day);
  check("1.4 provider reliability row: 2 calls, 0 failures, 0%", h.data.stats.day.providers[0].provider === "groq" && h.data.stats.day.providers[0].attempts === 2 && h.data.stats.day.providers[0].failureRate === 0);
  check("1.5 no warning when nothing fell back", h.data.warn === null);
  check("1.6 the same numbers appear in the 3-hour and 7-day windows", h.data.stats.recent.units === 2 && h.data.stats.week.units === 2);
  check("1.7 auto re-mark block is present (settings + empty state)", h.data.autoRemark && h.data.autoRemark.settings.enabled === true && typeof h.data.autoRemark.state === "object");

  // AI goes down: marking falls back; failures are recorded by provider and category
  st.mode = "down";
  const r2 = await submit(env, "pup");
  check("1.8 submit still succeeds when every provider is down", r2.status === 200 && r2.data.record.rounds.every((x) => x.markedBy === "fallback"));
  const h2 = await call(env, "/api/teacher/ai-health", { token: "admin" });
  const d = h2.data.stats.day;
  check("1.9 four parts now: 2 groq + 2 fallback = 50%", d.units === 4 && d.fallbackUnits === 2 && d.fallbackRate === 50, d);
  check("1.10 failures counted per provider with a top failure reason", d.providers[0].failures > 0 && d.providers[0].failureRate > 0 && typeof d.providers[0].topFailure === "string", d.providers);
  check("1.11 default limit 25% / min 5 parts: 4 parts is too few to warn", h2.data.warn === null && h2.data.warnLimit.pct === 25 && h2.data.warnLimit.minUnits === 5);

  // lower the minimum so the 50% now counts
  const sv = await call(env, "/api/teacher/alert-settings", { method: "POST", token: "admin", body: { settings: { lowScore: 10, fallbackCount: 3, noAiHours: 24, fallbackWarnPct: 40, fallbackWarnMinUnits: 4 } } });
  check("1.12 alert settings accept the new limit and minimum", sv.status === 200 && sv.data.settings.fallbackWarnPct === 40 && sv.data.settings.fallbackWarnMinUnits === 4, sv.text);
  const h3 = await call(env, "/api/teacher/ai-health", { token: "admin" });
  check("1.13 warning appears at 50% > 40% with 4 parts", h3.data.warn && h3.data.warn.rate === 50 && h3.data.warn.units === 4 && /50%/.test(h3.data.warn.message) && /40%/.test(h3.data.warn.message), h3.data.warn);
  const al = await call(env, "/api/teacher/alerts", { token: "t5" });
  check("1.14 the dashboard banner carries the same warning (any teacher sees it)", al.data.alerts.some((a) => a.code === "fallback-rate"), al.data.alerts);

  const sv2 = await call(env, "/api/teacher/alert-settings", { method: "POST", token: "admin", body: { settings: { fallbackWarnPct: 60, fallbackWarnMinUnits: 4 } } });
  const h4 = await call(env, "/api/teacher/ai-health", { token: "admin" });
  check("1.15 raising the limit to 60% clears the warning", sv2.status === 200 && h4.data.warn === null);
  const sv3 = await call(env, "/api/teacher/alert-settings", { method: "POST", token: "admin", body: { settings: { fallbackWarnPct: 500, fallbackWarnMinUnits: -3 } } });
  check("1.16 out-of-range values are clamped (100 / 1)", sv3.data.settings.fallbackWarnPct === 100 && sv3.data.settings.fallbackWarnMinUnits === 1);
  const blocked = await call(env, "/api/teacher/alert-settings", { method: "POST", token: "t5", body: { settings: { fallbackWarnPct: 1 } } });
  check("1.17 only the super admin can change the limit", blocked.status === 403);
}
{
  // windows: old buckets count toward the week but not the day; the min-units rule; pupils cannot read health
  const env = setup();
  const nb = nowBucket();
  seedStats(env, [[nb - 30, "u.groq", 20], [nb - 30, "u.fallback", 20], [nb - 1, "u.groq", 9], [nb - 1, "u.fallback", 1]]);
  const h = await call(env, "/api/teacher/ai-health", { token: "admin" });
  check("1.18 a bad day 30 hours ago is in the week (42%) but not the last 24 hours (10%)", h.data.stats.week.fallbackRate === 42 && h.data.stats.day.fallbackRate === 10 && h.data.stats.day.units === 10, [h.data.stats.week, h.data.stats.day]);
  check("1.19 so there is no warning today (10% < 25%)", h.data.warn === null);
  seedStats(env, [[nb - 1, "u.fallback", 4]]);
  const h2 = await call(env, "/api/teacher/ai-health", { token: "admin" });
  check("1.20 more fallbacks today: 5 of 14 = 35.7% > 25% warns", h2.data.warn && h2.data.warn.fallbackUnits === 5 && h2.data.warn.units === 14 && h2.data.stats.day.fallbackRate === 35.7, h2.data.warn);
  const p = await call(env, "/api/teacher/ai-health", { token: "pup" });
  check("1.21 a pupil cannot read AI health", p.status === 403);
}

{
  // the tables are created on first use, so an existing database needs no migration step
  const env = setup();
  sql(env).exec("DROP TABLE ai_stats; DROP TABLE remark_tries;");
  const h = await call(env, "/api/teacher/ai-health", { token: "admin" });
  check("1.22 an existing database without the new tables just works (they are created on first use)", h.status === 200 && h.data.stats.available === true && sql(env).prepare("SELECT name FROM sqlite_master WHERE name IN ('ai_stats','remark_tries')").all().length === 2);
  globalThis.fetch = makeFetch({ mode: "groq" });
  const r = await runAutoRemark(env, Date.now(), { used: 0, max: 30 });
  check("1.23 ...and so does the re-mark job", r.status === "idle");
}

// =====================================================================
// 2. Automatic re-mark
// =====================================================================
const NOW = Date.now();
const budget = (max) => ({ used: 0, max: max || 30 });
{
  // 2a. recovers offline work, joins the leaderboard, counts stats
  const env = setup();
  const st = { mode: "down" };
  globalThis.fetch = makeFetch(st);
  const r = await submit(env, "pup");
  const id = r.data.record.id;
  check("2.1 start: offline-marked, not on the leaderboard", sub(env, id).grading_degraded === 1 && sub(env, id).leaderboard_counted === 0);

  st.mode = "groq";
  const calls0 = st.calls.length;
  const res = await runAutoRemark(env, NOW, budget());
  const row = sub(env, id);
  check("2.2 job re-marks both parts", res.status === "done" && res.remarked === 2 && res.failed === 0, res);
  check("2.3 both parts now AI-marked, no longer degraded", row.rounds.every((x) => x.markedBy === "groq") && row.grading_degraded === 0, row.rounds.map((x) => x.markedBy));
  check("2.4 the submission joined the leaderboard automatically", row.leaderboard_counted === 1 && sql(env).prepare("SELECT attempts FROM pupils WHERE name = 'Jovan Tan'").get().attempts === 1);
  check("2.5 one AI call per part (rate-limited, one at a time)", st.calls.length - calls0 === 2, st.calls.length - calls0);
  check("2.6 state is saved for the AI Health panel", cfg(env, "auto_remark_state").remarked === 2 && cfg(env, "auto_remark_state").waiting === 0 && cfg(env, "auto_remark_state").totalRemarked === 2);
  await flushAiStats(env);
  const h = await call(env, "/api/teacher/ai-health", { token: "admin" });
  check("2.7 AI Health counts the two automatic re-marks", h.data.stats.day.remark.autoOk === 2 && h.data.stats.day.remark.manualOk === 0, h.data.stats.day.remark);
  const again = await runAutoRemark(env, NOW + 11 * 60000, budget());
  check("2.8 nothing waiting -> idle, no AI calls", again.status === "idle" && again.remarked === 0 && st.calls.length - calls0 === 2, again);
}
{
  // 2b. per-run cap
  const env = setup();
  const st = { mode: "down" };
  globalThis.fetch = makeFetch(st);
  for (let i = 0; i < 3; i++) await submit(env, "pup");
  st.mode = "groq";
  setCfg(env, "auto_remark_settings", { maxUnitsPerRun: 2, gapSeconds: 0 });
  const calls0 = st.calls.length;
  const res = await runAutoRemark(env, NOW, budget());
  check("2.9 stops at the per-run cap (2 parts of 6)", res.status === "cap" && res.remarked === 2 && st.calls.length - calls0 === 2, res);
  check("2.10 waiting count reflects the rest", res.waiting >= 2, res);
  const res2 = await runAutoRemark(env, NOW + 11 * 60000, budget());
  check("2.11 the next run continues where it stopped", res2.remarked === 2, res2);
}
{
  // 2c. AI still down: stop early, no tries burned, back off, then retry later
  const env = setup();
  const st = { mode: "down" };
  globalThis.fetch = makeFetch(st);
  for (let i = 0; i < 3; i++) await submit(env, "pup");
  const calls0 = st.calls.length;
  const res = await runAutoRemark(env, NOW, budget());
  const used = st.calls.length - calls0;
  check("2.12 AI down: status ai_unavailable, nothing re-marked", res.status === "ai_unavailable" && res.remarked === 0 && res.unavailableStreak === 1, res);
  check("2.13 stops after 2 failing parts instead of working through all 6", used > 0 && sql(env).prepare("SELECT COUNT(*) c FROM remark_tries").get().c === 0, { used });
  const calls1 = st.calls.length;
  const res2 = await runAutoRemark(env, NOW + 2 * 60000, budget());
  check("2.14 two minutes later the job backs off without touching the AI", res2.status === "backoff" && st.calls.length === calls1, res2);
  const res3 = await runAutoRemark(env, NOW + 12 * 60000, budget());
  check("2.15 after the back-off it probes once (1 failing part) and the streak grows", res3.status === "ai_unavailable" && res3.unavailableStreak === 2, res3);
  st.mode = "groq";
  const res4 = await runAutoRemark(env, NOW + 12 * 60000 + 21 * 60000, budget());
  check("2.16 AI back: the backlog is worked off and the streak resets", res4.remarked > 0 && res4.unavailableStreak === 0, res4);
}
{
  // 2d. a teacher's override is never replaced; disabled; lock; budget
  const env = setup();
  insertSub(env, { id: "ov", name: "Mei", cls: "5IG", at: NOW - HOUR, degraded: true, rounds: [FB({ overridden: true, overriddenBy: "mrslim", score: 21, originalScore: 5 }), OK()] });
  insertSub(env, { id: "fb", name: "Mei", cls: "5IG", at: NOW - HOUR + 1000, degraded: true, rounds: [FB(), OK()] });
  const st = { mode: "groq" };
  globalThis.fetch = makeFetch(st);
  const res = await runAutoRemark(env, NOW, budget());
  check("2.17 only the non-overridden part was re-marked", res.remarked === 1 && sub(env, "fb").rounds[0].markedBy === "groq" && sub(env, "ov").rounds[0].markedBy === "fallback" && sub(env, "ov").rounds[0].score === 21, res);

  setCfg(env, "auto_remark_settings", { enabled: false });
  insertSub(env, { id: "fb2", name: "Mei", cls: "5IG", at: NOW - HOUR + 2000, degraded: true, rounds: [FB(), OK()] });
  const calls0 = st.calls.length;
  const off = await runAutoRemark(env, NOW + 11 * 60000, budget());
  check("2.18 switched off: does nothing", off.status === "off" && st.calls.length === calls0 && sub(env, "fb2").rounds[0].markedBy === "fallback");
  setCfg(env, "auto_remark_settings", { enabled: true, gapSeconds: 0 });
  setCfg(env, "auto_remark_lock", String(NOW + 11 * 60000 - 60000));
  const locked = await runAutoRemark(env, NOW + 11 * 60000, budget());
  check("2.19 another run in progress (lock) -> skipped", locked.status === "locked" && st.calls.length === calls0);
  setCfg(env, "auto_remark_lock", "0");
  const b = budget(1);
  st.mode = "down";
  const budgeted = await runAutoRemark(env, NOW + 12 * 60000, b);
  check("2.20 out of outgoing-call budget: stops, and it is not blamed on the AI", budgeted.status === "budget" && budgeted.unavailableStreak === 0 && b.used <= b.max + 1 && sql(env).prepare("SELECT COUNT(*) c FROM remark_tries").get().c === 0, [budgeted, b]);
  check("2.21 the lock is released after every run", cfg(env, "auto_remark_lock") === 0 || sql(env).prepare("SELECT value FROM config WHERE key='auto_remark_lock'").get().value === "0");
}
{
  // 2e. old work and archived work are left alone; practice goes last; one bad part is given up on
  const env = setup();
  insertSub(env, { id: "old", name: "Old", cls: "5IG", at: NOW - 30 * DAY, degraded: true, rounds: [FB(), OK()] });
  insertSub(env, { id: "arch", name: "Arch", cls: "5IG", at: NOW - HOUR, degraded: true, rounds: [FB(), OK()] });
  sql(env).prepare("UPDATE submissions SET archived = 1 WHERE id = 'arch'").run();
  insertSub(env, { id: "prac", name: "Prac", cls: "5IG", at: NOW - 3 * HOUR, degraded: true, practice: true, rounds: [FB(), OK()] });
  insertSub(env, { id: "real", name: "Real", cls: "5IG", at: NOW - HOUR, degraded: true, rounds: [FB(), OK()] });
  setCfg(env, "auto_remark_settings", { maxUnitsPerRun: 1, gapSeconds: 0 });
  const st = { mode: "groq" };
  globalThis.fetch = makeFetch(st);
  const res = await runAutoRemark(env, NOW, budget());
  check("2.22 a real attempt is re-marked before an older practice one", res.remarked === 1 && sub(env, "real").rounds[0].markedBy === "groq" && sub(env, "prac").rounds[0].markedBy === "fallback", res);
  check("2.23 work older than 14 days and archived work are not touched", sub(env, "old").rounds[0].markedBy === "fallback" && sub(env, "arch").rounds[0].markedBy === "fallback");

  // poisoned part: Groq always rejects it, but works for everything else
  const env2 = setup();
  insertSub(env2, { id: "bad", name: "Bad", cls: "5IG", at: NOW - 2 * HOUR, degraded: true, rounds: [FB({ answer: { text: "POISONANSWER" } }), OK()] });
  insertSub(env2, { id: "good", name: "Good", cls: "5IG", at: NOW - HOUR, degraded: true, rounds: [FB({ answer: { text: "fine answer" } }), OK()] });
  setCfg(env2, "auto_remark_settings", { maxTries: 2, gapSeconds: 0, maxUnitsPerRun: 5 });
  const st2 = { mode: "groq", poison: "POISONANSWER" };
  globalThis.fetch = makeFetch(st2);
  const r1 = await runAutoRemark(env2, NOW, budget());
  await flushAiStats(env2);
  const poisoned = () => st2.calls.filter((c) => c.body.includes("POISONANSWER")).length;
  check("2.24 the other parts are fixed even though one keeps failing", sub(env2, "good").rounds[0].markedBy === "groq" && r1.remarked >= 1 && r1.failed === 1, r1);
  check("2.25 the failing part is recorded as one try (the AI was up, so it is the part's fault)", sql(env2).prepare("SELECT tries FROM remark_tries WHERE sub_id='bad' AND round_index=0").get().tries === 1);
  await flushAiStats(env2);
  await runAutoRemark(env2, NOW + 11 * 60000, budget());
  await flushAiStats(env2);
  const seenBefore = poisoned();
  const r3 = await runAutoRemark(env2, NOW + 22 * 60000, budget());
  check("2.26 after maxTries it is given up on: no more AI calls for it", poisoned() === seenBefore && r3.gaveUp >= 1, { seenBefore, now: poisoned(), r3 });
  check("2.27 teachers still see it in the attention queue (it stays offline-marked)", sub(env2, "bad").rounds[0].markedBy === "fallback" && sub(env2, "bad").grading_degraded === 1);
}
{
  // 2f. the cron entry point runs it all and saves statistics
  const env = setup();
  const st = { mode: "down" };
  globalThis.fetch = makeFetch(st);
  const r = await submit(env, "pup");
  st.mode = "groq";
  const pend = [];
  await worker.scheduled({ cron: "*/10 * * * *" }, env, { waitUntil: (p) => pend.push(p) });
  await Promise.all(pend);
  check("2.28 scheduled() re-marks through the real handler", sub(env, r.data.record.id).rounds.every((x) => x.markedBy === "groq"));
  check("2.29 ...and its AI counts are saved", sql(env).prepare("SELECT COALESCE(SUM(n),0) s FROM ai_stats WHERE metric = 'rm.auto.ok'").get().s === 2);
  const out = await runScheduled(env, NOW + 11 * 60000);
  check("2.30 a quiet tick is cheap: idle and digest off", out.autoRemark.status === "idle" && out.digest.status === "off", out);
  const s = sanitizeAutoRemarkSettings({ maxUnitsPerRun: 99, gapSeconds: -5, maxTries: "x", maxAgeDays: 1000, enabled: "false" });
  check("2.31 settings are clamped to safe ranges", s.maxUnitsPerRun === 10 && s.gapSeconds === 0 && s.maxTries === 4 && s.maxAgeDays === 90 && s.enabled === false, s);
}

// =====================================================================
// 3. Weekly digest
// =====================================================================
check("3.1 initials: 'Jovan Tan' in 5IG -> J.T. (5IG)", digestPupilLabel("Jovan Tan", "5IG", "initials") === "J.T. (5IG)");
check("3.2 first name / full name / single name / no class", digestPupilLabel("Jovan Tan", "5IG", "first") === "Jovan (5IG)" && digestPupilLabel("Jovan Tan", "5IG", "full") === "Jovan Tan (5IG)" && digestPupilLabel("Mei", "unassigned", "initials") === "M.");
check("3.3 Chinese names and odd input do not break", digestPupilLabel("王小明", "5IG", "initials") === "王. (5IG)" && digestPupilLabel("", "5IG", "initials").length > 0);
{
  const d = sanitizeDigestSettings({ enabled: "true", dayOfWeek: 9, hourSgt: 99, names: "everything", quietDays: 1, appUrl: "http://insecure.example" });
  check("3.4 settings are clamped; names default to initials; http links refused", d.enabled === true && d.dayOfWeek === 6 && d.hourSgt === 22 && d.names === "initials" && d.quietDays === 7 && d.appUrl === "", d);
  check("3.5 an https app link is kept without a trailing slash", sanitizeDigestSettings({ appUrl: "https://chat.example.sg/" }).appUrl === "https://chat.example.sg");
}

// content + scoping
const MON = Date.UTC(2026, 10, 15, 23, 30); // Sunday 23:30 UTC = Monday 16 Nov 07:30 in Singapore
function digestEnv(extra) {
  const env = setup(extra);
  insertSub(env, { id: "a1", name: "Aaron Lim", cls: "5IG", at: MON - 2 * DAY, degraded: true, rounds: [FB(), OK()] });               // offline
  insertSub(env, { id: "a2", name: "Bella Tan", cls: "5IG", at: MON - 2 * DAY, score: 6 });                                          // low score
  insertSub(env, { id: "a3", name: "Cara Ng", cls: "5IG", at: MON - 2 * DAY, score: 6, reviewedAt: MON - DAY });                     // reviewed -> not listed
  insertSub(env, { id: "a4", name: "Dan Ong", cls: "5IG", at: MON - 2 * DAY, score: 6, practice: true });                            // practice -> not listed
  insertSub(env, { id: "b1", name: "Zed Koh", cls: "6HA", at: MON - 3 * DAY, flagged: true, score: 20 });                            // other class
  insertSub(env, { id: "q1", name: "Quiet Quinn", cls: "5IG", at: MON - 30 * DAY, score: 20 });                                      // quiet 30 days
  insertSub(env, { id: "q2", name: "Practice Pat", cls: "5IG", at: MON - 2 * DAY, score: 20, practice: true });                      // practice only
  insertSub(env, { id: "q3", name: "Zoe Quiet", cls: "6HA", at: MON - 40 * DAY, score: 20 });                                        // quiet, other class
  return env;
}
{
  const env = digestEnv();
  const settings = sanitizeDigestSettings({ enabled: true, names: "initials", quietDays: 14 });
  const alertSettings = { lowScore: 10, fallbackCount: 3, noAiHours: 24, fallbackWarnPct: 25, fallbackWarnMinUnits: 5 };
  const five = await collectDigest(env, { role: "teacher", isSuperAdmin: false, assignedClasses: ["5IG"] }, MON, settings, alertSettings, { available: false });
  const labels = five.attention.items.map((i) => i.label);
  check("3.6 attention list for 5IG: offline + low score only (reviewed, practice and other class excluded)", five.attention.total === 2 && labels.includes("A.L. (5IG)") && labels.includes("B.T. (5IG)") && !labels.some((l) => /C\.N|D\.O|Z\.K/.test(l)), five.attention);
  check("3.7 reasons are counted", five.attention.byReason.offline === 1 && five.attention.byReason.low === 1, five.attention.byReason);
  const qn = five.quiet.items.map((i) => i.label);
  check("3.8 quiet pupils in 5IG: 30 days idle, and two practice-only pupils (not Zoe in 6HA, not recent real attempts)", five.quiet.total === 3 && qn.includes("Q.Q. (5IG)") && qn.includes("P.P. (5IG)") && qn.includes("D.O. (5IG)") && !qn.some((l) => /Z\.Q/.test(l)), five.quiet);
  check("3.9 practice-only pupils are marked as such and listed first", five.quiet.items[0].neverReal === true && five.quiet.items[0].days === null && five.quiet.items[2].days === 30, five.quiet.items);
  const all = await collectDigest(env, { role: "teacher", isSuperAdmin: true, assignedClasses: null }, MON, settings, alertSettings, { available: false });
  check("3.10 super admin sees every class", all.attention.total === 3 && all.quiet.total === 4, [all.attention.total, all.quiet.total]);
  const none = await collectDigest(env, { role: "teacher", isSuperAdmin: false, assignedClasses: [] }, MON, settings, alertSettings, { available: false });
  check("3.11 a teacher with no classes sees nothing (never everything)", none.attention.total === 0 && none.quiet.total === 0 && none.empty === true, none);

  const msg = renderDigest(five, settings, { unsubscribeUrl: "https://chat.example.sg/api/digest/unsubscribe?u=mrslim&t=abc" });
  check("3.12 subject has counts only, never a pupil's name", /2 need attention, 3 quiet/.test(msg.subject) && !/Aaron|Bella|A\.L\.|Lim|Tan/.test(msg.subject), msg.subject);
  check("3.13 email text shows initials, not full names", /A\.L\. \(5IG\)/.test(msg.text) && !/Aaron|Bella|Quinn/.test(msg.text));
  check("3.14 email includes the stop link and the no-class-list note", /Stop this email: https:\/\/chat\.example\.sg\/api\/digest\/unsubscribe/.test(msg.text) && /no class list/.test(msg.text) && /unsubscribe\?u=mrslim/.test(msg.html));
  check("3.15 no 'undefined' or 'NaN' anywhere", !/undefined|NaN/.test(msg.text + msg.html + msg.subject));

  const evil = digestEnv();
  insertSub(evil, { id: "x1", name: "<script>alert(1)</script>", cls: "5IG", at: MON - DAY, degraded: true, rounds: [FB(), OK()] });
  const ed = await collectDigest(evil, { role: "teacher", isSuperAdmin: true, assignedClasses: null }, MON, sanitizeDigestSettings({ names: "full" }), alertSettings, { available: false });
  const em = renderDigest(ed, sanitizeDigestSettings({ names: "full" }), { unsubscribeUrl: "" });
  check("3.16 names are HTML-escaped in the email", !/<script>/.test(em.html) && /&lt;script&gt;/.test(em.html));
  check("3.17 the AI warning is added when fallback is high", renderDigest({ attention: { total: 0, byReason: {}, items: [] }, quiet: { total: 0, items: [], days: 14 }, aiNote: "About 40% fell back.", empty: false }, settings, {}).text.includes("AI MARKING: About 40% fell back."));
}

// subscription endpoints
{
  const env = digestEnv();
  const g0 = await call(env, "/api/teacher/digest", { token: "t5" });
  check("3.18 not subscribed to begin with; provider not ready", g0.status === 200 && g0.data.me.subscribed === false && g0.data.ready === false && g0.data.enabled === false, g0.data);
  const bad = await call(env, "/api/teacher/digest/subscribe", { method: "POST", token: "t5", body: { email: "not-an-email", consent: true } });
  const noc = await call(env, "/api/teacher/digest/subscribe", { method: "POST", token: "t5", body: { email: "lim@school.edu.sg" } });
  check("3.19 a bad address and a missing consent tick are both refused", bad.status === 400 && noc.status === 400 && /tick/.test(noc.data.error), [bad.text, noc.text]);
  const pupil = await call(env, "/api/teacher/digest/subscribe", { method: "POST", token: "pup", body: { email: "kid@x.com", consent: true } });
  check("3.20 pupils cannot subscribe", pupil.status === 403);
  const ok = await call(env, "/api/teacher/digest/subscribe", { method: "POST", token: "t5", body: { email: "lim@school.edu.sg", consent: true } });
  const saved = cfg(env, "digest_subscribers");
  check("3.21 subscribing stores the teacher's own address under their own username, with a consent time and a stop-token", ok.status === 200 && saved.mrslim && saved.mrslim.email === "lim@school.edu.sg" && saved.mrslim.consentAt > 0 && saved.mrslim.token.length >= 20, saved);
  const g1 = await call(env, "/api/teacher/digest", { token: "t5" });
  const g2 = await call(env, "/api/teacher/digest", { token: "t6" });
  check("3.22 each teacher sees only their own subscription", g1.data.me.subscribed && g1.data.me.email === "lim@school.edu.sg" && g2.data.me.subscribed === false && !JSON.stringify(g2.data).includes("lim@"));
  const un = await call(env, "/api/teacher/digest/unsubscribe", { method: "POST", token: "t5" });
  check("3.23 unsubscribing removes the record entirely", un.status === 200 && !cfg(env, "digest_subscribers").mrslim);
  const sa = await call(env, "/api/teacher/digest/subscribe", { method: "POST", token: "admin", body: { email: "boss@school.edu.sg", consent: true } });
  check("3.24 the super admin subscribes under 'palpatine'", sa.status === 200 && cfg(env, "digest_subscribers").palpatine.email === "boss@school.edu.sg");

  const pv = await call(env, "/api/teacher/digest/preview", { method: "POST", token: "admin" });
  check("3.25 preview works without any email provider, even while digests are off", pv.status === 200 && /^Chit-Chat weekly/.test(pv.data.subject) && pv.data.attention >= 1 && typeof pv.data.text === "string");
  const pv5 = await call(env, "/api/teacher/digest/preview", { method: "POST", token: "t5" });
  check("3.26 a scoped teacher's preview is scoped (no teacher account row -> clear message)", pv5.status === 404 || (pv5.status === 200 && !/Zed|Z\.K/.test(pv5.data.text)), pv5.text.slice(0, 100));
}

// admin settings
{
  const env = setup();
  const g = await call(env, "/api/teacher/automation", { token: "admin" });
  check("3.27 automation settings: defaults are digest OFF, initials, Monday 07:00, auto re-mark ON", g.status === 200 && g.data.digest.settings.enabled === false && g.data.digest.settings.names === "initials" && g.data.digest.settings.dayOfWeek === 1 && g.data.digest.settings.hourSgt === 7 && g.data.autoRemark.settings.enabled === true, g.data);
  check("3.28 it reports honestly that no email provider is set up", g.data.digest.ready === false && g.data.digest.provider === null);
  const d = await call(env, "/api/teacher/automation", { method: "POST", token: "admin", body: { digest: { enabled: true, names: "first", dayOfWeek: 5, hourSgt: 16, quietDays: 21 }, autoRemark: { maxUnitsPerRun: 3 } } });
  check("3.29 saving works; the app link is filled in from the address the admin is using", d.status === 200 && d.data.digest.settings.appUrl === "https://chat.example.sg" && d.data.digest.settings.names === "first" && d.data.autoRemark.settings.maxUnitsPerRun === 3, d.data);
  const t = await call(env, "/api/teacher/automation", { token: "t5" });
  const t2 = await call(env, "/api/teacher/automation", { method: "POST", token: "t5", body: { digest: { enabled: true } } });
  check("3.30 only the super admin can read or change automation settings", t.status === 403 && t2.status === 403);
}

// sending
{
  const sent = [];
  const env = digestEnv({ EMAIL: { async send(m) { sent.push(m); } }, DIGEST_FROM: "chitchat@school.edu.sg" });
  sql(env).prepare("INSERT INTO teacher_admins (username, salt, hash, classes, created_at) VALUES ('mrslim','s','h','[\"5IG\"]',1)").run();
  sql(env).prepare("INSERT INTO teacher_admins (username, salt, hash, classes, created_at) VALUES ('mrslam','s','h','[\"6HA\"]',1)").run();
  setCfg(env, "digest_settings", { enabled: true, dayOfWeek: 1, hourSgt: 7, names: "initials", quietDays: 14, appUrl: "https://chat.example.sg" });
  await call(env, "/api/teacher/digest/subscribe", { method: "POST", token: "t5", body: { email: "lim@school.edu.sg", consent: true } });
  await call(env, "/api/teacher/digest/subscribe", { method: "POST", token: "t6", body: { email: "lam@school.edu.sg", consent: true } });

  const wed = Date.UTC(2026, 10, 18, 2, 0);
  check("3.31 not on the chosen day -> nothing", (await runDigestTick(env, wed, 15)).status === "not_due" && sent.length === 0);
  const late = Date.UTC(2026, 10, 16, 12, 30); // Monday 20:30 SGT, outside the 12-hour window after 07:00
  check("3.32 more than 12 hours after the chosen time -> nothing (no stale digests)", (await runDigestTick(env, late, 15)).status === "not_due" && sent.length === 0);

  const r1 = await runDigestTick(env, MON, 15);
  check("3.33 Monday 07:30 SGT: both teachers get one email", r1.sent === 2 && sent.length === 2, r1);
  const toLim = sent.find((m) => (Array.isArray(m.to) ? m.to[0] : m.to) === "lim@school.edu.sg");
  const toLam = sent.find((m) => (Array.isArray(m.to) ? m.to[0] : m.to) === "lam@school.edu.sg");
  check("3.34 each email only holds that teacher's classes", /A\.L\./.test(toLim.text) && !/Z\.K/.test(toLim.text) && /Z\.K\./.test(toLam.text) && !/A\.L\./.test(toLam.text));
  check("3.35 from-address, plain text + html and a one-click stop link are set", toLim.from.email === "chitchat@school.edu.sg" && toLim.text && toLim.html && /unsubscribe\?u=mrslim&t=/.test(toLim.headers["List-Unsubscribe"]), toLim.headers);
  const r2 = await runDigestTick(env, MON + 10 * 60000, 15);
  const r3 = await runDigestTick(env, MON + 3 * HOUR, 15);
  check("3.36 later ticks the same day never send again", r2.status === "nothing_to_send" && r3.status === "nothing_to_send" && sent.length === 2);
  check("3.37 the send is remembered per teacher", cfg(env, "digest_subscribers").mrslim.lastSentDay === "2026-11-16" && cfg(env, "digest_subscribers").mrslim.lastResult === "sent");
  const next = Date.UTC(2026, 10, 22, 23, 30);
  const r4 = await runDigestTick(env, next, 15);
  check("3.38 the following Monday sends again", r4.sent === 2 && sent.length === 4, r4);

  // test button
  const t1 = await call(env, "/api/teacher/digest/send-test", { method: "POST", token: "t5" });
  const t2 = await call(env, "/api/teacher/digest/send-test", { method: "POST", token: "t5" });
  check("3.39 'send me a test' works once, and a second click within a minute is refused", t1.status === 200 && sent.length === 5 && t2.status === 400 && /wait/.test(t2.data.error), [t1.text, t2.text]);
  const t3 = await call(env, "/api/teacher/digest/send-test", { method: "POST", token: "admin" });
  check("3.40 test needs a subscription first", t3.status === 400 && /first/.test(t3.data.error));
}
{
  // failures, caps, cleanup, nothing-to-report
  let fail = true;
  const sent = [];
  const env = digestEnv({ EMAIL: { async send(m) { if (fail) throw new Error("provider said no"); sent.push(m); } }, DIGEST_FROM: "chitchat@school.edu.sg" });
  sql(env).prepare("INSERT INTO teacher_admins (username, salt, hash, classes, created_at) VALUES ('mrslim','s','h','[\"5IG\"]',1)").run();
  setCfg(env, "digest_settings", { enabled: true, dayOfWeek: 1, hourSgt: 7, names: "initials", quietDays: 14, appUrl: "https://chat.example.sg" });
  await call(env, "/api/teacher/digest/subscribe", { method: "POST", token: "t5", body: { email: "lim@school.edu.sg", consent: true } });
  const f1 = await runDigestTick(env, MON, 15);
  check("3.41 a failing provider is reported, not thrown, and the week is not marked done", f1.failed === 1 && f1.lastError === "provider said no" && cfg(env, "digest_subscribers").mrslim.lastSentDay === "", f1);
  await runDigestTick(env, MON + 10 * 60000, 15);
  await runDigestTick(env, MON + 20 * 60000, 15);
  const f4 = await runDigestTick(env, MON + 30 * 60000, 15);
  check("3.42 after 3 failed tries in a day it stops trying until next week", f4.status === "nothing_to_send" && cfg(env, "digest_subscribers").mrslim.failedToday === 3);
  fail = false;
  const f5 = await runDigestTick(env, Date.UTC(2026, 10, 22, 23, 30), 15);
  check("3.43 next Monday it tries again and succeeds", f5.sent === 1 && sent.length === 1);

  // cap per run
  const env2 = digestEnv({ EMAIL: { async send(m) { sent.push(m); } }, DIGEST_FROM: "c@school.edu.sg" });
  sql(env2).prepare("INSERT INTO teacher_admins (username, salt, hash, classes, created_at) VALUES ('mrslim','s','h','[\"5IG\"]',1)").run();
  sql(env2).prepare("INSERT INTO teacher_admins (username, salt, hash, classes, created_at) VALUES ('mrslam','s','h','[\"6HA\"]',1)").run();
  setCfg(env2, "digest_settings", { enabled: true, appUrl: "https://chat.example.sg" });
  await call(env2, "/api/teacher/digest/subscribe", { method: "POST", token: "t5", body: { email: "a@x.sg", consent: true } });
  await call(env2, "/api/teacher/digest/subscribe", { method: "POST", token: "t6", body: { email: "b@x.sg", consent: true } });
  sent.length = 0;
  const c1 = await runDigestTick(env2, MON, 1);
  const c2 = await runDigestTick(env2, MON + 10 * 60000, 1);
  check("3.44 a per-run email cap spreads sends over runs, each teacher still gets exactly one", c1.sent === 1 && c1.status === "more_next_run" && c2.sent === 1 && sent.length === 2, [c1, c2]);

  // deleted teacher cleaned up; empty digest skipped; not configured
  const env3 = digestEnv({ EMAIL: { async send(m) { sent.push(m); } }, DIGEST_FROM: "c@school.edu.sg" });
  setCfg(env3, "digest_settings", { enabled: true, appUrl: "https://chat.example.sg" });
  await call(env3, "/api/teacher/digest/subscribe", { method: "POST", token: "t5", body: { email: "ghost@x.sg", consent: true } }); // no teacher_admins row
  sent.length = 0;
  const g1 = await runDigestTick(env3, MON, 15);
  check("3.45 a subscriber whose teacher account is gone is dropped, nothing sent", sent.length === 0 && !cfg(env3, "digest_subscribers").mrslim, g1);
  const env4 = setup({ EMAIL: { async send(m) { sent.push(m); } }, DIGEST_FROM: "c@school.edu.sg" });
  sql(env4).prepare("INSERT INTO teacher_admins (username, salt, hash, classes, created_at) VALUES ('mrslim','s','h','[\"5IG\"]',1)").run();
  setCfg(env4, "digest_settings", { enabled: true, appUrl: "https://chat.example.sg" });
  await call(env4, "/api/teacher/digest/subscribe", { method: "POST", token: "t5", body: { email: "a@x.sg", consent: true } });
  sent.length = 0;
  const e1 = await runDigestTick(env4, MON, 15);
  check("3.46 nothing to report -> no email that week (and not retried every 10 minutes)", e1.skipped === 1 && sent.length === 0 && (await runDigestTick(env4, MON + 10 * 60000, 15)).status === "nothing_to_send");
  const env5 = digestEnv();
  setCfg(env5, "digest_settings", { enabled: true });
  await call(env5, "/api/teacher/digest/subscribe", { method: "POST", token: "t5", body: { email: "a@x.sg", consent: true } });
  check("3.47 enabled but no email provider -> 'not_configured', no crash", (await runDigestTick(env5, MON, 15)).status === "not_configured");
  const env6 = digestEnv({ EMAIL: { async send(m) { sent.push(m); } }, DIGEST_FROM: "c@school.edu.sg" });
  await call(env6, "/api/teacher/digest/subscribe", { method: "POST", token: "t5", body: { email: "a@x.sg", consent: true } });
  sent.length = 0;
  check("3.48 digests switched off by the admin -> nothing is sent even to subscribers", (await runDigestTick(env6, MON, 15)).status === "off" && sent.length === 0);
}
{
  // Resend path + public stop link + teacher deletion
  const st = { mode: "down" };
  let seen = null;
  st.resend = (init) => { seen = { auth: init.headers.authorization, body: JSON.parse(init.body) }; return { ok: true, status: 200, text: async () => "{}" }; };
  globalThis.fetch = makeFetch(st);
  const env = digestEnv({ RESEND_API_KEY: "re_secret", DIGEST_FROM: "chitchat@school.edu.sg" });
  sql(env).prepare("INSERT INTO teacher_admins (username, salt, hash, classes, created_at) VALUES ('mrslim','s','h','[\"5IG\"]',1)").run();
  setCfg(env, "digest_settings", { enabled: true, appUrl: "https://chat.example.sg" });
  await call(env, "/api/teacher/digest/subscribe", { method: "POST", token: "t5", body: { email: "lim@school.edu.sg", consent: true } });
  const r = await runDigestTick(env, MON, 15);
  check("3.49 Resend path: posts to the Resend API with the key in the header", r.sent === 1 && seen && seen.auth === "Bearer re_secret" && seen.body.to[0] === "lim@school.edu.sg" && /Just a Chit-Chat <chitchat@school\.edu\.sg>/.test(seen.body.from), seen);
  check("3.50 the secret key never appears in any stored state", !JSON.stringify(cfg(env, "digest_subscribers")).includes("re_secret") && !JSON.stringify(cfg(env, "digest_last_run")).includes("re_secret"));
  st.resend = () => ({ ok: false, status: 403, text: async () => "domain not verified" });
  const env2 = digestEnv({ RESEND_API_KEY: "re_secret", DIGEST_FROM: "chitchat@school.edu.sg" });
  sql(env2).prepare("INSERT INTO teacher_admins (username, salt, hash, classes, created_at) VALUES ('mrslim','s','h','[\"5IG\"]',1)").run();
  setCfg(env2, "digest_settings", { enabled: true, appUrl: "https://chat.example.sg" });
  await call(env2, "/api/teacher/digest/subscribe", { method: "POST", token: "t5", body: { email: "lim@school.edu.sg", consent: true } });
  const rf = await runDigestTick(env2, MON, 15);
  check("3.51 a provider error (403) is surfaced with its reason", rf.failed === 1 && /403/.test(rf.lastError) && /domain not verified/.test(rf.lastError), rf);

  // public stop link
  const token = cfg(env, "digest_subscribers").mrslim.token;
  const g = await call(env, "/api/digest/unsubscribe?u=mrslim&t=" + token);
  check("3.52 opening the stop link only shows a button (a mail scanner cannot unsubscribe anyone)", g.status === 200 && /method="POST"/.test(g.text) && !!cfg(env, "digest_subscribers").mrslim);
  const wrong = await call(env, "/api/digest/unsubscribe", { method: "POST", form: { u: "mrslim", t: "wrong-token" } });
  check("3.53 a wrong token is refused and nothing changes", wrong.status === 400 && !!cfg(env, "digest_subscribers").mrslim);
  const nouser = await call(env, "/api/digest/unsubscribe?u=nobody&t=x");
  check("3.54 an unknown user gives the same plain 'no longer valid' page", nouser.status === 400 && /no longer valid/.test(nouser.text));
  const done = await call(env, "/api/digest/unsubscribe", { method: "POST", form: { u: "mrslim", t: token } });
  check("3.55 confirming switches the email off with no login", done.status === 200 && /switched off/.test(done.text) && !cfg(env, "digest_subscribers").mrslim);

  // deleting a teacher removes their subscription
  await call(env, "/api/teacher/digest/subscribe", { method: "POST", token: "t5", body: { email: "lim@school.edu.sg", consent: true } });
  const del = await call(env, "/api/admin/teachers/mrslim", { method: "DELETE", token: "admin" });
  check("3.56 deleting a teacher account also removes their weekly-email subscription", del.status === 200 && !cfg(env, "digest_subscribers").mrslim);
}

// nothing from the new work leaks to pupils
{
  const env = setup();
  const paths = ["/api/teacher/automation", "/api/teacher/digest", "/api/teacher/ai-health"];
  const codes = [];
  for (const p of paths) codes.push((await call(env, p, { token: "pup" })).status);
  check("3.57 pupils get 403 on every new teacher endpoint", codes.every((c) => c === 403), codes);
  const anon = await call(env, "/api/teacher/digest");
  check("3.58 and anonymous requests are refused", anon.status === 403 || anon.status === 401, anon.status);
}

summary("v8.0.4 backend");
