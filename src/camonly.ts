// 카메라만 보기 (12/02): 선생님 위 줄의 단추 하나로 두 사람 화면 모두 '두 카메라 크게'(영상 통화처럼) ↔ 판.
// 새 동기 길을 만들지 않는다 — 교실(classroom.ts)이 이미 쓰는 판 설정 camView('board' | 'cams')를 그대로 쓴다.
// (카메라 칸 안의 '얼굴 크게' 단추와 같은 값이라 둘 중 어느 것을 눌러도 같다.)
// 판은 숨기기만 하고 끄지 않는다: Yjs 연결·필기·녹화는 그대로 돈다. 녹화는 예전처럼 판(.stage)만 찍는다.
import type { BoardStore } from './store';
import type { Call } from './call';

export type CamView = 'board' | 'cams';
export const CAM_VIEW_KEY = 'camView';

export const readView = (get: (k: string, d: CamView) => CamView): CamView => (get(CAM_VIEW_KEY, 'board') === 'cams' ? 'cams' : 'board');
export const flip = (v: CamView): CamView => (v === 'cams' ? 'board' : 'cams');
export const buttonLabel = (v: CamView) => (v === 'cams' ? '판 보기' : '카메라만');

export class CamOnlyToggle {
  readonly btn: HTMLButtonElement;
  private offs: Array<() => void> = [];

  constructor(
    private store: BoardStore,
    private call: Call | null,
  ) {
    this.btn = document.createElement('button');
    this.btn.type = 'button';
    this.btn.className = 'camonly-btn';
    this.btn.hidden = true;
    this.btn.addEventListener('click', () => this.set(flip(this.view())));
    const obs = () => this.render();
    store.settings.observe(obs);
    this.offs.push(() => store.settings.unobserve(obs));
    if (call) this.offs.push(call.on(() => this.render()));
    this.render();
  }

  view(): CamView {
    return readView((k, d) => this.store.getSetting<CamView>(k, d));
  }

  set(v: CamView) {
    if (v === this.view()) return;
    this.store.setSetting(CAM_VIEW_KEY, v);
    this.store.log({ kind: 'call', data: { op: 'view', view: v, by: 'top' } });
  }

  private render() {
    const v = this.view();
    // 카메라를 켠 뒤에만 (끄면 크게 볼 것이 없다). 카메라만 보기 중이면 언제나 돌아갈 수 있게 둔다
    this.btn.hidden = !this.call?.local && v !== 'cams';
    this.btn.textContent = buttonLabel(v);
    this.btn.classList.toggle('on', v === 'cams');
    this.btn.title = v === 'cams' ? '판으로 돌아가요 · 학생 화면도 같이' : '두 카메라만 크게 · 학생 화면도 같이 (판은 뒤에서 그대로)';
    this.btn.setAttribute('aria-pressed', String(v === 'cams'));
  }

  destroy() {
    this.offs.forEach((f) => f());
    this.btn.remove();
  }
}
