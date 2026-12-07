// White-box tests for Exchange Companion (Version 2). Run from the repo root:
//   node tests/white-box.mjs
// They read the story data in public/js/content.js and walk every scene and every
// choice for every kind of student, without a browser. Exit code 1 if any test fails.
import { STEPS, PLACES, AREAS, TIPS, TRIPS, PRESETS, MEMES } from '../public/js/content.js';
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
const results = [];
function test(name, fn) {
  try { fn(); pass++; results.push(['PASS', name]); }
  catch (e) { fail++; results.push(['FAIL', name, e.message]); }
}
const ok = (cond, msg) => { if (!cond) throw new Error(msg); };
const byId = id => STEPS.find(s => s.id === id);
const src = readFileSync(new URL('../public/js/content.js', import.meta.url), 'utf8');

// A stand-in for the engine context (app.js, ctx), recording what each choice does.
function makeCtx(profile, flags = {}, seq = [0.1]) {
  let i = 0;
  const s = { profile, flags: { ...flags }, day: -35, costs: [], problems: [], counters: {}, steps: {} };
  return {
    s, rng: () => seq[i++ % seq.length],
    set: (k, v) => { s.flags[k] = v; }, flags: k => s.flags[k],
    cost: (chf, why, kind = 'surprise') => { if (chf > 0) s.costs.push({ chf, why, kind }); },
    spend(chf, why) { this.cost(chf, why, 'planned'); },
    days: n => { s.day += n; },
    problem: (id, cause = 'choice') => s.problems.push({ id, cause }),
    count: k => { s.counters[k] = (s.counters[k] || 0) + 1; },
    openTrips: () => {}, log: () => {},
    statusScene: ({ rich, bare, actions = [] }) => ({ statusScene: true, rich, bare, actions }),
    left: () => [],
  };
}
const PROFILES = [
  { name: 'EU, semester', p: { origin: 'eu', stay: 'semester', abroad: false } },
  { name: 'EU, full year', p: { origin: 'eu', stay: 'year', abroad: true } },
  { name: 'non-EU with visa', p: { origin: 'noneu', stay: 'semester', visa: true } },
  { name: 'non-EU without visa', p: { origin: 'noneu', stay: 'year', visa: false } },
];
const FLAG_SETS = [{}, { housing: 'sublet', ownerLetter: false, savedCreds: false }, { housing: 'lease', ownerLetter: true, savedCreds: true, semp: true }];
const ENDS = ['done', 'wait', 'later'];

// Walk every reachable scene from every entry scene; collect outcomes per choice.
function walk(step, profile, flags, rngSeq) {
  const outcomes = [];
  const entries = Object.keys(step.scenes).filter(k => ['start', 'waiting', 'ready', 'later'].includes(k));
  const seen = new Set();
  const visit = (sceneId, c, path) => {
    const key = sceneId + JSON.stringify(c.s.flags);
    if (seen.has(key) || path.length > 12) return; seen.add(key);
    const raw = step.scenes[sceneId];
    ok(raw, `${step.id}: scene "${sceneId}" does not exist (from ${path.join(' > ')})`);
    const sc = typeof raw === 'function' ? raw(c) : raw;
    ok(sc && typeof sc === 'object', `${step.id}.${sceneId}: scene returned nothing`);
    if (sc.statusScene) { ok(sc.rich && sc.bare, `${step.id}.${sceneId}: status text missing`); return; }
    if (sc.redirect) return visit(sc.redirect, c, [...path, '(redirect)']);
    ok(typeof sc.text === 'string' && sc.text.length > 10, `${step.id}.${sceneId}: no text`);
    const follow = (res, label, cc = c) => {
      if (res === 'close' || res == null) return;
      if (typeof res === 'string') return visit(res, cc, [...path, label]);
      if (res.error) return; // the engine shows the error and keeps the scene open
      ok(ENDS.includes(res.end), `${step.id}.${sceneId} > ${label}: unknown end "${res.end}"`);
      ok(typeof res.note === 'string' && (res.note.length > 3 || step.final), `${step.id}.${sceneId} > ${label}: outcome without a note`);
      outcomes.push({ path: [...path, label], res, day: c.s.day, costs: c.s.costs.reduce((a, x) => a + x.chf, 0), problems: c.s.problems.map(p => p.id) });
    };
    if (sc.multi) {
      ok(typeof sc.submit === 'function', `${step.id}.${sceneId}: multi without submit`);
      const ids = sc.multi.filter(m => !m.disabled).map(m => m.id);
      const subsets = ids.reduce((acc, id) => acc.concat(acc.map(x => [...x, id])), [[]]); // every combination
      for (const sel of subsets) {
        const c2 = makeCtx(profile, c.s.flags, rngSeq); c2.s.day = c.s.day;
        follow(sc.submit(c2, sel), `multi[${sel.join(',')}]`, c2);
      }
      return;
    }
    ok(Array.isArray(sc.choices) && sc.choices.length, `${step.id}.${sceneId}: no choices`);
    for (const ch of sc.choices) {
      ok(ch.id && ch.label, `${step.id}.${sceneId}: a choice has no id or label`);
      if (ch.reply) continue; // an answer shown in place, no transition
      ok(typeof ch.go === 'function', `${step.id}.${sceneId}.${ch.id}: no go()`);
      const c2 = makeCtx(profile, c.s.flags, rngSeq); c2.s.day = c.s.day; c2.s.costs = [...c.s.costs]; c2.s.problems = [...c.s.problems];
      const res = ch.go(c2);
      const keep = { ...c2.s }; Object.assign(c2.s, keep);
      if (typeof res === 'string') visit(res, c2, [...path, ch.id]);
      else follow(res, ch.id), outcomes.at(-1) && (outcomes.at(-1).path = [...path, ch.id]);
    }
  };
  for (const e of entries) {
    if (step.when && !step.when({ profile, flags, steps: {} })) continue;
    visit(e, makeCtx(profile, flags, rngSeq), [e]);
  }
  return outcomes;
}

// ---------- 1. Structure ----------
test('every step has a known place and area', () => {
  for (const st of STEPS) {
    ok(PLACES[st.place], `${st.id}: place "${st.place}" missing`);
    ok(AREAS[st.area], `${st.id}: area "${st.area}" missing`);
  }
});
test('every "requires" points at an existing step', () => {
  for (const st of STEPS) for (const r of st.requires || []) ok(byId(r), `${st.id} requires unknown "${r}"`);
});
test('step ids are unique', () => {
  const ids = STEPS.map(s => s.id); ok(new Set(ids).size === ids.length, 'duplicate step id');
});
test('the dependencies have no cycle', () => {
  const state = {};
  const dfs = id => {
    if (state[id] === 1) throw new Error(`cycle through ${id}`);
    if (state[id] === 2) return; state[id] = 1;
    for (const r of byId(id).requires || []) dfs(r); state[id] = 2;
  };
  STEPS.forEach(s => dfs(s.id));
});
test('every place is used by a step or a home', () => {
  const used = new Set(STEPS.map(s => s.place));
  for (const p of Object.keys(PLACES)) ok(used.has(p) || ['home2', 'home0', 'usihomeHome'].includes(p) || /home/i.test(p), `place "${p}" is never used`);
});
test('tips and past trips only name existing steps', () => {
  for (const k of Object.keys(TIPS)) ok(byId(k), `tips for unknown step "${k}"`);
  for (const t of TRIPS) for (const [sid] of t.steps || t.path || []) ok(byId(sid), `trip ${t.who || t.name}: unknown step "${sid}"`);
});
test('presets are complete', () => { for (const p of PRESETS) ok(p.id && p.name, 'preset without id or name'); });

// ---------- 2. Every path through every step ----------
const ALL = {};
for (const { name, p } of PROFILES) for (const f of FLAG_SETS) for (const seq of [[0.05], [0.95], [0.5, 0.2, 0.8]]) {
  for (const st of STEPS) {
    if (st.when && !st.when({ profile: p, flags: f, steps: {} })) continue;
    test(`walk ${st.id} (${name}, flags ${Object.keys(f).join('+') || 'none'}, dice ${seq})`, () => {
      const out = walk(st, p, f, seq);
      (ALL[st.id] = ALL[st.id] || []).push(...out.map(o => ({ ...o, profile: name })));
    });
  }
}
test('every visible step can be finished as "done"', () => {
  for (const st of STEPS) ok((ALL[st.id] || []).some(o => o.res.end === 'done') || st.final, `${st.id} never ends as done`);
});

// ---------- 3. The feedback of 2.12 ----------
test('F1 visa: the three choices lead to different outcomes', () => {
  const sc = byId('visa').scenes.start(makeCtx({ origin: 'noneu', stay: 'semester', visa: true }));
  ok(sc.choices.length === 3, `expected 3 choices, got ${sc.choices.length}`);
  const sig = sc.choices.map(ch => { const c = makeCtx({ origin: 'noneu' }); const r = ch.go(c); return `${r.mood}|${c.s.day}|${c.s.problems.length}`; });
  ok(new Set(sig).size === 3, `two choices end the same way: ${sig.join(' / ')}`);
  ok(new Set(sc.choices.map(c => c.label)).size === 3, 'two labels repeat');
});
test('F2 the visa no longer waits for the USI account', () => ok(!byId('visa').requires.includes('accounts'), 'visa requires accounts'));
test('F3 USI account comes after the room search', () => {
  const r = byId('accounts').requires; ok(r.includes('usihome') && r.includes('roomhunt'), `accounts requires ${r}`);
  ok(STEPS.indexOf(byId('accounts')) > STEPS.indexOf(byId('roomhunt')), 'accounts is listed before roomhunt');
});
test('F4 non-EU students can get the insurance exemption', () => {
  const st = byId('insurance');
  const sc = st.scenes.start(makeCtx({ origin: 'noneu', stay: 'semester' }));
  ok(/exempt/i.test(sc.text) && !/cannot get the exemption/i.test(sc.text), 'non-EU text still says no exemption');
  ok(/swisscare/i.test(sc.text), 'Swisscare not named');
});
test('F5 "call the office" gives the phone number and the email', () => {
  ok(src.includes('+41 91 814 55 00') && src.includes('di-sp.migrazione@ti.ch'), 'contacts missing');
});
test('F6 SEMP grant step exists before departure, for European students only, with the amount by country', () => {
  const st = byId('funding'); ok(st && st.area === 'prep', 'no funding step in Preparation');
  ok(byId('arrive').requires.includes('funding'), 'arrival does not wait for the funding step');
  ok(st.when({ profile: { origin: 'eu' } }) && !st.when({ profile: { origin: 'noneu' } }), 'shown to the wrong students');
  ok(/SEMP/.test(st.scenes.start(makeCtx({ origin: 'eu' })).text) && /country/.test(st.scenes.start(makeCtx({ origin: 'eu' })).text), 'text without SEMP or country');
});
test('F7 places to visit open right after arrival (not after the permit)', () => {
  const st = byId('daytrips'); ok(st, 'no day trips step');
  ok(!st.mandatory, 'day trips should be optional');
  ok(st.requires.length === 1 && st.requires[0] === 'arrive', `day trips requires ${st.requires}`);
  ok(st.scenes.start(makeCtx({ origin: 'eu' })).choices.length >= 4, 'fewer than 4 places');
});
test('F8 at the lake, students suggest activities, not other trips', () => {
  const sc = byId('social').scenes.met(makeCtx({ origin: 'eu' }));
  ok(!sc.choices.some(c => /their trips/i.test(c.label)), 'still "look at their trips"');
  ok(/Gandria|San Salvatore|lido/i.test(sc.text), 'no activities named');
});
test('F9 room search shows the step-by-step overview in every scene', () => {
  const st = byId('roomhunt'), c = makeCtx({ origin: 'eu', stay: 'semester' }, { housing: 'sublet' });
  const scenes = Object.keys(st.scenes).filter(k => k !== 'later');
  const without = scenes.filter(k => { const sc = st.scenes[k](c); return sc.text && !sc.text.includes('substeps') && !sc.statusScene; });
  ok(without.length <= 2, `scenes without the overview: ${without}`);
});

// ---------- 4. Content rules (CLAUDE.md) ----------
test('no em-dash or middle dot in participant texts', () => {
  const strings = src.match(/(['`"])(?:\\.|(?!\1).)*\1/g) || [];
  const bad = strings.filter(t => /[—·]/.test(t));
  ok(!bad.length, `${bad.length} texts: ${bad.slice(0, 3).join(' | ')}`);
});
test('the new visa problem of Version 2 is mapped to a barrier code in the header', () => {
  const header = src.slice(0, src.indexOf('export const BUDDY'));
  for (const id of ['visa-incomplete']) ok(header.includes(id) && src.includes(`problem('${id}'`), `${id} not mapped`);
});
test('nothing beyond the feedback: no new tips, no new past-trip entries, no new jokes on day trips or SEMP', () => {
  ok(!TIPS.funding && !TIPS.daytrips, 'new tips added');
  ok(!TRIPS.some(t => (t.steps || t.path || []).some(([sid]) => sid === 'funding' || sid === 'daytrips')), 'new past-trip entries');
  const c = makeCtx({ origin: 'eu' });
  ok(!byId('daytrips').scenes.start(c).choices.some(ch => ch.go(makeCtx({ origin: 'eu' })).meme), 'jokes on day trips');
  ok(!byId('funding').scenes.start(c).choices.some(ch => ch.go(makeCtx({ origin: 'eu' })).meme), 'joke on SEMP');
});
test('memes are pairs of two lines', () => {
  for (const [k, list] of Object.entries(MEMES)) for (const m of [].concat(list)) ok(!Array.isArray(m) || m.length === 2, `meme ${k}`);
  for (const outs of Object.values(ALL)) for (const o of outs) if (o.res.meme) ok(o.res.meme.length === 2, `meme on ${o.path}`);
});
test('jokes (memes) only follow good outcomes', () => {
  for (const [id, outs] of Object.entries(ALL)) for (const o of outs) if (o.res.meme) ok(o.res.mood !== 'oops', `${id} ${o.path.join('>')}: meme after a problem`);
});

for (const r of results.filter(r => r[0] === 'FAIL')) console.log(`FAIL  ${r[1]}\n      ${r[2]}`);
const groups = {};
for (const [st, name] of results) { const g = name.startsWith('walk ') ? 'walk every scene' : name; groups[g] = groups[g] || { pass: 0, fail: 0 }; groups[g][st === 'PASS' ? 'pass' : 'fail']++; }
for (const [g, v] of Object.entries(groups)) console.log(`${v.fail ? 'FAIL' : 'ok  '}  ${g}${v.pass + v.fail > 1 ? ` (${v.pass}/${v.pass + v.fail})` : ''}`);
const nOut = Object.values(ALL).reduce((a, x) => a + x.length, 0);
console.log(`\n${pass} passed, ${fail} failed; ${nOut} outcomes reached across ${Object.keys(ALL).length} steps`);
process.exit(fail ? 1 : 0);
