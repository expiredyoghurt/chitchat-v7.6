// v8.0.4 UI in jsdom: AI Health marking record + fallback warning + auto re-mark status,
// Settings > Alerts / Automation, and the weekly-email card on Needs attention.
import { JSDOM } from "jsdom";
import { PAGE_HTML } from "../src/frontend.js";

const results = [];
function check(label, cond, extra) {
  results.push(!!cond);
  console.log((cond ? "PASS  " : "FAIL  ") + label + (cond || extra === undefined ? "" : "  -> " + (typeof extra === "string" ? extra : JSON.stringify(extra))));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tick = async () => { for (let i = 0; i < 6; i++) await sleep(0); };

async function make(opts) {
  opts = opts || {};
  const dom = new JSDOM(PAGE_HTML, { runScripts: "dangerously", url: "https://example.com/", pretendToBeVisual: true, beforeParse(win) { win.Element.prototype.scrollIntoView = () => {}; win.scrollTo = () => {}; } });
  const w = dom.window, doc = w.document;
  const a = { w, doc, log: [], respond: () => ({}) };
  w.fetch = (url, o) => {
    const body = o && o.body ? JSON.parse(o.body) : null;
    const method = (o && o.method) || "GET";
    a.log.push({ url, method, body });
    let data = a.respond(url, body, method);
    if (data === undefined) data = {};
    if (/\/api\/leaderboard/.test(url)) data = { leaderboard: [] };
    return Promise.resolve({ ok: !data.__fail, json: () => Promise.resolve(data) });
  };
  w.confirm = () => true; w.alert = () => {};
  await new Promise((r) => (doc.readyState === "complete" ? r() : w.addEventListener("load", r)));
  w.state.token = "tok"; w.state.role = "teacher"; w.state.name = opts.scoped ? "mrslim" : "palpatine"; w.state.isSuperAdmin = !opts.scoped;
  w.state.screen = "teacher"; w.state.teacherTab = "leaderboard"; w.state.classesList = ["5IG", "6HA"];
  w.render();
  return a;
}
const click = (a, sel) => { const el = a.doc.querySelector(sel); if (!el) throw new Error("missing " + sel); el.dispatchEvent(new a.w.MouseEvent("click", { bubbles: true, cancelable: true })); };
const text = (a) => { const c = a.doc.body.cloneNode(true); c.querySelectorAll("script").forEach((x) => x.remove()); return c.textContent.replace(/\s+/g, " "); }; // the page's own script text is not screen text
const noBad = (s) => !/undefined|NaN|\[object/.test(s);

const sum = (units, markers, providers, remark) => ({ units, fallbackUnits: (markers.find((m) => m.marker === "fallback") || { units: 0 }).units, fallbackRate: units ? Math.round(((markers.find((m) => m.marker === "fallback") || { units: 0 }).units / units) * 1000) / 10 : null, markers, providers, remark: remark || { manualOk: 0, manualFail: 0, autoOk: 0, autoFail: 0 } });
const M = (marker, units, total) => ({ marker, units, share: Math.round((units / total) * 1000) / 10 });
const day = sum(24, [M("gemini", 6, 24), M("groq", 9, 24), M("fallback", 9, 24)], [{ provider: "gemini", attempts: 14, failures: 8, failureRate: 57.1, topFailure: "rate_limit", categories: { rate_limit: 8 } }, { provider: "groq", attempts: 10, failures: 1, failureRate: 10, topFailure: "overloaded", categories: {} }], { manualOk: 1, manualFail: 0, autoOk: 3, autoFail: 2 });
const health = (over) => Object.assign({
  generatedAt: Date.now(),
  candidates: [{ provider: "gemini", model: "gemini-2.5-flash", key: "key1", status: "available", cooldownSecondsRemaining: 0, consecutiveFailures: 0, lastFailureCategory: null, lastFailureAt: null, lastSuccessAt: Date.now() - 60000, lastLatencyMs: 500 }],
  stats: { available: true, recent: sum(3, [M("groq", 3, 3)], []), day, week: sum(60, [M("gemini", 20, 60), M("groq", 25, 60), M("fallback", 15, 60)], [{ provider: "gemini", attempts: 40, failures: 12, failureRate: 30, topFailure: "rate_limit", categories: {} }]) },
  warn: { level: "warn", rate: 37.5, units: 24, fallbackUnits: 9, limit: 25, message: "About 38% of marking in the last 24 hours (9 of 24 parts) fell back to offline scoring - above your 25% limit. Open AI Health to see which provider is failing." },
  warnLimit: { pct: 25, minUnits: 5 },
  autoRemark: { settings: { enabled: true, maxUnitsPerRun: 4, gapSeconds: 3, maxTries: 4, maxAgeDays: 14 }, state: { status: "done", lastRunAt: Date.now() - 5 * 60000, remarked: 3, failed: 0, waiting: 6, gaveUp: 1, totalRemarked: 41 } },
}, over || {});
const goHealth = async (a, h) => { a.respond = (u) => (/ai-health/.test(u) ? h : /\/api\/teacher\/alerts/.test(u) ? { alerts: [], providers: { day: {}, week: {} }, attentionCount: 0, settings: {} } : {}); a.w.state.teacherTab = "aihealth"; a.w.loadAiHealth(); a.w.loadAlerts(); await tick(); };

// ===== 1. AI Health =====
{
  const a = await make();
  await goHealth(a, health());
  const t = text(a);
  check("health: the over-limit warning is shown as an alert at the top", !!a.doc.querySelector('.alert-banner[role="alert"]') && /38% of marking in the last 24 hours/.test(a.doc.querySelector(".alert-banner").textContent));
  check("health: 'Who marked what' lists each marker with counts and shares for 3 h / 24 h / 7 d", /Who marked what/.test(t) && /Gemini/.test(t) && /Groq/.test(t) && /Offline fallback/.test(t) && /9 \(37\.5%\)/.test(t) && /Last 3 hours/.test(t) && /Last 7 days/.test(t), t.slice(0, 200));
  check("health: the fallback-rate row is there and today's figure is emphasised while over the limit", /Offline fallback rate/.test(t) && /37\.5%/.test(a.doc.querySelector("strong[style*='8f2323']").textContent));
  check("health: provider reliability shows calls, failures, rate and main problem", /How reliable is each provider/.test(t) && /14/.test(t) && /57\.1%/.test(t) && /rate limit/.test(t));
  check("health: a provider failing more than half the time is emphasised", [...a.doc.querySelectorAll("strong[style*='8f2323']")].some((s) => /57\.1%/.test(s.textContent)));
  check("health: re-mark counts for the day are shown", /automatic 3 done, 2 still unavailable; by a person 1 done/.test(t));
  check("health: the limit and how to change it are explained (super admin)", /more than 25% of the last 24 hours/.test(t) && /Settings → Alerts|Settings\s*→\s*Alerts|Settings .{1,3}Alerts/.test(t));
  check("health: automatic re-mark status says what the last run did and what is waiting", /Automatic re-mark/.test(t) && /Last run re-marked 3/.test(t) && /6 submissions still marked offline/.test(t) && /1 part given up on after 4 tries/.test(t) && /41 re-marked automatically so far/.test(t));
  check("health: the existing provider list is still there", /Live status of every AI provider/.test(t) && /gemini-2\.5-flash/.test(t));
  check("health: no 'undefined' / 'NaN' anywhere", noBad(t));
  check("health: tables have header cells for screen readers", a.doc.querySelectorAll("table.teacher-table th[scope='col']").length >= 8);
}
{
  const a = await make({ scoped: true });
  await goHealth(a, health());
  check("health: a scoped teacher sees the figures but not the 'change it in Settings' pointer", /Who marked what/.test(text(a)) && !/Settings .{1,3}Alerts/.test(text(a)));
}
{
  const a = await make();
  await goHealth(a, health({ warn: null, stats: { available: true, recent: sum(0, [], []), day: sum(0, [], []), week: sum(0, [], []) }, autoRemark: { settings: { enabled: true, maxTries: 4 }, state: {} } }));
  const t = text(a);
  check("health: no warning when under the limit", !a.doc.querySelector('.alert-banner[role="alert"]'));
  check("health: an empty week says so plainly, with a dash for rates (not NaN%)", /Nothing has been marked in the last 7 days/.test(t) && /No AI calls recorded/.test(t) && noBad(t));
  check("health: never-run auto re-mark explains the cron line", /Has not run yet/.test(t) && /cron trigger/.test(t) && /wrangler\.toml/.test(t));
}
{
  const a = await make();
  await goHealth(a, health({ warn: null, autoRemark: { settings: { enabled: true, maxTries: 4 }, state: { status: "idle", lastRunAt: Date.now() - 3 * 3600000, waiting: 0 } } }));
  check("health: no run for hours while enabled -> a clear 'check the cron trigger' warning", /No run in the last 45 minutes/.test(text(a)));
  await goHealth(a, health({ warn: null, autoRemark: { settings: { enabled: true, maxTries: 4 }, state: { status: "ai_unavailable", lastRunAt: Date.now() - 3 * 3600000, waiting: 4 } } }));
  check("health: while backing off during an outage the old timestamp is NOT reported as a broken cron", /still unavailable/.test(text(a)) && !/No run in the last 45 minutes/.test(text(a)));
  await goHealth(a, health({ warn: null, autoRemark: { settings: { enabled: false }, state: { status: "off" } } }));
  check("health: switched-off state", /Switched off/.test(text(a)));
  await goHealth(a, health({ stats: { available: false }, warn: null }));
  check("health: if the record cannot be read the page says so and still works", /could not be read/.test(text(a)) && /Live status of every AI provider/.test(text(a)));
}

// ===== 2. Settings > Alerts =====
{
  const a = await make();
  a.respond = (u, b, m) => (/alert-settings/.test(u) ? (m === "POST" ? { ok: true, settings: b.settings } : { settings: { lowScore: 10, fallbackCount: 3, noAiHours: 24, fallbackWarnPct: 25, fallbackWarnMinUnits: 5 }, defaults: {} }) : {});
  a.w.state.teacherTab = "settings"; a.w.state.settingsTab = "alerts"; a.w.loadAlertSettings(); await tick();
  const pct = a.doc.getElementById("alFbPct"), min = a.doc.getElementById("alFbMin");
  check("alerts: the two new fields show the saved values and have labels", pct && pct.value === "25" && min && min.value === "5" && a.doc.querySelector('label[for="alFbPct"]') && a.doc.querySelector('label[for="alFbMin"]'));
  pct.value = "40"; min.value = "8";
  click(a, '[data-action="save-alert-settings"]'); await tick();
  const post = a.log.filter((l) => l.method === "POST" && /alert-settings/.test(l.url))[0];
  check("alerts: saving sends the new limit and minimum with the old fields", post && post.body.settings.fallbackWarnPct === "40" && post.body.settings.fallbackWarnMinUnits === "8" && post.body.settings.lowScore === "10", post);
}

// ===== 3. Settings > Automation =====
const AUTO = (over) => Object.assign({
  autoRemark: { settings: { enabled: true, maxUnitsPerRun: 4, gapSeconds: 3, maxTries: 4, maxAgeDays: 14 }, defaults: {}, state: {} },
  digest: { settings: { enabled: false, dayOfWeek: 1, hourSgt: 7, names: "initials", quietDays: 14, appUrl: "" }, defaults: {}, provider: null, fromSet: false, ready: false, last: null, subscribed: 2, appUrlGuess: "https://chat.example.sg" },
}, over || {});
{
  const a = await make();
  a.respond = (u, b, m) => (/\/api\/teacher\/automation/.test(u) ? (m === "POST" ? { ok: true } : AUTO()) : {});
  click(a, '.tab[data-action="teacher-tab"][data-tab="settings"]'); await tick();
  click(a, '.tab[data-action="settings-tab"][data-tab="automation"]'); await tick();
  const t = text(a);
  check("automation: the Automation sub-tab exists and loads", /Automatic re-mark/.test(t) && /Weekly teacher email/.test(t) && !!a.doc.getElementById("arMax"));
  check("automation: defaults shown - on, 4 parts, 3 s, 4 tries, 14 days", a.doc.getElementById("arEnabled").checked && a.doc.getElementById("arMax").value === "4" && a.doc.getElementById("arGap").value === "3" && a.doc.getElementById("arTries").value === "4" && a.doc.getElementById("arAge").value === "14");
  check("automation: digest is OFF by default with initials, Monday 07:00", !a.doc.getElementById("dgEnabled").checked && a.doc.getElementById("dgNames").value === "initials" && a.doc.getElementById("dgDay").value === "1" && a.doc.getElementById("dgHour").value === "7");
  check("automation: consent model and privacy are explained in words", /Off until you switch it on here and a teacher turns it on for themselves/.test(t) && /pupil names pass through it/.test(t) && /data-protection/.test(t));
  check("automation: honest about the provider state", /Email provider: none set up yet/.test(t) && /not set/.test(t) && /Teachers signed up: 2/.test(t));
  check("automation: every field has a label", ["arMax", "arGap", "arTries", "arAge", "dgDay", "dgHour", "dgNames", "dgQuiet", "dgUrl"].every((id) => a.doc.querySelector('label[for="' + id + '"]')));
  a.doc.getElementById("dgEnabled").checked = true; a.doc.getElementById("dgDay").value = "5"; a.doc.getElementById("dgHour").value = "16"; a.doc.getElementById("dgNames").value = "first"; a.doc.getElementById("arMax").value = "3"; a.doc.getElementById("arEnabled").checked = false;
  click(a, '[data-action="save-automation"]'); await tick();
  const post = a.log.filter((l) => l.method === "POST" && /automation/.test(l.url))[0];
  check("automation: saving sends booleans and the chosen values", post && post.body.digest.enabled === true && post.body.digest.dayOfWeek === "5" && post.body.digest.hourSgt === "16" && post.body.digest.names === "first" && post.body.autoRemark.enabled === false && post.body.autoRemark.maxUnitsPerRun === "3", post);
  check("automation: a successful save is announced", /Saved\./.test(text(a)));
  check("automation: no 'undefined' / 'NaN'", noBad(text(a)));
}
{
  const a = await make();
  a.respond = (u) => (/automation/.test(u) ? AUTO({ digest: { settings: { enabled: true, dayOfWeek: 1, hourSgt: 7, names: "initials", quietDays: 14, appUrl: "https://chat.example.sg" }, provider: "cloudflare", fromSet: true, ready: true, last: { at: Date.now() - 3600000, sent: 3, failed: 1, lastError: "provider said no" }, subscribed: 4, appUrlGuess: "" } }) : {});
  a.w.state.teacherTab = "settings"; a.w.state.settingsTab = "automation"; a.w.loadAutomation(); await tick();
  const t = text(a);
  check("automation: shows provider, readiness and the last send including a failure reason", /Cloudflare Email/.test(t) && /Ready to send/.test(t) && /3 sent, 1 failed \(provider said no\)/.test(t));
}

// ===== 4. Weekly email card (every teacher) =====
const DG = (over) => Object.assign({ enabled: true, dayOfWeek: 1, hourSgt: 7, names: "initials", quietDays: 14, ready: true, me: { subscribed: false } }, over || {});
async function goAttention(a, dg) {
  a.respond = (u, b, m) => {
    if (/\/api\/teacher\/digest\/subscribe/.test(u)) return b.consent ? { ok: true, me: { subscribed: true, email: b.email, consentAt: 1, lastSentAt: null, lastResult: "" } } : { __fail: true, error: "Please tick the box to say you agree to receive the weekly email." };
    if (/\/digest\/unsubscribe/.test(u)) return { ok: true, me: { subscribed: false } };
    if (/\/digest\/preview/.test(u)) return { ok: true, subject: "Chit-Chat weekly: 2 need attention", text: "NEEDS ATTENTION (2)\n  - A.L. (5IG): <img src=x onerror=alert(1)>", attention: 2, quiet: 0, empty: false };
    if (/\/digest\/send-test/.test(u)) return { ok: true, sentTo: "lim@school.edu.sg" };
    if (/\/api\/teacher\/digest/.test(u)) return dg;
    if (/\/api\/teacher\/attention/.test(u)) return { items: [], total: 0, scanned: 0, settings: {}, reviewTracking: true };
    return {};
  };
  a.w.state.teacherTab = "attention"; a.w.loadAttention(); a.w.loadDigest(); await tick();
}
{
  const a = await make({ scoped: true });
  await goAttention(a, DG());
  const t = text(a);
  check("weekly email: a scoped teacher (no Settings tab) can turn it on from Needs attention", !a.doc.querySelector('.tab[data-tab="settings"]') && /Weekly email/.test(t) && !!a.doc.getElementById("dgEmail") && !!a.doc.getElementById("dgConsent"));
  check("weekly email: the address field is an email input with a label; the consent box has its own words", a.doc.getElementById("dgEmail").type === "email" && a.doc.querySelector('label[for="dgEmail"]') && /I agree to get this weekly email at the address above/.test(t) && /Pupils appear as initials and class/.test(t));
  check("weekly email: it explains that an empty week sends nothing", /no email is sent/.test(t));
  a.doc.getElementById("dgEmail").value = "lim@school.edu.sg";
  click(a, '[data-action="digest-subscribe"]'); await tick();
  const first = a.log.filter((l) => /digest\/subscribe/.test(l.url))[0];
  check("weekly email: without the tick the request carries consent:false and the server's message is shown", first.body.consent === false && /Please tick the box/.test(text(a)) && !!a.doc.getElementById("dgConsent"), [first, text(a).slice(-200)]);
  a.doc.getElementById("dgEmail").value = "lim@school.edu.sg"; a.doc.getElementById("dgConsent").checked = true;
  click(a, '[data-action="digest-subscribe"]'); await tick();
  const second = a.log.filter((l) => /digest\/subscribe/.test(l.url))[1];
  check("weekly email: with the tick it subscribes and the card switches to the 'sent to' view", second.body.consent === true && second.body.email === "lim@school.edu.sg" && /Sent to lim@school\.edu\.sg every Monday around 07:00 Singapore time/.test(text(a)) && !a.doc.getElementById("dgEmail"), text(a).slice(-300));
  click(a, '[data-action="digest-preview"]'); await tick();
  const pre = a.doc.querySelector("pre");
  check("weekly email: preview shows the text safely (HTML in it is shown as text, never run)", pre && /NEEDS ATTENTION \(2\)/.test(pre.textContent) && !pre.querySelector("img") && /<img src=x/.test(pre.textContent));
  click(a, '[data-action="digest-close-preview"]'); await tick();
  check("weekly email: the preview closes", !a.doc.querySelector("pre"));
  click(a, '[data-action="digest-send-test"]'); await tick();
  check("weekly email: 'Send me a test' reports where it went", /Test email sent to lim@school\.edu\.sg/.test(text(a)));
  click(a, '[data-action="digest-unsubscribe"]'); await tick();
  check("weekly email: turning it off brings the form back", /Turned off/.test(text(a)) && !!a.doc.getElementById("dgConsent"));
  check("weekly email: no 'undefined' / 'NaN'", noBad(text(a)));
}
{
  const a = await make();
  await goAttention(a, DG({ enabled: false, ready: false }));
  check("weekly email: when the school has it switched off, teachers are told, and can still preview", /switched off for the whole school/.test(text(a)) && !!a.doc.querySelector('[data-action="digest-preview"]'));
  await goAttention(a, DG({ ready: false }));
  check("weekly email: when no provider is set up, teachers are told nothing will arrive yet", /Email sending is not set up yet/.test(text(a)));
  await goAttention(a, DG({ names: "full" }));
  check("weekly email: the naming rule in force is stated (full names)", /Pupils appear by full name and class/.test(text(a)));
}

const failed = results.filter((x) => !x).length;
console.log("\nv8.0.4 frontend: " + results.filter(Boolean).length + " passed, " + failed + " failed");
if (failed) process.exit(1);
