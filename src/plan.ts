// 수업 계획 체크 목록 (12/02, 선생님 화면만): kwd-plan/v1 읽기 · 항목 상태 · 수업 뒤 검토 kwd-plan-review/v1
// 화면·저장소와 떨어진 순수 로직 — DOM 없이 시험한다(tests/plan.spec.ts).
// 계획은 학생 개인 이야기를 담는다 → Yjs 문서·동기 서버·학생 기기·공개 주소로 가지 않는다(선생님 브라우저 메모리 + 이 기기 저장소만).

export const PLAN_SCHEMA = 'kwd-plan/v1';
export const REVIEW_SCHEMA = 'kwd-plan-review/v1';

export type PlanKind = 'question' | 'material' | 'chapter' | 'mistake' | 'carryover';
export type ItemKind = PlanKind | 'adhoc';
export const PLAN_KINDS: PlanKind[] = ['question', 'material', 'chapter', 'mistake', 'carryover'];
export const KIND_LABEL: Record<ItemKind, string> = {
  question: '질문',
  material: '자료',
  chapter: '단원',
  mistake: '자주 틀린 것',
  carryover: '이어 갈 것',
  adhoc: '수업 중 더한 것',
};

export interface PlanItem {
  id: string;
  kind: ItemKind;
  text: string;
  follow_up?: string;
  source?: string;
  note?: string;
  keys?: string[]; // 전사 맞추기용 핵심 낱말 (선택, 12/02 3단계)
}
export interface PlanLesson {
  student: string; // 학생 번호 (S000 꼴)
  date: string; // YYYY-MM-DD
  start?: string; // HH:MM
  no?: number; // 몇 번째 수업
  level_cap?: { grammar_unit?: string; vocab_max?: number };
}
export interface Plan {
  schema: typeof PLAN_SCHEMA;
  lesson: PlanLesson;
  items: PlanItem[];
}

export type Status = 'todo' | 'doing' | 'done';
export interface ItemState {
  status: Status;
  liked: boolean;
  t_doing: number | null; // 마지막으로 '하는 중'이 된 시각 (ms)
  t_done: number | null; // 마지막으로 '했음'이 된 시각 (ms)
  t_liked: number | null;
}
export type SkipCode = 'good_no_time' | 'not_good';
export type SkipWhy = 'too_hard' | 'too_easy' | 'not_interesting' | 'wrong_topic' | 'other';
export const SKIP_WHY: Array<[SkipWhy, string]> = [
  ['too_hard', '너무 어려움'],
  ['too_easy', '너무 쉬움'],
  ['not_interesting', '이 학생에게 재미없음'],
  ['wrong_topic', '주제가 안 맞음'],
  ['other', '그 밖'],
];
export interface Skip {
  code: SkipCode;
  why: SkipWhy[];
  note: string;
}
// 한 수업의 체크 상태 전부 (이 기기에 저장되는 것)
export interface PlanSession {
  plan: Plan;
  file: string; // 고른 파일 이름 (기록용)
  loaded_at: number;
  added: PlanItem[]; // 수업 중 더한 것 (kind=adhoc, id a01…)
  added_at: Record<string, number>;
  state: Record<string, ItemState>;
  skip: Record<string, Skip | null>;
}

export class PlanError extends Error {}

const str = (v: unknown, max = 2000): string => (typeof v === 'string' ? v.trim().slice(0, max) : typeof v === 'number' ? String(v) : '');
const DATE_RX = /^\d{4}-\d{2}-\d{2}$/;

// kwd-plan/v1 읽기: 모양이 틀리면 PlanError (선생님에게 보일 한국어 한 줄). 모르는 칸은 버린다.
export function parsePlan(input: unknown): Plan {
  let j = input;
  if (typeof j === 'string') {
    try {
      j = JSON.parse(j);
    } catch {
      throw new PlanError('JSON 파일이 아니에요');
    }
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new PlanError('계획 파일 모양이 아니에요');
  const o = j as Record<string, unknown>;
  if (o.schema !== PLAN_SCHEMA) throw new PlanError(`계획 형식이 ${PLAN_SCHEMA} 가 아니에요`);
  const L = (o.lesson && typeof o.lesson === 'object' ? o.lesson : {}) as Record<string, unknown>;
  const student = str(L.student, 40);
  const date = str(L.date, 10);
  if (!student) throw new PlanError('학생 번호(lesson.student)가 없어요');
  if (!DATE_RX.test(date)) throw new PlanError('수업 날짜(lesson.date)가 YYYY-MM-DD 가 아니에요');
  const lesson: PlanLesson = { student, date };
  const start = str(L.start, 5);
  if (/^\d{2}:\d{2}$/.test(start)) lesson.start = start;
  if (typeof L.no === 'number' && Number.isFinite(L.no)) lesson.no = L.no;
  const cap = (L.level_cap && typeof L.level_cap === 'object' ? L.level_cap : null) as Record<string, unknown> | null;
  if (cap) {
    lesson.level_cap = {};
    const g = str(cap.grammar_unit, 20);
    if (g) lesson.level_cap.grammar_unit = g;
    if (typeof cap.vocab_max === 'number') lesson.level_cap.vocab_max = cap.vocab_max;
  }
  if (!Array.isArray(o.items)) throw new PlanError('항목 목록(items)이 없어요');
  const items: PlanItem[] = [];
  const seen = new Set<string>();
  o.items.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object') throw new PlanError(`${i + 1}번째 항목이 비어 있어요`);
    const r = raw as Record<string, unknown>;
    const id = str(r.id, 40);
    const kind = str(r.kind, 20) as PlanKind;
    const text = str(r.text);
    if (!id) throw new PlanError(`${i + 1}번째 항목에 id 가 없어요`);
    if (seen.has(id)) throw new PlanError(`항목 id ${id} 가 두 번 나와요`);
    if (!PLAN_KINDS.includes(kind)) throw new PlanError(`항목 ${id} 의 종류(kind)를 모르겠어요`);
    if (!text) throw new PlanError(`항목 ${id} 에 글(text)이 없어요`);
    seen.add(id);
    const it: PlanItem = { id, kind, text };
    for (const k of ['follow_up', 'source', 'note'] as const) {
      const v = str(r[k]);
      if (v) it[k] = v;
    }
    if (Array.isArray(r.keys)) {
      const keys = [...new Set(r.keys.map((x) => str(x, 30)).filter(Boolean))].slice(0, 12);
      if (keys.length) it.keys = keys;
    }
    items.push(it);
  });
  if (!items.length) throw new PlanError('항목이 하나도 없어요');
  return { schema: PLAN_SCHEMA, lesson, items };
}

export const lessonKey = (p: Plan) => `${p.lesson.student}:${p.lesson.date}`;
const blank = (): ItemState => ({ status: 'todo', liked: false, t_doing: null, t_done: null, t_liked: null });

export function newSession(plan: Plan, file: string, now: number): PlanSession {
  return { plan, file, loaded_at: now, added: [], added_at: {}, state: {}, skip: {} };
}
export function allItems(s: PlanSession): PlanItem[] {
  return [...s.plan.items, ...s.added];
}
export function stateOf(s: PlanSession, id: string): ItemState {
  return s.state[id] || blank();
}

export type Action = 'done' | 'undone' | 'doing' | 'not_doing' | 'like' | 'unlike';
// 손 체크 하나. 새 상태를 돌려준다(원래 것은 그대로)
export function act(s: PlanSession, id: string, a: Action, now: number): PlanSession {
  if (!allItems(s).some((x) => x.id === id)) return s;
  const cur = { ...stateOf(s, id) };
  if (a === 'done') Object.assign(cur, { status: 'done', t_done: now });
  else if (a === 'undone') Object.assign(cur, { status: 'todo', t_done: null });
  else if (a === 'doing') Object.assign(cur, { status: 'doing', t_doing: now });
  else if (a === 'not_doing') cur.status = cur.status === 'doing' ? 'todo' : cur.status;
  else if (a === 'like') Object.assign(cur, { liked: true, t_liked: now });
  else if (a === 'unlike') Object.assign(cur, { liked: false, t_liked: null });
  return { ...s, state: { ...s.state, [id]: cur } };
}

// 수업 중 떠오른 것 한 줄 → kind=adhoc
export function addAdhoc(s: PlanSession, text: string, now: number): PlanSession {
  const t = text.replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!t) return s;
  let n = s.added.length + 1;
  const ids = new Set(allItems(s).map((x) => x.id));
  while (ids.has(`a${String(n).padStart(2, '0')}`)) n++;
  const id = `a${String(n).padStart(2, '0')}`;
  return { ...s, added: [...s.added, { id, kind: 'adhoc', text: t }], added_at: { ...s.added_at, [id]: now } };
}

export function setSkip(s: PlanSession, id: string, skip: Skip | null): PlanSession {
  const clean = skip ? { code: skip.code, why: skip.code === 'not_good' ? [...new Set(skip.why)] : [], note: skip.code === 'not_good' ? skip.note.trim().slice(0, 200) : '' } : null;
  return { ...s, skip: { ...s.skip, [id]: clean } };
}

export function counts(s: PlanSession) {
  const items = allItems(s);
  const st = items.map((x) => stateOf(s, x.id));
  return {
    total: items.length,
    done: st.filter((x) => x.status === 'done').length,
    doing: st.filter((x) => x.status === 'doing').length,
    todo: st.filter((x) => x.status === 'todo').length,
    liked: st.filter((x) => x.liked).length,
    adhoc: s.added.length,
  };
}

// 수업 뒤 검토에 나올 것: 다 못 한 것(todo·doing) 전부
export function reviewRows(s: PlanSession): PlanItem[] {
  return allItems(s).filter((x) => stateOf(s, x.id).status !== 'done');
}
// 한 것 중 좋았던 것 (검토 화면 위에 따로)
export function likedDone(s: PlanSession): PlanItem[] {
  return allItems(s).filter((x) => stateOf(s, x.id).status === 'done' && stateOf(s, x.id).liked);
}

const iso = (t: number | null) => (t ? new Date(t).toISOString() : null);

export interface PlanReview {
  schema: typeof REVIEW_SCHEMA;
  phase: 'lesson_end' | 'review'; // 수업 끝 순간의 사본인지, 선생님이 검토를 마친 것인지
  made_at: string;
  plan: { schema: string; file: string; lesson: PlanLesson; loaded_at: string | null };
  counts: ReturnType<typeof counts>;
  items: Array<{
    id: string;
    kind: ItemKind;
    origin: 'plan' | 'adhoc';
    text: string;
    status: Status;
    liked: boolean;
    t_doing: string | null;
    t_done: string | null;
    t_liked: string | null;
    t_added: string | null;
    skip: Skip | null;
  }>;
}

export function buildReview(s: PlanSession, now: number, phase: PlanReview['phase'] = 'review'): PlanReview {
  return {
    schema: REVIEW_SCHEMA,
    phase,
    made_at: new Date(now).toISOString(),
    plan: { schema: s.plan.schema, file: s.file, lesson: s.plan.lesson, loaded_at: iso(s.loaded_at) },
    counts: counts(s),
    items: allItems(s).map((x) => {
      const st = stateOf(s, x.id);
      return {
        id: x.id,
        kind: x.kind,
        origin: x.kind === 'adhoc' ? 'adhoc' : 'plan',
        text: x.text,
        status: st.status,
        liked: st.liked,
        t_doing: iso(st.t_doing),
        t_done: iso(st.t_done),
        t_liked: iso(st.t_liked),
        t_added: iso(s.added_at[x.id] || null),
        skip: st.status === 'done' ? null : s.skip[x.id] || null,
      };
    }),
  };
}

export const reviewFileName = (s: PlanSession) => `${s.plan.lesson.student} ${s.plan.lesson.date}_plan_review.json`;
