// v8.0.5 UI in jsdom: the "Mark with an external AI" panel in the teacher's submission view.
import { JSDOM } from "jsdom";
import { PAGE_HTML } from "../src/frontend.js";

const results = [];
function check(label, cond, extra) {
  results.push(!!cond);
  console.log((cond ? "PASS  " : "FAIL  ") + label + (cond || extra === undefined ? "" : "  -> " + (typeof extra === "string" ? extra : JSON.stringify(extra))));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tick = async () => { for (let i = 0; i < 8; i++) await sleep(0); };

async function make(opts) {
  opts = opts || {};
  const dom = new JSDOM(PAGE_HTML, { runScripts: "dangerously", url: "https://example.com/", pretendToBeVisual: true, beforeParse(win) { win.Element.prototype.scrollIntoView = () => {}; win.scrollTo = () => {}; } });
  const w = dom.window, doc = w.document;
  const a = { w, doc, log: [], respond: () => ({}), confirmAnswer: true, confirms: [] };
  w.fetch = (url, o) => {
    const body = o && o.body ? JSON.parse(o.body) : null;
    const method = (o && o.method) || "GET";
    a.log.push({ url, method, body });
    let out = a.respond(url, body, method);
    if (out === undefined) out = {};
    if (/\/api\/leaderboard/.test(url)) out = { leaderboard: [] };
    const status = out.__status || (out.__fail ? 400 : 200);
    return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(out) });
  };
  w.confirm = (m) => { a.confirms.push(m); return a.confirmAnswer; };
  w.alert = () => {};
  if (opts.clipboard !== false) w.navigator.clipboard = { writeText: (t) => { a.copied = t; return Promise.resolve(); } };
  await new Promise((r) => (doc.readyState === "complete" ? r() : w.addEventListener("load", r)));
  w.state.token = "tok"; w.state.role = "teacher"; w.state.name = "Teacher"; w.state.isSuperAdmin = true; w.state.screen = "teacher"; w.state.teacherTab = "submissions"; w.state.classesList = ["5IG"];
  return a;
}
const click = (a, sel) => { const el = a.doc.querySelector(sel); if (!el) throw new Error("missing " + sel); el.dispatchEvent(new a.w.MouseEvent("click", { bubbles: true, cancelable: true })); };
const text = (a) => { const c = a.doc.body.cloneNode(true); c.querySelectorAll("script").forEach((x) => x.remove()); return c.textContent.replace(/\s+/g, " "); };
const noBad = (s) => !/undefined|NaN|\[object/.test(s);
const bd = (parts) => parts.map(([p, pts, max]) => ({ part: p, points: pts, max, note: "n" }));
const SUB = () => ({
  id: "sub1", pupilName: "Jovan Tan", pupilClass: "5IG", topicId: "t", topicTitle: "Keeping the School Clean", mode: "single",
  finalScore: 9, maxScore: 25, practice: false, gradingDegraded: true, archived: false, flagged: false, createdAt: Date.now(), repeatedIdeasPenalty: false,
  rounds: [
    { unit: "q1", question: "What is happening in the picture?", mode: "single", answer: { text: "They are cleaning." }, score: 9, max: 25, breakdown: bd([["Thought", 2, 2], ["Reason", 0, 2]]), feedback: "Estimated.", suggestion: "", markedBy: "fallback", modelAnswer: "" },
    { unit: "q2q3", question: "Q2 / Q3", questions: ["Q2?", "Q3?"], mode: "single", answers: [{ text: "I helped." }, { text: "I learned." }], score: 20, max: 25, breakdown: bd([["Experience", 14, 16]]), feedback: "Good.", suggestion: "", markedBy: "groq", modelAnswers: ["a", "b"], observed: [] },
  ],
});
async function open(a, sub) {
  a.w.state.teacherSubs = [sub || SUB()]; a.w.state.subsTotal = 1; a.w.state.viewingSubmission = "sub1";
  a.respond = () => ({ submissions: [sub || SUB()], total: 1 });
  a.w.render(); await tick();
}
const SUMMARY = { total: 22, max: 25, marker: "Claude Test", feedback: "A clear answer with a good example.", hasImproved: true, breakdown: [{ part: "Thought", points: 2, max: 2 }, { part: "Reason", points: 2, max: 2 }, { part: "Evidence", points: 1, max: 2 }] };

// 1. buttons
{
  const a = await make();
  await open(a);
  const btns = [...a.doc.querySelectorAll('[data-action="ext-open"]')];
  check("buttons: one per question; offline question is the prominent one", btns.length === 2 && /Mark with an external AI/.test(btns[0].textContent) && btns[0].className.includes("btn-gold") && /Re-mark with an external AI/.test(btns[1].textContent) && btns[1].className.includes("btn-ghost"), btns.map((b) => b.textContent));
  check("buttons: nothing else changed (AI re-mark and override are still there)", !!a.doc.querySelector('[data-action="ai-remark"]') && !!a.doc.querySelector('[data-action="start-override"]'));
}

// 2. panel
{
  const a = await make();
  await open(a);
  click(a, '[data-action="ext-open"][data-round="0"]'); await tick();
  const t = text(a);
  check("panel: opens under the question with the three steps in plain words", !!a.doc.getElementById("extPanel") && /1\. Copy the prompt/.test(t) && /2\. Paste the AI.s reply/.test(t) && /no pupil name/.test(t) && /Nothing changes until you press Record as official marking/.test(t), t.slice(-600));
  check("panel: Question 1 offers the picture option, ticked by default", !!a.doc.getElementById("extImage") && a.doc.getElementById("extImage").checked);
  check("panel: fields have labels and the paste box is empty", !!a.doc.querySelector('label[for="extJson"]') && !!a.doc.querySelector('label[for="extMarker"]') && a.doc.getElementById("extJson").value === "");
  check("panel: no record button until a result has been checked", !a.doc.querySelector('[data-action="ext-record"]'));
  click(a, '[data-action="ext-close"]'); await tick();
  check("panel: Close removes it", !a.doc.getElementById("extPanel"));
  click(a, '[data-action="ext-open"][data-round="1"]'); await tick();
  check("panel: Questions 2+3 has no picture option", !a.doc.getElementById("extImage") && !!a.doc.getElementById("extPanel"));
  check("panel: only one panel open at a time", a.doc.querySelectorAll("#extPanel").length === 1);
}

// 3. copy the prompt
{
  const a = await make();
  await open(a);
  click(a, '[data-action="ext-open"][data-round="0"]'); await tick();
  a.respond = (u) => (/external-prompt/.test(u) ? { ok: true, prompt: "TASK: mark this.\n=== INSTRUCTIONS ===\nrules", imageUrl: "https://img.example/pic.png", unit: "q1", maxTotal: 25 } : {});
  click(a, '[data-action="ext-copy-prompt"]'); await tick();
  const req = a.log.filter((l) => /external-prompt/.test(l.url))[0];
  check("copy: asks the server for round 0 with the picture option on", req && req.method === "POST" && req.body.roundIndex === 0 && req.body.withImage === true, req);
  check("copy: the prompt is on the clipboard and shown in a read-only box", a.copied && /TASK: mark this/.test(a.copied) && a.doc.getElementById("extPrompt").readOnly === true && /TASK: mark this/.test(a.doc.getElementById("extPrompt").value));
  check("copy: the teacher is told to attach the picture and given its link", /Prompt copied/.test(text(a)) && /attach the picture: https:\/\/img\.example\/pic\.png/.test(text(a)));
  a.doc.getElementById("extImage").dispatchEvent(new a.w.MouseEvent("click", { bubbles: true, cancelable: true })); await tick();
  check("copy: unticking the picture option clears the old prompt (it must be rebuilt)", a.doc.getElementById("extImage").checked === false && !a.doc.getElementById("extPrompt"));
  click(a, '[data-action="ext-copy-prompt"]'); await tick();
  const req2 = a.log.filter((l) => /external-prompt/.test(l.url))[1];
  check("copy: the rebuilt prompt is requested without the picture", req2.body.withImage === false);
}
{
  const a = await make({ clipboard: false });
  await open(a);
  click(a, '[data-action="ext-open"][data-round="1"]'); await tick();
  a.respond = (u) => (/external-prompt/.test(u) ? { ok: true, prompt: "PROMPT TEXT", imageUrl: "", unit: "q2q3" } : {});
  click(a, '[data-action="ext-copy-prompt"]'); await tick();
  check("copy: with no clipboard access it says how to copy by hand, and still shows the box", /Select the box below, copy it/.test(text(a)) && /PROMPT TEXT/.test(a.doc.getElementById("extPrompt").value));
  a.respond = () => ({ __fail: true, error: "Not authorised for this pupil's class." });
  click(a, '[data-action="ext-copy-prompt"]'); await tick();
  check("copy: a server error is shown in words", /Not authorised for this pupil/.test(text(a)));
}

// 4. check the pasted result
const openPanel = async (a, round) => { await open(a); click(a, '[data-action="ext-open"][data-round="' + (round || 0) + '"]'); await tick(); };
const paste = (a, json, marker) => { a.doc.getElementById("extJson").value = json; a.doc.getElementById("extJson").dispatchEvent(new a.w.Event("input", { bubbles: true })); if (marker !== undefined) { a.doc.getElementById("extMarker").value = marker; a.doc.getElementById("extMarker").dispatchEvent(new a.w.Event("input", { bubbles: true })); } };
{
  const a = await make();
  await openPanel(a);
  click(a, '[data-action="ext-check"]'); await tick();
  check("check: with nothing pasted it asks for the reply and sends nothing", /Paste the AI.s reply first/.test(text(a)) && !a.log.some((l) => /external-mark/.test(l.url)));

  paste(a, '{"breakdown":[]}', "Claude");
  a.respond = (u) => (/external-mark/.test(u) ? { __fail: true, ok: false, errors: ["\"Reason\" is missing from the breakdown.", "Thought: 5 is outside 0 to 2."], warnings: [] } : {});
  click(a, '[data-action="ext-check"]'); await tick();
  const req = a.log.filter((l) => /external-mark/.test(l.url))[0];
  check("check: sends the pasted text, the AI's name and preview:true", req.body.preview === true && req.body.roundIndex === 0 && req.body.json === '{"breakdown":[]}' && req.body.marker === "Claude", req);
  const alertBox = a.doc.querySelector('#extPanel [role="alert"]');
  check("check: problems are listed plainly, with what to do next", alertBox && /cannot be recorded yet/.test(alertBox.textContent) && /"Reason" is missing/.test(alertBox.textContent) && /Thought: 5 is outside 0 to 2/.test(alertBox.textContent) && /ask it to reply again/.test(alertBox.textContent));
  check("check: no Record button while there are problems", !a.doc.querySelector('[data-action="ext-record"]'));
  check("check: what was pasted is still in the box", a.doc.getElementById("extJson").value === '{"breakdown":[]}' && a.doc.getElementById("extMarker").value === "Claude");

  a.respond = (u) => (/external-mark/.test(u) ? { ok: true, preview: true, errors: [], warnings: ["Experience says 10 but its sub-scores add up to 11. The sub-scores were used."], summary: SUMMARY, wouldReplace: false, current: { score: 9, max: 25, markedBy: "fallback", overridden: false } } : {});
  click(a, '[data-action="ext-check"]'); await tick();
  const t = text(a);
  check("check: a good result shows the total, each part and the feedback the pupil will see", /Total 22 \/ 25/.test(t) && /from Claude Test/.test(t) && /Thought2 \/ 2/.test(t) && /Evidence1 \/ 2/.test(t) && /Feedback the pupil will see: A clear answer with a good example\./.test(t) && /An improved answer is included/.test(t), t.slice(-700));
  check("check: warnings are shown but do not block", /Worth a look/.test(t) && /sub-scores add up to 11/.test(t) && !!a.doc.querySelector('[data-action="ext-record"]'));
  check("check: no replace warning for an offline question", !/already has marks/.test(t));
  check("check: no 'undefined' / 'NaN' anywhere", noBad(t));
}

// 5. record
{
  const a = await make();
  await openPanel(a);
  paste(a, '{"ok":1}', "Claude");
  const updated = SUB(); updated.rounds[0] = { ...updated.rounds[0], score: 22, markedBy: "external", feedback: "A clear answer with a good example.", external: { marker: "Claude Test", by: "Teacher", at: 1 } }; updated.finalScore = 21; updated.gradingDegraded = false;
  a.respond = (u, b) => (/external-mark/.test(u) ? (b.preview ? { ok: true, preview: true, errors: [], warnings: [], summary: SUMMARY, wouldReplace: false, current: { score: 9, max: 25, markedBy: "fallback", overridden: false } } : { ok: true, recorded: true, warnings: [], summary: SUMMARY, addedToLeaderboard: true, pupilAggregateUpdated: false, submission: updated }) : {});
  click(a, '[data-action="ext-check"]'); await tick();
  click(a, '[data-action="ext-record"]'); await tick();
  const rec = a.log.filter((l) => /external-mark/.test(l.url) && !l.body.preview)[0];
  check("record: sends the same text, the round and replace:false", rec && rec.body.roundIndex === 0 && rec.body.json === '{"ok":1}' && rec.body.replace === false && !a.confirms.length, rec);
  const t = text(a);
  check("record: the panel closes and says what was recorded and that it is on the leaderboard", !a.doc.getElementById("extPanel") && /Recorded as official marking: 22 \/ 25 \(Claude Test\)\./.test(t) && /now on the leaderboard/.test(t), t.slice(-400));
  check("record: the screen now shows the updated score and tag", /21 ?\/ ?25/.test(t) && /Marked with AI \(entered by your teacher\)/.test(t));
  check("record: the leaderboard was reloaded", a.log.some((l) => /\/api\/(submissions\/)?leaderboard|\/api\/teacher\/leaderboard|leaderboard/.test(l.url)));
}
{
  // editing the text after checking must be re-checked
  const a = await make();
  await openPanel(a);
  paste(a, '{"v":1}');
  a.respond = () => ({ ok: true, preview: true, errors: [], warnings: [], summary: SUMMARY, wouldReplace: false, current: { score: 9, max: 25, markedBy: "fallback" } });
  click(a, '[data-action="ext-check"]'); await tick();
  paste(a, '{"v":2}');
  const before = a.log.length;
  click(a, '[data-action="ext-record"]'); await tick();
  check("record: text changed after checking -> asked to check again, nothing sent", /changed the text after checking/.test(text(a)) && a.log.length === before && !a.doc.querySelector('[data-action="ext-record"]'));
}
{
  // replacing existing marks needs a confirmation
  const a = await make();
  await openPanel(a, 1);
  paste(a, '{"v":1}');
  const prev = { ok: true, preview: true, errors: [], warnings: [], summary: { ...SUMMARY, total: 21 }, wouldReplace: true, current: { score: 20, max: 25, markedBy: "groq", overridden: true } };
  a.respond = (u, b) => (/external-mark/.test(u) ? (b.preview ? prev : { ok: true, recorded: true, warnings: [], summary: { ...SUMMARY, total: 21 }, addedToLeaderboard: false, pupilAggregateUpdated: true, submission: SUB() }) : {});
  click(a, '[data-action="ext-check"]'); await tick();
  const t = text(a);
  check("replace: the preview says the existing marks will be replaced, naming who made them", /This part already has marks/.test(t) && /now 20 \/ 25, marked by Groq, adjusted by a teacher/.test(t) && /Recording will replace them/.test(t), t.slice(-500));
  a.confirmAnswer = false;
  click(a, '[data-action="ext-record"]'); await tick();
  check("replace: saying No at the confirmation sends nothing", a.confirms.length === 1 && !a.log.some((l) => /external-mark/.test(l.url) && l.body && !l.body.preview));
  a.confirmAnswer = true;
  click(a, '[data-action="ext-record"]'); await tick();
  const rec = a.log.filter((l) => /external-mark/.test(l.url) && l.body && !l.body.preview)[0];
  check("replace: saying Yes sends replace:true", rec && rec.body.replace === true && rec.body.roundIndex === 1, rec);
}
{
  // server refuses at record time
  const a = await make();
  await openPanel(a);
  paste(a, '{"v":1}');
  a.respond = (u, b) => (b.preview ? { ok: true, preview: true, errors: [], warnings: [], summary: SUMMARY, wouldReplace: false, current: { score: 1, max: 25, markedBy: "fallback" } } : { __status: 409, ok: false, needsConfirm: true, error: "This part already has marks. Confirm that you want to replace them." });
  click(a, '[data-action="ext-check"]'); await tick();
  click(a, '[data-action="ext-record"]'); await tick();
  check("record: if the server refuses, the reason is shown and the panel stays open", /already has marks/.test(text(a)) && !!a.doc.getElementById("extPanel") && !a.doc.querySelector('[data-action="ext-record"]'));
}

// 6. safety + robustness
{
  const a = await make();
  await openPanel(a);
  paste(a, "{}", '<b onmouseover=alert(1)>x</b>');
  a.respond = () => ({ ok: true, preview: true, errors: [], warnings: ["<script>alert(1)</script> careful"], summary: { ...SUMMARY, marker: "<img src=x onerror=alert(1)>", feedback: "<img src=x onerror=alert(2)> well done", breakdown: [{ part: "<i>Thought</i>", points: 1, max: 2 }] }, wouldReplace: false, current: { score: 1, max: 25, markedBy: "fallback" } });
  click(a, '[data-action="ext-check"]'); await tick();
  const panel = a.doc.getElementById("extPanel");
  check("safety: names, feedback, warnings and part names from the AI are shown as text, never run", !panel.querySelector("img") && !panel.querySelector("script") && !panel.querySelector("table i") && /<img src=x onerror=alert\(2\)> well done/.test(panel.textContent) && !a.doc.querySelector("#extPanel b"));
}
{
  // typed/pasted text survives an unrelated re-render
  const a = await make();
  await openPanel(a);
  paste(a, "PASTED REPLY", "Claude");
  a.w.render(); await tick();
  check("robust: a pasted reply and the AI's name survive a re-render", a.doc.getElementById("extJson").value === "PASTED REPLY" && a.doc.getElementById("extMarker").value === "Claude");
}
{
  // the pupil-facing tag for externally marked work
  const a = await make();
  const tag = a.w.aiStatusTag("external");
  check("pupil tag: says AI-marked and entered by the teacher, without naming any model", /Marked with AI \(entered by your teacher\)/.test(tag) && !/Claude|ChatGPT/.test(tag) && /AI connected/.test(a.w.aiStatusTag("groq")) && /AI unavailable/.test(a.w.aiStatusTag("fallback")));
}
{
  // AI Health: pasted marks are counted and labelled
  const a = await make();
  const rm = { manualOk: 1, manualFail: 0, autoOk: 3, autoFail: 2, externalOk: 4 };
  const day = { units: 4, fallbackUnits: 0, fallbackRate: 0, markers: [{ marker: "groq", units: 4, share: 100 }], providers: [], remark: rm };
  a.respond = (u) => (/ai-health/.test(u) ? { generatedAt: Date.now(), candidates: [], stats: { available: true, recent: day, day, week: day }, warn: null, warnLimit: { pct: 25, minUnits: 5 }, autoRemark: { settings: { enabled: true }, state: {} } } : /\/api\/teacher\/alerts/.test(u) ? { alerts: [], providers: { day: { external: 2, groq: 3 }, week: { external: 2, groq: 3 } }, attentionCount: 0, settings: {} } : {});
  a.w.state.teacherTab = "aihealth"; a.w.loadAiHealth(); a.w.loadAlerts(); await tick();
  const t = text(a);
  check("health: pasted re-marks are counted and the marker is named in words", /pasted from an external AI 4/.test(t) && /external AI \(pasted\)/.test(t) && noBad(t), t.slice(-500));
}

const failed = results.filter((x) => !x).length;
console.log("\nv8.0.5 frontend: " + results.filter(Boolean).length + " passed, " + failed + " failed");
if (failed) process.exit(1);
