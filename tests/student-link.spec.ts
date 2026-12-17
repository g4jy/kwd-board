import { test, expect, type Page } from '@playwright/test';

// 체험용 가짜 학생만 연다. 실제 학생 열쇠·Apps Script 서버는 부르지 않는다.
async function enterDemo(page: Page) {
  const d = new Date();
  d.setHours(14, 0, 0, 0);
  await page.clock.install({ time: d });
  await page.goto('/#/demo');
  await page.waitForSelector('.demo-card.main');
  await page.click('.demo-card.main');
  await page.waitForSelector('.th-item');
}

async function openLesson(page: Page, name: string) {
  const item = page.locator('.th-item', { hasText: name }).first();
  await item.locator('.th-name').click();
  await expect(item.locator('.th-card')).toBeVisible();
  const brief = ((await item.innerText()) + ' ' + (await item.locator('.th-card').innerText())).replace(/\s+/g, ' ');
  await item.locator('button', { hasText: '수업판 열기' }).click();
  await page.waitForSelector('.board-doc');
  await page.waitForFunction(() => !!(window as unknown as { __kwd?: unknown }).__kwd);
  return brief;
}

async function panelText(page: Page, tab: string) {
  if ((await page.locator('.mem-panel').count()) === 0) await page.click('.mem-btn');
  await page.waitForSelector('.mem-panel .mp-name');
  const name = (await page.locator('.mp-name').innerText()).trim();
  const btn = page.locator(`.mem-panel .mp-tab[data-tab="${tab}"]`);
  if (await btn.count()) await btn.click();
  await page.waitForTimeout(200);
  const body = ((await page.locator('.mp-body').innerText().catch(() => '')) || '').replace(/\s+/g, ' ');
  return { name, body, chip: ((await page.locator('.chip-main').innerText()) || '').trim() };
}

test.describe('학생 ↔ 판', () => {
  test.describe.configure({ timeout: 120_000 });

  test('목록·브리핑·판·패널·과제가 연 학생의 것이고, 바꿔도 이전 학생 자료가 안 남는다', async ({ page }) => {
    const hits: string[] = [];
    page.on('request', (r) => {
      const u = r.url();
      if (/script\.google\.com|script\.googleusercontent\.com/.test(u)) hits.push(u);
    });
    await enterDemo(page);

    const minaBrief = await openLesson(page, 'Mina');
    expect(minaBrief).toContain('Mina');
    expect(minaBrief).toContain('01');
    expect(minaBrief).toContain('비쌌지만');
    expect(minaBrief).not.toContain('Trial Lesson Prep');
    expect(page.url()).toContain('s9000001');

    const mina = await panelText(page, 'today');
    expect(mina.chip).toContain('Mina');
    expect(mina.name).toContain('Mina');
    expect(mina.body).not.toContain('Trial Lesson Prep');
    const minaHw = await panelText(page, 'hw');
    expect(minaHw.body).not.toContain('Trial Lesson Prep');
    const minaMap = await page.evaluate(() => {
      const id = (location.hash.match(/#\/b\/([^?]+)/) || [])[1] || '';
      const map = JSON.parse(localStorage.getItem('kwd.boardFolder') || '{}') as Record<string, string>;
      const student = (window as unknown as { __kwd: { store: { meta: { get(k: string): unknown } } } }).__kwd.store.meta.get('student');
      return { id, folder: map[id] || '', student };
    });
    expect(minaMap.folder).toContain('Mina K');
    expect(String(minaMap.student)).toContain('9000001');

    await page.reload();
    await page.waitForSelector('.chip-main');
    await expect(page.locator('.chip-main')).toContainText('Mina');
    const reloaded = await panelText(page, 'today');
    expect(reloaded.name).toContain('Mina');
    expect(reloaded.body).not.toContain('Trial Lesson Prep');

    await page.click('.back-btn');
    await page.waitForSelector('.th-item');
    const tomBrief = await openLesson(page, 'Tom');
    expect(tomBrief).toContain('Tom');
    expect(tomBrief).not.toContain('비쌌지만');
    expect(page.url()).toContain('pdemo');
    const tom = await panelText(page, 'today');
    expect(tom.chip).toContain('Tom');
    expect(tom.name).toContain('Tom');
    expect(tom.name).not.toContain('Mina');
    expect(tom.body).toContain('여행');
    expect(tom.body).not.toContain('비쌌지만');
    expect(tom.body).not.toContain('추석');
    const tomMap = await page.evaluate(() => {
      const id = (location.hash.match(/#\/b\/([^?]+)/) || [])[1] || '';
      const map = JSON.parse(localStorage.getItem('kwd.boardFolder') || '{}') as Record<string, string>;
      return map[id] || '';
    });
    expect(tomMap).toContain('Tom');
    expect(tomMap).not.toContain('Mina');
    const tomStudent = await page.evaluate(() => String((window as unknown as { __kwd: { store: { meta: { get(k: string): unknown } } } }).__kwd.store.meta.get('student') || ''));
    expect(tomStudent).toContain('pending-student-demo');
    expect(hits).toEqual([]);
  });
});
