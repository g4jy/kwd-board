// 수업 계획 칸 안의 실시간 전사 줄 (12/02 3단계, 선생님 화면만). 기본은 꺼짐.
// 켜면 처음 한 번 "선생님 목소리가 브라우저 회사의 음성 인식 서버로 가요" 안내 → 켜기.
// 전사 글·제안은 이 브라우저 메모리 + localStorage 에만. Yjs 문서·동기 서버·학생 기기로 가지 않는다.
// 녹화·통화와는 아무것도 나누지 않는다 (전사기가 멈추거나 오류가 나도 녹화는 그대로).
import { h, toast, downloadBlob } from './ui';
import { defaultTranscriber, type Transcriber, type TranscriberFactory, type TState } from './transcribe';
import { accept, buildMatcher, dismiss, step, type MatchItem, type Matcher } from './planmatch';
import { LiveStore, addSeg, boardKey, buildExport, newRecord, transcriptFileName, type LiveRecord } from './livetranscript';
import { storedKeys } from './planstore';

type Writer = { write(d: Blob): Promise<void>; close(): Promise<void> };
type OpenWriter = (name: string) => Promise<Writer | null>;

const ON_KEY = 'kwd.live.on'; // 이 브라우저에서 켜 두었나 (다시 열면 그대로)
const ACK_KEY = 'kwd.live.ack'; // 안내를 한 번 봤나
const SHOW_LINES = 3;
const TICK_MS = 5000;

const STATE_LABEL: Record<TState, string> = {
  idle: '꺼짐',
  starting: '켜는 중',
  listening: '듣는 중',
  restarting: '듣는 중',
  backoff: '잠깐 끊김 · 다시 켜는 중',
  denied: '마이크·음성 인식 허락이 없어요',
  unsupported: '이 브라우저는 전사가 안 돼요 (크롬·엣지에서)',
};

function getLS(k: string): string | null {
  try {
    return window.localStorage.getItem(k);
  } catch {
    return null;
  }
}
function setLS(k: string, v: string) {
  try {
    window.localStorage.setItem(k, v);
  } catch {
    /* ignore */
  }
}

export interface LiveHost {
  boardId: string;
  now: () => number;
  recStartedAt: () => number | null;
  lesson: () => { student: string; date: string } | null;
  items: () => MatchItem[]; // 계획 항목 (없으면 [])
  openIds: () => Set<string>; // 아직 안 한 항목
  changed: () => void; // 제안·지금 표시가 바뀌었다 → 계획 칸 다시 그리기
  factory?: TranscriberFactory;
}

export class LivePanel {
  readonly el: HTMLElement;
  private eng: Transcriber | null = null;
  private st: TState = 'idle';
  private on = false;
  private shut = false;
  private interim = '';
  private rec: LiveRecord;
  private store = new LiveStore();
  private matcher: Matcher | null = null;
  private matcherSig = '';
  private nowId: string | null = null;
  private tick: number | null = null;
  private notice = false;
  private lastOpen: { open: OpenWriter; name: string } | null = null;

  constructor(private host: LiveHost) {
    this.el = h('section', { class: 'live', 'aria-label': '실시간 전사' });
    try {
      this.store.prune(Date.now(), storedKeys());
    } catch {
      /* ignore */
    }
    this.rec = this.loadRec();
    this.paint();
    if (getLS(ON_KEY) === '1' && getLS(ACK_KEY) === '1') this.start();
  }

  // ---------- 수업 열쇠 ----------
  private keyNow(): string {
    const L = this.host.lesson();
    return L ? `${L.student}:${L.date}` : boardKey(this.host.boardId, this.host.now());
  }
  private loadRec(): LiveRecord {
    const key = this.keyNow();
    return this.store.load(key) || newRecord(key, this.host.boardId, this.host.lesson(), this.host.now());
  }
  // 계획을 열거나 내렸을 때 (계획 칸이 부른다)
  rekey() {
    const key = this.keyNow();
    if (key === this.rec.key) return;
    const L = this.host.lesson();
    const moved = L ? this.store.adopt(this.rec.key, key, L, this.host.now()) : this.store.load(key);
    this.rec = moved || newRecord(key, this.host.boardId, L, this.host.now());
    this.matcherSig = '';
    this.run();
  }

  // ---------- 켜기·끄기 ----------
  isOn() {
    return this.on;
  }
  private askOn() {
    if (getLS(ACK_KEY) === '1') return this.start();
    this.notice = true;
    this.paint();
  }
  start() {
    if (this.on) return;
    this.on = true;
    this.notice = false;
    setLS(ON_KEY, '1');
    try {
      if (!this.eng) {
        const f = this.host.factory || defaultTranscriber;
        this.eng = f({
          now: () => this.host.now(),
          interim: (t) => this.onInterim(t),
          final: (s) => this.onFinal(s),
          state: (s) => this.onState(s),
        });
      }
      this.eng.start();
    } catch (e) {
      console.warn('live transcript start', e);
      this.onState('unsupported');
    }
    if (this.tick === null) this.tick = window.setInterval(() => this.run(), TICK_MS);
    this.paint();
  }
  stop(remember = true) {
    this.on = false;
    if (remember) setLS(ON_KEY, '0');
    try {
      this.eng?.stop();
    } catch {
      /* ignore */
    }
    if (this.tick !== null) window.clearInterval(this.tick);
    this.tick = null;
    this.interim = '';
    this.st = 'idle';
    if (this.nowId) {
      this.nowId = null;
      this.host.changed();
    }
    this.paint();
  }

  private onState(s: TState) {
    this.st = s;
    if (s === 'unsupported' || s === 'denied') {
      this.on = false;
      if (this.tick !== null) window.clearInterval(this.tick);
      this.tick = null;
    }
    this.paint();
  }
  private onInterim(t: string) {
    if (t === this.interim) return;
    this.interim = t;
    this.paintLines();
  }
  private onFinal(seg: { t_start: number; t_end: number; text: string }) {
    try {
      this.rec = addSeg(this.rec, seg);
      if (!this.rec.lesson) this.rec.lesson = this.host.lesson();
      this.store.save(this.rec, this.host.now());
      this.run();
      this.paintLines();
    } catch (e) {
      console.warn('live transcript', e);
    }
  }

  // ---------- 맞추기 ----------
  private run() {
    try {
      const items = this.host.items();
      if (!items.length) {
        if (this.nowId) {
          this.nowId = null;
          this.host.changed();
        }
        return;
      }
      const sig = JSON.stringify(items);
      if (sig !== this.matcherSig) {
        this.matcher = buildMatcher(items);
        this.matcherSig = sig;
      }
      const r = step(this.matcher!, this.rec.match, this.rec.segs, this.host.openIds(), this.host.now());
      const nowId = this.on ? r.now : null;
      const changed = nowId !== this.nowId || JSON.stringify(r.state.suggested) !== JSON.stringify(this.rec.match.suggested);
      this.nowId = nowId;
      if (changed) {
        this.rec = { ...this.rec, match: r.state };
        this.store.save(this.rec, this.host.now());
        this.host.changed();
      }
    } catch (e) {
      console.warn('plan match', e);
    }
  }
  isSuggested(id: string) {
    return id in this.rec.match.suggested;
  }
  isNow(id: string) {
    return this.nowId === id;
  }
  // 선생님이 '맞아요' → 체크는 계획 칸이 한다. 여기서는 제안만 내린다
  accepted(id: string) {
    this.rec = { ...this.rec, match: accept(this.rec.match, id) };
    this.store.save(this.rec, this.host.now());
  }
  dismissed(id: string) {
    this.rec = { ...this.rec, match: dismiss(this.rec.match, id) };
    if (this.nowId === id) this.nowId = null;
    this.store.save(this.rec, this.host.now());
    this.host.changed();
  }
  // 계획 체크가 바뀌면 (했음은 제안에서 빠진다)
  planChanged() {
    this.run();
  }

  // ---------- 화면 ----------
  private paint() {
    const el = this.el;
    el.innerHTML = '';
    const btn = h('button', { type: 'button', class: 'live-toggle' + (this.on ? ' on' : ''), 'aria-pressed': String(this.on) }, this.on ? '전사 끄기' : '전사 켜기');
    btn.addEventListener('click', () => (this.on ? this.stop() : this.askOn()));
    const state = h('span', { class: 'live-state', 'data-state': this.st }, this.on || this.st === 'unsupported' || this.st === 'denied' ? STATE_LABEL[this.st] : '선생님 목소리만 · 이 기기에만');
    const fold = h('button', { type: 'button', class: 'linkish live-fold', 'aria-expanded': String(!this.shut) }, this.shut ? '펼치기' : '접기');
    fold.addEventListener('click', () => {
      this.shut = !this.shut;
      this.paint();
    });
    el.classList.toggle('shut', this.shut);
    el.append(h('div', { class: 'live-head' }, btn, state, ...(this.rec.segs.length || this.on ? [fold] : [])));
    if (this.notice) {
      const ok = h('button', { type: 'button', class: 'live-ok' }, '알겠어요, 켜기');
      ok.addEventListener('click', () => {
        setLS(ACK_KEY, '1');
        this.start();
      });
      const no = h('button', { type: 'button', class: 'linkish live-no' }, '그만두기');
      no.addEventListener('click', () => {
        this.notice = false;
        this.paint();
      });
      el.append(
        h(
          'div',
          { class: 'live-notice', role: 'note' },
          h('p', {}, '전사를 켜면 선생님 목소리가 브라우저 회사의 음성 인식 서버로 가요 (크롬·엣지는 구글·마이크로소프트). 이 컴퓨터의 기본 마이크가 듣는 소리가 가니 헤드폰을 쓰시면 선생님 목소리만 가요.'),
          h('p', {}, '전사 글은 이 기기에만 남고 학생 화면·판 문서·서버로 가지 않아요. 계획 항목과 맞으면 "한 것 같음"으로만 보이고, 체크는 선생님이 해요.'),
          h('div', { class: 'live-notice-acts' }, ok, no),
        ),
      );
    }
    el.append(h('div', { class: 'live-lines', 'aria-live': 'off' }));
    if (this.rec.segs.length) {
      const dl = h('button', { type: 'button', class: 'linkish live-dl' }, `전사 내려받기 (${this.rec.segs.length}줄)`);
      dl.addEventListener('click', () => void this.download());
      el.append(h('div', { class: 'live-foot' }, dl));
    }
    this.paintLines();
  }

  private paintLines() {
    const box = this.el.querySelector('.live-lines') as HTMLElement | null;
    if (!box) return;
    box.innerHTML = '';
    if (this.shut) return;
    for (const s of this.rec.segs.slice(-SHOW_LINES)) box.append(h('p', { class: 'live-line' }, s.text));
    if (this.interim && this.on) box.append(h('p', { class: 'live-line live-interim' }, this.interim));
    const dl = this.el.querySelector('.live-dl');
    if (dl) dl.textContent = `전사 내려받기 (${this.rec.segs.length}줄)`;
    else if (this.rec.segs.length) this.paint();
  }

  // ---------- 내보내기 ----------
  hasTranscript() {
    return this.rec.segs.length > 0;
  }
  json(phase: 'lesson_end' | 'download'): string {
    return JSON.stringify(buildExport(this.rec, this.host.now(), this.host.recStartedAt(), phase), null, 1);
  }
  private stem(): string {
    if (this.lastOpen) return this.lastOpen.name.replace(/_live_transcript\.json$/, '');
    const L = this.rec.lesson || this.host.lesson();
    return L ? `${L.student} ${L.date}` : `${this.host.boardId} ${this.rec.key.slice(-10)}`;
  }
  private async download() {
    const blob = new Blob([this.json('download')], { type: 'application/json' });
    downloadBlob(transcriptFileName(this.stem()), blob);
    if (this.lastOpen) {
      try {
        const w = await this.lastOpen.open(this.lastOpen.name);
        if (w) {
          await w.write(blob);
          await w.close();
          toast('전사를 내려받고 수업 폴더에도 저장했어요', 3500);
          return;
        }
      } catch {
        /* 내려받기는 이미 됨 */
      }
    }
    toast('전사를 내려받았어요', 2500);
  }
  // 수업 끝: _rec.json 옆에 <녹화 이름>_live_transcript.json (전사가 한 줄도 없으면 아무것도 안 한다)
  async writeSidecar(recMeta: string, open: OpenWriter | null, attach: ((name: string, blob: Blob) => Promise<void>) | null): Promise<string | null> {
    if (!this.hasTranscript() || !/_rec\.json$/.test(recMeta)) return null;
    const name = recMeta.replace(/_rec\.json$/, '_live_transcript.json');
    const blob = new Blob([this.json('lesson_end')], { type: 'application/json' });
    if (attach) {
      await attach(name, blob);
      return name;
    }
    const w = open ? await open(name) : null;
    if (!w) return null;
    await w.write(blob);
    await w.close();
    this.lastOpen = { open: open!, name };
    return name;
  }

  destroy() {
    this.stop(false);
    this.el.remove();
  }
}
