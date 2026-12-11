// 12/02 3단계 시험: 실시간 전사(선생님 화면만) + 계획 항목 맞추기. 진짜 음성 인식은 쓰지 않는다 — 가짜 SpeechRecognition 을 넣는다.
// 이 PC의 동기 서버(npm run server)·미리보기(vite preview)만 쓴다. 실제 서버(워커)에는 붙지 않는다. 자료는 모두 지어낸 것(학생 S000).
// SHOTS=<폴더> 를 주면 화면 사진 한 장(4-live-transcript.png)을 거기에 남긴다.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fixtureFiles } from './folder-fixture.mjs';
const BASE = process.env.BASE || 'http://localhost:4173';
const WS = process.env.WS || 'ws://localhost:1234';
if (!/^wss?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(WS)) throw new Error('시험은 이 PC 동기 서버에만 붙는다: ' + WS);
if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/.test(BASE)) throw new Error('시험은 이 PC 미리보기에만 붙는다: ' + BASE);
const OUT = process.env.OUT || 'test-results/t1202-live';
const SHOTS = process.env.SHOTS || '';
fs.mkdirSync(OUT, { recursive: true });
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

const PLAN = {
  schema: 'kwd-plan/v1',
  lesson: { student: 'S000', date: '2026-12-02', start: '20:00', no: 7 },
  items: [
    { id: 'q01', kind: 'question', text: '주말에 뭐 했어요?', follow_up: '누구하고 같이 했어요?' },
    { id: 'q02', kind: 'question', text: '좋아하는 계절이 뭐예요?', follow_up: '왜 좋아해요?' },
    { id: 'q03', kind: 'question', text: '요즘 자주 듣는 노래가 있어요?' },
    { id: 'q04', kind: 'question', text: '어릴 때 살던 동네는 어땠어요?' },
    { id: 'm01', kind: 'material', text: '눈 오는 날 사진 보고 말하기', keys: ['눈', '사진'] },
    { id: 'c01', kind: 'chapter', text: 'U041 -고 싶어요', keys: ['고 싶어요'] },
    { id: 'x01', kind: 'mistake', text: '-이에요/예요 고르기', keys: ['이에요', '받침'] },
    { id: 'C1', kind: 'carryover', text: '지난번 숙제 문장 하나 다시 보기', keys: ['숙제'] },
  ],
};
const planFile = path.resolve(OUT, 'S000_2026-12-02.kwd-plan.json');
fs.writeFileSync(planFile, JSON.stringify(PLAN, null, 1));
// 전사에만 나오는 말 (판 문서·학생 쪽 어디에도 있으면 안 된다)
const SPOKEN = ['자 그럼 주말에 뭐 했어요', '좋아하는 계절이 뭐예요', '요즘 자주 듣는 노래가 있어요', '전사시험고유문장하나'];

// 가짜 음성 인식 (크롬 webkitSpeechRecognition 과 같은 모양) + 선생님 탭이 서버로 보내는 글 모으기
const FAKE_SR = () => {
  const S = (window.__sr = { made: 0, starts: 0, inst: null, wsText: [] });
  class FakeSR {
    constructor() {
      S.made++;
      S.inst = this;
      this.running = false;
      this.results = [];
      this.lang = '';
      this.continuous = false;
      this.interimResults = false;
      this.onstart = this.onresult = this.onerror = this.onend = null;
    }
    start() {
      if (this.running) {
        const e = new Error('already started');
        e.name = 'InvalidStateError';
        throw e;
      }
      this.running = true;
      this.results = [];
      S.starts++;
      setTimeout(() => this.onstart && this.onstart(), 0);
    }
    stop() {
      this._end();
    }
    abort() {
      this._end();
    }
    _end() {
      if (!this.running) return;
      this.running = false;
      setTimeout(() => this.onend && this.onend(), 0);
    }
  }
  S.say = (text, final = true) => {
    const r = S.inst;
    if (!r || !r.running) return false;
    const last = r.results[r.results.length - 1];
    const idx = last && !last.isFinal ? r.results.length - 1 : r.results.length;
    const res = [{ transcript: text, confidence: 0.9 }];
    res.isFinal = final;
    r.results[idx] = res;
    r.onresult && r.onresult({ resultIndex: idx, results: r.results });
    return true;
  };
  S.end = () => S.inst && S.inst._end();
  window.SpeechRecognition = FakeSR;
  window.webkitSpeechRecognition = FakeSR;
  const send = WebSocket.prototype.send;
  const dec = new TextDecoder('utf-8', { fatal: false });
  WebSocket.prototype.send = function (d) {
    try {
      S.wsText.push(typeof d === 'string' ? d : dec.decode(d instanceof ArrayBuffer ? new Uint8Array(d) : new Uint8Array(d.buffer, d.byteOffset, d.byteLength)));
    } catch {}
    return send.call(this, d);
  };
};

const args = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--auto-accept-this-tab-capture', '--autoplay-policy=no-user-gesture-required'];
const b = await chromium.launch({ args });
const res = {};
const errs = [];
const watch = (n, p) => {
  p.on('pageerror', (e) => errs.push(n + ': ' + String(e)));
  p.on('console', (m) => m.type() === 'error' && !/favicon|ERR_FILE_NOT_FOUND|ERR_CONNECTION_REFUSED|ERR_TUNNEL_CONNECTION_FAILED/.test(m.text()) && errs.push(n + ' console: ' + m.text()));
};
const sr = (p) => p.evaluate(() => ({ made: window.__sr.made, starts: window.__sr.starts, running: !!window.__sr.inst?.running }));
const say = (p, text, final = true) => p.evaluate(([t, f]) => window.__sr.say(t, f), [text, final]);
const status = (p, id) => p.locator(`.plan-item[data-id="${id}"]`).getAttribute('data-status');

// ---------- A. 두 기기: 선생님(노트북) + 학생(폰), 이 PC 동기 서버 ----------
const id = 'lt' + Date.now().toString(36);
const ctxT = await b.newContext({ viewport: { width: 1366, height: 820 }, permissions: ['camera', 'microphone'], acceptDownloads: true });
const ctxS = await b.newContext({ viewport: { width: 390, height: 780 }, permissions: ['camera', 'microphone'], isMobile: true, hasTouch: true });
await ctxT.addInitScript(FAKE_SR);
await ctxS.addInitScript(FAKE_SR);
const t = await ctxT.newPage();
const s = await ctxS.newPage();
watch('T', t);
watch('S', s);
await t.goto(`${BASE}/#/b/${id}?r=t&srv=${encodeURIComponent(WS)}&tk=testtoken`);
await t.waitForSelector('.board-doc');
await s.goto(`${BASE}/#/b/${id}?r=s&srv=${encodeURIComponent(WS)}`);
await s.waitForSelector('.board-doc');

// 꺼져 있으면 음성 인식 객체가 하나도 생기지 않는다 (계획 칸을 열고 계획을 올려도)
await t.click('.plan-btn');
await t.waitForSelector('.plan-panel .live-toggle');
const offNoPlan = await sr(t);
await t.setInputFiles('.plan-drop input[type=file]', planFile);
await t.waitForSelector('.plan-item[data-id="q01"]');
await t.waitForTimeout(500);
res.off = { noPlan: offNoPlan, withPlan: await sr(t), student: await sr(s), label: await t.locator('.live-toggle').innerText(), studentLive: await s.locator('.live, .live-toggle').count() };

// 켜기 → 처음 한 번 안내 → 알겠어요
await t.click('.live-toggle');
await t.waitForSelector('.live-notice');
res.notice = { text: await t.locator('.live-notice').innerText(), madeBeforeOk: (await sr(t)).made };
await t.click('.live-ok');
await t.waitForFunction(() => document.querySelector('.live-state')?.dataset.state === 'listening');
res.on = { ...(await sr(t)), label: await t.locator('.live-toggle').innerText(), state: await t.locator('.live-state').innerText(), lang: await t.evaluate(() => window.__sr.inst.lang), continuous: await t.evaluate(() => window.__sr.inst.continuous), interimResults: await t.evaluate(() => window.__sr.inst.interimResults) };

// 중간 결과 → 흐린 줄, 끝난 결과 → 줄 + 맞추기
await say(t, '자 그럼 주말에', false);
await t.waitForSelector('.live-line.live-interim');
res.interim = await t.locator('.live-line.live-interim').innerText();
await say(t, SPOKEN[0], true);
await t.waitForSelector('.plan-item[data-id="q01"].plan-sugg');
res.q01 = { status: await status(t, 'q01'), now: await t.locator('.plan-item[data-id="q01"].plan-now').count(), line: await t.locator('.plan-item[data-id="q01"] .plan-sugg-line').innerText(), lines: await t.locator('.live-line').allInnerTexts(), others: await t.locator('.plan-item.plan-sugg').evaluateAll((els) => els.map((e) => e.dataset.id)) };
// 체크는 선생님만: 저장된 계획에서도 아직 todo
res.q01.stored = await t.evaluate(() => JSON.parse(localStorage.getItem('kwd.plan.v1:S000:2026-12-02')).state.q01?.status || 'todo');
await t.click('.plan-item[data-id="q01"] .plan-sugg-yes');
await t.waitForFunction(() => document.querySelector('.plan-item[data-id="q01"]')?.dataset.status === 'done');
res.q01.afterYes = { status: await status(t, 'q01'), sugg: await t.locator('.plan-item.plan-sugg').count(), btn: await t.locator('.plan-btn').innerText() };

// 아니에요 → 같은 말이 또 나와도 다시 안 뜸
await say(t, SPOKEN[1], true);
await t.waitForSelector('.plan-item[data-id="q02"].plan-sugg');
await t.click('.plan-item[data-id="q02"] .plan-sugg-no');
await t.waitForFunction(() => !document.querySelector('.plan-item[data-id="q02"].plan-sugg'));
await say(t, '계절 좋아하는 계절이 뭐예요 왜 좋아해요', true);
await t.waitForTimeout(800);
res.q02 = { sugg: await t.locator('.plan-item[data-id="q02"].plan-sugg').count(), status: await status(t, 'q02') };

// 한 줄 더하기에 치는 중에 제안이 떠도 친 글이 그대로
await t.click('.plan-add-in');
await t.keyboard.type('치는 중');
await say(t, SPOKEN[2], true);
await t.waitForSelector('.plan-item[data-id="q03"].plan-sugg');
res.typing = await t.evaluate(() => ({ v: document.querySelector('.plan-add-in').value, focus: document.activeElement === document.querySelector('.plan-add-in') }));
await t.fill('.plan-add-in', '');

// 크롬이 세션을 끝내면 스스로 다시 켠다 (같은 객체)
const before = await sr(t);
await t.evaluate(() => window.__sr.end());
await t.waitForFunction((n) => window.__sr.starts > n && window.__sr.inst.running, before.starts, { timeout: 5000 });
res.restart = { before, after: await sr(t), state: await t.locator('.live-state').getAttribute('data-state') };

// 화면 사진: 계획 칸 + 전사 줄 + '한 것 같음'
await say(t, '저는 요즘 이 노래를 자주 들어요', true);
await say(t, '노래 제목이 뭐', false);
await t.waitForTimeout(300);
if (SHOTS) await t.screenshot({ path: path.join(SHOTS, '4-live-transcript.png') });
await say(t, '노래 제목이 뭐예요', true);
await say(t, SPOKEN[3], true);
await t.waitForFunction((x) => [...document.querySelectorAll('.live-line')].some((e) => e.textContent === x), SPOKEN[3]);

// 학생 쪽·판 문서·서버로 가는 글에는 전사가 없다
await t.waitForTimeout(1500);
res.studentLeak = await s.evaluate((texts) => {
  const doc = JSON.stringify(window.__kwd.store.doc.toJSON());
  const body = document.body.innerText;
  return { inDoc: texts.filter((x) => doc.includes(x)), inPage: texts.filter((x) => body.includes(x)), live: document.querySelectorAll('.live, .plan-panel').length, storage: Object.keys(localStorage).filter((k) => k.startsWith('kwd.live') || k.startsWith('kwd.plan')), sr: window.__sr.made };
}, SPOKEN);
res.teacherLeak = await t.evaluate((texts) => {
  const doc = JSON.stringify(window.__kwd.store.doc.toJSON());
  const sent = window.__sr.wsText.join('\n');
  return { inDoc: texts.filter((x) => doc.includes(x)), inWs: texts.filter((x) => sent.includes(x)), wsFrames: window.__sr.wsText.length, wsHasBoardText: false };
}, SPOKEN);
// 판에 글을 쓰면 서버로 가는 글은 잡힌다 (위 검사가 헛돌지 않는지)
await t.evaluate(() => window.__kwd.editor().commands.insertContent('판에쓴확인문장'));
await t.waitForTimeout(1200);
res.teacherLeak.wsHasBoardText = await t.evaluate(() => window.__sr.wsText.join('\n').includes('판에쓴확인문장'));

// 새로고침 → 전사·제안·아니에요·켜 둔 상태 그대로 (다시 켤 때 안내 없이)
const storedBefore = await t.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('kwd.live')).sort());
await t.reload();
await t.waitForSelector('.plan-panel:not([hidden]) .plan-item[data-id="q01"]', { timeout: 8000 });
await t.waitForFunction(() => document.querySelector('.live-state')?.dataset.state === 'listening', null, { timeout: 5000 });
res.afterReload = {
  keys: storedBefore,
  sr: await sr(t),
  label: await t.locator('.live-toggle').innerText(),
  notice: await t.locator('.live-notice').count(),
  lines: await t.locator('.live-line').allInnerTexts(),
  q01: await status(t, 'q01'),
  q02sugg: await t.locator('.plan-item[data-id="q02"].plan-sugg').count(),
  q03sugg: await t.locator('.plan-item[data-id="q03"].plan-sugg').count(),
  dl: await t.locator('.live-dl').innerText(),
};

// 내려받기: <학생> <날짜>_live_transcript.json (kwd-live-transcript/v1)
const [dl] = await Promise.all([t.waitForEvent('download'), t.click('.live-dl')]);
res.download = { name: dl.suggestedFilename() };
const dj = JSON.parse(fs.readFileSync(await dl.path(), 'utf8'));
res.download.json = { schema: dj.schema, phase: dj.phase, lesson: dj.lesson, engine: dj.engine, lang: dj.lang, speaker: dj.speaker, t0_source: dj.t0_source, n: dj.segments.length, texts: dj.segments.map((x) => x.text), timesOk: dj.segments.every((x, i) => x.t_start >= 0 && x.t_end >= x.t_start && (i === 0 || x.t_end >= dj.segments[i - 1].t_end)) };

// 끄기 → 객체 멈춤, 새로고침해도 꺼진 채 (객체 안 만듦)
await t.click('.live-toggle');
res.offAgain = { label: await t.locator('.live-toggle').innerText(), running: (await sr(t)).running };
await t.reload();
await t.waitForSelector('.plan-panel:not([hidden]) .live-toggle');
await t.waitForTimeout(800);
res.offAgain.afterReload = { ...(await sr(t)), label: await t.locator('.live-toggle').innerText(), lines: (await t.locator('.live-line').count()) > 0 };
await ctxT.close();
await ctxS.close();

// ---------- B. KWD 폴더(가짜) 수업 녹화: 전사 끈 수업 / 켠 수업 → 녹화 폴더 비교 ----------
async function folderLesson(withLive) {
  const p2 = (n) => String(n).padStart(2, '0');
  const d = new Date();
  const today = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  const ctx = await b.newContext({ viewport: { width: 1366, height: 860 }, permissions: ['camera', 'microphone'], acceptDownloads: true });
  await ctx.addInitScript(FAKE_SR);
  const p = await ctx.newPage();
  watch(withLive ? 'F2' : 'F1', p);
  await p.goto(`${BASE}/#/`);
  await p.waitForSelector('.home');
  const skipped = await p.evaluate(async (files) => {
    const root = await navigator.storage.getDirectory();
    try {
      await root.removeEntry('kwdwork', { recursive: true });
    } catch {}
    const work = await root.getDirectoryHandle('kwdwork', { create: true });
    let skipped = 0;
    for (const [fp, text] of Object.entries(files)) {
      const parts = fp.split('/');
      try {
        let dd = work;
        for (const seg of parts.slice(0, -1)) dd = await dd.getDirectoryHandle(seg, { create: true });
        const w = await (await dd.getFileHandle(parts[parts.length - 1], { create: true })).createWritable();
        await w.write(text);
        await w.close();
      } catch {
        skipped++;
      }
    }
    window.__kwdFolder.setWorkHandleForTest(work);
    window.__kwdFolder.rerender();
    return skipped;
  }, fixtureFiles(today));
  await p.waitForSelector('.th-item');
  await p.click('.th-item:has-text("Mina") .th-acts .primary');
  await p.waitForFunction(() => window.__kwd && document.querySelector('.lesson-btn'));
  if (withLive) {
    await p.click('.plan-btn');
    await p.setInputFiles('.plan-drop input[type=file]', planFile);
    await p.waitForSelector('.plan-item[data-id="q01"]');
    await p.click('.live-toggle');
    await p.click('.live-ok');
    await p.waitForFunction(() => document.querySelector('.live-state')?.dataset.state === 'listening');
  }
  await p.click('.lesson-btn');
  await p.waitForFunction(() => document.querySelector('.lesson-btn')?.classList.contains('rec'), null, { timeout: 10000 });
  if (withLive) {
    await p.waitForTimeout(1500);
    await say(p, '자 그럼 주말에 뭐 했어요', true);
    await p.waitForTimeout(1500);
    await p.evaluate(() => window.__sr.end()); // 녹화 중에 전사가 끊겼다 다시 켜져도
    await p.waitForTimeout(1500);
    await say(p, '좋아하는 계절이 뭐예요', true);
    await p.waitForTimeout(2500);
  } else await p.waitForTimeout(7000);
  await p.click('.lesson-btn');
  await p.click('.lesson-btn');
  await p.waitForFunction(() => !document.querySelector('.lesson-btn')?.classList.contains('rec'), null, { timeout: 15000 });
  await p.waitForTimeout(1500);
  const tree = await p.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const sl = await (await root.getDirectoryHandle('kwdwork')).getDirectoryHandle('Student_Lessons');
    const out = {};
    const walk = async (dd, at, depth) => {
      const files = {};
      for await (const [n, hd] of dd.entries()) {
        if (hd.kind === 'directory') {
          if (depth < 3) await walk(hd, at + '/' + n, depth + 1);
        } else files[n] = hd;
      }
      if (!Object.keys(files).some((n) => n.endsWith('_rec.json'))) return;
      const o = {};
      for (const [n, fh] of Object.entries(files)) {
        const f = await fh.getFile();
        o[n] = /_rec\.json$|_live_transcript\.json$/.test(n) ? JSON.parse(await f.text()) : f.size;
      }
      out[at] = o;
    };
    await walk(sl, '', 0);
    return out;
  });
  const dir = Object.values(tree)[0] || {};
  const names = Object.keys(dir);
  const recj = names.find((n) => n.endsWith('_rec.json'));
  const live = names.find((n) => n.endsWith('_live_transcript.json'));
  const rec = recj ? dir[recj] : {};
  const kinds = names.map((n) => n.replace(/^.*?(_[a-z_]+)?(\.[a-z.]+)$/, (m, a, e) => (a || '') + e)).sort();
  const out = {
    skipped,
    kinds,
    webm: names.filter((n) => n.endsWith('.webm')).length,
    webmNonEmpty: names.filter((n) => n.endsWith('.webm')).every((n) => dir[n] > 0),
    rec: !!recj,
    bundle: names.some((n) => n.endsWith('.kwd.zip')),
    recKeys: Object.keys(rec).sort(),
    empty: rec.empty,
    recFail: rec.rec_fail,
    audioCheck: rec.audio_check,
    live: live || null,
    sameStem: !!(live && recj && live.replace('_live_transcript.json', '') === recj.replace('_rec.json', '')),
  };
  if (live) {
    const lj = dir[live];
    out.liveJson = { schema: lj.schema, phase: lj.phase, t0_source: lj.t0_source, t0IsRec: Date.parse(lj.t0) === rec.started_at, texts: lj.segments.map((x) => x.text), firstT: lj.segments[0]?.t_start, inside: lj.segments.every((x) => x.t_start >= 0 && x.t_end <= (rec.duration_s || 0) + 2) };
  }
  out.sr = await sr(p);
  await ctx.close();
  return out;
}
res.folderOff = await folderLesson(false);
res.folderOn = await folderLesson(true);

res.errs = errs;
console.log(JSON.stringify(res, null, 1));
await b.close();
