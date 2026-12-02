// 수업 계획 칸 (12/02, 선생님 화면만): 계획 파일 끌어 놓기 · 순서 없는 할 일 목록 · 했음/하는 중/좋음 · 한 줄 더하기 · 수업 뒤 검토
// 학생 기기·Yjs 문서·동기 서버로 아무것도 보내지 않는다. 계획이 없으면 위 줄의 '계획' 단추 하나만 있다.
import { h, toast, downloadBlob } from './ui';
import {
  KIND_LABEL,
  PLAN_KINDS,
  SKIP_WHY,
  PlanError,
  act,
  addAdhoc,
  allItems,
  buildReview,
  counts,
  likedDone,
  newSession,
  parsePlan,
  reviewFileName,
  reviewRows,
  setSkip,
  stateOf,
  type Action,
  type ItemKind,
  type PlanItem,
  type PlanSession,
  type SkipWhy,
} from './plan';
import { PlanStore, storedKeys } from './planstore';
import { LivePanel } from './livepanel';
import type { TranscriberFactory } from './transcribe';

type Writer = { write(d: Blob): Promise<void>; close(): Promise<void> };
type OpenWriter = (name: string) => Promise<Writer | null>;

export interface PlanHost {
  root: HTMLElement;
  boardId: string;
  now: () => number; // 판 시계 (사건 기록과 같은 시계)
  recStartedAt?: () => number | null; // 녹화 시작 (전사 시각 0). 없으면 전사 시작
  transcriber?: TranscriberFactory; // 시험·다른 엔진용 (기본: 브라우저 음성 인식)
}

const STAR = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 3.6l2.5 5.3 5.8.7-4.3 4 1.1 5.7L12 16.5l-5.1 2.8 1.1-5.7-4.3-4 5.8-.7z" fill="currentColor" fill-opacity="var(--star-fill, 0)" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>';

export class PlanPanel {
  readonly btn: HTMLButtonElement;
  private panel: HTMLElement;
  private body: HTMLElement;
  private review: HTMLElement | null = null;
  private s: PlanSession | null = null;
  private open = false;
  private store = new PlanStore();
  private collapsed = new Set<ItemKind>();
  private expanded = new Set<string>();
  private lastOpen: { open: OpenWriter; name: string } | null = null;
  private input!: HTMLInputElement;
  readonly live: LivePanel; // 실시간 전사 줄 (기본 꺼짐)

  constructor(private host: PlanHost) {
    this.btn = h('button', { type: 'button', class: 'plan-btn', title: '수업 계획 체크 목록 (선생님 화면에만)' }, '계획') as HTMLButtonElement;
    this.btn.addEventListener('click', () => this.toggle());
    this.body = h('div', { class: 'plan-body' });
    this.panel = h('aside', { class: 'plan-panel', hidden: '', 'aria-label': '수업 계획' }, this.body);
    // 판 단축키(되돌리기·확대·Delete)와 판 끌어 놓기로 새지 않게
    for (const ev of ['keydown', 'pointerdown', 'wheel', 'dragover', 'drop'] as const) this.panel.addEventListener(ev, (e) => e.stopPropagation());
    host.root.append(this.panel);
    try {
      this.store.prune(Date.now(), storedKeys());
    } catch {
      /* ignore */
    }
    this.s = this.store.forBoard(host.boardId);
    this.open = !!this.s; // 새로고침 전에 계획이 있었으면 바로 다시 보인다
    this.live = new LivePanel({
      boardId: host.boardId,
      now: host.now,
      recStartedAt: () => host.recStartedAt?.() ?? null,
      lesson: () => (this.s ? { student: this.s.plan.lesson.student, date: this.s.plan.lesson.date } : null),
      items: () => (this.s ? allItems(this.s).map((x) => ({ id: x.id, text: x.text, follow_up: x.follow_up, keys: x.keys })) : []),
      openIds: () => new Set(this.s ? allItems(this.s).filter((x) => stateOf(this.s!, x.id).status !== 'done').map((x) => x.id) : []),
      changed: () => this.render(),
      factory: host.transcriber,
    });
    this.render();
  }

  session(): PlanSession | null {
    return this.s;
  }
  isOpen(): boolean {
    return this.open;
  }

  toggle(v = !this.open) {
    this.open = v;
    this.render();
  }

  private commit(next: PlanSession) {
    const rekey = !this.s || this.s.plan.lesson.student !== next.plan.lesson.student || this.s.plan.lesson.date !== next.plan.lesson.date;
    this.s = next;
    if (!this.store.save(next, this.host.boardId)) toast('이 기기에 체크를 저장하지 못했어요 (이 창을 닫기 전까지는 남아요)', 4000);
    if (rekey) this.live?.rekey();
    this.live?.planChanged();
    this.render();
    if (this.review) this.paintReview();
  }

  async loadFile(f: File) {
    try {
      const plan = parsePlan(await f.text());
      // 같은 수업 계획을 다시 고르면 체크를 이어 간다
      const prev = this.store.load(`${plan.lesson.student}:${plan.lesson.date}`);
      const ids = new Set(plan.items.map((x) => x.id));
      const keep = prev && prev.plan.items.every((x) => ids.has(x.id));
      this.commit(keep ? { ...prev!, plan, file: f.name } : newSession(plan, f.name, this.host.now()));
      this.open = true;
      this.render();
      toast(keep ? '계획을 다시 열었어요 · 체크는 그대로' : `계획을 열었어요 · ${plan.items.length}개`);
    } catch (e) {
      toast(e instanceof PlanError ? '계획 파일을 읽지 못했어요: ' + e.message : '계획 파일을 읽지 못했어요', 5000);
    }
  }

  private unload() {
    this.store.detach(this.host.boardId);
    this.s = null;
    this.closeReview();
    this.live.rekey();
    this.render();
  }

  private do(id: string, a: Action) {
    if (this.s) this.commit(act(this.s, id, a, this.host.now()));
  }

  // ---------- 칸 ----------
  private render() {
    if (!this.live) return; // 만드는 중
    const s = this.s;
    const c = s ? counts(s) : null;
    // 전사 제안으로 다시 그려도 치던 한 줄은 그대로
    const prevIn = this.body.querySelector('.plan-add-in') as HTMLInputElement | null;
    const typing = prevIn ? { v: prevIn.value, focus: document.activeElement === prevIn, a: prevIn.selectionStart, b: prevIn.selectionEnd } : null;
    const listScroll = (this.body.querySelector('.plan-list') as HTMLElement | null)?.scrollTop || 0;
    this.btn.textContent = c ? `계획 ${c.done}/${c.total}` : '계획';
    this.btn.classList.toggle('on', this.open);
    this.panel.hidden = !this.open;
    this.host.root.classList.toggle('plan-open', this.open);
    this.body.innerHTML = '';
    const close = h('button', { type: 'button', class: 'plan-x', title: '접기', 'aria-label': '계획 칸 접기' }, '접기');
    close.addEventListener('click', () => this.toggle(false));
    if (!s) {
      this.body.append(h('div', { class: 'plan-head' }, h('b', {}, '수업 계획'), close), this.dropZone(), this.live.el);
      return;
    }
    const L = s.plan.lesson;
    const cap = [L.level_cap?.grammar_unit ? `문형 ${L.level_cap.grammar_unit}까지` : '', L.level_cap?.vocab_max ? `낱말 L${L.level_cap.vocab_max}까지` : ''].filter(Boolean).join(' · ');
    const meta = [L.student, L.date.slice(5).replace('-', '/') + (L.start ? ' ' + L.start : ''), L.no ? `#${L.no}` : '', cap].filter(Boolean).join(' · ');
    this.body.append(h('div', { class: 'plan-head' }, h('b', {}, `수업 계획 ${c!.done}/${c!.total}`), close), h('p', { class: 'plan-meta' }, meta), this.live.el);
    const list = h('div', { class: 'plan-list' });
    const kinds: ItemKind[] = [...PLAN_KINDS, 'adhoc'];
    for (const k of kinds) {
      const items = allItems(s).filter((x) => x.kind === k);
      if (!items.length) continue;
      const left = items.filter((x) => stateOf(s, x.id).status !== 'done');
      const done = items.filter((x) => stateOf(s, x.id).status === 'done');
      const shut = this.collapsed.has(k);
      const head = h('button', { type: 'button', class: 'plan-group-h', 'aria-expanded': String(!shut), 'data-kind': k }, h('span', {}, KIND_LABEL[k]), h('span', { class: 'plan-n' }, `${done.length}/${items.length}`));
      head.addEventListener('click', () => {
        if (shut) this.collapsed.delete(k);
        else this.collapsed.add(k);
        this.render();
      });
      const g = h('section', { class: 'plan-group' + (shut ? ' shut' : ''), 'data-kind': k }, head);
      if (!shut) for (const it of [...left, ...done]) g.append(this.row(it));
      list.append(g);
    }
    this.input = h('input', { type: 'text', class: 'plan-add-in', placeholder: '수업 중 떠오른 것 한 줄 + Enter', maxlength: '300' }) as HTMLInputElement;
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing && this.input.value.trim()) {
        const v = this.input.value;
        this.commit(addAdhoc(this.s!, v, this.host.now()));
        this.input.value = '';
        (this.body.querySelector('.plan-add-in') as HTMLInputElement | null)?.focus();
      }
    });
    const reviewBtn = h('button', { type: 'button', class: 'plan-review-btn' }, '수업 뒤 검토');
    reviewBtn.addEventListener('click', () => this.openReview());
    const off = h('button', { type: 'button', class: 'linkish plan-unload', title: '이 판에서 계획을 내려요 (체크는 이 기기에 남아요)' }, '계획 내리기');
    off.addEventListener('click', () => this.unload());
    this.body.append(list, h('div', { class: 'plan-add' }, this.input), h('div', { class: 'plan-foot' }, reviewBtn, off));
    list.scrollTop = listScroll;
    if (typing) {
      this.input.value = typing.v;
      if (typing.focus) {
        this.input.focus();
        try {
          this.input.setSelectionRange(typing.a, typing.b);
        } catch {
          /* ignore */
        }
      }
    }
  }

  private row(it: PlanItem): HTMLElement {
    const s = this.s!;
    const st = stateOf(s, it.id);
    const cb = h('input', { type: 'checkbox', class: 'plan-cb', 'aria-label': '했음' }) as HTMLInputElement;
    cb.checked = st.status === 'done';
    cb.addEventListener('change', () => this.do(it.id, cb.checked ? 'done' : 'undone'));
    const txt = h('button', { type: 'button', class: 'plan-text', title: [it.text, it.follow_up ? '이어서: ' + it.follow_up : '', it.note || ''].filter(Boolean).join('\n') }, it.text);
    txt.addEventListener('click', () => {
      if (this.expanded.has(it.id)) this.expanded.delete(it.id);
      else this.expanded.add(it.id);
      this.render();
    });
    const doing = h('button', { type: 'button', class: 'plan-doing' + (st.status === 'doing' ? ' on' : ''), title: '지금 하는 중', 'aria-pressed': String(st.status === 'doing') }, '하는 중');
    doing.addEventListener('click', () => this.do(it.id, st.status === 'doing' ? 'not_doing' : 'doing'));
    if (st.status === 'done') doing.hidden = true;
    const star = h('button', { type: 'button', class: 'plan-star' + (st.liked ? ' on' : ''), title: st.liked ? '좋음 표시 지우기' : '좋았던 것', 'aria-label': '좋음', 'aria-pressed': String(st.liked) });
    star.innerHTML = STAR;
    star.addEventListener('click', () => this.do(it.id, st.liked ? 'unlike' : 'like'));
    const sugg = st.status !== 'done' && this.live.isSuggested(it.id);
    const cls = 'plan-item' + (sugg ? ' plan-sugg' : '') + (st.status !== 'done' && this.live.isNow(it.id) ? ' plan-now' : '');
    const row = h('div', { class: cls, 'data-id': it.id, 'data-status': st.status }, h('label', { class: 'plan-cbw' }, cb), txt, doing, star);
    if (sugg) {
      // 전사에서 '한 것 같음' — 흐리게만. 선생님이 '맞아요'를 눌러야 체크된다. '아니에요'는 이 수업에서 다시 안 나온다
      const yes = h('button', { type: 'button', class: 'plan-sugg-yes', title: '했음으로 체크' }, '맞아요');
      yes.addEventListener('click', () => {
        this.live.accepted(it.id);
        this.do(it.id, 'done');
      });
      const no = h('button', { type: 'button', class: 'linkish plan-sugg-no', title: '이 항목은 이 수업에서 다시 묻지 않아요' }, '아니에요');
      no.addEventListener('click', () => this.live.dismissed(it.id));
      row.append(h('div', { class: 'plan-sugg-line' }, h('span', {}, '한 것 같음'), yes, no));
    }
    if (this.expanded.has(it.id)) {
      const more = h('div', { class: 'plan-more' });
      if (it.follow_up) more.append(h('p', {}, '이어서: ' + it.follow_up));
      if (it.note) more.append(h('p', { class: 'plan-note' }, it.note));
      if (it.source) more.append(h('p', { class: 'plan-src' }, '출처: ' + it.source));
      if (more.childElementCount) row.append(more);
    }
    return row;
  }

  private dropZone(): HTMLElement {
    const pick = h('input', { type: 'file', accept: '.json,application/json', hidden: '' }) as HTMLInputElement;
    pick.addEventListener('change', () => {
      const f = pick.files?.[0];
      if (f) void this.loadFile(f);
      pick.value = '';
    });
    const choose = h('button', { type: 'button', class: 'plan-pick' }, '파일 고르기');
    choose.addEventListener('click', () => pick.click());
    const zone = h('div', { class: 'plan-drop' }, h('p', {}, '계획 파일(kwd-plan/v1 .json)을 여기에 끌어 놓거나'), choose, pick, h('p', { class: 'plan-meta' }, '이 기기에만 둬요. 학생 화면·판 문서·서버로 가지 않아요.'));
    zone.addEventListener('dragover', (e) => {
      e.preventDefault();
      zone.classList.add('over');
    });
    zone.addEventListener('dragleave', () => zone.classList.remove('over'));
    zone.addEventListener('drop', (e) => {
      e.preventDefault();
      zone.classList.remove('over');
      const f = e.dataTransfer?.files?.[0];
      if (f) void this.loadFile(f);
    });
    return zone;
  }

  // ---------- 수업 뒤 검토 ----------
  openReview() {
    if (!this.s) return;
    if (!this.review) {
      this.review = h('div', { class: 'plan-review', role: 'dialog', 'aria-label': '수업 뒤 검토' });
      for (const ev of ['keydown', 'pointerdown', 'wheel'] as const) this.review.addEventListener(ev, (e) => e.stopPropagation());
      this.host.root.append(this.review);
    }
    this.paintReview();
  }
  private closeReview() {
    this.review?.remove();
    this.review = null;
  }

  private paintReview() {
    const s = this.s;
    const box = this.review;
    if (!s || !box) return;
    const keepScroll = (box.querySelector('.pr-card') as HTMLElement | null)?.scrollTop || 0;
    box.innerHTML = '';
    const rows = reviewRows(s);
    const liked = likedDone(s);
    const card = h('div', { class: 'pr-card' });
    const c = counts(s);
    card.append(h('h2', {}, '수업 뒤 검토'), h('p', { class: 'plan-meta' }, `${s.plan.lesson.student} · ${s.plan.lesson.date} · 한 것 ${c.done} / ${c.total} · 못 한 것 ${rows.length}`));
    if (liked.length) {
      const ul = h('ul', { class: 'pr-liked' });
      for (const it of liked) ul.append(h('li', {}, `${KIND_LABEL[it.kind]} · ${it.text}`));
      card.append(h('h3', {}, '좋았던 것 (한 것)'), ul);
    }
    card.append(h('h3', {}, rows.length ? '못 한 것' : '못 한 것이 없어요'));
    for (const it of rows) {
      const sk = s.skip[it.id] || null;
      const st = stateOf(s, it.id);
      const choice = (code: 'good_no_time' | 'not_good', label: string) => {
        const b = h('button', { type: 'button', class: 'pr-choice' + (sk?.code === code ? ' on' : ''), 'data-code': code, 'aria-pressed': String(sk?.code === code) }, label);
        b.addEventListener('click', () => this.commit(setSkip(s, it.id, sk?.code === code ? null : { code, why: [], note: '' })));
        return b;
      };
      const row = h('div', { class: 'pr-row', 'data-id': it.id }, h('p', { class: 'pr-text' }, h('span', { class: 'pr-kind' }, KIND_LABEL[it.kind] + (st.status === 'doing' ? ' · 하다 멈춤' : '') + (st.liked ? ' · 좋음' : '')), it.text), h('div', { class: 'pr-choices' }, choice('good_no_time', '좋았지만 시간 없음'), choice('not_good', '별로')));
      if (sk?.code === 'not_good') {
        const chips = h('div', { class: 'pr-why' });
        for (const [w, label] of SKIP_WHY) {
          const on = sk.why.includes(w);
          const b = h('button', { type: 'button', class: 'pr-chip' + (on ? ' on' : ''), 'data-why': w, 'aria-pressed': String(on) }, label);
          b.addEventListener('click', () => this.commit(setSkip(s, it.id, { ...sk, why: on ? sk.why.filter((x) => x !== w) : [...sk.why, w as SkipWhy] })));
          chips.append(b);
        }
        const note = h('input', { type: 'text', class: 'pr-note', placeholder: '짧게 (선택)', maxlength: '200', value: sk.note }) as HTMLInputElement;
        note.addEventListener('change', () => this.commit(setSkip(this.s!, it.id, { ...(this.s!.skip[it.id] || sk), note: note.value })));
        chips.append(note);
        row.append(chips);
      }
      card.append(row);
    }
    const dl = h('button', { type: 'button', class: 'pr-dl' }, '검토 내려받기 (_plan_review.json)');
    dl.addEventListener('click', () => void this.saveReview());
    const close = h('button', { type: 'button', class: 'linkish pr-close' }, '닫기');
    close.addEventListener('click', () => this.closeReview());
    card.append(h('p', { class: 'plan-meta' }, '다 고르지 않아도 돼요. 고른 것은 이 기기에 바로 남아요.'), h('div', { class: 'pr-foot' }, dl, close));
    box.append(card);
    card.scrollTop = keepScroll;
  }

  reviewJson(phase: 'lesson_end' | 'review' = 'review'): string | null {
    return this.s ? JSON.stringify(buildReview(this.s, this.host.now(), phase), null, 1) : null;
  }

  private async saveReview() {
    const s = this.s;
    if (!s) return;
    const text = this.reviewJson('review')!;
    const blob = new Blob([text], { type: 'application/json' });
    downloadBlob(reviewFileName(s), blob);
    // 수업 폴더(KWD 폴더 연결)에 수업 끝 사본을 썼으면 같은 자리에 검토를 마친 것으로 다시 쓴다
    if (this.lastOpen) {
      try {
        const w = await this.lastOpen.open(this.lastOpen.name);
        if (w) {
          await w.write(blob);
          await w.close();
          toast('검토를 내려받고 수업 폴더에도 저장했어요', 4000);
          return;
        }
      } catch {
        /* 내려받기는 이미 됨 */
      }
    }
    toast('검토를 내려받았어요', 3000);
  }

  // 수업 끝: 녹화 묶음(_rec.json 옆)에 그 순간의 체크 상태를 사본으로 (phase=lesson_end). 계획이 없으면 아무것도 안 한다
  async writeSidecar(recMeta: string, open: OpenWriter | null, attach: ((name: string, blob: Blob) => Promise<void>) | null): Promise<string | null> {
    const text = this.reviewJson('lesson_end');
    if (!text || !/_rec\.json$/.test(recMeta)) return null;
    const name = recMeta.replace(/_rec\.json$/, '_plan_review.json');
    const blob = new Blob([text], { type: 'application/json' });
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

  // 수업 끝: 전사가 있으면 _rec.json 옆에 _live_transcript.json (없으면 아무것도 안 한다)
  writeTranscriptSidecar(recMeta: string, open: OpenWriter | null, attach: ((name: string, blob: Blob) => Promise<void>) | null) {
    return this.live.writeSidecar(recMeta, open, attach);
  }

  destroy() {
    this.live.destroy();
    this.closeReview();
    this.panel.remove();
    this.host.root.classList.remove('plan-open');
  }
}
