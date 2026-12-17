import { test, expect, type Browser, type Page } from '@playwright/test';

// 펜 도구에서 학습지(웹 자료) 단추 짧게 누르기 = 단추가 눌림, 끌기 = 펜 자국 (T083c) — 세 화면 크기에서.
// 같은 판에서 한 손가락 선이 닿은 점에 그려지고, 두 손가락 핀치는 확대만 하고 선을 남기지 않는지도 본다.
// 로컬 빈 판만 쓴다. script.google.com / script.googleusercontent.com 은 가짜 답으로 막고, 한 번도 부르지 않는지 확인한다.

type Kwd = {
  vp: { view: { s: number; x: number; y: number }; set(v: { s: number; x: number; y: number }): void; toWorld(x: number, y: number): [number, number] };
  pages(): Array<{ id: string }>;
  boxes(): Array<{ id: string; x: number; y: number }>;
  objs(page: string): Array<{ id: string; type: string }>;
  store: { ink(id: string): { length: number; toArray(): Array<{ pts: number[] }> } };
  placeHtml(html: string, name: string): unknown;
  setTool(t: string): void;
};
const K = 'window.__kwd';
const WS_HTML =
  '<body style="margin:0"><button id="b" style="position:absolute;left:40px;top:40px;width:120px;height:60px" onclick="this.textContent=\'눌림\'">누르기</button></body>';

async function open(browser: Browser, viewport: { width: number; height: number }, id: string) {
  const ctx = await browser.newContext({ viewport, hasTouch: true, isMobile: viewport.width < 800 });
  const page = await ctx.newPage();
  const hits: string[] = [];
  const errs: string[] = [];
  await page.route(/script\.google(usercontent)?\.com/, (r) => {
    hits.push(r.request().url());
    return r.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  page.on('pageerror', (e) => errs.push(String(e)));
  await page.addInitScript(() => {
    try {
      localStorage.setItem('kwd.boardHint', '1');
      localStorage.removeItem('kwd.boardView');
      localStorage.removeItem('kwd.pen.teacher');
    } catch {
      /* 학습지 안쪽 창(sandbox)에서는 저장소를 못 쓴다 — 판 쪽만 맞추면 된다 */
    }
  });
  await page.goto(`/#/b/${id}?r=t&st=1`);
  await page.waitForSelector('.board-doc');
  await page.waitForFunction(`!!(${K} && ${K}.vp && ${K}.vp.view)`);
  await page.waitForTimeout(300);
  return { ctx, page, hits, errs };
}

const scale = (page: Page) => page.evaluate(() => (window as unknown as { __kwd: Kwd }).__kwd.vp.view.s);

// 판 쪽 필기 + 학습지 위 필기 (어느 쪽에 남든 자국 하나)
const inkN = (page: Page) =>
  page.evaluate(() => {
    const k = (window as unknown as { __kwd: Kwd }).__kwd;
    const pid = k.pages()[0].id;
    const o = k.objs(pid).find((x) => x.type === 'html');
    return k.store.ink(pid).length + (o ? k.store.ink(`ws:${o.id}:1`).length : 0);
  });

// 마지막 판 필기의 첫 점이 닿은 화면 점에서 얼마나 떨어졌는지 (세상 좌표 px)
const lastStrokeOff = (page: Page, x: number, y: number) =>
  page.evaluate(({ x, y }) => {
    const k = (window as unknown as { __kwd: Kwd }).__kwd;
    const box = k.boxes()[0];
    const arr = k.store.ink(box.id).toArray();
    const s = arr[arr.length - 1];
    const [wx, wy] = k.vp.toWorld(x, y);
    return Math.hypot(s.pts[0] - (wx - box.x), s.pts[1] - (wy - box.y));
  }, { x, y });

async function touch(page: Page) {
  const c = await page.context().newCDPSession(page);
  const send = (type: string, pts: Array<[number, number]>) =>
    c.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], i) => ({ x, y, id: i })) });
  return { send, done: () => c.detach() };
}

async function pen(page: Page, pts: Array<[number, number]>) {
  const c = await page.context().newCDPSession(page);
  const send = (type: string, x: number, y: number, buttons: number) =>
    c.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1, pointerType: 'pen', force: 0.4 });
  await send('mousePressed', pts[0][0], pts[0][1], 1);
  for (const [x, y] of pts.slice(1)) await send('mouseMoved', x, y, 1);
  const last = pts[pts.length - 1];
  await send('mouseReleased', last[0], last[1], 0);
  await c.detach();
}

// 학습지를 놓고 펜 도구로 돌아온 뒤, 단추가 화면 안에 오게 판을 옮긴다(배율은 그대로). 돌려주는 값 = 단추 가운데·단추 아래 빈 곳의 화면 좌표
async function placeWorksheet(page: Page) {
  await page.evaluate((h) => (window as unknown as { __kwd: Kwd }).__kwd.placeHtml(h, '탭 시험'), WS_HTML);
  await expect(page.locator('.obj-frame')).toHaveCount(1);
  await page.evaluate(() => {
    const k = (window as unknown as { __kwd: Kwd }).__kwd;
    k.setTool('pen'); // 자료를 놓으면 선택 도구로 바뀐다 → 다시 펜
    const r = document.querySelector('.obj-frame')!.getBoundingClientRect();
    const v = k.vp.view;
    k.vp.set({ s: v.s, x: v.x - (r.left - 24), y: v.y - (r.top - 150) });
  });
  await page.waitForTimeout(250);
  return page.evaluate(() => {
    const f = document.querySelector<HTMLIFrameElement>('.obj-frame')!;
    const r = f.getBoundingClientRect();
    const k = r.width / (f.offsetWidth || r.width);
    return { tap: [r.left + 100 * k, r.top + 70 * k] as [number, number], below: [r.left + 40 * k, r.top + 200 * k] as [number, number], k };
  });
}

async function checks(browser: Browser, viewport: { width: number; height: number }, id: string) {
  const { ctx, page, hits, errs } = await open(browser, viewport, id);
  await page.evaluate(() => (window as unknown as { __kwd: Kwd }).__kwd.setTool('pen'));

  // 1) 한 손가락 선: 닿은 점에서 시작한다 (펜을 쓰기 전)
  const fx = Math.min(viewport.width / 2, 200);
  const n0 = await inkN(page);
  const one = await touch(page);
  await one.send('touchStart', [[fx, 400]]);
  await one.send('touchMove', [[fx + 40, 415]]);
  await one.send('touchMove', [[fx + 80, 430]]);
  await one.send('touchEnd', []);
  await one.done();
  await expect.poll(() => inkN(page)).toBe(n0 + 1);
  expect(await lastStrokeOff(page, fx, 400)).toBeLessThan(12);

  // 2) 두 손가락 핀치: 배율만 바뀌고 선은 안 생긴다
  const s0 = await scale(page);
  const n1 = await inkN(page);
  const cx = viewport.width / 2;
  const two = await touch(page);
  await two.send('touchStart', [[cx - 40, 420], [cx + 40, 420]]);
  for (let i = 1; i <= 6; i++) await two.send('touchMove', [[cx - 40 - i * 10, 420], [cx + 40 + i * 10, 420]]);
  await two.send('touchEnd', []);
  await two.done();
  await page.waitForTimeout(120);
  expect(await inkN(page)).toBe(n1);
  expect(Math.abs((await scale(page)) - s0)).toBeGreaterThan(0.02);

  // 3) 펜으로 학습지 단추를 짧게 누르면 눌리고, 점은 안 찍힌다
  const w = await placeWorksheet(page);
  const n2 = await inkN(page);
  await pen(page, [w.tap]);
  await expect(page.frameLocator('.obj-frame').locator('#b')).toHaveText('눌림');
  expect(await inkN(page)).toBe(n2);

  // 4) 펜으로 끌면 자국이 남는다
  await pen(page, Array.from({ length: 8 }, (_, i) => [w.below[0] + i * 12, w.below[1]] as [number, number]));
  await expect.poll(() => inkN(page)).toBe(n2 + 1);

  expect(errs).toEqual([]);
  expect(hits).toEqual([]);
  return { ctx, page };
}

test.describe('펜 탭·한 손가락 선·핀치 (세 화면)', () => {
  test.describe.configure({ timeout: 90_000 });

  test('390×844 터치', async ({ browser }) => {
    const { ctx } = await checks(browser, { width: 390, height: 844 }, 'pentap390' + Date.now());
    await ctx.close();
  });

  test('768×1024', async ({ browser }) => {
    const { ctx } = await checks(browser, { width: 768, height: 1024 }, 'pentap768' + Date.now());
    await ctx.close();
  });

  test('데스크톱 1280×800', async ({ browser }) => {
    const { ctx } = await checks(browser, { width: 1280, height: 800 }, 'pentap1280' + Date.now());
    await ctx.close();
  });

  test('학습지가 준비되기 전의 펜 탭은 버려지지 않고, 준비되면 넘어간다', async ({ browser }) => {
    const { ctx, page, errs } = await open(browser, { width: 1280, height: 800 }, 'pentapearly' + Date.now());
    await page.evaluate(() => (window as unknown as { __kwd: Kwd }).__kwd.setTool('pen'));
    const w = await placeWorksheet(page);
    await expect(page.locator('.obj-frame')).toHaveAttribute('data-kwd-ready', '1');
    // 아직 준비 전인 상태로 되돌린 뒤 누른다 → 자료에 바로 가지 않고 적어 둔다
    await page.evaluate(() => (document.querySelector<HTMLIFrameElement>('.obj-frame')!.dataset.kwdReady = '0'));
    await pen(page, [w.tap]);
    await page.waitForTimeout(300);
    await expect(page.frameLocator('.obj-frame').locator('#b')).toHaveText('누르기');
    expect(await page.evaluate(() => !!document.querySelector<HTMLIFrameElement>('.obj-frame')!.dataset.kwdTap)).toBe(true);
    // 자료가 (다시) 열려 준비됐다고 알리면 그때 넘어간다
    await page.evaluate(() => {
      const f = document.querySelector<HTMLIFrameElement>('.obj-frame')!;
      f.srcdoc = f.srcdoc;
    });
    await expect(page.frameLocator('.obj-frame').locator('#b')).toHaveText('눌림');
    await expect(page.locator('.obj-frame')).toHaveAttribute('data-kwd-ready', '1');
    expect(await page.evaluate(() => document.querySelector<HTMLIFrameElement>('.obj-frame')!.dataset.kwdTap)).toBeUndefined();
    expect(errs).toEqual([]);
    await ctx.close();
  });
});
