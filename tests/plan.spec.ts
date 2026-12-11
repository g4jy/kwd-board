// 12/02 수업 계획(kwd-plan/v1) · 체크 저장 · 수업 뒤 검토(kwd-plan-review/v1) · 카메라만 보기 값 — 브라우저 없이 순수 로직
// 시험 자료는 모두 지어낸 것 (학생 S000, 지어낸 질문)
import { test, expect } from '@playwright/test';
import { parsePlan, PlanError, newSession, act, addAdhoc, setSkip, counts, reviewRows, likedDone, buildReview, lessonKey, reviewFileName, type PlanSession } from '../src/plan';
import { PlanStore, type KV } from '../src/planstore';
import { readView, flip, buttonLabel, CAM_VIEW_KEY } from '../src/camonly';

const SAMPLE = {
  schema: 'kwd-plan/v1',
  lesson: { student: 'S000', date: '2026-12-02', start: '20:00', no: 7, level_cap: { grammar_unit: 'U040', vocab_max: 2 } },
  items: [
    { id: 'q01', kind: 'question', text: '주말에 뭐 했어요?', follow_up: '누구하고 같이 했어요?', source: 'lesson', note: '지난 수업 이어서' },
    { id: 'q02', kind: 'question', text: '좋아하는 계절이 뭐예요?' },
    { id: 'm01', kind: 'material', text: '눈 오는 날 사진 이야기', source: 'news' },
    { id: 'c01', kind: 'chapter', text: 'U041 -고 싶어요' },
    { id: 'x01', kind: 'mistake', text: '-이에요/예요 고르기' },
    { id: 'C1', kind: 'carryover', text: '지난번에 못 한 질문 하나', unknown_field: 'dropped' },
  ],
};

class MemKV implements KV {
  m = new Map<string, string>();
  getItem(k: string) {
    return this.m.has(k) ? this.m.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
}

test.describe('12/02 수업 계획 (순수 로직)', () => {
  test('kwd-plan/v1 읽기: 맞는 파일, 문자열 JSON, 모르는 칸 버림', () => {
    const p = parsePlan(JSON.stringify(SAMPLE));
    expect(p.lesson).toEqual(SAMPLE.lesson);
    expect(p.items).toHaveLength(6);
    expect(p.items[0]).toEqual({ id: 'q01', kind: 'question', text: '주말에 뭐 했어요?', follow_up: '누구하고 같이 했어요?', source: 'lesson', note: '지난 수업 이어서' });
    expect(Object.keys(p.items[5])).toEqual(['id', 'kind', 'text']);
    expect(lessonKey(p)).toBe('S000:2026-12-02');
  });

  test('kwd-plan/v1 읽기: 틀린 파일은 한국어 한 줄로 거절', () => {
    const bad = (x: unknown) => {
      try {
        parsePlan(x);
        return 'ok';
      } catch (e) {
        expect(e).toBeInstanceOf(PlanError);
        return (e as Error).message;
      }
    };
    expect(bad('{not json')).toContain('JSON');
    expect(bad({ ...SAMPLE, schema: 'kwd-plan/v2' })).toContain('kwd-plan/v1');
    expect(bad({ ...SAMPLE, lesson: { date: '2026-12-02' } })).toContain('학생 번호');
    expect(bad({ ...SAMPLE, lesson: { student: 'S000', date: '12/02' } })).toContain('날짜');
    expect(bad({ ...SAMPLE, items: [] })).toContain('하나도');
    expect(bad({ ...SAMPLE, items: [SAMPLE.items[0], SAMPLE.items[0]] })).toContain('두 번');
    expect(bad({ ...SAMPLE, items: [{ id: 'z', kind: 'adhoc', text: 'x' }] })).toContain('종류');
    expect(bad({ ...SAMPLE, items: [{ id: 'z', kind: 'question', text: '  ' }] })).toContain('글');
  });

  test('체크: 했음·하는 중·좋음·되돌리기, 시각 기록, 수업 중 한 줄 더하기', () => {
    let s = newSession(parsePlan(SAMPLE), 'plan.json', 1000);
    s = act(s, 'q01', 'doing', 2000);
    expect(s.state.q01).toMatchObject({ status: 'doing', t_doing: 2000 });
    s = act(s, 'q01', 'done', 3000);
    expect(s.state.q01).toMatchObject({ status: 'done', t_done: 3000, t_doing: 2000 });
    s = act(s, 'q02', 'done', 3500);
    s = act(s, 'q02', 'undone', 3600);
    expect(s.state.q02).toMatchObject({ status: 'todo', t_done: null });
    s = act(s, 'm01', 'like', 4000);
    s = act(s, 'q01', 'like', 4100);
    s = act(s, 'm01', 'unlike', 4200);
    expect(s.state.m01.liked).toBe(false);
    s = act(s, 'nope', 'done', 5000); // 없는 항목은 그대로
    expect(s.state.nope).toBeUndefined();
    s = addAdhoc(s, '  학생이 꺼낸   이야기  ', 6000);
    s = addAdhoc(s, '   ', 6100); // 빈 줄은 무시
    expect(s.added).toEqual([{ id: 'a01', kind: 'adhoc', text: '학생이 꺼낸 이야기' }]);
    expect(s.added_at.a01).toBe(6000);
    expect(counts(s)).toEqual({ total: 7, done: 1, doing: 0, todo: 6, liked: 1, adhoc: 1 });
    expect(reviewRows(s).map((x) => x.id)).toEqual(['q02', 'm01', 'c01', 'x01', 'C1', 'a01']);
    expect(likedDone(s).map((x) => x.id)).toEqual(['q01']);
  });

  test('체크 저장: 이 기기 저장소에 수업마다, 판에 다시 들어오면 그대로 (새로고침)', () => {
    const kv = new MemKV();
    const st = new PlanStore(kv);
    let s = newSession(parsePlan(SAMPLE), 'plan.json', 1000);
    s = act(s, 'q01', 'done', 2000);
    s = act(s, 'c01', 'like', 2100);
    s = addAdhoc(s, '수업 중 생각난 것', 2200);
    s = setSkip(s, 'q02', { code: 'not_good', why: ['too_hard', 'too_hard'], note: ' 어려웠음 ' });
    expect(st.save(s, 'boardA')).toBe(true);
    expect([...kv.m.keys()].sort()).toEqual(['kwd.plan.board:boardA', 'kwd.plan.v1:S000:2026-12-02']);
    const back = new PlanStore(kv).forBoard('boardA') as PlanSession;
    expect(back.state.q01.status).toBe('done');
    expect(back.state.c01.liked).toBe(true);
    expect(back.added[0].text).toBe('수업 중 생각난 것');
    expect(back.skip.q02).toEqual({ code: 'not_good', why: ['too_hard'], note: '어려웠음' });
    expect(new PlanStore(kv).forBoard('otherBoard')).toBeNull();
    // 깨진 저장본은 버린다
    kv.setItem('kwd.plan.v1:S000:2026-12-02', '{"plan":{"schema":"x"}}');
    expect(new PlanStore(kv).forBoard('boardA')).toBeNull();
    // 계획 내리기: 판 연결만 끊는다
    st.save(s, 'boardA');
    st.detach('boardA');
    expect(st.forBoard('boardA')).toBeNull();
    expect(st.load('S000:2026-12-02')).not.toBeNull();
    // 45일 넘은 수업은 지운다
    kv.setItem('kwd.plan.v1:S000:2026-09-01', '{}');
    expect(st.prune(Date.parse('2026-12-02T00:00:00Z'), [...kv.m.keys()])).toBe(1);
    expect(kv.getItem('kwd.plan.v1:S000:2026-12-02')).not.toBeNull();
    // 저장소가 없거나 가득 차도 던지지 않는다
    expect(new PlanStore(null).save(s, 'b')).toBe(false);
    const full = new MemKV();
    full.setItem = () => {
      throw new Error('QuotaExceededError');
    };
    expect(new PlanStore(full).save(s, 'b')).toBe(false);
  });

  test('수업 뒤 검토 내보내기: kwd-plan-review/v1 — 항목별 상태·좋음·시각·건너뛴 이유', () => {
    let s = newSession(parsePlan(SAMPLE), 'S000 plan.json', Date.parse('2026-12-02T11:00:00Z'));
    s = act(s, 'q01', 'done', Date.parse('2026-12-02T11:05:00Z'));
    s = act(s, 'q01', 'like', Date.parse('2026-12-02T11:05:30Z'));
    s = act(s, 'm01', 'doing', Date.parse('2026-12-02T11:20:00Z'));
    s = addAdhoc(s, '새로 나온 이야기', Date.parse('2026-12-02T11:30:00Z'));
    s = setSkip(s, 'q02', { code: 'good_no_time', why: ['too_easy'], note: 'x' }); // 시간 없음에는 이유·메모를 남기지 않는다
    s = setSkip(s, 'c01', { code: 'not_good', why: ['wrong_topic', 'other'], note: '다음 달에' });
    s = setSkip(s, 'q01', { code: 'not_good', why: ['too_hard'], note: '' }); // 한 것은 검토에서 건너뛴 이유가 없다
    const r = buildReview(s, Date.parse('2026-12-02T12:00:00Z'));
    expect(r.schema).toBe('kwd-plan-review/v1');
    expect(r.phase).toBe('review');
    expect(r.made_at).toBe('2026-12-02T12:00:00.000Z');
    expect(r.plan).toEqual({ schema: 'kwd-plan/v1', file: 'S000 plan.json', lesson: SAMPLE.lesson, loaded_at: '2026-12-02T11:00:00.000Z' });
    expect(r.counts).toEqual({ total: 7, done: 1, doing: 1, todo: 5, liked: 1, adhoc: 1 });
    const by = Object.fromEntries(r.items.map((x) => [x.id, x]));
    expect(by.q01).toMatchObject({ status: 'done', liked: true, t_done: '2026-12-02T11:05:00.000Z', t_liked: '2026-12-02T11:05:30.000Z', skip: null, origin: 'plan' });
    expect(by.m01).toMatchObject({ status: 'doing', t_doing: '2026-12-02T11:20:00.000Z', skip: null });
    expect(by.q02.skip).toEqual({ code: 'good_no_time', why: [], note: '' });
    expect(by.c01.skip).toEqual({ code: 'not_good', why: ['wrong_topic', 'other'], note: '다음 달에' });
    expect(by.a01).toMatchObject({ kind: 'adhoc', origin: 'adhoc', text: '새로 나온 이야기', t_added: '2026-12-02T11:30:00.000Z', status: 'todo' });
    expect(r.items.map((x) => x.id)).toEqual(['q01', 'q02', 'm01', 'c01', 'x01', 'C1', 'a01']);
    expect(buildReview(s, 0, 'lesson_end').phase).toBe('lesson_end');
    expect(reviewFileName(s)).toBe('S000 2026-12-02_plan_review.json');
    // 왕복: JSON 문자열로 바꿔도 같은 값
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
  });

  test('카메라만 보기 값: 판 설정 camView 하나 (board ↔ cams), 모르는 값은 판', () => {
    expect(CAM_VIEW_KEY).toBe('camView');
    expect(readView(() => 'cams')).toBe('cams');
    expect(readView((_k, d) => d)).toBe('board');
    expect(readView(() => 'weird' as never)).toBe('board');
    expect(flip('board')).toBe('cams');
    expect(flip('cams')).toBe('board');
    expect([buttonLabel('board'), buttonLabel('cams')]).toEqual(['카메라만', '판 보기']);
  });
});
