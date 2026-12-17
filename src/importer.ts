// 자료 가져오기: PDF(슬라이드는 PDF로 내보내서) → 쪽마다 그림 + 글자층. HTML 자료 → iframe.
import * as pdfjs from 'pdfjs-dist';
import PdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&inline';
import { randomId, TEXT_W, type BoardStore, type MaterialPage } from './store';
import { CURSOR_ARROW } from './ink';

let workerReady = false;
function ensureWorker() {
  if (workerReady) return;
  pdfjs.GlobalWorkerOptions.workerPort = new PdfWorker();
  workerReady = true;
}

// pdf.js 는 한글을 글자마다 따로 줄 때가 많다 → 같은 줄의 가까운 조각은 붙이고, 줄이 바뀌면 줄바꿈
export function joinText(items: Array<{ s: string; x: number; y: number; w: number; h: number }> | undefined): string {
  if (!items?.length) return '';
  let out = '';
  let prev: { s: string; x: number; y: number; w: number; h: number } | null = null;
  for (const it of items) {
    if (prev) {
      const sameLine = Math.abs(it.y - prev.y) < Math.max(4, prev.h * 0.5);
      if (!sameLine) out += '\n';
      else {
        const gap = it.x - (prev.x + prev.w);
        if (gap > prev.h * 0.22 && !out.endsWith(' ') && !it.s.startsWith(' ')) out += ' ';
      }
    }
    out += it.s;
    prev = it;
  }
  return out.replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').trim();
}

export interface ImportProgress {
  (done: number, total: number): void;
}

// PDF → 자료 페이지들. 현재 페이지 다음에 넣는다. 돌려주는 값: 새 페이지 id 목록
export async function importPdf(store: BoardStore, file: File | ArrayBuffer, name: string, afterIndex: number, progress?: ImportProgress, place?: (mid: string, n: number, w: number, h: number) => string): Promise<string[]> {
  ensureWorker();
  const data = file instanceof ArrayBuffer ? new Uint8Array(file) : new Uint8Array(await file.arrayBuffer());
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
  const mid = randomId(8);
  const total = doc.numPages;
  const hasText: boolean[] = [];
  const pageIds: string[] = [];
  store.doc.transact(() => store.materials.set(mid, { id: mid, name, type: 'pdf', pages: total, hasText: [] }), 'import');
  for (let n = 1; n <= total; n++) {
    const page = await doc.getPage(n);
    const base = page.getViewport({ scale: 1 });
    // 판 페이지는 폭 820. 그림은 2배(1640)로 그려 확대해도 선명하게
    const pageScale = TEXT_W / base.width;
    const w = TEXT_W;
    const hgt = Math.round(base.height * pageScale);
    const renderScale = Math.min(2, 1640 / base.width);
    const vp = page.getViewport({ scale: renderScale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(vp.width);
    canvas.height = Math.round(vp.height);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    let img = canvas.toDataURL('image/jpeg', 0.8);
    // 서버가 있으면 그림은 서버에 (웹소켓 한 번에 1MB 제한·문서 크기), 문서에는 열쇠만
    if (store.status === 'connected') {
      const blob: Blob | null = await new Promise((res) => canvas.toBlob((b) => res(b), 'image/jpeg', 0.8));
      const key = `${mid}-${n}.jpg`;
      if (blob && (await store.putBlob(key, blob))) img = 'blob:' + key;
    }
    // 글자층: 판 페이지 좌표로
    const tc = await page.getTextContent();
    const vp1 = page.getViewport({ scale: pageScale });
    const items: MaterialPage['text'] = [];
    for (const it of tc.items as Array<{ str: string; transform: number[]; width: number; height: number }>) {
      if (!it.str || !it.str.trim()) continue;
      const m = pdfjs.Util.transform(vp1.transform, it.transform);
      const fontH = Math.hypot(m[2], m[3]);
      items.push({ s: it.str, x: Math.round(m[4]), y: Math.round(m[5] - fontH), w: Math.round(it.width * pageScale), h: Math.round(fontH) });
    }
    hasText.push(items.length > 0);
    store.doc.transact(() => {
      store.matdata.set(`${mid}/${n}`, { img, w, h: hgt, text: items });
    }, 'import');
    if (place) pageIds.push(place(mid, n, w, hgt));
    else {
      const pid = randomId(8);
      store.addPage({ id: pid, kind: 'material', mid, n, w, h: hgt }, afterIndex + n);
      pageIds.push(pid);
    }
    progress?.(n, total);
    page.cleanup();
  }
  store.doc.transact(() => store.materials.set(mid, { id: mid, name, type: 'pdf', pages: total, hasText }), 'import');
  store.log({ kind: 'material', id: mid, data: { op: 'import', type: 'pdf', name, pages: total, withText: hasText.filter(Boolean).length } });
  await doc.destroy();
  return pageIds;
}

export async function importHtml(store: BoardStore, html: string, name: string, afterIndex: number): Promise<string> {
  const mid = randomId(8);
  const pid = randomId(8);
  const w = TEXT_W;
  const hgt = 1160;
  store.doc.transact(() => {
    store.materials.set(mid, { id: mid, name, type: 'html', pages: 1 });
    store.matdata.set(`${mid}/1`, { html, w, h: hgt });
  }, 'import');
  store.addPage({ id: pid, kind: 'material', mid, n: 1, w, h: hgt }, afterIndex + 1);
  store.log({ kind: 'material', id: mid, data: { op: 'import', type: 'html', name, bytes: html.length } });
  return pid;
}

// HTML 자료 안에서 돌아가는 작은 연결 코드: 자료가 따로 아무것도 안 해도 클릭·입력이 기록된다.
// HTML 자료 안에서 돌아가는 작은 연결 코드: 자료가 따로 아무것도 안 해도 클릭·입력이 기록된다.
// + 자료 위에서 Ctrl·핀치 확대, 더 내려갈 데가 없을 때의 휠은 판으로 넘긴다 (판 확대·이동)
// + 어두운 자료에서도 보이는 커서
// 순서: 연결 코드(script)가 맨 앞. 글꼴 CSS 는 맨 뒤에 그리기·스크립트를 막지 않게(media=print → 받은 뒤 all) 둔다.
//  전: 글꼴 CSS 가 앞에 있어 받는(또는 실패하는) 동안 연결 코드가 돌지 않았다 → 그 사이 판이 넘긴 탭(kwd:tap)·단계(kwd:goto)를 자료가 못 받음.
//  판 쪽 index.html 이 같은 CSS 를 먼저 받아 둘 때는 드러나지 않았고, 그 줄을 빼자 자료마다 약 150~200ms 가 걸렸다(T083c 펜 탭이 버려짐).
export const HTML_BRIDGE = `<script>(function(){
function send(type,payload){try{parent.postMessage(Object.assign({type:type},payload),'*')}catch(e){}}
var gotoCb=null,stateCb=null,pending={},pendingGoto=null;
window.kwd={event:function(name,value,score){send('kwd:event',{name:name,value:value,score:score})},text:function(t){send('kwd:text',{text:t})},
step:function(n,total){send('kwd:step',{n:n,total:total})},
onGoto:function(cb){gotoCb=cb;if(pendingGoto!=null){var n=pendingGoto;pendingGoto=null;cb(n)}},
state:function(key,val){send('kwd:state',{key:key,val:val})},
onState:function(cb){stateCb=cb;for(var k in pending)cb(k,pending[k]);pending={}}};
window.addEventListener('message',function(e){if(e.source!==parent)return;var d=e.data;if(!d||typeof d!=='object')return;
if(d.type==='kwd:goto'){if(gotoCb)gotoCb(d.n);else pendingGoto=d.n}
if(d.type==='kwd:state'){if(stateCb)stateCb(d.key,d.val);else pending[d.key]=d.val}});
send('kwd:hello',{});
window.addEventListener('message',function(e){if(e.source!==parent)return;var d=e.data;if(!d||d.type!=='kwd:tap')return;var el=document.elementFromPoint(d.x,d.y);if(!el)return;var o={bubbles:true,cancelable:true,clientX:d.x,clientY:d.y,view:window};try{['pointerdown','mousedown'].forEach(function(t){el.dispatchEvent(new MouseEvent(t,o))});if(el.focus&&/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))el.focus();['pointerup','mouseup'].forEach(function(t){el.dispatchEvent(new MouseEvent(t,o))});el.click()}catch(x){}});
document.addEventListener('click',function(e){var el=e.target.closest('button,a,[data-kwd]');if(!el)return;send('kwd:event',{name:el.getAttribute('data-kwd')||'click',value:(el.innerText||'').trim().slice(0,80)})},true);
document.addEventListener('change',function(e){var el=e.target;if(!el||!('value' in el))return;send('kwd:event',{name:el.name||el.id||'input',value:String(el.value).slice(0,120)})},true);
function canScroll(el,dy,dx){while(el&&el.nodeType===1){var cs=getComputedStyle(el);var oy=/(auto|scroll)/.test(cs.overflowY)||el===document.scrollingElement;var ox=/(auto|scroll)/.test(cs.overflowX)||el===document.scrollingElement;if(dy&&oy&&el.scrollHeight>el.clientHeight+1){if(dy<0&&el.scrollTop>0)return true;if(dy>0&&el.scrollTop+el.clientHeight<el.scrollHeight-1)return true}if(dx&&ox&&el.scrollWidth>el.clientWidth+1){if(dx<0&&el.scrollLeft>0)return true;if(dx>0&&el.scrollLeft+el.clientWidth<el.scrollWidth-1)return true}el=el.parentElement}var se=document.scrollingElement;if(se&&dy){if(dy<0&&se.scrollTop>0)return true;if(dy>0&&se.scrollTop+innerHeight<se.scrollHeight-1)return true}return false}
document.addEventListener('wheel',function(e){var ctrl=e.ctrlKey||e.metaKey;if(ctrl||!canScroll(e.target,e.deltaY,e.deltaX)){e.preventDefault();send('kwd:wheel',{dx:e.deltaX,dy:e.deltaY,x:e.clientX,y:e.clientY,ctrl:ctrl})}},{passive:false});
var rw=innerWidth,rh=innerHeight;function resized(){if(innerWidth!==rw||innerHeight!==rh){rw=innerWidth;rh=innerHeight;window.dispatchEvent(new Event('resize'))}}
try{new ResizeObserver(resized).observe(document.documentElement)}catch(e){}
window.addEventListener('load',function(){window.dispatchEvent(new Event('resize'));send('kwd:text',{text:(document.body.innerText||'').slice(0,4000)})});
})();<\/script><style>body,body *:not(svg):not(svg *){font-family:'Pretendard Variable',Pretendard,'Apple SD Gothic Neo','Malgun Gothic',sans-serif!important}html,body{cursor:${CURSOR_ARROW.replace(/"/g, "'")}}a,button,[onclick],[role=button],label,select,summary,input[type=button],input[type=submit],input[type=checkbox],input[type=radio]{cursor:pointer}</style><link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css" media="print" onload="this.media='all'">`;

// T083b: 스크롤형 자료를 판 위에 전체 높이로 펼친다 — 안쪽 스크롤을 없애고 내용 높이를 판에 알린다(kwd:height).
// 펜 자국이 내용과 같은 좌표에 붙고(판을 옮겨도 같이 움직임), 학생도 같은 위치를 본다.
export const EXPAND_BRIDGE = `<style>html,body{overflow:hidden!important}</style><script>(function(){
var last=0,t=0;
function measure(){var b=document.body,e=document.documentElement;if(!b)return 0;var r=b.getBoundingClientRect();var m=Math.ceil(Math.max(r.bottom+(parseFloat(getComputedStyle(b).marginBottom)||0),b.scrollHeight>innerHeight+1?b.scrollHeight:0,e.scrollHeight>innerHeight+1?e.scrollHeight:0));return m}
function report(force){var h=measure();if(h<50||h>30000)return;if(!force&&Math.abs(h-last)<3)return;last=h;try{parent.postMessage({type:'kwd:height',h:h},'*')}catch(e){}}
function soon(){clearTimeout(t);t=setTimeout(function(){report(false)},120)}
window.addEventListener('load',function(){report(true);setTimeout(function(){report(true)},600)});
window.addEventListener('message',function(e){if(e.source===parent&&e.data&&e.data.type==='kwd:measure')report(true)});
try{new ResizeObserver(soon).observe(document.documentElement);new MutationObserver(soon).observe(document.documentElement,{subtree:true,childList:true,attributes:true,characterData:true})}catch(e){}
document.addEventListener('input',soon,true);document.addEventListener('click',soon,true);
// T089: 안쪽 세로 스크롤 칸(overflow:auto + 높이 제한)은 내용 높이로 풀어 필기가 내용과 같이 움직이게 한다. 가로 넘김(scroll-snap 슬라이드)은 두고, 넘긴 화면 위치를 판에 알린다(kwd:view).
function flat(){var n=0;var all=document.body?document.body.getElementsByTagName('*'):[];for(var i=0;i<all.length&&i<4000;i++){var el=all[i];if(/^(INPUT|TEXTAREA|SELECT|IFRAME|OPTION|svg|path)$/i.test(el.tagName))continue;var cs=getComputedStyle(el);if(/(auto|scroll)/.test(cs.overflowY)&&el.scrollHeight>el.clientHeight+2&&cs.scrollSnapType==='none'){el.style.setProperty('overflow-y','visible','important');el.style.setProperty('max-height','none','important');el.style.setProperty('height','auto','important');n++}}return n}
window.addEventListener('load',function(){flat();setTimeout(function(){flat();report(true)},400)});
var ft=0;function flatSoon(){clearTimeout(ft);ft=setTimeout(function(){if(flat())report(true)},150)}
try{new MutationObserver(flatSoon).observe(document.documentElement,{subtree:true,childList:true})}catch(e){}
document.addEventListener('click',flatSoon,true);
var vt=0,lastView='';
function viewKey(el){if(!el||el.nodeType!==1)el=document.scrollingElement;if(!el)return null;var k='';var cw=el.clientWidth||innerWidth,ch=el.clientHeight||innerHeight;if(el.scrollWidth>=cw*1.8&&cw>0){var x=Math.round(el.scrollLeft/cw);if(x)k+='x'+x}if(el.scrollHeight>=ch*1.8&&ch>0){var y=Math.round(el.scrollTop/ch);if(y)k+='y'+y}return k}
document.addEventListener('scroll',function(e){var t=e.target;clearTimeout(vt);vt=setTimeout(function(){var k=viewKey(t===document?document.scrollingElement:t);if(k===null||k===lastView)return;lastView=k;try{parent.postMessage({type:'kwd:view',k:k},'*')}catch(x){}},180)},true);
})();<\/script>`;

export function htmlWithBridge(html: string, expand = false): string {
  const b = expand ? HTML_BRIDGE + EXPAND_BRIDGE : HTML_BRIDGE;
  if (/<\/head>/i.test(html)) return html.replace(/<\/head>/i, b + '</head>');
  return b + html;
}
