// 12/02 카메라만 보기 · 수업 계획 칸 · 수업 뒤 검토 (두 기기, 이 PC 동기 서버). 실행 전 준비는 playwright.config.ts 와 같다.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';

test.describe('12/02: 카메라만 보기 · 수업 계획 칸 · 수업 뒤 검토', () => {
  test.describe.configure({ timeout: 240_000 });
  test('선생님 단추 하나로 두 화면 모두 카메라만 ↔ 판(판은 뒤에서 동기), 계획 체크는 새로고침 뒤에도 그대로·학생에게 0, 검토 내려받기, 녹화 폴더에 _plan_review.json', () => {
    const out = execFileSync('node', ['scripts/t1202-copilot.mjs'], { encoding: 'utf8', env: { ...process.env, OUT: 'test-results/t1202' } });
    const r = JSON.parse(out.slice(out.indexOf('{\n')));
    expect(r.errs).toEqual([]);
    expect(r.fixtureSkipped).toBeLessThanOrEqual(3); // 리눅스 OPFS 가 거절하는 시험 자료 이름만 건너뜀
    // 카메라만 보기
    expect(r.camBtnBeforeCall).toBe(false);
    expect(r.studentHasPlanBtn).toBe(0);
    expect(r.camBtnLabel).toBe('카메라만');
    expect(r.camOnly).toMatchObject({ teacherLabel: '판 보기', studentBig: 1, studentToolbarHidden: true, teacherToolbarHidden: true, stageStillThere: true, dockClearOfPanel: true, boardSynced: true });
    expect(r.camOnly.remoteBig).toBeGreaterThan(250);
    expect(r.dockBtnSays).toBe(1); // 카메라 칸 안 단추도 같은 값을 본다
    expect(r.backToBoard).toEqual({ student: 0, teacher: 0, label: '카메라만', toolbarsBack: true }); // 도구 줄은 카메라만 보기 전 그대로
    expect(r.viewEvents).toEqual(['cams:top', 'board:top']);
    // 계획 칸
    expect(r.expanded).toContain('누구하고 같이 했어요?');
    expect(r.btnCount).toBe('계획 2/10');
    expect(r.overlap).toEqual({ dock: false, top: false, toolbar: false, zoom: false });
    expect(r.afterReload).toMatchObject({ q01: 'done', q01liked: true, q02: 'doing', q03liked: true, c01: 'done', adhoc: '수업 중에 나온 여행 이야기', btn: '계획 2/10' });
    expect(r.afterReload.keys).toHaveLength(2); // 판 → 수업 연결 하나 + 수업 계획 하나 (선생님 브라우저에만)
    expect(r.afterReload.keys[0]).toMatch(/^kwd\.plan\.board:cp/);
    expect(r.afterReload.keys[1]).toBe('kwd.plan.v1:S000:2026-12-02');
    expect(r.studentLeak).toEqual({ inDoc: [], inPage: [], panels: 0, storage: [] });
    expect(r.teacherDocLeak).toEqual([]);
    // 수업 뒤 검토
    expect(r.reviewRows).toEqual(['q02', 'q03', 'q04', 'm01', 'c02', 'x01', 'C1', 'a01']);
    expect(r.reviewLiked).toEqual(['질문 · 주말에 뭐 했어요?']);
    expect(r.reviewName).toBe('S000 2026-12-02_plan_review.json');
    expect(r.review.schema).toBe('kwd-plan-review/v1');
    expect(r.review.phase).toBe('review');
    expect(r.review.lesson.student).toBe('S000');
    expect(r.review.counts).toEqual({ total: 10, done: 2, doing: 1, todo: 7, liked: 2, adhoc: 1 });
    expect(r.review.q01).toMatchObject({ status: 'done', liked: true, skip: null });
    expect(r.review.q01.t_done).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(r.review.q02).toMatchObject({ status: 'doing', skip: { code: 'not_good', why: ['too_hard', 'other'], note: '질문이 길었음' } });
    expect(r.review.q04.skip).toEqual({ code: 'good_no_time', why: [], note: '' });
    expect(r.review.x01.skip).toEqual({ code: 'not_good', why: ['not_interesting'], note: '' });
    expect(r.review.q03).toMatchObject({ liked: true, skip: null });
    expect(r.review.a01).toMatchObject({ kind: 'adhoc', origin: 'adhoc' });
    expect(r.reviewKept).toEqual(['too_hard', 'other']);
    // 녹화 폴더: 녹화 4줄 + _rec.json + 판 기록은 그대로, 옆에 _plan_review.json
    expect(r.folder).toMatchObject({ webm: 4, rec: true, bundle: true, sameStem: true, phase: 'lesson_end', q01: 'done', q02: 'doing' });
    expect(r.folder.after).toEqual({ phase: 'review', q03: { code: 'good_no_time', why: [], note: '' } });
  });
});
