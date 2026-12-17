import { test, expect, type Browser, type Page } from '@playwright/test';

// 판의 펜·핀치·폭 맞춤. 로컬 빈 판과 체험 판만 쓰고, 실제 서버는 부르지 않는다.
async function prep(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('kwd.boardHint', '1');
    localStorage.removeItem('kwd.boardView');
    localStorage.removeItem('kwd.pen.teacher');
  });
}

async function openEmpty(page: Page, id: string) {
  await page.goto(`/#/b/${id}?r=t&st=1`);
  await page.waitForSelector('.board-doc');
  await page.waitForFunction(() => !!(window as unknown as { __kwd?: { vp?: { view?: { s: number } } } }).__kwd?.vp?.view);
  await page.waitForTimeout(200);
}

async function scale(page: Page) {
  return page.evaluate(() => (window as unknown as { __kwd: { vp: { view: { s: number; y: number } } } }).__kwd.vp.view.s);
}

async function inkCount(page: Page) {
  return page.evaluate(() => {
    const k = (window as unknown as { __kwd: { pages(): Array<{ id: string }>; store: { doc: { getArray(n: string): { length: number } } } } }).__kwd;
    return k.store.doc.getArray('ink:' + k.pages()[0].id).length;
  });
}

async function touchSession(page: Page) {
  const c = await page.context().newCDPSession(page);
  const send = (type: string, pts: Array<[number, number]>) =>
    c.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: pts.map(([x, y], i) => ({ x, y, id: i })),
    });
  return { send, done: () => c.detach() };
}

async function touchStroke(page: Page, x: number, y: number, x2: number, y2: number) {
  const t = await touchSession(page);
  await t.send('touchStart', [[x, y]]);
  await t.send('touchMove', [[(x + x2) / 2, (y + y2) / 2]]);
  await t.send('touchMove', [[x2, y2]]);
  await t.send('touchEnd', []);
  await t.done();
}

async function penStroke(page: Page, x: number, y: number, x2: number, y2: number) {
  const c = await page.context().newCDPSession(page);
  const send = (type: string, px: number, py: number, buttons: number) =>
    c.send('Input.dispatchMouseEvent', {
      type,
      x: px,
      y: py,
      button: 'left',
      buttons,
      clickCount: 1,
      pointerType: 'pen',
      force: 0.4,
    });
  await send('mousePressed', x, y, 1);
  await send('mouseMoved', (x + x2) / 2, (y + y2) / 2, 1);
  await send('mouseMoved', x2, y2, 1);
  await send('mouseReleased', x2, y2, 0);
  await c.detach();
}

async function pointDelta(page: Page, x: number, y: number) {
  return page.evaluate(({ x, y }) => {
    const k = (window as unknown as {
      __kwd: {
        boxes(): Array<{ id: string; x: number; y: number }>;
        vp: { toWorld(sx: number, sy: number): [number, number] };
        store: { doc: { getArray(n: string): { toArray(): Array<{ pts: number[] }> } } };
      };
    }).__kwd;
    const box = k.boxes()[0];
    const arr = k.store.doc.getArray('ink:' + box.id).toArray();
    const s = arr[arr.length - 1];
    const [wx, wy] = k.vp.toWorld(x, y);
    return { dx: s.pts[0] - (wx - box.x), dy: s.pts[1] - (wy - box.y), n: s.pts.length };
  }, { x, y });
}

async function tapZoom(page: Page) {
  const box = await page.locator('.zoom .pct').boundingBox();
  if (!box) throw new Error('폭 맞춤 단추를 찾지 못했어요');
  const t = await touchSession(page);
  await t.send('touchStart', [[box.x + box.width / 2, box.y + box.height / 2]]);
  await t.send('touchEnd', []);
  await t.done();
}

async function drawChecks(page: Page) {
  const s0 = await scale(page);
  await page.locator('.zoom .pct').tap();
  await page.waitForTimeout(280);
  const s1 = await scale(page);
  expect(Math.abs(s1 - s0)).toBeGreaterThan(0.08);
  await expect(page.locator('.zoom .pct')).toContainText('%');

  await page.locator('.pen-slot').first().tap();
  await touchStroke(page, 70, 360, 180, 390);
  const d1 = await pointDelta(page, 70, 360);
  expect(d1.n).toBeGreaterThan(3);
  expect(Math.hypot(d1.dx, d1.dy)).toBeLessThan(12);

  await tapZoom(page);
  await page.waitForTimeout(280);
  const s2 = await scale(page);
  expect(Math.abs(s2 - s1)).toBeGreaterThan(0.08);

  const before = await inkCount(page);
  await touchStroke(page, 90, 480, 210, 500);
  const d2 = await pointDelta(page, 90, 480);
  expect(Math.hypot(d2.dx, d2.dy)).toBeLessThan(12);
  expect(await inkCount(page)).toBe(before + 1);

  const n = await inkCount(page);
  await penStroke(page, 120, 560, 240, 580);
  const d3 = await pointDelta(page, 120, 560);
  expect(Math.hypot(d3.dx, d3.dy)).toBeLessThan(12);
  expect(await inkCount(page)).toBe(n + 1);

  const pinched = await scale(page);
  const n2 = await inkCount(page);
  const pinch = await touchSession(page);
  await pinch.send('touchStart', [[140, 400], [240, 400]]);
  for (let i = 1; i <= 6; i++) await pinch.send('touchMove', [[140 - i * 12, 400], [240 + i * 12, 400]]);
  await pinch.send('touchEnd', []);
  await pinch.done();
  await page.waitForTimeout(80);
  expect(await inkCount(page)).toBe(n2);
  expect(Math.abs((await scale(page)) - pinched)).toBeGreaterThan(0.02);

  const y0 = await page.evaluate(() => (window as unknown as { __kwd: { vp: { view: { y: number } } } }).__kwd.vp.view.y);
  const n3 = await inkCount(page);
  const pan = await touchSession(page);
  await pan.send('touchStart', [[200, 500]]);
  for (let i = 1; i <= 6; i++) await pan.send('touchMove', [[200, 500 - i * 18]]);
  await pan.send('touchEnd', []);
  await pan.done();
  const y1 = await page.evaluate(() => (window as unknown as { __kwd: { vp: { view: { y: number } } } }).__kwd.vp.view.y);
  expect(await inkCount(page)).toBe(n3);
  expect(Math.abs(y1 - y0)).toBeGreaterThan(20);
}

test.describe('폰 첫 배율과 폭 맞춤', () => {
  test.describe.configure({ timeout: 120_000 });

  test('390 폰: 처음 배율은 글 너비이고, 폭 맞춤을 누르면 바뀌며, 펜·핀치·이동이 된다', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    await prep(page);
    const hits: string[] = [];
    page.on('request', (r) => {
      if (/script\.google\.com/.test(r.url())) hits.push(r.url());
    });
    await openEmpty(page, 'phzoom1');
    const s = await scale(page);
    expect(s).toBeGreaterThan(0.4);
    expect(s).toBeLessThan(0.6);
    const hit = await page.evaluate(() => {
      const b = document.querySelector('.zoom .pct')!.getBoundingClientRect();
      const top = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      return { w: b.width, h: b.height, ok: !!top?.closest('.zoom') };
    });
    expect(hit.w).toBeGreaterThanOrEqual(44);
    expect(hit.h).toBeGreaterThanOrEqual(44);
    expect(hit.ok).toBe(true);
    await expect(page.locator('.zoom .pct')).toContainText('%');
    await drawChecks(page);

    const meta = await page.locator('meta[name="viewport"]').getAttribute('content');
    expect(meta).toContain('width=device-width');
    expect(meta).not.toContain('maximum-scale');
    expect(meta).not.toContain('user-scalable');
    const touchAction = await page.evaluate(() => ({
      stage: getComputedStyle(document.querySelector('.stage')!).touchAction,
      home: document.querySelector('.home') ? getComputedStyle(document.querySelector('.home')!).touchAction : 'n/a',
    }));
    expect(touchAction.stage).toBe('none');
    expect(hits).toEqual([]);
    await ctx.close();
  });

  test('390 폰 체험 판은 전체를 25%로 축소하지 않는다', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    await prep(page);
    const d = new Date();
    d.setHours(14, 0, 0, 0);
    await page.clock.install({ time: d });
    await page.goto('/#/demo');
    await page.click('.demo-card.main');
    await page.waitForSelector('.th-item');
    await page.locator('.th-item', { hasText: 'Mina' }).locator('.th-acts .primary').click();
    await page.waitForFunction(() => (window as unknown as { __kwd?: { store?: { meta?: { get(k: string): unknown } } } }).__kwd?.store?.meta?.get('demoReady'), null, { timeout: 40_000 });
    await page.waitForTimeout(400);
    const s = await scale(page);
    expect(s).toBeGreaterThan(0.4);
    expect(s).toBeLessThan(0.6);
    const before = s;
    await page.locator('.zoom .pct').tap();
    await page.waitForTimeout(280);
    expect(Math.abs((await scale(page)) - before)).toBeGreaterThan(0.2);
    await ctx.close();
  });

  test('태블릿 768과 데스크톱에서도 폭 맞춤이 눌린다', async ({ browser }) => {
    await checkFit(browser, { width: 768, height: 1024 }, true, 'tabzoom1');
    await checkDesktop(browser);
  });
});

async function checkFit(browser: Browser, viewport: { width: number; height: number }, touch: boolean, id: string) {
  const ctx = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch && viewport.width < 800 });
  const page = await ctx.newPage();
  await prep(page);
  await openEmpty(page, id);
  const s = await scale(page);
  const expectFit = Math.min(1, (viewport.width - (viewport.width > 900 ? 140 : 16)) / 820);
  expect(Math.abs(s - expectFit)).toBeLessThan(0.04);
  if (expectFit < 0.98) {
    await page.locator('.zoom .pct').tap();
    await page.waitForTimeout(280);
    expect(await scale(page)).toBeGreaterThan(s + 0.05);
  }
  await page.locator('.pen-slot').first().tap();
  await touchStroke(page, viewport.width / 2, 400, viewport.width / 2 + 80, 430);
  const d = await pointDelta(page, viewport.width / 2, 400);
  expect(Math.hypot(d.dx, d.dy)).toBeLessThan(12);
  await ctx.close();
}

async function checkDesktop(browser: Browser) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  await prep(page);
  await openEmpty(page, 'deskzoom1');
  await expect(page.locator('.zoom .pct')).toHaveText('100%');
  await page.locator('.zoom .zb').first().click();
  await page.waitForTimeout(100);
  const zoomed = await scale(page);
  expect(zoomed).toBeLessThan(0.95);
  await page.locator('.zoom .pct').click();
  await page.waitForTimeout(280);
  expect(await scale(page)).toBeGreaterThan(0.98);
  await page.locator('.pen-slot').first().click();
  await page.mouse.move(400, 400);
  await page.mouse.down();
  await page.mouse.move(480, 430);
  await page.mouse.up();
  const d = await pointDelta(page, 400, 400);
  expect(Math.hypot(d.dx, d.dy)).toBeLessThan(12);
  await ctx.close();
}
