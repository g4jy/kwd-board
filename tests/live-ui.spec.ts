// 12/02 3단계: 실시간 전사 + 계획 맞추기 (가짜 음성 인식, 두 기기, 이 PC 동기 서버). 실행 전 준비는 playwright.config.ts 와 같다.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';

test.describe('12/02 3단계: 실시간 전사 (선생님 화면만)', () => {
  test.describe.configure({ timeout: 240_000 });
  test('꺼 두면 음성 인식 객체 0 · 켜면 안내 한 번 → 줄·한 것 같음·맞아요로 체크·아니에요는 다시 안 뜸 · 학생·판 문서·서버로 0 · 새로고침 그대로 · 내려받기 · 녹화 폴더에 _live_transcript.json (녹화는 그대로)', () => {
    const out = execFileSync('node', ['scripts/t1202-transcript.mjs'], { encoding: 'utf8', env: { ...process.env, OUT: 'test-results/t1202-live' } });
    const r = JSON.parse(out.slice(out.indexOf('{\n')));
    expect(r.errs).toEqual([]);
    // 꺼져 있음 = 아무것도 안 만듦
    const zero = { made: 0, starts: 0, running: false };
    expect(r.off).toEqual({ noPlan: zero, withPlan: zero, student: zero, label: '전사 켜기', studentLive: 0 });
    expect(r.notice.madeBeforeOk).toBe(0);
    expect(r.notice.text).toContain('음성 인식 서버로 가요');
    expect(r.notice.text).toContain('헤드폰');
    expect(r.on).toMatchObject({ made: 1, starts: 1, running: true, label: '전사 끄기', state: '듣는 중', lang: 'ko-KR', continuous: true, interimResults: true });
    // 줄 · 제안 (체크는 선생님만)
    expect(r.interim).toBe('자 그럼 주말에');
    expect(r.q01).toMatchObject({ status: 'todo', stored: 'todo', now: 1, others: ['q01'], lines: ['자 그럼 주말에 뭐 했어요'] });
    expect(r.q01.line).toContain('한 것 같음');
    expect(r.q01.afterYes).toEqual({ status: 'done', sugg: 0, btn: '계획 1/8' });
    expect(r.q02).toEqual({ sugg: 0, status: 'todo' });
    expect(r.typing).toEqual({ v: '치는 중', focus: true });
    expect(r.restart).toMatchObject({ before: { made: 1, starts: 1 }, after: { made: 1, starts: 2, running: true }, state: 'listening' });
    // 아무 데로도 안 감
    expect(r.studentLeak).toEqual({ inDoc: [], inPage: [], live: 0, storage: [], sr: 0 });
    expect(r.teacherLeak).toMatchObject({ inDoc: [], inWs: [], wsHasBoardText: true });
    expect(r.teacherLeak.wsFrames).toBeGreaterThan(0);
    // 새로고침
    expect(r.afterReload).toMatchObject({ keys: ['kwd.live.ack', 'kwd.live.on', 'kwd.live.v1:S000:2026-12-02'], sr: { made: 1, running: true }, label: '전사 끄기', notice: 0, q01: 'done', q02sugg: 0, q03sugg: 1, dl: '전사 내려받기 (7줄)' });
    expect(r.afterReload.lines).toHaveLength(3);
    // 내려받기
    expect(r.download.name).toBe('S000 2026-12-02_live_transcript.json');
    expect(r.download.json).toMatchObject({ schema: 'kwd-live-transcript/v1', phase: 'download', lesson: { student: 'S000', date: '2026-12-02' }, engine: 'webspeech', lang: 'ko-KR', speaker: 'teacher_mic', t0_source: 'transcript', n: 7, timesOk: true });
    // 끄기는 기억
    expect(r.offAgain).toEqual({ label: '전사 켜기', running: false, afterReload: { made: 0, starts: 0, running: false, label: '전사 켜기', lines: true } });
    // 녹화 폴더: 전사 끈 수업은 예전과 같고, 켠 수업은 같은 녹화 + 옆에 _live_transcript.json
    for (const f of [r.folderOff, r.folderOn]) {
      expect(f.skipped).toBeLessThanOrEqual(3);
      expect(f).toMatchObject({ webm: 4, webmNonEmpty: true, rec: true, bundle: true, empty: [], recFail: [] });
    }
    expect(r.folderOff.kinds).toEqual(['.kwd.zip', '.webm', '.webm', '.webm', '.webm', '_rec.json']);
    expect(r.folderOff).toMatchObject({ live: null, sr: { made: 0 } });
    expect(r.folderOn.kinds).toEqual(['.kwd.zip', '.webm', '.webm', '.webm', '.webm', '_live_transcript.json', '_plan_review.json', '_rec.json']);
    expect(r.folderOn.recKeys).toEqual(r.folderOff.recKeys);
    expect(r.folderOn.audioCheck.teacher.present).toBe(r.folderOff.audioCheck.teacher.present);
    expect(r.folderOn.sameStem).toBe(true);
    expect(r.folderOn.liveJson).toMatchObject({ schema: 'kwd-live-transcript/v1', phase: 'lesson_end', t0_source: 'recording', t0IsRec: true, texts: ['자 그럼 주말에 뭐 했어요', '좋아하는 계절이 뭐예요'], inside: true });
    expect(r.folderOn.liveJson.firstT).toBeGreaterThan(0);
  });
});
