// 커플 앱(테토커플) 연동 시험. 실제 네트워크·실제 키 보관소를 쓰지 않고 가짜 fetch·가짜 safeStorage 만 씁니다. 합성 자료입니다.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const C = require('../src/main/couple.js');
const M = require('../src/renderer/model.js');
const I = require('../src/renderer/i18n.js');
const { createStore, normCouple } = require('../src/main/store.js');
const { createSync } = require('../src/main/sync.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'couple-'));
const fakeSafe = (available = true) => ({
  available: async () => available,
  encrypt: async (s) => Buffer.from('ENC:' + Buffer.from(s).reverse().toString('hex')),
  decrypt: async (b) => Buffer.from(b.toString().slice(4), 'hex').reverse().toString(),
});
const ms = (y, m, d, h = 0, mi = 0) => new Date(y, m - 1, d, h, mi).getTime();
const wait = (n) => new Promise((r) => setTimeout(r, n));

const BODY = {
  people: [{ id: 'u1', name: '민기' }, { id: 'u2', name: '지수' }],
  events: [
    { title: '데이트', location: '성수', allDay: false, start: '2026-12-03T19:00', end: '2026-12-03T21:00', who: 'couple' },
    { title: '치과', location: '', allDay: false, start: '2026-12-04T10:00:00', end: '2026-12-04T11:00:00', who: 'u2' },
    { title: '여행', location: '', allDay: true, start: '2026-12-05', end: '2026-12-07', who: 'couple' },
    { title: '깨진 일정', start: 'x', end: 'y', who: 'couple' },
  ],
};
// 가짜 fetch: 호출을 기록하고 정해 둔 응답을 차례로 돌려줌
function fakeFetch(...responses) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const r = responses[Math.min(calls.length - 1, responses.length - 1)];
    if (r instanceof Error) throw r;
    return { status: r.status ?? 200, ok: (r.status ?? 200) >= 200 && (r.status ?? 200) < 300, headers: { get: (k) => (r.headers || {})[k.toLowerCase()] ?? null }, json: async () => { if (r.badJson) throw new Error('x'); return r.body; } };
  };
  fn.calls = calls;
  return fn;
}

test('주소 정리: https 만, 쿼리·끝 슬래시 제거, 이 PC 의 http 는 허용, 자격 증명 포함은 거부', () => {
  assert.equal(C.cleanUrl('https://h.ts.net/bd/'), 'https://h.ts.net/bd');
  assert.equal(C.cleanUrl(' https://h.ts.net/bd?x=1#y '), 'https://h.ts.net/bd');
  assert.equal(C.cleanUrl('https://h.ts.net'), 'https://h.ts.net');
  assert.equal(C.cleanUrl('http://127.0.0.1:4720/bd'), 'http://127.0.0.1:4720/bd');
  assert.equal(C.cleanUrl('http://h.ts.net/bd'), null);   // 토큰이 평문으로 나가지 않게
  assert.equal(C.cleanUrl('https://u:p@h.ts.net/bd'), null);
  assert.equal(C.cleanUrl('ftp://x'), null);
  assert.equal(C.cleanUrl(''), null);
  assert.equal(C.cleanUrl('not a url'), null);
});

test('시각 해석: 한국시각 문자열·날짜·오프셋', () => {
  assert.equal(C.parseTime('2026-12-03T19:00'), Date.parse('2026-12-03T19:00:00+09:00'));
  assert.equal(C.parseTime('2026-12-03 19:00:30'), Date.parse('2026-12-03T19:00:30+09:00'));
  assert.equal(C.parseTime('2026-12-03'), ms(2026, 12, 3));
  assert.equal(C.parseTime('2026-12-03T10:00:00Z'), Date.parse('2026-12-03T10:00:00Z'));
  assert.equal(C.parseTime(1234), 1234);
  assert.ok(Number.isNaN(C.parseTime('x')));
  assert.ok(Number.isNaN(C.parseTime(null)));
});

test('본문 정규화: 구글 일정과 같은 모양, 깨진 일정은 버림, 종일 end 는 포함하지 않는 날짜', () => {
  const r = C.normalizeBody(BODY);
  assert.equal(r.events.length, 3);
  assert.deepEqual(r.people, [{ id: 'u1', name: '민기', nameZh: '', color: '' }, { id: 'u2', name: '지수', nameZh: '', color: '' }]);
  const [d, t, trip] = r.events;
  assert.equal(d.title, '데이트');
  assert.equal(d.end - d.start, 2 * 3600 * 1000);
  assert.equal(d.coupleWho, 'couple');
  assert.equal(d.holiday, false);
  assert.equal(t.coupleWho, 'u2');
  assert.equal(trip.allDay, true);
  assert.equal(trip.start, ms(2026, 12, 5)); assert.equal(trip.end, ms(2026, 12, 7));
  // 끝이 없거나 같은 종일 일정은 하루
  const one = C.normalizeEvent({ title: 'a', allDay: true, start: '2026-12-05', end: '2026-12-05' });
  assert.equal(one.end - one.start, 24 * 3600 * 1000);
  assert.throws(() => C.normalizeBody({ events: 'x' }), { code: 'failed' });
  assert.throws(() => C.normalizeBody(null), { code: 'failed' });
});

test('받아오기: Bearer·days=8·ETag·If-None-Match, 304 는 notModified', async () => {
  const dir = tmp();
  const f = fakeFetch({ body: BODY, headers: { etag: '"v1"' } }, { status: 304 });
  const c = C.createCouple({ dir, safe: fakeSafe(), fetchImpl: f });
  await c.saveToken('  tok-123 ');
  const r1 = await c.fetchEvents({ url: 'https://h.ts.net/bd/' });
  assert.equal(r1.notModified, false); assert.equal(r1.etag, '"v1"'); assert.equal(r1.events.length, 3);
  assert.equal(f.calls[0].url, 'https://h.ts.net/bd/api/clock/events?days=8');
  assert.equal(f.calls[0].init.headers.authorization, 'Bearer tok-123');
  assert.equal(f.calls[0].init.headers['if-none-match'], undefined);
  assert.ok(f.calls[0].init.signal instanceof AbortSignal && !f.calls[0].init.signal.aborted);   // 10초 제한
  assert.equal(f.calls[0].init.redirect, 'error');
  const r2 = await c.fetchEvents({ url: 'https://h.ts.net/bd', etag: '"v1"' });
  assert.equal(r2.notModified, true);
  assert.equal(f.calls[1].init.headers['if-none-match'], '"v1"');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('오류: 토큰 없음·401·403 은 needAuth, 5xx·네트워크·깨진 응답은 failed, 나쁜 주소는 badUrl', async () => {
  const dir = tmp();
  const mk = (...r) => C.createCouple({ dir, safe: fakeSafe(), fetchImpl: fakeFetch(...r) });
  await assert.rejects(mk({ body: BODY }).fetchEvents({ url: 'https://h/bd' }), { code: 'needAuth' });   // 토큰 파일 없음
  const c = mk({ status: 401 }, { status: 403 }, { status: 500 }, new Error('ECONNRESET'), { badJson: true }, { body: { nope: 1 } });
  await c.saveToken('t');
  await assert.rejects(c.fetchEvents({ url: 'https://h/bd' }), { code: 'needAuth' });
  await assert.rejects(c.fetchEvents({ url: 'https://h/bd' }), { code: 'needAuth' });
  await assert.rejects(c.fetchEvents({ url: 'https://h/bd' }), { code: 'failed' });
  await assert.rejects(c.fetchEvents({ url: 'https://h/bd' }), { code: 'failed' });
  await assert.rejects(c.fetchEvents({ url: 'https://h/bd' }), { code: 'failed' });
  await assert.rejects(c.fetchEvents({ url: 'https://h/bd' }), { code: 'failed' });
  await assert.rejects(c.fetchEvents({ url: 'http://h/bd' }), { code: 'badUrl' });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('토큰 보관: 평문이 파일에 없고, 해제하면 파일이 지워지며, 보관소를 못 쓰면 저장하지 않음', async () => {
  const dir = tmp();
  const c = C.createCouple({ dir, safe: fakeSafe(), fetchImpl: fakeFetch({ body: BODY }) });
  assert.equal(c.hasToken(), false);
  await c.saveToken('SECRET-TOKEN-VALUE');
  assert.equal(c.hasToken(), true);
  const raw = fs.readFileSync(path.join(dir, 'couple-token.bin')).toString('latin1');
  assert.ok(!raw.includes('SECRET-TOKEN-VALUE'));
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp')), []);
  c.clearToken();
  assert.equal(c.hasToken(), false);
  c.clearToken();   // 없어도 오류 없음
  const bad = C.createCouple({ dir, safe: fakeSafe(false), fetchImpl: fakeFetch({ body: BODY }) });
  await assert.rejects(bad.saveToken('x'), { code: 'tokenUnavailable' });
  assert.equal(bad.hasToken(), false);   // 평문 대체 저장 없음
  await assert.rejects(bad.saveToken('  '), { code: 'needAuth' });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('연결 시험(probe): 저장 없이 입력한 값으로 한 번 받아 봄', async () => {
  const dir = tmp();
  const f = fakeFetch({ body: BODY }, { status: 401 });
  const c = C.createCouple({ dir, safe: fakeSafe(), fetchImpl: f });
  const r = await c.probe('https://h.ts.net/bd', 'abc');
  assert.equal(r.events.length, 3);
  assert.equal(f.calls[0].init.headers.authorization, 'Bearer abc');
  assert.equal(c.hasToken(), false);
  await assert.rejects(c.probe('https://h.ts.net/bd', 'bad'), { code: 'needAuth' });
  await assert.rejects(c.probe('https://h.ts.net/bd', ''), { code: 'needAuth' });
  await assert.rejects(c.probe('', 'abc'), { code: 'badUrl' });
  fs.rmSync(dir, { recursive: true, force: true });
});

// ----- 설정 -----
test('설정: couple 기본값·정규화·병합', () => {
  const dir = tmp();
  const st = createStore(dir);
  assert.deepEqual(st.settings().couple, { on: false, url: '', connected: false });
  st.patch({ couple: { url: ' https://h.ts.net/bd/?x=1 ' } });
  assert.deepEqual(st.settings().couple, { on: false, url: 'https://h.ts.net/bd', connected: false });
  st.patch({ couple: { on: true } });
  assert.deepEqual(st.settings().couple, { on: true, url: 'https://h.ts.net/bd', connected: false });   // 한 단계 병합
  st.patch({ couple: 'x' });
  assert.equal(st.settings().couple.url, 'https://h.ts.net/bd');
  assert.equal(createStore(dir).settings().couple.on, true);   // 다시 읽어도 유지
  assert.deepEqual(normCouple(null), { on: false, url: '', connected: false });
  assert.equal(normCouple({ url: 'a'.repeat(500) }).url.length, 300);
  // 토큰은 설정 파일에 없다
  assert.ok(!fs.readFileSync(path.join(dir, 'settings.json'), 'utf8').includes('token'));
  fs.rmSync(dir, { recursive: true, force: true });
});

// ----- 갱신(sync) -----
function coupleSync(coupleSettings, fakeCouple, cache = {}) {
  const settings = { people: [], location: {}, couple: coupleSettings };
  const saved = {};
  const store = { settings: () => settings, cache: () => cache, saveCache: (p) => Object.assign(saved, p), patch: () => settings };
  const data = {};
  const sync = createSync({ store, data, push: () => {}, google: {}, couple: fakeCouple });
  return { sync, data, saved, settings };
}
const ev = (title) => ({ title, location: '', allDay: false, start: 1, end: 2, holiday: false, iCalUID: null, calId: 'couple', coupleWho: 'couple' });

test('갱신: 켜면 받아 캐시하고, 304 면 그대로 두며, 실패하면 마지막 값을 유지하고 상태만 바뀜', async () => {
  const seen = [];
  let mode = 'ok';
  const fc = {
    fetchEvents: async ({ url, etag }) => {
      seen.push({ url, etag });
      if (mode === 'ok') return { notModified: false, etag: '"a"', events: [ev('데이트')], people: [{ id: 'u1', name: '민기' }] };
      if (mode === '304') return { notModified: true };
      if (mode === 'auth') throw Object.assign(new Error('x'), { code: 'needAuth' });
      throw Object.assign(new Error('x'), { code: 'failed' });
    },
  };
  const { sync, data, saved } = coupleSync({ on: true, url: 'https://h/bd', connected: true }, fc);
  sync.refresh(['couple']); await wait(20);
  assert.equal(data.couple.sync.state, 'ok');
  assert.equal(data.couple.events[0].title, '데이트');
  assert.equal(saved.couple.etag, '"a"'); assert.equal(saved.couple.events.length, 1);
  mode = '304'; sync.refresh(['couple']); await wait(20);
  assert.equal(seen[1].etag, '"a"');   // If-None-Match 로 보냄
  assert.equal(data.couple.events.length, 1); assert.equal(data.couple.sync.state, 'ok');
  mode = 'fail'; sync.refresh(['couple']); await wait(20);
  assert.equal(data.couple.sync.state, 'failed');
  assert.equal(data.couple.events[0].title, '데이트');   // 마지막 값 유지
  assert.ok(data.couple.sync.at > 0);
  mode = 'auth'; sync.refresh(['couple']); await wait(20);
  assert.equal(data.couple.sync.state, 'needAuth');
  assert.equal(data.couple.events.length, 1);
  sync.clearCouple();
  assert.deepEqual(data.couple.events, []); assert.equal(saved.couple, null);
  sync.stop();
});

test('갱신: 꺼져 있으면 요청하지 않고, 캐시에서 시작하며, 주소를 바꾸면 옛 일정과 ETag 를 버림', async () => {
  let n = 0;
  const seen = [];
  const fc = { fetchEvents: async (a) => { n++; seen.push(a); return { notModified: false, etag: '"b"', events: [ev('새')], people: [] }; } };
  const off = coupleSync({ on: false, url: 'https://h/bd', connected: true }, fc);
  off.sync.refresh(['couple']); await wait(20);
  assert.equal(n, 0); off.sync.stop();

  const cache = { couple: { events: [ev('옛 캐시')], people: [], etag: '"old"', url: 'https://h/bd', at: 5 } };
  const on = coupleSync({ on: true, url: 'https://h/bd', connected: true }, fc, cache);
  assert.equal(on.data.couple.events[0].title, '옛 캐시');   // 재시작·오프라인에도 마지막 정보
  assert.equal(on.data.couple.sync.state, 'ok');
  on.settings.couple.url = 'https://other/bd';
  on.sync.refresh(['couple']); await wait(20);
  assert.equal(seen.at(-1).etag, null);
  assert.equal(on.data.couple.events[0].title, '새');
  on.sync.stop();
});

test('갱신: 나쁜 주소·연결 필요는 정상 주기로 다시 확인(백오프 없음), 일반 실패는 백오프', async () => {
  const delays = [];
  const realSet = global.setTimeout, realClear = global.clearTimeout;
  const codes = ['needAuth', 'badUrl', 'failed', 'failed'];
  let i = 0;
  const fc = { fetchEvents: async () => { throw Object.assign(new Error('x'), { code: codes[i++] }); } };
  const { sync } = coupleSync({ on: true, url: 'https://h/bd', connected: true }, fc);
  global.setTimeout = (fn, d) => { delays.push(d); return 1; }; global.clearTimeout = () => {};
  const settle = async () => { for (let k = 0; k < 15; k++) await Promise.resolve(); };
  try {
    for (let k = 0; k < 4; k++) { sync.refresh(['couple']); await settle(); }
  } finally { global.setTimeout = realSet; global.clearTimeout = realClear; sync.stop(); }
  const MIN = 60 * 1000;
  assert.deepEqual(delays.slice(-4), [MIN, MIN, MIN, 2 * MIN]);   // 연결 필요·나쁜 주소는 정상 주기, 일반 실패는 1분→2분 백오프
});

// ----- 화면 모델 합치기 -----
const NOW = new Date(2026, 11, 3, 10, 0, 0);
const g = (title, h, calId = 'primary') => ({ title, location: '', allDay: false, start: ms(2026, 12, 3, h), end: ms(2026, 12, 3, h + 1), holiday: false, iCalUID: null, calId });
const ce = (title, h, who) => ({ ...g(title, h, 'couple'), coupleWho: who });
const person = (id, name, events, on = true) => ({ id, name, calendarOn: on, tasksOn: false, events, memos: [], sync: {} });

test('합치기: 커플 앱 일정은 우리/사람 이름, 구글과 겹치면 한 번만', () => {
  const people = [person('p1', '민기', [g('회의', 14), g('데이트', 19)])];
  const couple = { on: true, people: [{ id: 'u1', name: '지수' }], events: [ce('데이트', 19, 'couple'), ce('치과', 15, 'u1'), ce('낯선 사람', 16, 'u9')] };
  const ev = M.mergeEvents(people, 'ko', '', couple);
  const by = Object.fromEntries(ev.map((e) => [e.title, e]));
  assert.equal(ev.length, 4);
  assert.equal(by['데이트'].who, '우리'); assert.equal(by['데이트'].whoKind, 'shared');   // 구글 '민기'가 아니라 서버 판정
  assert.equal(by['치과'].who, '지수'); assert.equal(by['치과'].whoKind, 'person');
  assert.equal(by['낯선 사람'].who, null);   // 사람 목록에 없으면 표시 없음
  assert.equal(by['회의'].who, '민기');   // 구글 일정은 기존 규칙(커플 앱이 켜져 있으면 출처 표시)
  const week = M.mergeEvents(people, 'zh', '', couple).find((e) => e.title === '데이트');
  assert.equal(week.who, '我们');
  assert.equal(M.mergeEvents(people, 'en', '함께', couple).find((e) => e.title === '데이트').who, '함께');   // 공유 문구 설정을 따름
});

test('합치기: 커플 앱이 꺼져 있거나 없으면 기존 동작 그대로', () => {
  const people = [person('p1', '민기', [g('회의', 14)])];
  for (const couple of [undefined, null, { on: false, events: [ce('x', 9, 'couple')], people: [] }]) {
    const ev = M.mergeEvents(people, 'ko', '', couple);
    assert.equal(ev.length, 1); assert.equal(ev[0].who, null);   // 한 명뿐이면 표시 없음
  }
  // 구글 연결 없이 커플 앱만 켜도 동작
  const only = M.mergeEvents([], 'ko', '', { on: true, people: [], events: [ce('데이트', 19, 'couple')] });
  assert.equal(only.length, 1); assert.equal(only[0].who, '우리');
});

test('모델: 오늘·이번 주에 커플 일정이 들어가고 상태 문장이 일정 줄에 이어짐', () => {
  const tomorrow = { ...ce('여행', 9, 'couple'), allDay: true, start: ms(2026, 12, 4), end: ms(2026, 12, 6) };
  const o = {
    lang: 'ko', now: NOW, mode: 'light', weather: null, slots: [], people: [], sync: {}, hotkeysOn: true, health: 'ok',
    timer: { phase: 'idle', input: '', invalidAt: 0, remainingMs: 0, totalMs: 0 },
    couple: { on: true, people: [], events: [ce('데이트', 19, 'couple'), tomorrow], sync: { state: 'failed', at: ms(2026, 12, 3, 9, 41) } },
  };
  const m = M.buildModel(o);
  assert.deepEqual(m.today.map((r) => [r.title, r.who]), [['데이트', '우리']]);
  assert.equal(m.week[0].first, '여행'); assert.equal(m.week[0].firstWho, '우리');
  assert.equal(m.week[1].count, 1);   // 12/4~12/5 이틀(끝 날짜 제외)
  assert.equal(m.status.calendar, '커플 앱 갱신 실패 · 09:41 기준');
  const ok = M.buildModel({ ...o, couple: { ...o.couple, sync: { state: 'ok', at: 1 } } });
  assert.equal(ok.status.calendar, null);
  const off = M.buildModel({ ...o, couple: null });
  assert.equal(off.today.length, 0); assert.equal(off.status.calendar, null);
  for (const lang of ['zh', 'en']) assert.ok(M.buildModel({ ...o, lang }).status.calendar.length > 0);
});

test('상태 문장: 연결 필요·토큰 보관 불가·성공은 3언어로', () => {
  for (const lang of ['ko', 'zh', 'en']) {
    assert.equal(I.statusText(lang, 'couple', { state: 'needAuth' }), I.t(lang, 'status.coupleAuth'));
    assert.equal(I.statusText(lang, 'couple', { state: 'badUrl' }), I.t(lang, 'status.coupleAuth'));
    assert.equal(I.statusText(lang, 'couple', { state: 'tokenUnavailable' }), I.t(lang, 'status.token'));
    assert.equal(I.statusText(lang, 'couple', { state: 'ok', at: 1 }), null);
    assert.equal(I.statusText(lang, 'couple', { state: 'pending' }), null);
  }
  // 구글 쪽 상태 문장은 그대로
  assert.equal(I.statusText('ko', 'tasks', { state: 'needAuth' }), null);
});
// 개정 기록 | 2026-12-03 | 커플 앱 연동 | 사용자 요청: 커플 앱 받아오기·토큰 보관·설정·갱신·합치기 시험(가짜 fetch)

test('출처: 서버가 보내는 사람 번호(숫자)는 그 사람 일정이고, 모르는 값은 커플 일정으로 보이지 않는다', () => {
  const base = { title: 'x', start: '2026-12-03T19:00', end: '2026-12-03T20:00' };
  const { events } = C.normalizeBody({ people: [{ id: 2, name: '지수' }], events: [{ ...base, who: 2 }, { ...base, who: 'couple' }, { ...base, who: null }, { ...base, who: {} }] });
  assert.deepEqual(events.map((e) => e.coupleWho), ['2', 'couple', '', '']);
});
// 개정 기록 | 2026-12-03 | 사람 번호(숫자) 출처 해석 시험 | 서버 계약과 맞춤

test('연결 파일: 한 번 읽고 지우며, 토큰은 암호화 저장, 깨졌거나 주소가 나쁘면 연결하지 않음', async () => {
  const dir = tmp(), f = path.join(dir, 'couple-setup.json');
  const c = C.createCouple({ dir, safe: fakeSafe(), fetchImpl: fakeFetch({ body: BODY }) });
  assert.equal(await c.importSetup(), null);
  fs.writeFileSync(f, '\uFEFF' + JSON.stringify({ url: 'http://127.0.0.1:4720/bd/', token: 'clock_SECRET' }));
  assert.equal(await c.importSetup(), 'http://127.0.0.1:4720/bd');
  assert.equal(fs.existsSync(f), false); assert.equal(c.hasToken(), true);
  assert.ok(!fs.readFileSync(path.join(dir, 'couple-token.bin')).toString('latin1').includes('SECRET'));
  c.clearToken();
  for (const bad of ['{', JSON.stringify({ url: 'http://evil.test', token: 'x' }), JSON.stringify({ url: 'https://h.ts.net/bd' })]) {
    fs.writeFileSync(f, bad);
    assert.equal(await c.importSetup(), null);
    assert.equal(fs.existsSync(f), false); assert.equal(c.hasToken(), false);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});
// 개정 기록 | 2026-12-03 | 한 번 쓰는 연결 파일 시험 | 사용자 요청(그램 설치)

// ───── 우리 메모(테토커플 1.6.0) ─────
test('커플 앱 응답의 우리 메모를 한 줄 글 목록으로 받고, 없거나 깨진 값은 건너뜀', () => {
  const b = C.normalizeBody({ people: [], events: [], memos: [{ text: '우유  사기\n2통', who: 1 }, { text: '' }, { nope: 1 }, null, { text: 'x'.repeat(300), who: 2 }, { text: '누구?' }] });
  assert.deepEqual(b.memos.map((m) => m.text.length), [8, 120, 3]);
  assert.deepEqual(b.memos[0], { text: '우유 사기 2통', who: '1' });
  assert.deepEqual(b.memos.map((m) => m.who), ['1', '2', ''], '쓴 사람 번호(모르면 빈 값)');
  assert.deepEqual(C.normalizeBody({ people: [], events: [] }).memos, []);
});

test('구글 메모 없이 커플 앱 메모만 있어도 메모 칸이 차고(이름표 없이), 구글 메모와 함께면 "우리" 묶음이 맨 앞', () => {
  const couple = { on: true, events: [], people: [], memos: ['우유 사기', '택배 찾기'] };
  assert.deepEqual(M.buildMemoGroups([], 'ko', couple), [{ name: null, items: ['우유 사기', '택배 찾기'], more: 0, moreText: '' }]);
  const g = M.buildMemoGroups([{ name: '민기', tasksOn: true, memos: ['운동'] }], 'ko', couple);
  assert.deepEqual(g.map((x) => [x.name, x.items]), [['우리', ['우유 사기', '택배 찾기']], ['민기', ['운동']]]);
  assert.deepEqual(M.buildMemoGroups([], 'zh', { ...couple, on: false }), []);
  assert.equal(M.buildMemoGroups([], 'zh', couple, '')[0].name, null);
});

// ───── 쓴 사람 뱃지·사람 색(테토커플 1.6.9) ─────
test('커플 앱 사람 색·중국어 이름·함께 색을 받고, 모양이 틀린 색은 버림', () => {
  const b = C.normalizeBody({ events: [], coupleColor: '#ff6b5e', people: [{ id: 1, name: '하늘', nameZh: '小明', color: '#22a86b' }, { id: 2, name: '지수', color: 'red' }] });
  assert.deepEqual(b.people, [{ id: '1', name: '하늘', nameZh: '小明', color: '#22a86b' }, { id: '2', name: '지수', nameZh: '', color: '' }]);
  assert.equal(b.coupleColor, '#ff6b5e');
  assert.equal(C.normalizeBody({ events: [], coupleColor: 'javascript:1' }).coupleColor, '');
});

test('일정 출처에 색: 함께는 함께 색, 사람 일정은 그 사람 색(중국어 화면은 중국어 이름), 오늘·주간까지 이어짐', () => {
  const now = new Date(2026, 11, 4, 9, 0);
  const at = (h) => new Date(2026, 11, 4, h).getTime();
  const couple = {
    on: true, coupleColor: '#ff6b5e', people: [{ id: '1', name: '하늘', nameZh: '小明', color: '#22a86b' }, { id: '2', name: '지수', nameZh: '', color: '#ee5f9b' }],
    events: [
      { title: '데이트', start: at(18), end: at(20), allDay: false, coupleWho: 'couple' },
      { title: '운동', start: at(10), end: at(11), allDay: false, coupleWho: '1' },
      { title: '수업', start: at(13), end: at(14), allDay: false, coupleWho: '2' },
    ],
  };
  const ev = M.mergeEvents([], 'ko', '', couple);
  const by = (t) => ev.find((e) => e.title === t);
  assert.deepEqual([by('데이트').who, by('데이트').whoColor], ['우리', '#ff6b5e']);
  assert.deepEqual([by('운동').who, by('운동').whoColor], ['하늘', '#22a86b']);
  assert.deepEqual([by('수업').who, by('수업').whoColor], ['지수', '#ee5f9b']);
  assert.equal(M.mergeEvents([], 'zh', '', couple).find((e) => e.title === '운동').who, '小明');
  const today = M.buildToday(ev, now, 4, 'ko').today;
  assert.deepEqual(today.map((r) => r.whoColor), ['#22a86b', '#ee5f9b', '#ff6b5e']);
  const tomorrow = { ...couple, events: [{ title: '내일', start: new Date(2026, 11, 5, 10).getTime(), end: new Date(2026, 11, 5, 11).getTime(), allDay: false, coupleWho: '2' }] };
  assert.equal(M.buildWeek(M.mergeEvents([], 'ko', '', tomorrow), now, 'ko')[0].firstWhoColor, '#ee5f9b');
});

test('우리 메모 한 줄에 쓴 사람 이름·색(뱃지), 모르는 사람이면 뱃지 없음, 옛 캐시의 글자 메모는 그대로', () => {
  const couple = { on: true, events: [], people: [{ id: '1', name: '하늘', nameZh: '小明', color: '#22a86b' }], memos: [{ text: '우유 사기', who: '1' }, { text: '택배', who: '9' }, '옛 메모'] };
  const g = M.buildMemoGroups([], 'ko', couple);
  assert.deepEqual(g[0].items, [{ text: '우유 사기', who: '하늘', color: '#22a86b' }, { text: '택배', who: '', color: null }, '옛 메모']);
  assert.equal(M.buildMemoGroups([], 'zh', couple)[0].items[0].who, '小明');
});

test('갱신: 옛 판(사람 색·메모 쓴 사람 없음)으로 저장된 캐시는 ETag 를 버려 처음부터 다시 받고, 새로 저장할 때 판을 적음', async () => {
  const seen = [];
  const fc = { fetchEvents: async (a) => { seen.push(a); return { notModified: false, etag: '"n"', events: [ev('새')], people: [{ id: '1', name: '하늘', nameZh: '', color: '#22a86b' }], memos: [{ text: '우유', who: '1' }], coupleColor: '#ff6b5e' }; } };
  const old = coupleSync({ on: true, url: 'https://h/bd', connected: true }, fc, { couple: { events: [ev('옛')], people: [], memos: ['옛 메모'], etag: '"old"', url: 'https://h/bd', at: 5 } });
  assert.equal(old.data.couple.events[0].title, '옛', '받기 전에는 마지막 정보를 그대로 보임');
  old.sync.refresh(['couple']); await wait(20);
  assert.equal(seen.at(-1).etag, null, '옛 판 캐시의 ETag 로 304 를 받지 않음');
  assert.deepEqual([old.data.couple.coupleColor, old.data.couple.memos[0].who, old.saved.couple.v], ['#ff6b5e', '1', 2]);
  old.sync.stop();
  const cur = coupleSync({ on: true, url: 'https://h/bd', connected: true }, fc, { couple: { v: 2, events: [], people: [], memos: [], etag: '"n"', url: 'https://h/bd', at: 5 } });
  cur.sync.refresh(['couple']); await wait(20);
  assert.equal(seen.at(-1).etag, '"n"', '새 판 캐시는 ETag 그대로');
  cur.sync.stop();
});
