// 12/02 3단계: 실시간 전사기(가짜 음성 인식) · 전사 보관 · 전사 ↔ 계획 맞추기 — 브라우저 없이 순수 로직
// 자료는 모두 지어낸 것 (학생 S000, tests/fixtures/live-match.ts)
import { test, expect } from '@playwright/test';
import { WebSpeechTranscriber, BACKOFF_MS, findSpeechCtor, type TState, type Segment, type SRCtor } from '../src/transcribe';
import { norm, bigrams, contentStems, buildMatcher, scoreText, step, dismiss, accept, emptySuggest, windowText, SUGGEST_AT, WINDOW_MS } from '../src/planmatch';
import { LiveStore, addSeg, newRecord, buildExport, transcriptFileName, boardKey, LIVE_SCHEMA } from '../src/livetranscript';
import { parsePlan } from '../src/plan';
import { ITEMS, WINDOWS, HOLDOUT_ITEMS, HOLDOUT, type Win } from './fixtures/live-match';
import type { KV } from '../src/planstore';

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

// ---------- 가짜 음성 인식 + 가짜 시계 ----------
function rig() {
  let now = 1_000_000;
  const timers: Array<{ at: number; fn: () => void; id: number }> = [];
  let nid = 0;
  const made: FakeSR[] = [];
  class FakeSR {
    lang = '';
    continuous = false;
    interimResults = false;
    maxAlternatives = 0;
    onstart: (() => void) | null = null;
    onresult: ((e: unknown) => void) | null = null;
    onerror: ((e: { error: string }) => void) | null = null;
    onend: (() => void) | null = null;
    running = false;
    starts = 0;
    results: Array<{ isFinal: boolean; 0: { transcript: string }; length: 1 }> = [];
    constructor() {
      made.push(this);
    }
    start() {
      if (this.running) throw Object.assign(new Error('already'), { name: 'InvalidStateError' });
      this.running = true;
      this.starts++;
      this.results = [];
      this.onstart?.();
    }
    stop() {
      this.end();
    }
    abort() {
      this.end();
    }
    end() {
      if (!this.running) return;
      this.running = false;
      this.onend?.();
    }
    say(text: string, final: boolean) {
      const last = this.results[this.results.length - 1];
      const idx = last && !last.isFinal ? this.results.length - 1 : this.results.length;
      this.results[idx] = { isFinal: final, 0: { transcript: text }, length: 1 };
      this.onresult?.({ resultIndex: idx, results: this.results });
    }
    error(e: string) {
      this.onerror?.({ error: e });
      this.end();
    }
  }
  const states: TState[] = [];
  const finals: Segment[] = [];
  const interims: string[] = [];
  const mk = (ctor: SRCtor | null = FakeSR as unknown as SRCtor) =>
    new WebSpeechTranscriber(
      { now: () => now, interim: (t) => interims.push(t), final: (s) => finals.push(s), state: (s) => states.push(s) },
      {
        ctor,
        setTimer: (fn, ms) => {
          const id = ++nid;
          timers.push({ at: now + ms, fn, id });
          return id;
        },
        clearTimer: (id) => {
          const i = timers.findIndex((t) => t.id === id);
          if (i >= 0) timers.splice(i, 1);
        },
      },
    );
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const t = timers[0];
      if (!t || t.at > end) break;
      timers.shift();
      now = t.at;
      t.fn();
    }
    now = end;
  };
  return { made, states, finals, interims, mk, advance, pending: () => timers.length, setNow: (t: number) => (now = t), get now() {
    return now;
  } };
}

test.describe('12/02 3단계: 전사기 (가짜 음성 인식)', () => {
  test('만들기만 해서는 음성 인식 객체가 생기지 않는다 · 켜면 ko-KR·이어 듣기·중간 결과', () => {
    const r = rig();
    const t = r.mk();
    expect(r.made).toHaveLength(0);
    t.start();
    expect(r.made).toHaveLength(1);
    expect(r.made[0]).toMatchObject({ lang: 'ko-KR', continuous: true, interimResults: true, running: true });
    expect(r.states).toEqual(['starting', 'listening']);
    r.advance(800);
    r.made[0].say('주말에', false);
    r.advance(700);
    r.made[0].say('주말에 뭐 했어요', true);
    expect(r.interims).toEqual(['주말에', '']);
    expect(r.finals).toEqual([{ t_start: 1_000_800, t_end: 1_001_500, text: '주말에 뭐 했어요' }]);
    t.stop();
    expect(r.made[0].running).toBe(false);
    expect(r.states.at(-1)).toBe('idle');
    expect(r.pending()).toBe(0);
  });

  test('브라우저가 끊으면(조용함·약 60초) 같은 객체로 다시 켠다 · 결과가 있으면 바로', () => {
    const r = rig();
    const t = r.mk();
    t.start();
    r.advance(5000);
    r.made[0].say('하나', true);
    r.made[0].end(); // 크롬이 스스로 끝냄
    expect(r.states.at(-1)).toBe('restarting');
    r.advance(300);
    expect(r.made).toHaveLength(1);
    expect(r.made[0].starts).toBe(2);
    expect(r.made[0].running).toBe(true);
    // 오래 조용하다 no-speech 로 끝나도 바로 다시
    r.advance(8000);
    r.made[0].error('no-speech');
    r.advance(300);
    expect(r.made[0].starts).toBe(3);
    // 결과 번호가 새 세션에서 0부터 다시여도 시각이 맞다
    r.advance(1000);
    r.made[0].say('둘', true);
    expect(r.finals.map((f) => f.text)).toEqual(['하나', '둘']);
  });

  test('오류가 이어지면 점점 길게 쉬었다 다시 · 결과가 오면 처음부터 · 허락 없음은 다시 안 켬', () => {
    const r = rig();
    const t = r.mk();
    t.start();
    const s = r.made[0];
    const waits: number[] = [];
    for (let i = 0; i < 7; i++) {
      s.error('network');
      const before = s.starts;
      let waited = 0;
      while (s.starts === before) {
        r.advance(250);
        waited += 250;
        if (waited > 60000) break;
      }
      waits.push(waited);
    }
    expect(waits).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
    expect(BACKOFF_MS.at(-1)).toBe(30000);
    expect(r.states).toContain('backoff');
    // 들리면 실패 횟수 0 → 다음 끊김은 바로
    r.advance(3000);
    s.say('들려요', true);
    s.end();
    r.advance(300);
    expect(s.running).toBe(true);
    // 짧게 끝나고 아무것도 없으면(끊겼다 켜졌다) 실패로 센다
    s.end();
    r.advance(300);
    expect(s.running).toBe(false);
    r.advance(1000);
    expect(s.running).toBe(true);
    // 허락 없음 → 멈추고 다시 안 켬, 던지지 않음
    s.error('not-allowed');
    expect(r.states.at(-1)).toBe('denied');
    r.advance(120000);
    expect(s.running).toBe(false);
    expect(r.pending()).toBe(0);
    t.stop();
  });

  test('없는 브라우저(파이어폭스 등)는 "안 돼요"만 알리고 던지지 않는다 · start()가 던져도 클래스룸으로 안 샌다', () => {
    const r = rig();
    const t = r.mk(null);
    expect(() => t.start()).not.toThrow();
    expect(r.states).toEqual(['unsupported']);
    expect(findSpeechCtor({})).toBeNull();
    expect(findSpeechCtor({ webkitSpeechRecognition: class {} })).not.toBeNull();
    // 생성자·start 가 던지는 브라우저
    class Boom {
      constructor() {
        throw new Error('boom');
      }
    }
    const r2 = rig();
    const t2 = r2.mk(Boom as unknown as SRCtor);
    expect(() => t2.start()).not.toThrow();
    expect(r2.states).toContain('backoff');
    // 화면 쪽 훅이 던져도 삼킨다
    const t3 = new WebSpeechTranscriber(
      {
        now: () => 0,
        interim: () => {
          throw new Error('ui');
        },
        final: () => {
          throw new Error('ui');
        },
        state: () => {
          throw new Error('ui');
        },
      },
      { ctor: class {
        onresult: ((e: unknown) => void) | null = null;
        start() {
          this.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'x' }, length: 1 }] });
        }
        stop() {}
        abort() {}
      } as unknown as SRCtor, setTimer: () => 0, clearTimer: () => {} },
    );
    expect(() => t3.start()).not.toThrow();
    expect(() => t3.stop()).not.toThrow();
  });
});

test.describe('12/02 3단계: 전사 보관 (이 기기)', () => {
  test('수업마다 저장·다시 읽기·내보내기(kwd-live-transcript/v1, 녹화 시작 기준 초)·계획 없이 시작한 전사 옮기기·오래된 것 지우기', () => {
    const kv = new MemKV();
    const st = new LiveStore(kv);
    const t0 = Date.parse('2026-12-02T11:00:00Z');
    let r = newRecord('S000:2026-12-02', 'boardA', { student: 'S000', date: '2026-12-02' }, t0 + 5000);
    r = addSeg(r, { t_start: t0 + 6000, t_end: t0 + 8500, text: '  주말에   뭐 했어요 ' });
    r = addSeg(r, { t_start: t0 + 9000, t_end: t0 + 8000, text: '시각이 거꾸로' }); // 시작이 끝보다 늦으면 끝에 맞춤
    r = addSeg(r, { t_start: 1, t_end: 2, text: '   ' }); // 빈 줄은 버림
    r = { ...r, match: dismiss(emptySuggest(), 'q02') };
    expect(st.save(r, t0 + 9000)).toBe(true);
    expect([...kv.m.keys()]).toEqual(['kwd.live.v1:S000:2026-12-02']);
    const back = st.load('S000:2026-12-02')!;
    expect(back.segs).toEqual([
      { t_start: t0 + 6000, t_end: t0 + 8500, text: '주말에 뭐 했어요' },
      { t_start: t0 + 8000, t_end: t0 + 8000, text: '시각이 거꾸로' },
    ]);
    expect(back.match.dismissed).toEqual(['q02']);
    // 내보내기: 녹화 시작이 있으면 그것이 0초
    const ex = buildExport(back, t0 + 60000, t0 + 2000, 'lesson_end');
    expect(ex).toMatchObject({ schema: LIVE_SCHEMA, phase: 'lesson_end', lesson: { student: 'S000', date: '2026-12-02' }, engine: 'webspeech', lang: 'ko-KR', speaker: 'teacher_mic', t0: '2026-12-02T11:00:02.000Z', t0_source: 'recording' });
    expect(ex.segments).toEqual([
      { i: 0, t_start: 4, t_end: 6.5, text: '주말에 뭐 했어요' },
      { i: 1, t_start: 6, t_end: 6, text: '시각이 거꾸로' },
    ]);
    // 녹화가 없으면 전사 시작이 0초
    const ex2 = buildExport(back, t0 + 60000, null);
    expect(ex2).toMatchObject({ t0_source: 'transcript', phase: 'download' });
    expect(ex2.segments[0].t_start).toBe(1);
    expect(transcriptFileName('S000 2026-12-02')).toBe('S000 2026-12-02_live_transcript.json');
    // 계획 없이 판 열쇠로 시작 → 계획을 열면 수업 열쇠로 옮김
    const bk = boardKey('boardB', t0);
    expect(bk).toMatch(/^board:boardB:2026-12-0[23]$/);
    const pre = addSeg(newRecord(bk, 'boardB', null, t0), { t_start: t0, t_end: t0 + 1000, text: '계획 전에 한 말' });
    st.save(pre, t0);
    const moved = st.adopt(bk, 'S001:2026-12-02', { student: 'S001', date: '2026-12-02' }, t0 + 1);
    expect(moved?.segs[0].text).toBe('계획 전에 한 말');
    expect(moved?.lesson).toEqual({ student: 'S001', date: '2026-12-02' });
    expect(st.load(bk)).toBeNull();
    // 이미 그 수업 전사가 있으면 덮어쓰지 않는다
    st.save(addSeg(newRecord(bk, 'boardB', null, t0), { t_start: t0, t_end: t0, text: '다른 것' }), t0);
    expect(st.adopt(bk, 'S000:2026-12-02', { student: 'S000', date: '2026-12-02' }, t0)?.segs[0].text).toBe('주말에 뭐 했어요');
    // 깨진 저장본은 버린다 · 45일 넘게 손대지 않은 전사는 지운다
    kv.setItem('kwd.live.v1:broken', '{not json');
    expect(st.load('broken')).toBeNull();
    const old = newRecord('S000:2026-09-01', 'boardA', null, t0 - 90 * 86400000);
    kv.setItem('kwd.live.v1:S000:2026-09-01', JSON.stringify({ ...old, saved_at: t0 - 90 * 86400000 }));
    const n = st.prune(t0, [...kv.m.keys(), 'kwd.plan.v1:S000:2026-09-01']);
    expect(n).toBe(2); // 오래된 것 + 깨진 것
    expect(kv.getItem('kwd.live.v1:S000:2026-12-02')).not.toBeNull();
    // 저장소가 없거나 가득 차도 던지지 않는다
    expect(new LiveStore(null).save(r, 0)).toBe(false);
    const full = new MemKV();
    full.setItem = () => {
      throw new Error('QuotaExceededError');
    };
    expect(new LiveStore(full).save(r, 0)).toBe(false);
  });
});

function evalSet(items: typeof ITEMS, wins: Win[]) {
  const m = buildMatcher(items);
  const open = new Set(items.map((x) => x.id));
  let tp = 0;
  let fp = 0;
  let fn = 0;
  for (const w of wins) {
    const segs = w.say.map((t, i) => ({ t_start: i * 5000, t_end: 2000 + i * 5000, text: t }));
    const r = step(m, emptySuggest(), segs, open, 2000 + (w.say.length - 1) * 5000);
    const sug = Object.keys(r.state.suggested);
    if (w.want && sug.includes(w.want)) tp++;
    else if (w.want) fn++;
    fp += sug.filter((x) => x !== w.want).length;
  }
  return { tp, fp, fn, precision: tp / (tp + fp), recall: tp / (tp + fn) };
}

test.describe('12/02 3단계: 전사 ↔ 계획 맞추기', () => {
  test('글 다듬기·두 글자 묶음·내용 낱말 줄기', () => {
    expect(norm(' 주말에, 뭐  했어요? ')).toBe('주말에뭐했어요');
    expect(norm('K-pop 노래!')).toBe('kpop노래');
    expect([...bigrams('주말에 뭐')]).toEqual(['주말', '말에', '에뭐']);
    expect(contentStems('주말에 뭐 했어요?')).toEqual(['주말']);
    expect(contentStems('좋아하는 계절이 뭐예요?')).toEqual(['계절']);
    expect(contentStems('U041 -고 싶어요')).toEqual([]);
    expect(contentStems('휴가 때 보통 뭐 해요?')).toEqual(['휴가']); // 조사처럼 끝나는 두 글자 낱말은 남긴다
    expect(contentStems('회사까지 어떻게 가요?')).toEqual(['회사']);
  });

  test('기준값: 맞추기용 자료와 따로 둔 자료에서 정밀도·재현율 (지어낸 말)', () => {
    const tune = evalSet(ITEMS, WINDOWS);
    const hold = evalSet(HOLDOUT_ITEMS, HOLDOUT);
    console.log('planmatch fixture', JSON.stringify({ SUGGEST_AT, tune, hold }));
    expect(WINDOWS.filter((w) => w.want).length).toBe(26);
    expect(WINDOWS.filter((w) => !w.want).length).toBe(14);
    expect(tune).toMatchObject({ tp: 24, fp: 2, fn: 2 });
    expect(hold).toMatchObject({ tp: 11, fp: 0, fn: 1 });
  });

  test('제안만 하고 체크하지 않는다 · 했음은 제안에서 빠짐 · 아니에요는 다시 안 나옴 · 30초 창 · 지금 이것 같음', () => {
    const plan = parsePlan({ schema: 'kwd-plan/v1', lesson: { student: 'S000', date: '2026-12-02' }, items: ITEMS.map((x) => ({ ...x, kind: x.id.startsWith('q') ? 'question' : 'material' })) });
    expect(plan.items.find((x) => x.id === 'm01')?.keys).toEqual(['눈', '사진']); // keys 를 읽는다
    const m = buildMatcher(plan.items);
    const open = new Set(plan.items.map((x) => x.id));
    const t = 100_000;
    const segs = [{ t_start: t, t_end: t + 3000, text: '주말에 뭐 했어요' }];
    let r = step(m, emptySuggest(), segs, open, t + 3000);
    expect(r.added).toEqual(['q01']);
    expect(r.now).toBe('q01');
    expect(r.state.suggested).toEqual({ q01: t + 3000 });
    // 같은 창을 다시 돌려도 새로 더하지 않는다 (처음 시각 그대로)
    r = step(m, r.state, segs, open, t + 8000);
    expect(r.added).toEqual([]);
    expect(r.state.suggested.q01).toBe(t + 3000);
    // 30초가 지나면 창이 비어 '지금'은 사라지지만 제안은 남는다 (선생님이 정할 때까지)
    r = step(m, r.state, segs, open, t + 3000 + WINDOW_MS + 1);
    expect(windowText(segs, t + 3000 + WINDOW_MS + 1)).toBe('');
    expect(r.now).toBeNull();
    expect(Object.keys(r.state.suggested)).toEqual(['q01']);
    // 선생님이 체크하면(open 에서 빠짐) 제안도 내린다
    const open2 = new Set([...open].filter((x) => x !== 'q01'));
    r = step(m, r.state, segs, open2, t + 4000);
    expect(r.state.suggested).toEqual({});
    // 아니에요 → 같은 말이 또 나와도 다시 안 뜬다 (지금 표시도 안 함)
    let s2 = step(m, emptySuggest(), [{ t_start: t, t_end: t, text: '좋아하는 계절이 뭐예요' }], open, t).state;
    expect(Object.keys(s2.suggested)).toEqual(['q02']);
    s2 = dismiss(s2, 'q02');
    const again = step(m, s2, [{ t_start: t, t_end: t + 10, text: '좋아하는 계절이 뭐예요 계절' }], open, t + 10);
    expect(again.state.suggested).toEqual({});
    expect(again.now).toBeNull();
    expect(again.state.dismissed).toEqual(['q02']);
    // 맞아요 → 제안만 내린다 (체크는 계획 쪽)
    expect(accept({ suggested: { q03: 1 }, dismissed: [] }, 'q03')).toEqual({ suggested: {}, dismissed: [] });
    // 비슷하지만 다른 말 → 점수는 있어도 기준 아래
    const near = scoreText(m, '좋아하는 음식이 뭐예요', open);
    expect(near.find((x) => x.id === 'q02')!.score).toBeLessThan(SUGGEST_AT);
  });
});
