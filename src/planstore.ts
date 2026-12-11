// 수업 계획 체크 상태를 이 기기(선생님 브라우저) localStorage 에 수업마다 둔다 → 수업 중 새로고침해도 체크가 남는다.
// 서버·Yjs 문서로는 보내지 않는다. 열쇠: kwd.plan.v1:<학생 번호>:<날짜>, 판 → 수업 연결: kwd.plan.board:<판 id>
import { lessonKey, parsePlan, type PlanSession } from './plan';

export interface KV {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}
const PREFIX = 'kwd.plan.v1:';
const BOARD = 'kwd.plan.board:';
const KEEP_DAYS = 45; // 오래된 수업 계획은 지운다 (이 기기에 학생 이야기가 쌓이지 않게)

function ls(): KV | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export class PlanStore {
  constructor(private kv: KV | null = ls()) {}

  save(s: PlanSession, boardId?: string): boolean {
    if (!this.kv) return false;
    const key = lessonKey(s.plan);
    try {
      this.kv.setItem(PREFIX + key, JSON.stringify(s));
      if (boardId) this.kv.setItem(BOARD + boardId, key);
      return true;
    } catch {
      return false; // 저장 공간 가득 참 → 메모리에는 남는다
    }
  }

  load(key: string): PlanSession | null {
    if (!this.kv) return null;
    try {
      const raw = this.kv.getItem(PREFIX + key);
      if (!raw) return null;
      const j = JSON.parse(raw) as PlanSession;
      const plan = parsePlan(j.plan); // 손상된 저장본은 버린다
      return {
        plan,
        file: String(j.file || ''),
        loaded_at: Number(j.loaded_at) || 0,
        added: Array.isArray(j.added) ? j.added.filter((x) => x && x.kind === 'adhoc' && typeof x.text === 'string') : [],
        added_at: j.added_at && typeof j.added_at === 'object' ? j.added_at : {},
        state: j.state && typeof j.state === 'object' ? j.state : {},
        skip: j.skip && typeof j.skip === 'object' ? j.skip : {},
      };
    } catch {
      return null;
    }
  }

  forBoard(boardId: string): PlanSession | null {
    if (!this.kv) return null;
    try {
      const key = this.kv.getItem(BOARD + boardId);
      return key ? this.load(key) : null;
    } catch {
      return null;
    }
  }

  // 이 판에서 계획 내리기 (저장본은 남긴다 — 같은 파일을 다시 고르면 체크가 돌아온다)
  detach(boardId: string) {
    try {
      this.kv?.removeItem(BOARD + boardId);
    } catch {
      /* ignore */
    }
  }

  // KEEP_DAYS 보다 오래된 수업 날짜의 계획을 지운다. 지운 수
  prune(now: number, keys: string[]): number {
    if (!this.kv) return 0;
    let n = 0;
    for (const k of keys) {
      if (!k.startsWith(PREFIX)) continue;
      const d = Date.parse(k.slice(k.lastIndexOf(':') + 1) + 'T00:00:00Z');
      if (Number.isFinite(d) && now - d > KEEP_DAYS * 86400000) {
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

export function storedKeys(): string[] {
  try {
    return Object.keys(window.localStorage);
  } catch {
    return [];
  }
}
