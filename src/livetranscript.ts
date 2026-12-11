// 실시간 전사 글 보관 (12/02 3단계): 선생님 브라우저 메모리 + 이 기기 localStorage 에 수업마다.
// Yjs 문서·동기 서버·학생 기기로 가지 않는다. 내보내기: <stem>_live_transcript.json (kwd-live-transcript/v1, 수업 기준 초)
import type { Segment } from './transcribe';
import { emptySuggest, type SuggestState } from './planmatch';
import type { KV } from './planstore';

export const LIVE_SCHEMA = 'kwd-live-transcript/v1';
const PREFIX = 'kwd.live.v1:';
const KEEP_DAYS = 45;
const MAX_SEGS = 4000; // 한 수업에 넉넉히 (보통 수백 줄)
const MAX_TEXT = 500;

export interface LiveRecord {
  key: string; // 수업 열쇠: <학생 번호>:<날짜> (계획이 있을 때) 또는 board:<판 id>:<날짜>
  board: string;
  lesson: { student: string; date: string } | null;
  engine: string;
  lang: string;
  started_at: number; // 판 시계 ms (첫 전사 켠 때)
  saved_at: number;
  segs: Segment[];
  match: SuggestState; // 제안·'아니에요' (새로고침해도 아니에요는 다시 안 나오게)
}

export function newRecord(key: string, board: string, lesson: LiveRecord['lesson'], now: number, engine = 'webspeech', lang = 'ko-KR'): LiveRecord {
  return { key, board, lesson, engine, lang, started_at: now, saved_at: now, segs: [], match: emptySuggest() };
}

export function addSeg(r: LiveRecord, seg: Segment): LiveRecord {
  const text = String(seg.text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
  if (!text) return r;
  const t_end = Number(seg.t_end) || 0;
  const t_start = Math.min(Number(seg.t_start) || t_end, t_end);
  const segs = [...r.segs, { t_start, t_end, text }];
  if (segs.length > MAX_SEGS) segs.splice(0, segs.length - MAX_SEGS);
  return { ...r, segs };
}

export const lessonDay = (ms: number) => {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
export const boardKey = (boardId: string, now: number) => `board:${boardId}:${lessonDay(now)}`;

function ls(): KV | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export class LiveStore {
  constructor(private kv: KV | null = ls()) {}

  save(r: LiveRecord, now: number): boolean {
    if (!this.kv) return false;
    try {
      this.kv.setItem(PREFIX + r.key, JSON.stringify({ ...r, saved_at: now }));
      return true;
    } catch {
      return false; // 가득 참 → 메모리에는 남는다
    }
  }

  load(key: string): LiveRecord | null {
    if (!this.kv) return null;
    try {
      const raw = this.kv.getItem(PREFIX + key);
      if (!raw) return null;
      const j = JSON.parse(raw) as Partial<LiveRecord>;
      if (!Array.isArray(j.segs)) return null;
      const segs = j.segs.filter((s) => s && typeof s.text === 'string' && Number.isFinite(s.t_end)).map((s) => ({ t_start: Number(s.t_start) || Number(s.t_end), t_end: Number(s.t_end), text: s.text }));
      const m = (j.match || {}) as Partial<SuggestState>;
      return {
        key,
        board: String(j.board || ''),
        lesson: j.lesson && typeof j.lesson === 'object' ? { student: String(j.lesson.student || ''), date: String(j.lesson.date || '') } : null,
        engine: String(j.engine || 'webspeech'),
        lang: String(j.lang || 'ko-KR'),
        started_at: Number(j.started_at) || (segs[0]?.t_start ?? 0),
        saved_at: Number(j.saved_at) || 0,
        segs,
        match: { suggested: m.suggested && typeof m.suggested === 'object' ? m.suggested : {}, dismissed: Array.isArray(m.dismissed) ? m.dismissed.map(String) : [] },
      };
    } catch {
      return null;
    }
  }

  // 계획 없이 시작한 전사를 계획이 들어오면 수업 열쇠로 옮긴다 (그 수업에 아직 전사가 없을 때만)
  adopt(fromKey: string, toKey: string, lesson: LiveRecord['lesson'], now: number): LiveRecord | null {
    if (!this.kv || fromKey === toKey) return this.load(toKey);
    const have = this.load(toKey);
    if (have) return have;
    const from = this.load(fromKey);
    if (!from) return null;
    const moved = { ...from, key: toKey, lesson };
    if (this.save(moved, now)) {
      try {
        this.kv.removeItem(PREFIX + fromKey);
      } catch {
        /* ignore */
      }
    }
    return moved;
  }

  // 45일 넘게 손대지 않은 전사는 지운다 (이 기기에 수업 말이 쌓이지 않게). 지운 수
  prune(now: number, keys: string[]): number {
    if (!this.kv) return 0;
    let n = 0;
    for (const k of keys) {
      if (!k.startsWith(PREFIX)) continue;
      const r = this.load(k.slice(PREFIX.length));
      const at = r ? r.saved_at || r.started_at : 0;
      if (!r || now - at > KEEP_DAYS * 86400000) {
        try {
          this.kv.removeItem(k);
          n++;
        } catch {
          /* ignore */
        }
      }
    }
    return n;
  }
}

// ---------- 내보내기 ----------
export interface LiveExport {
  schema: typeof LIVE_SCHEMA;
  made_at: string;
  phase: 'lesson_end' | 'download';
  lesson: LiveRecord['lesson'];
  engine: string;
  lang: string;
  speaker: 'teacher_mic';
  note: string;
  t0: string; // 시각 0 (ISO)
  t0_source: 'recording' | 'transcript';
  segments: Array<{ i: number; t_start: number; t_end: number; text: string }>; // 초, t0 부터
}

const sec = (ms: number) => Math.round(ms / 10) / 100;

// t0: 녹화를 했으면 녹화 시작(_rec.json 의 started_at 과 같은 판 시계), 아니면 전사 시작
export function buildExport(r: LiveRecord, now: number, recStartedAt: number | null, phase: LiveExport['phase'] = 'download'): LiveExport {
  const t0 = recStartedAt && Number.isFinite(recStartedAt) ? recStartedAt : r.started_at || r.segs[0]?.t_start || now;
  return {
    schema: LIVE_SCHEMA,
    made_at: new Date(now).toISOString(),
    phase,
    lesson: r.lesson,
    engine: r.engine,
    lang: r.lang,
    speaker: 'teacher_mic',
    note: '수업 중 어림 전사 (선생님 기본 마이크, 브라우저 음성 인식). 시각은 결과가 온 때 기준이라 1~2초 어긋날 수 있다. 정확한 전사는 수업 뒤 녹화로.',
    t0: new Date(t0).toISOString(),
    t0_source: recStartedAt ? 'recording' : 'transcript',
    segments: r.segs.map((s, i) => ({ i, t_start: sec(s.t_start - t0), t_end: sec(s.t_end - t0), text: s.text })),
  };
}

export function transcriptFileName(stem: string) {
  return `${stem}_live_transcript.json`;
}
