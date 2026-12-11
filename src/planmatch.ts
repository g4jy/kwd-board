// 전사 ↔ 계획 항목 맞추기 (12/02 3단계, 순수 로직 · 화면 없음 · AI·임베딩 없음). tests/planmatch.spec.ts
// 최근 약 30초 동안 끝난 전사 글을 띄어쓰기·문장부호 없이 글자 2개 묶음으로 만들고, 아직 안 한 항목마다
// (1) 항목 글(+이어서 질문+keys)의 묶음 중 몇 %가 들렸나 — 여러 항목에 흔한 묶음·말끝 묶음은 가볍게
// (2) 항목의 내용 낱말(조사·어미를 뗀 줄기, keys)이 들렸나 를 섞어 점수를 낸다.
// 점수가 기준을 넘고 내용 낱말이 하나라도 들렸으면 "한 것 같음" 제안. 절대 스스로 체크하지 않는다 — 선생님이 누른다.

export interface MatchItem {
  id: string;
  text: string;
  follow_up?: string;
  keys?: string[];
}
export interface TextSeg {
  t_start: number;
  t_end: number;
  text: string;
}

export const WINDOW_MS = 30_000; // 맞추기 창
export const SUGGEST_AT = 0.45; // 이 점수 이상 + 내용 낱말 1개 이상 → "한 것 같음"
export const NOW_AT = 0.4; // 이 점수 이상인 것 중 가장 높은 것 → "지금 이것 같음" (부드러운 표시만)

// 띄어쓰기·문장부호·기호를 빼고 한글·영문(소문자)·숫자만
export function norm(s: string): string {
  return (s || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^0-9a-z가-힣]/g, '');
}

export function bigrams(s: string): Set<string> {
  const n = norm(s);
  const out = new Set<string>();
  for (let i = 0; i + 1 < n.length; i++) out.add(n.slice(i, i + 2));
  return out;
}

// 말끝·조사에서 흔히 나오는 묶음 → 거의 무게 없음 (모든 질문에 '어요'가 있다)
const COMMON_BIGRAMS = new Set(
  '어요 아요 해요 했어 었어 았어 예요 에요 이에 세요 으세 까요 을까 ㄹ까 나요 는데 은데 고요 지요 죠요 습니 니다 니까 어서 아서 해서 에서 하고 이랑 랑요 는지 은지 이야 거예 게요 할까 볼까 봐요 보세 있어 없어 있었 했는 하는 하세 해보 뭐예 뭐했 그래 그럼 그러 이제 우리 지금 오늘 요즘 정말 진짜 그냥 조금 많이 같이'.split(' '),
);

// 조사·어미 (긴 것부터 뗀다)
const SUFFIXES = [
  '했어요', '했어', '해요', '하세요', '하고', '하는', '했는', '해서', '할까요', '해 볼까요',
  '이었어요', '였어요', '이에요', '예요', '이야', '이랑', '에서는', '에서', '에게', '한테', '까지', '부터', '으로', '처럼', '보다', '마다',
  '었어요', '았어요', '어요', '아요', '세요', '나요', '까요', '는데', '은데', '네요',
  '은', '는', '이', '가', '을', '를', '에', '도', '만', '의', '로', '와', '과', '요', '랑',
];
// 수업 말에 너무 흔한 줄기 → 내용 낱말로 치지 않는다
const STOP_STEMS = new Set(
  '그럼 그러면 그래서 그리고 그런데 이제 우리 지금 오늘 요즘 자주 정말 진짜 그냥 조금 많이 같이 다시 하나 어떤 어떻게 무엇 무슨 누구 언제 어디 얼마 몇 왜 뭐 좋아 좋아하 싫어하 생각 생각하 이야기 얘기 이야기하 말하 말하기 보기 해보 있었 없었 있어 없어 그거 이거 저거 그것 이것 거예 것 수 때 좀 네 아니 맞아 혹시 보통 제일 가장 먼저 다음 지난번 지난 이번 하고 싶 싶어 보고 듣기 어땠 얼마나 어릴 살던'.split(' '),
);

// 두 글자 낱말의 끝 글자가 조사와 같을 수 있는 것 (휴가·요리·나이·우도·카드…)
const NOUN_TAIL = new Set(['가', '이', '도', '리', '기']);

function stripOnce(tok: string): string {
  for (const suf of SUFFIXES) {
    const s = suf.replace(/\s/g, '');
    if (tok.length > s.length && tok.endsWith(s)) return tok.slice(0, -s.length);
  }
  return tok;
}

// 항목 글에서 내용 낱말 줄기 뽑기 (형태소 분석 없이 어림): 두 글자 이상만, 흔한 줄기 빼고
export function contentStems(text: string): string[] {
  const out: string[] = [];
  for (const raw of (text || '').split(/[\s,.?!·/()\[\]~"'“”‘’:;]+/)) {
    let t = norm(raw);
    if (!t || /^[a-z]+\d+$/.test(t) || /^\d+$/.test(t)) continue; // U041 같은 단원 번호·숫자
    for (let k = 0; k < 2; k++) {
      const s = stripOnce(t);
      if (s === t) break;
      if (s.length < 2) {
        // 두 글자 낱말 끝이 조사처럼 보일 뿐(휴가·요리·나이)이면 그대로 둔다. 한 글자 줄기 + 어미(했어요·가요·뭐예요)는 버린다
        const keep = k === 0 && t.length === 2 && NOUN_TAIL.has(t.slice(1)) && !STOP_STEMS.has(s) && !STOP_STEMS.has(t);
        if (!keep) t = '';
        break;
      }
      t = s;
    }
    if (t.length < 2 || STOP_STEMS.has(t)) continue;
    if (!out.includes(t)) out.push(t);
  }
  return out;
}

interface Profile {
  id: string;
  grams: Set<string>;
  stems: string[]; // 글에서 뽑은 줄기
  keys: string[]; // 계획이 준 keys (한 글자도 됨)
}

export interface Matcher {
  profiles: Profile[];
  weight: Map<string, number>;
}

// 계획 항목으로 맞추기 준비 (계획이 바뀔 때만)
export function buildMatcher(items: MatchItem[]): Matcher {
  const profiles: Profile[] = items.map((it) => {
    const keys = (it.keys || []).map(norm).filter(Boolean);
    const body = [it.text, it.follow_up || '', ...(it.keys || [])].join(' ');
    return { id: it.id, grams: bigrams(body), stems: contentStems([it.text, it.follow_up || ''].join(' ')).filter((s) => !keys.includes(s)), keys };
  });
  // 여러 항목에 함께 있는 묶음은 가볍게 (그 묶음만으로는 어느 항목인지 모른다)
  const df = new Map<string, number>();
  for (const p of profiles) for (const g of p.grams) df.set(g, (df.get(g) || 0) + 1);
  const weight = new Map<string, number>();
  for (const [g, n] of df) weight.set(g, (COMMON_BIGRAMS.has(g) ? 0.1 : 1) / n);
  return { profiles, weight };
}

export interface Score {
  id: string;
  score: number; // 0..1
  hits: string[]; // 들린 내용 낱말
}

// 창 글 하나에 대한 항목별 점수 (only: 이 id 들만)
export function scoreText(m: Matcher, text: string, only?: Set<string>): Score[] {
  const wn = norm(text);
  if (!wn) return [];
  const wg = bigrams(wn);
  const out: Score[] = [];
  for (const p of m.profiles) {
    if (only && !only.has(p.id)) continue;
    let tot = 0;
    let got = 0;
    for (const g of p.grams) {
      const w = m.weight.get(g) || 0;
      tot += w;
      if (wg.has(g)) got += w;
    }
    const cover = tot ? got / tot : 0;
    const hitKeys = p.keys.filter((k) => wn.includes(k));
    const hitStems = p.stems.filter((s) => wn.includes(s));
    const nWords = p.keys.length + p.stems.length;
    const kw = nWords ? (hitKeys.length + hitStems.length) / nWords : 0;
    // keys 는 선생님(또는 변환기)이 고른 것이라 하나만 들려도 무게를 더 준다
    const keyBoost = hitKeys.length ? 0.15 : 0;
    const score = Math.min(1, 0.55 * cover + 0.45 * kw + keyBoost);
    out.push({ id: p.id, score: Math.round(score * 1000) / 1000, hits: [...hitKeys, ...hitStems] });
  }
  return out.sort((a, b) => b.score - a.score);
}

export function windowText(segs: TextSeg[], now: number, ms = WINDOW_MS): string {
  return segs
    .filter((s) => s.t_end >= now - ms)
    .map((s) => s.text)
    .join(' ');
}

// ---------- 제안 상태 (선생님 손이 언제나 이긴다) ----------
export interface SuggestState {
  suggested: Record<string, number>; // id → 처음 제안한 시각
  dismissed: string[]; // 선생님이 '아니에요' 한 것 — 이 수업에서 다시 안 나온다
}
export const emptySuggest = (): SuggestState => ({ suggested: {}, dismissed: [] });

export interface MatchResult {
  state: SuggestState;
  now: string | null; // 지금 하는 것 같은 항목 (없으면 null)
  scores: Score[];
  added: string[]; // 이번에 새로 제안된 것
}

// 창 하나 돌리기: open = 아직 안 한 항목 id (했음은 빼고 넘긴다)
export function step(m: Matcher, st: SuggestState, segs: TextSeg[], open: Set<string>, now: number): MatchResult {
  const text = windowText(segs, now);
  const dismissed = new Set(st.dismissed);
  const scores = text ? scoreText(m, text, open) : [];
  const suggested = { ...st.suggested };
  // 했음이 된 것은 제안에서 내린다
  for (const id of Object.keys(suggested)) if (!open.has(id)) delete suggested[id];
  const added: string[] = [];
  for (const s of scores) {
    if (s.score >= SUGGEST_AT && s.hits.length && !dismissed.has(s.id) && !(s.id in suggested)) {
      suggested[s.id] = now;
      added.push(s.id);
    }
  }
  const top = scores.find((s) => s.score >= NOW_AT && s.hits.length && !dismissed.has(s.id));
  return { state: { suggested, dismissed: st.dismissed }, now: top ? top.id : null, scores, added };
}

export function dismiss(st: SuggestState, id: string): SuggestState {
  const suggested = { ...st.suggested };
  delete suggested[id];
  return { suggested, dismissed: st.dismissed.includes(id) ? st.dismissed : [...st.dismissed, id] };
}
// 선생님이 '맞아요'(체크) 하면 제안에서 내린다 (체크는 계획 쪽 act 가 한다)
export function accept(st: SuggestState, id: string): SuggestState {
  const suggested = { ...st.suggested };
  delete suggested[id];
  return { suggested, dismissed: st.dismissed };
}
