// 12/02 시험: 카메라만 보기(선생님 → 학생 화면도) · 수업 계획 칸(체크·새로고침 뒤 그대로·학생에게 안 감) · 수업 뒤 검토 내려받기 · 녹화 묶음 옆 _plan_review.json
// 이 PC의 동기 서버(npm run server)·미리보기(vite preview)만 쓴다. 실제 서버(워커)에는 붙지 않는다. 자료는 모두 지어낸 것(학생 S000).
// SHOTS=<폴더> 를 주면 화면 사진 3장(선생님+계획 칸, 카메라만 보기, 수업 뒤 검토)을 거기에 남긴다.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fixtureFiles } from './folder-fixture.mjs';
const BASE = process.env.BASE || 'http://localhost:4173';
const WS = process.env.WS || 'ws://localhost:1234';
if (!/^wss?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(WS)) throw new Error('시험은 이 PC 동기 서버에만 붙는다: ' + WS);
const OUT = process.env.OUT || 'test-results/t1202';
const SHOTS = process.env.SHOTS || '';
fs.mkdirSync(OUT, { recursive: true });
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const shot = async (p, name) => SHOTS && p.screenshot({ path: path.join(SHOTS, name) });

const PLAN = {
  schema: 'kwd-plan/v1',
  lesson: { student: 'S000', date: '2026-12-02', start: '20:00', no: 7, level_cap: { grammar_unit: 'U040', vocab_max: 2 } },
  items: [
    { id: 'q01', kind: 'question', text: '주말에 뭐 했어요?', follow_up: '누구하고 같이 했어요?', source: 'lesson', note: '지난 수업 이어서' },
    { id: 'q02', kind: 'question', text: '좋아하는 계절이 뭐예요?', follow_up: '왜 좋아해요?' },
    { id: 'q03', kind: 'question', text: '요즘 자주 듣는 노래가 있어요?' },
    { id: 'q04', kind: 'question', text: '어릴 때 살던 동네는 어땠어요?' },
    { id: 'm01', kind: 'material', text: '눈 오는 날 사진 보고 말하기', source: 'news' },
    { id: 'c01', kind: 'chapter', text: 'U041 -고 싶어요', follow_up: '하고 싶은 것 세 가지' },
    { id: 'c02', kind: 'chapter', text: 'U042 -(으)ㄹ 거예요' },
    { id: 'x01', kind: 'mistake', text: '-이에요/예요 고르기' },
    { id: 'C1', kind: 'carryover', text: '지난번 숙제 문장 하나 다시 보기' },
  ],
};
const planFile = path.resolve(OUT, 'S000_2026-12-02.kwd-plan.json');
fs.writeFileSync(planFile, JSON.stringify(PLAN, null, 1));
const PLAN_TEXTS = [...PLAN.items.map((x) => x.text), '수업 중에 나온 여행 이야기'];

const args = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--auto-accept-this-tab-capture', '--autoplay-policy=no-user-gesture-required'];
const b = await chromium.launch({ args });
const res = {};
const errs = [];
const watch = (n, p) => {
  p.on('pageerror', (e) => errs.push(n + ': ' + String(e)));
  p.on('console', (m) => m.type() === 'error' && !/favicon|ERR_FILE_NOT_FOUND|ERR_CONNECTION_REFUSED|ERR_TUNNEL_CONNECTION_FAILED/.test(m.text()) && errs.push(n + ' console: ' + m.text()));
};

// ---------- A. 두 기기: 선생님(노트북) + 학생(폰), 이 PC 동기 서버 ----------
const id = 'cp' + Date.now().toString(36);
const ctxT = await b.newContext({ viewport: { width: 1366, height: 820 }, permissions: ['camera', 'microphone'], acceptDownloads: true });
const ctxS = await b.newContext({ viewport: { width: 390, height: 780 }, permissions: ['camera', 'microphone'], isMobile: true, hasTouch: true });
const t = await ctxT.newPage();
const s = await ctxS.newPage();
watch('T', t);
watch('S', s);
const teacherUrl = `${BASE}/#/b/${id}?r=t&srv=${encodeURIComponent(WS)}&tk=testtoken`;
await t.goto(teacherUrl);
await t.waitForSelector('.board-doc');
await s.goto(`${BASE}/#/b/${id}?r=s&srv=${encodeURIComponent(WS)}`);
await s.waitForSelector('.board-doc');
res.camBtnBeforeCall = await t.locator('.camonly-btn').isVisible(); // 카메라를 켜기 전에는 없다
res.studentHasPlanBtn = await s.locator('.plan-btn, .camonly-btn').count();
await s.click('.join .join-go', { timeout: 10000 });
const live = (p) => p.waitForFunction(() => { const v = document.querySelector('.cam-remote'); return document.querySelector('.cam-dock')?.dataset.state === 'live' && v && v.videoWidth > 0; }, null, { timeout: 20000 });
await Promise.all([live(t), live(s)]);
await t.waitForSelector('.camonly-btn:visible', { timeout: 8000 });
res.camBtnLabel = await t.locator('.camonly-btn').innerText();

// 계획 파일 열기 → 체크
await t.click('.plan-btn');
await t.setInputFiles('.plan-drop input[type=file]', planFile);
await t.waitForSelector('.plan-item[data-id="q01"]');
await t.click('.plan-item[data-id="q01"] .plan-cb');
await t.click('.plan-item[data-id="q02"] .plan-doing');
await t.click('.plan-item[data-id="q03"] .plan-star');
await t.click('.plan-item[data-id="q01"] .plan-star');
await t.click('.plan-item[data-id="c01"] .plan-cb');
await t.fill('.plan-add-in', '수업 중에 나온 여행 이야기');
await t.press('.plan-add-in', 'Enter');
await t.waitForSelector('.plan-item[data-id="a01"]');
await t.click('.plan-item[data-id="q01"] .plan-text'); // 펼쳐서 이어서 질문
res.expanded = await t.locator('.plan-item[data-id="q01"] .plan-more').innerText();
res.btnCount = await t.locator('.plan-btn').innerText();
// 계획 칸이 카메라 칸·위 단추와 겹치지 않는다
res.overlap = await t.evaluate(() => {
  const r = (q) => document.querySelector(q)?.getBoundingClientRect();
  const hit = (a, b) => !!a && !!b && a.width > 0 && b.width > 0 && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  const p = r('.plan-panel');
  return { dock: hit(p, r('.cam-dock .cam-tiles')), top: hit(p, r('.top-left')) || hit(p, r('.top-right')), toolbar: hit(p, r('.toolbar')), zoom: hit(p, r('.zoom')) };
});
await shot(t, '1-teacher-board-plan-panel.png');

// 카메라만 보기 → 학생 화면도
const toolbarBefore = { s: await s.evaluate(() => getComputedStyle(document.querySelector('.toolbar')).display), t: await t.evaluate(() => getComputedStyle(document.querySelector('.toolbar')).display) };
await t.click('.camonly-btn');
await s.waitForSelector('.cam-dock.big', { timeout: 6000 });
await t.waitForSelector('.cam-dock.big', { timeout: 6000 });
res.camOnly = {
  teacherLabel: await t.locator('.camonly-btn').innerText(),
  studentBig: await s.locator('.board.cams-big .cam-dock.big').count(),
  studentToolbarHidden: await s.evaluate(() => getComputedStyle(document.querySelector('.toolbar')).display === 'none'),
  teacherToolbarHidden: await t.evaluate(() => getComputedStyle(document.querySelector('.toolbar')).display === 'none'),
  stageStillThere: await s.evaluate(() => !!document.querySelector('.stage .board-doc')),
  remoteBig: await s.evaluate(() => document.querySelector('.cam-tile.remote').getBoundingClientRect().height),
  dockClearOfPanel: await t.evaluate(() => document.querySelector('.cam-dock').getBoundingClientRect().left >= document.querySelector('.plan-panel').getBoundingClientRect().right),
};
// 판은 뒤에서 그대로 돈다: 카메라만 보기 중에 선생님이 쓴 글이 학생 판에 온다
await t.evaluate(() => window.__kwd.editor().commands.insertContent('카메라만 보기 중에 쓴 글'));
await s.waitForFunction(() => document.querySelector('.pages')?.textContent.includes('카메라만 보기 중에 쓴 글'), null, { timeout: 8000 });
res.camOnly.boardSynced = true;
await t.waitForTimeout(600);
await shot(t, '2-teacher-camera-only.png');
await shot(s, '2b-student-camera-only.png');
// 카메라 칸 안의 '얼굴 크게' 단추와 같은 값: 카메라 칸 안 단추로도 되돌아간다
await t.locator('.cam-tiles').hover();
res.dockBtnSays = await t.locator('.cam-ctrl .cam-b:has-text("판 보기")').count();
await t.click('.camonly-btn');
await s.waitForFunction(() => !document.querySelector('.cam-dock.big'), null, { timeout: 6000 });
res.backToBoard = { student: await s.locator('.cam-dock.big').count(), teacher: await t.locator('.cam-dock.big').count(), label: await t.locator('.camonly-btn').innerText(), toolbarsBack: JSON.stringify({ s: await s.evaluate(() => getComputedStyle(document.querySelector('.toolbar')).display), t: await t.evaluate(() => getComputedStyle(document.querySelector('.toolbar')).display) }) === JSON.stringify(toolbarBefore) };
res.viewEvents = await t.evaluate(() => window.__kwd.store.events.toArray().filter((e) => e.kind === 'call' && e.data?.op === 'view').map((e) => e.data.view + ':' + (e.data.by || '')));

// 새로고침 → 체크 그대로
await t.reload();
await t.waitForSelector('.board-doc');
await t.waitForSelector('.plan-panel:not([hidden]) .plan-item[data-id="q01"]', { timeout: 8000 });
res.afterReload = await t.evaluate(() => {
  const row = (id) => document.querySelector(`.plan-item[data-id="${id}"]`);
  return {
    q01: row('q01')?.dataset.status,
    q01liked: row('q01')?.querySelector('.plan-star')?.classList.contains('on'),
    q02: row('q02')?.dataset.status,
    q03liked: row('q03')?.querySelector('.plan-star')?.classList.contains('on'),
    c01: row('c01')?.dataset.status,
    adhoc: row('a01')?.querySelector('.plan-text')?.textContent,
    btn: document.querySelector('.plan-btn')?.textContent,
    keys: Object.keys(localStorage).filter((k) => k.startsWith('kwd.plan')).sort(),
  };
});

// 학생 쪽에는 계획이 하나도 없다: 화면·판 문서(Yjs)·저장소
res.studentLeak = await s.evaluate((texts) => {
  const doc = JSON.stringify(window.__kwd.store.doc.toJSON());
  const body = document.body.innerText;
  return { inDoc: texts.filter((x) => doc.includes(x)), inPage: texts.filter((x) => body.includes(x)), panels: document.querySelectorAll('.plan-panel, .plan-btn, .plan-review').length, storage: Object.keys(localStorage).filter((k) => k.startsWith('kwd.plan')) };
}, PLAN_TEXTS);
res.teacherDocLeak = await t.evaluate((texts) => {
  const doc = JSON.stringify(window.__kwd.store.doc.toJSON());
  return texts.filter((x) => doc.includes(x));
}, PLAN_TEXTS);

// 수업 뒤 검토
await t.click('.plan-review-btn');
await t.waitForSelector('.plan-review .pr-row');
res.reviewRows = await t.locator('.plan-review .pr-row').evaluateAll((els) => els.map((e) => e.dataset.id));
res.reviewLiked = await t.locator('.plan-review .pr-liked li').allInnerTexts();
await t.click('.pr-row[data-id="q02"] .pr-choice[data-code="not_good"]');
await t.click('.pr-row[data-id="q02"] .pr-chip[data-why="too_hard"]');
await t.click('.pr-row[data-id="q02"] .pr-chip[data-why="other"]');
await t.fill('.pr-row[data-id="q02"] .pr-note', '질문이 길었음');
await t.press('.pr-row[data-id="q02"] .pr-note', 'Tab');
await t.click('.pr-row[data-id="q04"] .pr-choice[data-code="good_no_time"]');
await t.click('.pr-row[data-id="x01"] .pr-choice[data-code="not_good"]');
await t.click('.pr-row[data-id="x01"] .pr-chip[data-why="not_interesting"]');
await t.waitForTimeout(300);
await t.evaluate(() => document.querySelector('.pr-card').scrollTo(0, 0));
await shot(t, '3-after-lesson-review.png');
const [dl] = await Promise.all([t.waitForEvent('download'), t.click('.pr-dl')]);
res.reviewName = dl.suggestedFilename();
const review = JSON.parse(fs.readFileSync(await dl.path(), 'utf8'));
const by = Object.fromEntries(review.items.map((x) => [x.id, x]));
res.review = { schema: review.schema, phase: review.phase, lesson: review.plan.lesson, counts: review.counts, q01: by.q01, q02: by.q02, q04: by.q04, x01: by.x01, a01: by.a01, q03: by.q03 };
// 검토를 닫았다 다시 열어도 고른 것이 남는다 (이 기기)
await t.click('.pr-close');
await t.reload();
await t.waitForSelector('.plan-panel:not([hidden]) .plan-review-btn');
await t.click('.plan-review-btn');
await t.waitForSelector('.pr-row[data-id="q02"] .pr-choice.on');
res.reviewKept = await t.locator('.pr-row[data-id="q02"] .pr-chip.on').evaluateAll((els) => els.map((e) => e.dataset.why));
await ctxT.close();
await ctxS.close();

// ---------- B. KWD 폴더(가짜) 수업: 녹화 끝 → 녹화 폴더에 _rec.json 옆 _plan_review.json ----------
{
  const p2 = (n) => String(n).padStart(2, '0');
  const d = new Date();
  const today = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  const ctx = await b.newContext({ viewport: { width: 1366, height: 860 }, permissions: ['camera', 'microphone'], acceptDownloads: true });
  const p = await ctx.newPage();
  watch('F', p);
  await p.goto(`${BASE}/#/`);
  await p.waitForSelector('.home');
  // folder-fixture.mjs 의 writeOpfs 와 같되, 이 PC 파일 시스템이 거절하는 이름(리눅스 크롬 OPFS: '#3_수업안.md' 꼴)은 건너뛴다
  res.fixtureSkipped = await p.evaluate(async (files) => {
    const root = await navigator.storage.getDirectory();
    try {
      await root.removeEntry('kwdwork', { recursive: true });
    } catch {}
    const work = await root.getDirectoryHandle('kwdwork', { create: true });
    let skipped = 0;
    for (const [fp, text] of Object.entries(files)) {
      const parts = fp.split('/');
      try {
        let d = work;
        for (const seg of parts.slice(0, -1)) d = await d.getDirectoryHandle(seg, { create: true });
        const w = await (await d.getFileHandle(parts[parts.length - 1], { create: true })).createWritable();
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
  await p.click('.plan-btn');
  await p.setInputFiles('.plan-drop input[type=file]', planFile);
  await p.waitForSelector('.plan-item[data-id="q01"]');
  await p.click('.plan-item[data-id="q01"] .plan-cb');
  await p.click('.lesson-btn');
  await p.waitForFunction(() => document.querySelector('.lesson-btn')?.classList.contains('rec'), null, { timeout: 10000 });
  await p.click('.plan-item[data-id="q02"] .plan-doing'); // 녹화 중에도 계획 칸이 그대로 눌린다
  await p.waitForTimeout(7000);
  await p.click('.lesson-btn');
  await p.click('.lesson-btn');
  await p.waitForFunction(() => !document.querySelector('.lesson-btn')?.classList.contains('rec'), null, { timeout: 15000 });
  await p.waitForTimeout(1500);
  // 수업 녹화 폴더 = 학생 폴더 아래에서 _rec.json 이 든 폴더 (보통 녹화/<수업 시각>/, 이 PC 리눅스 OPFS 는 '녹화' 이름을 거절해 <수업 시각>/ 로 감)
  const readTree = () =>
    p.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const sl = await (await root.getDirectoryHandle('kwdwork')).getDirectoryHandle('Student_Lessons');
      const out = {};
      const walk = async (d, at, depth) => {
        const files = {};
        for await (const [n, hd] of d.entries()) {
          if (hd.kind === 'directory') {
            if (depth < 3) await walk(hd, at + '/' + n, depth + 1);
          } else files[n] = hd;
        }
        if (!Object.keys(files).some((n) => n.endsWith('_rec.json'))) return;
        const o = {};
        for (const [n, fh] of Object.entries(files)) {
          const f = await fh.getFile();
          o[n] = n.endsWith('_plan_review.json') ? JSON.parse(await f.text()) : f.size;
        }
        out[at] = o;
      };
      await walk(sl, '', 0);
      return out;
    });
  const tree = await readTree();
  const dir = Object.values(tree)[0] || {};
  const names = Object.keys(dir);
  const side = names.find((n) => n.endsWith('_plan_review.json'));
  const recj = names.find((n) => n.endsWith('_rec.json'));
  res.folder = {
    webm: names.filter((n) => n.endsWith('.webm')).length,
    rec: !!recj,
    bundle: names.some((n) => n.endsWith('.kwd.zip')),
    sidecar: side || null,
    sameStem: !!(side && recj && side.replace('_plan_review.json', '') === recj.replace('_rec.json', '')),
    phase: side ? dir[side].phase : null,
    q01: side ? dir[side].items.find((x) => x.id === 'q01').status : null,
    q02: side ? dir[side].items.find((x) => x.id === 'q02').status : null,
  };
  // 수업 뒤 검토를 내려받으면 같은 자리 사본도 검토를 마친 것으로 바뀐다
  await p.click('.plan-review-btn');
  await p.click('.pr-row[data-id="q03"] .pr-choice[data-code="good_no_time"]');
  await Promise.all([p.waitForEvent('download'), p.click('.pr-dl')]);
  await p.waitForTimeout(800);
  const tree2 = await readTree();
  const dir2 = Object.values(tree2)[0] || {};
  res.folder.after = side ? { phase: dir2[side].phase, q03: dir2[side].items.find((x) => x.id === 'q03').skip } : null;
  await ctx.close();
}

res.errs = errs;
console.log(JSON.stringify(res, null, 1));
await b.close();
