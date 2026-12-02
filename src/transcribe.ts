// 실시간 전사기 (12/02 3단계, 선생님 화면만): 좁은 틀 하나 + 브라우저 내장 음성 인식(Web Speech API) 구현 하나.
// 나중에 유료 스트리밍 전사로 바꿀 때는 같은 틀(Transcriber)을 따르는 구현만 더하면 된다 — 화면·맞추기·저장은 그대로.
// 규칙: 수업 화면으로 절대 던지지 않는다(모든 브라우저 호출을 try 로 감쌈). 녹화·통화와는 아무것도 나누지 않는다
// (MediaStream 을 받지 않고, 브라우저가 기본 마이크를 스스로 연다 → docs/live-transcript.md).

export interface Segment {
  t_start: number; // 판 시계 ms (말이 처음 잡힌 때, 어림)
  t_end: number; // 판 시계 ms (끝난 결과가 온 때)
  text: string;
}

// idle: 꺼짐 · starting: 켜는 중 · listening: 듣는 중 · restarting: 브라우저가 끊어서 다시 켜는 중
// backoff: 오류가 이어져 잠깐 쉬었다 다시 · denied: 마이크/음성 인식 허락 없음(다시 안 켬) · unsupported: 이 브라우저에 없음
export type TState = 'idle' | 'starting' | 'listening' | 'restarting' | 'backoff' | 'denied' | 'unsupported';

export interface TranscriberHooks {
  now(): number;
  interim(text: string): void;
  final(seg: Segment): void;
  state(s: TState, info?: string): void;
}

export interface Transcriber {
  readonly engine: string; // 기록용 이름 (예: webspeech)
  readonly lang: string;
  start(): void;
  stop(): void;
}

// ---------- Web Speech (크롬·엣지: webkitSpeechRecognition) ----------

// 브라우저 음성 인식 객체에서 쓰는 만큼만
interface SRAlt {
  transcript: string;
}
interface SRResult {
  readonly isFinal: boolean;
  readonly length: number;
  [i: number]: SRAlt;
}
interface SREvent {
  resultIndex: number;
  results: { length: number; [i: number]: SRResult };
}
interface SR {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((e: SREvent) => void) | null;
  onerror: ((e: { error: string; message?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
export type SRCtor = new () => SR;

export function findSpeechCtor(w: unknown = typeof window !== 'undefined' ? window : undefined): SRCtor | null {
  try {
    const o = w as { SpeechRecognition?: SRCtor; webkitSpeechRecognition?: SRCtor } | undefined;
    return o?.SpeechRecognition || o?.webkitSpeechRecognition || null;
  } catch {
    return null;
  }
}

export interface WebSpeechOpts {
  lang?: string;
  ctor?: SRCtor | null; // 시험에서 가짜를 넣는다. 안 주면 start() 때 window 에서 찾는다
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
}

// 오류 이름 → 어떻게 할지 (https://webaudio.github.io/web-speech-api/#speechreco-error)
const QUIET_ERRORS = new Set(['no-speech', 'aborted']); // 조용했을 뿐 → 바로 다시
const FATAL_ERRORS = new Set(['not-allowed', 'service-not-allowed', 'language-not-supported']); // 다시 켜도 안 됨
export const BACKOFF_MS = [1000, 2000, 4000, 8000, 16000, 30000];
const RESTART_MS = 250;
const SHORT_SESSION_MS = 1500; // 이보다 짧게 끝나고 아무 결과도 없으면 실패로 센다 (끊겼다 켜졌다 무한 반복 막기)

export class WebSpeechTranscriber implements Transcriber {
  readonly engine = 'webspeech';
  readonly lang: string;
  private rec: SR | null = null;
  private want = false;
  private fails = 0;
  private timer: unknown = null;
  private sessionAt = 0;
  private gotResult = false;
  private fatal = false;
  private firstSeen = new Map<number, number>(); // 이번 세션 결과 번호 → 처음 잡힌 시각
  private lastErr = '';
  private setTimer: (fn: () => void, ms: number) => unknown;
  private clearTimer: (h: unknown) => void;

  constructor(
    private hooks: TranscriberHooks,
    private opts: WebSpeechOpts = {},
  ) {
    this.lang = opts.lang || 'ko-KR';
    this.setTimer = opts.setTimer || ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = opts.clearTimer || ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  private emit(s: TState, info?: string) {
    try {
      this.hooks.state(s, info);
    } catch {
      /* 화면 쪽 오류는 삼킨다 */
    }
  }

  start() {
    if (this.want) return;
    this.want = true;
    this.fatal = false;
    this.fails = 0;
    this.open('starting');
  }

  stop() {
    this.want = false;
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
    const r = this.rec;
    this.rec = null;
    if (r) {
      r.onresult = r.onerror = r.onend = r.onstart = null;
      try {
        r.abort();
      } catch {
        /* ignore */
      }
    }
    this.emit('idle');
  }

  private open(phase: TState) {
    if (!this.want) return;
    const C = this.opts.ctor === undefined ? findSpeechCtor() : this.opts.ctor;
    if (!C) {
      this.want = false;
      this.emit('unsupported');
      return;
    }
    this.emit(phase);
    let r: SR;
    try {
      r = this.rec || new C();
      this.rec = r;
      r.lang = this.lang;
      r.continuous = true;
      r.interimResults = true;
      r.maxAlternatives = 1;
    } catch (e) {
      this.rec = null;
      this.retry('create:' + String((e as Error)?.name || e));
      return;
    }
    this.firstSeen.clear();
    this.gotResult = false;
    this.sessionAt = this.hooks.now();
    r.onstart = () => this.want && this.emit('listening');
    r.onresult = (e) => this.onResult(e);
    r.onerror = (e) => {
      this.lastErr = String(e?.error || 'error');
      if (FATAL_ERRORS.has(this.lastErr)) {
        this.fatal = true;
        this.want = false;
        this.emit('denied', this.lastErr);
      }
    };
    r.onend = () => this.onEnd();
    try {
      r.start();
    } catch (e) {
      // InvalidStateError: 이미 켜져 있음 → 그대로 둔다. 그 밖은 다시 시도
      if ((e as Error)?.name !== 'InvalidStateError') this.retry('start:' + String((e as Error)?.name || e));
    }
  }

  private onResult(e: SREvent) {
    try {
      const now = this.hooks.now();
      this.gotResult = true;
      this.fails = 0;
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        const text = String(res?.[0]?.transcript || '').trim();
        if (!this.firstSeen.has(i)) this.firstSeen.set(i, now);
        if (res.isFinal) {
          if (text) this.hooks.final({ t_start: Math.min(this.firstSeen.get(i)!, now), t_end: now, text });
        } else interim += (interim ? ' ' : '') + text;
      }
      this.hooks.interim(interim);
    } catch {
      /* 화면 쪽 오류는 삼킨다 */
    }
  }

  private onEnd() {
    if (!this.want || this.fatal) {
      if (!this.fatal) this.emit('idle');
      return;
    }
    try {
      this.hooks.interim('');
    } catch {
      /* ignore */
    }
    const short = this.hooks.now() - this.sessionAt < SHORT_SESSION_MS;
    const quiet = QUIET_ERRORS.has(this.lastErr);
    const err = this.lastErr;
    this.lastErr = '';
    // 크롬은 조용하거나 일정 시간이 지나면 스스로 끝낸다 → 바로 다시 켠다. 오류가 이어지면 점점 길게 쉰다
    if (this.gotResult || (!err && !short) || (quiet && !short)) {
      this.fails = 0;
      this.emit('restarting');
      this.schedule(RESTART_MS, 'restarting');
    } else this.retry(err || 'ended');
  }

  private retry(info: string) {
    if (!this.want) return;
    const ms = BACKOFF_MS[Math.min(this.fails, BACKOFF_MS.length - 1)];
    this.fails++;
    this.emit('backoff', info);
    this.schedule(ms, 'restarting');
  }

  private schedule(ms: number, phase: TState) {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = this.setTimer(() => {
      this.timer = null;
      this.open(phase);
    }, ms);
  }
}

// 전사기 고르기: 지금은 Web Speech 하나. 유료 엔진을 더하면 여기서 고른다
export type TranscriberFactory = (hooks: TranscriberHooks) => Transcriber;
export const defaultTranscriber: TranscriberFactory = (hooks) => new WebSpeechTranscriber(hooks);
export const speechSupported = () => !!findSpeechCtor();
