// 화면 모델 조립용 순수 함수(원자료 → 테마 계약 모델). 시간이 흐르면 일정 상태가 바뀌므로 렌더러가 매초 다시 계산합니다.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./i18n.js'), require('./timer-parse.js'));
  else root.ClockModel = factory(root.ClockI18n, root.ClockTimerParse);
})(typeof self !== 'undefined' ? self : this, function (I18N, TP) {
  const pad = (n) => String(n).padStart(2, '0');
  const hhmm = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const minutes = (s) => { const [h, m] = String(s).split(':').map(Number); return (h || 0) * 60 + (m || 0); };

  // 야간 구간은 자정을 넘길 수 있음(19:00~07:00)
  function isNight(now, s) {
    const m = now.getHours() * 60 + now.getMinutes();
    const a = minutes(s.nightStart), b = minutes(s.nightEnd);
    if (a === b) return false;
    return a < b ? m >= a && m < b : m >= a || m < b;
  }
  const effectiveMode = (now, s, forcedNight = false) => (forcedNight ? 'dark' : (s.mode === 'auto' ? (isNight(now, s) ? 'dark' : 'light') : s.mode));

  function nextNightEnd(now, s) {
    const endStr = typeof s === 'string' ? s : (s && s.nightEnd) || '07:00';
    const [h, m] = endStr.split(':').map(Number);
    const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h || 0, m || 0, 0, 0);
    if (target.getTime() <= now.getTime()) {
      target.setDate(target.getDate() + 1);
    }
    return target;
  }

  const dayStart = (now, plus = 0) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + plus).getTime();
  const overlaps = (e, from, to) => e.start < to && Math.max(e.end, e.start + 1) > from;
  const byTime = (a, b) => (b.allDay - a.allDay) || (a.start - b.start) || a.title.localeCompare(b.title);

  // 사람별 일정 합치기 및 출처 판정(docs/v1.5-brief.md §C).
  // 1. 공유 캘린더 판정:
  //    - 그 캘린더 id를 2명 이상이 선택했거나 누구든 '공유'로 체크했으면 -> 공유.
  // 2. 출처 판정(일정 하나당):
  //    - 공유 캘린더에서 온 일정이면 -> 공유.
  //    - 같은 일정(iCalUID 일치, 없으면 시작+제목 일치)이 2명 이상 계정에서 왔으면 -> 공유(초대받은 일정 등).
  //    - 그 밖 -> 그 사람 이름.
  //    - 중복은 하나로 합침(공유 판정된 것 우선).
  // 3. 표시 켜짐 조건: 캘린더를 켠 사람이 2명 이상이거나 공유 캘린더가 하나라도 있으면 출처 표시 켬.
  // 4. 공유 문구: 설정 sharedLabel(기본 사전값 '우리', 최대 6자).
  // 5. 커플 앱(선택, couple = { on, events, people:[{id,name}] }): 서버가 정한 출처가 구글 판정보다 앞선다.
  //    who 'couple' -> 공유 문구, who 가 사람 id -> 그 사람 이름(목록에 없으면 표시 없음). 같은 일정(iCalUID 없음 -> 시작+제목)이 구글에서도 오면 한 번만 보인다.
  //    커플 앱이 켜져 있으면 출처 표시는 항상 켬.
  function mergeEvents(people, lang = 'ko', sharedLabel = '', couple = null) {
    const on = (people || []).filter((p) => p && p.calendarOn);
    const coupleOn = !!(couple && couple.on);
    // 커플 앱 사람: 화면 말의 이름과 색(테토커플 1.6.9). '함께' 색은 couple.coupleColor
    const coupleNames = new Map(((coupleOn && couple.people) || []).map((p) => [String(p.id), (lang === 'zh' && p.nameZh) || p.name]));
    const coupleColors = new Map(((coupleOn && couple.people) || []).map((p) => [String(p.id), p.color || null]));

    // Path 1: 2명 이상이 선택한 캘린더 id
    const calSelectedCount = new Map();
    on.forEach((p) => {
      const ids = p.calendarIds || (p.calendar && p.calendar.ids) || [];
      new Set(ids).forEach((id) => {
        calSelectedCount.set(id, (calSelectedCount.get(id) || 0) + 1);
      });
    });
    const multiSelectedCals = new Set(
      [...calSelectedCount.entries()].filter(([_, count]) => count >= 2).map(([id]) => id)
    );

    // Path 2: 누구든 '공유'로 체크한 캘린더 id
    const markedSharedCals = new Set();
    on.forEach((p) => {
      const shared = p.sharedCalendarIds || (p.calendar && p.calendar.shared) || [];
      shared.forEach((id) => markedSharedCals.add(id));
    });

    const isCalShared = (calId) => !!calId && (multiSelectedCals.has(calId) || markedSharedCals.has(calId));

    // 표시 켜짐 조건
    const hasAnySharedCal = markedSharedCals.size > 0 || multiSelectedCals.size > 0;
    const showOrigin = on.length >= 2 || hasAnySharedCal || coupleOn;

    // 공유 일정 표시 문구
    const defaultUs = I18N.t(lang, 'person.us');
    const sharedText = (sharedLabel && String(sharedLabel).trim()) ? String(sharedLabel).trim().slice(0, 6) : defaultUs;

    // 중복 판정 기준
    const matches = (a, b) => {
      if (a.iCalUID && b.iCalUID) return a.iCalUID === b.iCalUID;
      return a.start === b.start && String(a.title || '').trim() === String(b.title || '').trim();
    };

    const groups = [];
    on.forEach((p) => {
      (p.events || []).forEach((e) => {
        const calId = e.calId || e.calendarId || null;
        const sharedCal = isCalShared(calId);
        let g = groups.find((grp) => grp.events.some((x) => matches(x.e, e)));
        if (!g) {
          g = { events: [] };
          groups.push(g);
        }
        g.events.push({ e, person: p, sharedCal });
      });
    });

    // 커플 앱 일정은 구글 일정과 같은 묶음에 넣어 중복을 합친다
    if (coupleOn) {
      (couple.events || []).forEach((e) => {
        let g = groups.find((grp) => grp.events.some((x) => matches(x.e, e)));
        if (!g) { g = { events: [] }; groups.push(g); }
        g.events.push({ e, person: { id: '@couple' }, sharedCal: false, couple: true });
      });
    }

    return groups.map((g) => {
      const distinctPeople = new Set(g.events.map((x) => x.person.id || x.person.name || x.person));
      const ce = g.events.find((x) => x.couple);
      const hasSharedCal = g.events.some((x) => x.sharedCal);
      const multiAccount = [...distinctPeople].filter((id) => id !== '@couple').length >= 2;

      // 대표 이벤트: 공유 판정된 것 우선
      const rep = (hasSharedCal ? g.events.find((x) => x.sharedCal) : g.events.find((x) => !x.couple) || g.events[0]).e;
      const isHoliday = !!rep.holiday;

      let who = null;
      let whoKind = null;
      let whoColor = null;

      if (!showOrigin || isHoliday) {
        who = null;
        whoKind = null;
      } else if (ce) {
        const w = ce.e.coupleWho;
        if (w === 'couple') { who = sharedText; whoKind = 'shared'; whoColor = couple.coupleColor || null; }
        else if (coupleNames.get(String(w))) { who = coupleNames.get(String(w)); whoKind = 'person'; whoColor = coupleColors.get(String(w)) || null; }
      } else if (hasSharedCal || multiAccount) {
        who = sharedText;
        whoKind = 'shared';
      } else {
        who = g.events[0].person.name;
        whoKind = 'person';
      }

      return {
        ...rep,
        who,
        whoKind,
        whoColor,
      };
    });
  }

  function buildToday(events, now, max = 4, lang = 'ko') {
    const t = now.getTime();
    const list = events.filter((e) => overlaps(e, dayStart(now), dayStart(now, 1))).sort(byTime);
    let nextDone = false;
    const rows = list.map((e) => {
      let state = 'later';
      if (!e.allDay) {
        if (e.end <= t) state = 'past';
        else if (e.start <= t) state = 'now';
        else if (!nextDone) { state = 'next'; nextDone = true; }
      }
      return {
        time: e.allDay ? I18N.t(lang, 'stage.allDay') : hhmm(e.start),
        title: e.title || I18N.t(lang, 'stage.untitled'),
        location: e.location || '',
        who: e.who || null,
        whoKind: e.whoKind || null,
        whoColor: e.whoColor || null,
        state
      };
    });
    // 넘치면 지난 일정부터 덜어 내서 앞으로 일을 우선 보여 줌
    let shown = rows;
    for (let p = shown.findIndex((r) => r.state === 'past'); shown.length > max && p >= 0; p = shown.findIndex((r) => r.state === 'past')) shown = shown.filter((_, j) => j !== p);
    shown = shown.slice(0, max);
    return { today: shown, todayMore: rows.length - shown.length };
  }

  // 내일부터 7칸
  function buildWeek(events, now, lang = 'ko') {
    const cells = [];
    for (let i = 1; i <= 7; i++) {
      const from = dayStart(now, i), to = dayStart(now, i + 1);
      const day = events.filter((e) => overlaps(e, from, to));
      const items = day.filter((e) => !e.holiday).sort(byTime);
      const dow = new Date(from).getDay();
      const firstEvent = items.length ? items[0] : null;
      const first = firstEvent ? (firstEvent.title || I18N.t(lang, 'stage.untitled')) : null;
      const cell = {
        dow: I18N.fmtDate(lang, new Date(from), 'dowShort'),
        isSunday: dow === 0,
        isHoliday: day.some((e) => e.holiday),
        first,
        count: items.length,
        tip: first && items.length > 1 ? I18N.t(lang, 'stage.moreOf', { first, n: items.length - 1 }) : first || ''
      };
      if (firstEvent && firstEvent.who) {
        cell.firstWho = firstEvent.who;
        cell.firstWhoKind = firstEvent.whoKind || null;
        cell.firstWhoColor = firstEvent.whoColor || null;
      }
      cells.push(cell);
    }
    return cells;
  }

  // 메모 묶음. 사용자 의도 [docs/v1.4-people-brief.md §3]: 메모를 켠 사람 순서대로 묶음. 이름 라벨은 켠 사람이 2명 이상일 때만(1명이면 이름 없이 최대 4개).
  // 묶음당 상한은 3개, 보이는 묶음이 3개 이상이면 2개(메모 칸 높이를 넘지 않게). 넘친 개수는 moreText('외 n건')로 묶음마다 따로.
  // 개발 판단: 메모가 하나도 없는 사람은 묶음을 만들지 않는다(빈 이름표가 자리만 차지하므로). 이름을 보일지는 켠 사람 수 기준이라 그대로다.
  // p: [{ name, tasksOn, memos }]
  // 커플 앱(선택)의 우리 메모(테토커플 1.6.0)는 맨 앞 묶음('우리' 또는 공유 문구). 구글 메모를 켠 사람이 없으면 이름표 없이 메모만 — 구글 연동 없이도 메모 칸이 찬다
  // 우리 메모 한 줄 = { text, who(쓴 사람 이름), color(그 사람 색) } — 테마가 글 뒤에 쓴 사람 뱃지를 붙인다(테토커플 1.6.9). 옛 캐시의 글자만 있는 메모는 그대로
  function buildMemoGroups(people, lang = 'ko', couple = null, sharedLabel = '') {
    const who = new Map(((couple && couple.people) || []).map((p) => [String(p.id), { name: (lang === 'zh' && p.nameZh) || p.name, color: p.color || null }]));
    const memoItem = (m) => (typeof m === 'string' ? m : { text: m.text, who: (who.get(String(m.who)) || {}).name || '', color: (who.get(String(m.who)) || {}).color || null });
    const us = couple && couple.on && (couple.memos || []).length
      ? { name: (sharedLabel && String(sharedLabel).trim()) ? String(sharedLabel).trim().slice(0, 6) : I18N.t(lang, 'person.us'), tasksOn: true, memos: couple.memos.map(memoItem) }
      : null;
    const on = [...(us ? [us] : []), ...people.filter((p) => p.tasksOn)];
    const names = on.length >= 2;
    const filled = on.filter((p) => (p.memos || []).length);
    const cap = !names ? 4 : filled.length >= 3 ? 2 : 3;
    return filled.map((p) => {
      const items = p.memos.slice(0, cap), more = p.memos.length - items.length;
      return { name: names ? p.name : null, items, more, moreText: more ? I18N.t(lang, 'stage.more', { n: more }) : '' };
    });
  }

  // 동기화 상태 한 줄. 사람이 2명 이상이면 문장 앞에 그 사람 이름을 붙임('지수 메모 갱신 실패 · 19:20 기준'). 여러 건이면 ' / '로 이음
  function buildStatus(lang, kind, people) {
    const flag = kind === 'calendar' ? 'calendarOn' : 'tasksOn';
    const list = people.filter((p) => p[flag]).map((p) => {
      const st = (p.sync || {})[kind];
      const authInTasks = kind === 'tasks' && !p.calendarOn && st && st.state === 'expired';
      const text = I18N.statusText(lang, authInTasks ? 'calendar' : kind, st);
      return text && people.length >= 2 ? I18N.t(lang, 'status.withWho', { who: p.name, text }) : text;
    }).filter(Boolean);
    return list.length ? list.join(' / ') : null;
  }

  // 커플 앱 상태 문장(켜져 있을 때만). 일정 상태 줄에 이어 붙인다
  function buildCoupleStatus(lang, couple) {
    return couple && couple.on ? I18N.statusText(lang, 'couple', couple.sync) : null;
  }

  function buildLegend(slots, lang = 'ko') {
    const l = slots.filter((s) => s.target && s.name).map((s) => ({ key: String(s.key), name: s.name }));
    return [
      ...l,
      { key: '0', name: I18N.t(lang, 'stage.clock') },
      { key: 'T', name: I18N.t(lang, 'stage.timer') },
      { key: 'N', name: I18N.t(lang, 'stage.night') },
    ];
  }

  // 타이머 안내 글: 입력 중엔 해석 결과('1분 35초'), 일시정지·울림엔 상태 이름
  function timerHint(lang, t) {
    if (t.phase === 'input') { const r = TP.parse(t.input); return r.ok ? I18N.fmtDuration(lang, r.ms) : ''; }
    if (t.phase === 'paused') return I18N.t(lang, 'stage.paused');
    if (t.phase === 'ringing') return I18N.t(lang, 'stage.timeUp');
    return '';
  }

  // 원자료(o) → 테마 계약 모델(docs/theme-contract.md). 앱과 예시 모델(tools/fixtures.js)이 같은 함수를 써서 형식이 어긋나지 않게 한다.
  // o: { lang, now, mode, weather(원자료: place·tempC·code·hiC·loC·umbrella·mask)|null, people:[{ id, name, calendarOn, tasksOn, events, memos, sync:{calendar,tasks} }], slots, timer(phase·input·invalidAt·remainingMs·totalMs), hotkeysOn, pressedKey, sync(날씨), health }
  function buildModel(o) {
    const lang = I18N.norm(o.lang), now = o.now;
    const events = mergeEvents(o.people, lang, o.sharedLabel, o.couple);
    const today = buildToday(events, now, 4, lang);
    const L = I18N.stageLabels(lang);
    L.todayMore = today.todayMore ? I18N.t(lang, 'stage.more', { n: today.todayMore }) : '';
    const w = o.weather;
    const sync = o.sync || {};
    return {
      now, mode: o.mode, lang, L,
      dateLong: I18N.fmtDate(lang, now, 'long'), dateShort: I18N.fmtDate(lang, now, 'short'), dateMonthDay: I18N.fmtDate(lang, now, 'monthDay'),
      dateMonth: I18N.fmtDate(lang, now, 'month'), dateDow: I18N.fmtDate(lang, now, 'dow'), dateNum: I18N.fmtDate(lang, now, 'num'), dateDowShort: I18N.fmtDate(lang, now, 'dowShort'),
      weather: w ? { ...w, label: I18N.weatherLabel(lang, w.code), icon: I18N.weatherIcon(w.code) } : null,
      ...today, week: buildWeek(events, now, lang), memoGroups: buildMemoGroups(o.people, lang, o.couple, o.sharedLabel),
      timer: { ...o.timer, hint: timerHint(lang, o.timer) },
      legend: buildLegend(o.slots, lang), hotkeysOn: o.hotkeysOn, pressedKey: o.pressedKey || null,
      status: { calendar: [buildStatus(lang, 'calendar', o.people), buildCoupleStatus(lang, o.couple)].filter(Boolean).join(' / ') || null, tasks: buildStatus(lang, 'tasks', o.people), weather: I18N.statusText(lang, 'weather', sync.weather) },
      health: o.health || 'ok',
    };
  }

  return { buildCoupleStatus, isNight, nextNightEnd, effectiveMode, mergeEvents, buildToday, buildWeek, buildMemoGroups, buildStatus, buildLegend, buildModel, timerHint, hhmm };
});
// 개정 기록 | 2026-11-11 | 최초 작성 | 테마 계약 모델(오늘 4건·7칸 주간·메모 4건)
// 개정 기록 | 2026-11-11 | v1.3 | 언어(lang) 인자, 요일·'종일'·범례를 사전으로, buildModel 신설(앱·예시 모델 공용), 주간 칸 tip | docs/v1.3-i18n-brief.md
// 개정 기록 | 2026-11-12 | 사람 여러 명 | 사용자 결정: 일정 합치기·중복 제거·출처(who), 메모 묶음(memoGroups), 상태 문장에 이름, buildModel 입력을 people 로
// 개정 기록 | 2026-11-15 | nextNightEnd 계산 및 범례 N 야간 추가, effectiveMode 야간 강제 반영 | 사용자 요청
// 개정 기록 | 2026-11-15 | 캘린더 기반 일정 출처(공유/개인) 판정 및 sharedLabel 반영 | 사용자 요청

// 개정 기록 | 2026-11-16 | 구글 만료 감지와 간편 재로그인 | 사용자 요청
// 개정 기록 | 2026-12-03 | 커플 앱 연동 | 사용자 요청: mergeEvents 에 커플 앱 일정(우리/사람 이름)·중복 합침, 상태 문장 이어 붙임
