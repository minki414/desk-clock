// 커플 앱(테토커플) 일정 받아오기. 서버: GET <url>/api/clock/events?days=8 (Bearer, 읽기 전용).
// 사용자 의도: 시계는 표시 전용이고, 커플 앱의 공개·커플 일정만 시계에 뜬다. 비공개 일정은 서버가 아예 보내지 않는다(서버 보장).
// 개발 판단: 토큰은 구글 refresh token 과 같은 원칙으로 safeStorage 암호화 파일(couple-token.bin)에만 둔다. 평문 저장 금지.
// fetch·safe 는 주입받아 시험에서 실제 네트워크·키 보관소를 쓰지 않는다. 주소는 https(또는 이 PC 안의 http)만 받아 토큰이 평문으로 나가지 않게 한다.
const fs = require('node:fs');
const path = require('node:path');

const DAY = 24 * 3600 * 1000;
const TIMEOUT_MS = 10000;
const MAX_EVENTS = 400;
const MAX_MEMOS = 30;
const HEX = /^#[0-9a-fA-F]{6}$/;
const fail = (code, msg) => Object.assign(new Error(msg || code), { code });

// 설정의 주소를 정리: 쿼리·해시를 떼고 끝의 /를 없앰. https(또는 localhost 의 http)가 아니면 null
function cleanUrl(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch { return null; }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (!(u.protocol === 'https:' || (u.protocol === 'http:' && local))) return null;
  if (u.username || u.password) return null;
  return (u.origin + u.pathname).replace(/\/+$/, '');
}

// 서버의 시각 → ms. 날짜만('YYYY-MM-DD')이면 그날 0시(현지, 종일 일정), 오프셋 없는 'YYYY-MM-DDTHH:MM[:SS]' 는 한국시각(+09:00)으로 해석
function parseTime(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  if (typeof v !== 'string') return NaN;
  const s = v.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]).getTime();
  m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(:\d{2}(?:\.\d+)?)?$/.exec(s);
  if (m) return Date.parse(`${m[1]}T${m[2]}${m[3] || ':00'}+09:00`);
  return Date.parse(s);   // 오프셋·Z 가 붙은 값은 그대로
}

// 서버 일정 → 화면 모델의 일정(구글 일정과 같은 모양 + coupleWho). 종일 일정의 end 는 포함하지 않는 날짜(구글과 같은 규칙)
function normalizeEvent(e) {
  if (!e || typeof e !== 'object') return null;
  const allDay = e.allDay === true;
  const start = parseTime(e.start);
  if (!Number.isFinite(start)) return null;
  let end = parseTime(e.end);
  if (!Number.isFinite(end) || end < start) end = allDay ? start + DAY : start;
  if (allDay && end <= start) end = start + DAY;
  // 서버는 'couple' 또는 사람 번호(숫자)를 보낸다. 모르는 값을 커플 일정으로 보이게 하지 않는다
  const who = e.who === 'couple' ? 'couple' : (typeof e.who === 'number' && Number.isFinite(e.who)) || (typeof e.who === 'string' && e.who) ? String(e.who) : '';
  return {
    title: typeof e.title === 'string' ? e.title.slice(0, 200) : '',
    location: typeof e.location === 'string' ? e.location.slice(0, 200) : '',
    allDay, start, end, holiday: false, iCalUID: null, calId: 'couple', coupleWho: who,
  };
}
function normalizeBody(j) {
  if (!j || typeof j !== 'object' || !Array.isArray(j.events)) throw fail('failed', 'bad body');
  // 사람: 이름(한국어)·중국어 이름·색(테토커플 1.6.9). 색이 없거나 모양이 틀리면 빈 값(테마 기본색)
  const people = (Array.isArray(j.people) ? j.people : [])
    .filter((p) => p && typeof p.id !== 'undefined' && typeof p.name === 'string')
    .slice(0, 4).map((p) => ({
      id: String(p.id), name: p.name.trim().slice(0, 20),
      nameZh: typeof p.nameZh === 'string' ? p.nameZh.trim().slice(0, 20) : '',
      color: typeof p.color === 'string' && HEX.test(p.color) ? p.color : '',
    }));
  const coupleColor = typeof j.coupleColor === 'string' && HEX.test(j.coupleColor) ? j.coupleColor : '';
  const events = j.events.slice(0, MAX_EVENTS).map(normalizeEvent).filter(Boolean);
  // 우리 메모(테토커플 1.6.0): [{ text, who }] → [{ text(한 줄로), who(쓴 사람 번호, 모르면 '') }], 새것이 위. 없으면 빈 목록
  const memos = (Array.isArray(j.memos) ? j.memos : []).slice(0, MAX_MEMOS)
    .map((m) => (m && typeof m.text === 'string' ? { text: m.text.replace(/\s+/g, ' ').trim().slice(0, 120), who: typeof m.who === 'number' || (typeof m.who === 'string' && m.who) ? String(m.who) : '' } : null))
    .filter((m) => m && m.text);
  return { events, people, memos, coupleColor };
}

// safe: { available(): Promise<bool>, encrypt(str): Promise<Buffer>, decrypt(buf): Promise<str> }
function createCouple({ dir, safe, fetchImpl = (...a) => fetch(...a) }) {
  const file = path.join(dir, 'couple-token.bin');
  const hasToken = () => fs.existsSync(file);

  async function saveToken(token) {
    const tk = String(token || '').trim();
    if (!tk) throw fail('needAuth', 'empty token');
    if (!(await safe.available())) throw fail('tokenUnavailable', 'token storage unavailable');
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, await safe.encrypt(tk));
    fs.renameSync(tmp, file);
  }
  async function loadToken() {
    if (!hasToken()) return null;
    if (!(await safe.available())) throw fail('tokenUnavailable', 'token storage unavailable');
    return safe.decrypt(fs.readFileSync(file));
  }
  function clearToken() { try { fs.unlinkSync(file); } catch { /* 없음 */ } }

  async function request(base, token, etag) {
    let res;
    try {
      res = await fetchImpl(`${base}/api/clock/events?days=8`, {
        headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(etag ? { 'if-none-match': etag } : {}) },
        signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error',
      });
    } catch (e) { throw fail('failed', (e && e.message) || 'network'); }
    if (res.status === 304) return { notModified: true };
    if (res.status === 401 || res.status === 403) throw fail('needAuth', `HTTP ${res.status}`);
    if (!res.ok) throw fail('failed', `HTTP ${res.status}`);
    let j;
    try { j = await res.json(); } catch { throw fail('failed', 'bad json'); }
    return { notModified: false, etag: res.headers.get('etag') || null, ...normalizeBody(j) };
  }

  // 저장된 토큰으로 받아옴. etag 가 있으면 If-None-Match
  async function fetchEvents({ url, etag = null }) {
    const base = cleanUrl(url);
    if (!base) throw fail('badUrl', 'bad url');
    const token = await loadToken();
    if (!token) throw fail('needAuth');
    return request(base, token, etag);
  }
  // 연결 시험: 입력한 주소·토큰으로 한 번 받아 보기(저장하지 않음)
  async function probe(url, token) {
    const base = cleanUrl(url);
    if (!base) throw fail('badUrl', 'bad url');
    const tk = String(token || '').trim();
    if (!tk) throw fail('needAuth');
    return request(base, tk, null);
  }

  // 한 번 쓰는 연결 파일(couple-setup.json {url, token}): 서버에 설치할 때 손으로 붙여 넣지 않기 위함.
  // 먼저 지우고(평문을 남기지 않음) 암호화 저장한다. 지우지 못하면 쓰지 않는다. 연결한 주소 또는 null
  async function importSetup() {
    const f = path.join(dir, 'couple-setup.json');
    if (!fs.existsSync(f)) return null;
    let j = null;
    try { j = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch { /* 깨진 파일 */ }
    try { fs.unlinkSync(f); } catch { return null; }
    const url = j && cleanUrl(j.url);
    if (!url || !j.token) return null;
    await saveToken(j.token);
    return url;
  }

  return { hasToken, saveToken, clearToken, fetchEvents, probe, importSetup };
}

module.exports = { createCouple, cleanUrl, parseTime, normalizeEvent, normalizeBody };
// 개정 기록 | 2026-12-03 | 커플 앱 연동 | 사용자 요청: 테토커플 /api/clock/events 읽기 전용 받아오기(Bearer·ETag·10초 제한), 토큰은 safeStorage 파일

// 개정 기록 | 2026-12-03 | 한 번 쓰는 연결 파일(couple-setup.json) | 사용자 요청: 그램 설치 때 손 입력 없이 연결
// 개정 기록 | 2026-12-04 | 우리 메모 | 사용자 요청: 테토커플 메모를 시계 메모 칸에(응답의 memos)
