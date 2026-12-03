// 설정 서랍(스테이지 바깥). 값을 바꾸면 곧바로 메인에 저장하고(저장 버튼 없음), 열려 있는 동안 단축키는 keys.js가 무시합니다.
// 사용자 의도 [docs/v1.2-brief.md §2]: 식탁 위 시계와 같은 결의 조용한 설정 화면. 탭 4개, 바꾸는 즉시 저장, 저장되면 0.8초 '저장됨'.
// 개발 판단: 컨트롤은 스스로 모양을 바꾸고(스위치·분절 버튼), 서랍 전체 다시 그리기는 탭 전환·열기·바깥 변경 때만 해서 키보드 포커스가 끊기지 않게 한다.
(function () {
  const I = window.ClockI18n;
  const M = window.ClockModel;
  const KC = window.ClockKeyCombo;

  function create({ api, root, scrim, onToggle }) {
    let S = null, isOpen = false, tab = 'screen', closeToken = 0;
    // 문구는 설정의 lang을 따름(바꾸면 서랍을 다시 그려 곧바로 반영)
    const U = (key, vars) => I.t(S ? S.lang : 'ko', `ui.${key}`, vars);
    const TABS = ['screen', 'keys', 'links', 'about'];
    const THEMES = ['bauhaus', 'sector', 'navy', 'receiver', 'flip', 'standby'];
    let lists = {};                    // 사람 id → { calendars, taskLists } | null(불러오기 실패) | 없음(아직 안 불러옴)
    const loading = {};                // 사람 id → 불러오는 중
    let delArmed = null, delTimer = null;   // '사람 삭제'를 한 번 눌러 확인 대기 중인 사람 id
    const note = {};                   // 섹션별 짧은 안내(검색 결과 없음 등)
    let places = null;                 // 지명 검색 결과
    let avail = null;                  // 자동 실행 가능 여부(설치본에서만 true)
    let version = '';
    let updateState = { phase: 'idle' }, portable = false, installing = false;
    async function installUpdate() {
      if (installing) return;
      installing = true;
      try { updateState = await api.updateInstall(); } finally { installing = false; render(); }
    }
    function receiveUpdate(s) {
      const becameReady = s.phase === 'ready' && updateState.phase !== 'ready';
      updateState = s;
      render();
      if (becameReady) installUpdate();
    }
    if (api.onUpdate) api.onUpdate(receiveUpdate);
    let svStates = [];                 // 감시 서버별 상태(true/false/null)
    let svTimer = null, quitTimer = null, quitArmed = false, svSeq = 0;
    let stopRec = () => {};            // 진행 중인 '실행 후 보낼 키' 녹화를 끝냄(없으면 아무 일도 안 함)
    let paintHotkeyStates = () => {};
    async function resumeHotkeys() {
      const states = await api.hotkeySuspend(false);
      paintHotkeyStates(states);
      return states;
    }
    let paintThumbs = () => {};        // 테마 카드 썸네일을 현재 색 모드에 맞춰 다시 칠함

    // 작은 DOM 도우미: 속성은 가능하면 프로퍼티로, 이벤트는 on:{}로
    const h = (tag, attrs = {}, ...kids) => {
      const e = document.createElement(tag);
      for (const [k, v] of Object.entries(attrs)) {
        if (k === 'on') for (const [ev, fn] of Object.entries(v)) e.addEventListener(ev, fn);
        else if (k === 'class') e.className = v;
        else if (k in e) e[k] = v;
        else e.setAttribute(k, v);
      }
      kids.flat().forEach((c) => c != null && c !== false && e.append(c));
      return e;
    };
    const svg = (d) => {
      const w = document.createElement('span');
      w.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="${d}"/></svg>`;
      return w.firstChild;
    };
    // 저장 요청을 연달아 보내도 앞 변경이 사라지지 않게 로컬 값에 먼저 합침(메인과 같은 규칙: 객체는 한 단계만 병합)
    const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
    let ownAt = 0;
    const set = (patch) => {
      ownAt = Date.now();
      S = { ...S, ...Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, isObj(S[k]) && isObj(v) ? { ...S[k], ...v } : v])) };
      if ('lang' in patch) render();   // 언어를 바꾸면 서랍 글자를 저장 응답을 기다리지 않고 바로 바꿈
      return api.setSettings(patch).then((s) => { S = s; ownAt = Date.now(); paintThumbs(); return s; });
    };

    // ----- 컨트롤 -----
    const hint = (t) => (t ? h('p', { class: 'hint', textContent: t }) : null);
    const btn = (text, onClick, cls = '') => h('button', { type: 'button', textContent: text, class: `btn ${cls}`.trim(), on: { click: onClick } });

    // 36×20 스위치: 눌린 모양은 스스로 바꿈
    function toggle(checked, onChange, label, disabled = false) {
      const b = h('button', { type: 'button', class: 'switch', role: 'switch', disabled, 'aria-label': label, 'aria-checked': String(!!checked) });
      b.addEventListener('click', () => {
        const next = b.getAttribute('aria-checked') !== 'true';
        b.setAttribute('aria-checked', String(next));
        onChange(next);
      });
      return b;
    }
    // 분절 버튼(라디오 그룹)
    function seg(opts, value, onChange, label, id) {
      const g = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': label, 'data-seg': id });
      const paint = (v) => g.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === v)));
      opts.forEach(([v, t]) => g.append(h('button', { type: 'button', role: 'radio', textContent: t, 'data-v': v, on: { click: () => { paint(v); onChange(v); } } })));
      paint(value);
      return g;
    }
    // 글자 입력: 치는 동안 0.35초 쉬면 저장, 포커스를 떠나면 바로 저장
    function text(value, placeholder, onCommit, extra = {}) {
      let t = null, last = value;
      const flush = () => { clearTimeout(t); t = null; if (i.value !== last) { last = i.value; onCommit(i.value.trim()); } };
      const i = h('input', { type: 'text', value, placeholder, spellcheck: false, ...extra, on: { input: () => { clearTimeout(t); t = setTimeout(flush, 350); }, change: flush } });
      return i;
    }
    const check = (label, checked, onChange) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked, on: { change: (e) => onChange(e.target.checked) } }), h('span', { textContent: label }));

    // 항목: 이름·설명·'저장됨' 표시. make(commit)이 컨트롤을 만들고, commit(patch)은 저장 뒤 0.8초 '저장됨'을 보임
    function field(title, desc, make, { inline = false, cls = '' } = {}) {
      const tag = h('span', { class: 'saved', textContent: U('saved'), role: 'status' });
      let t = null;
      const commit = (patch) => set(patch).then((s) => {
        tag.classList.add('on'); clearTimeout(t); t = setTimeout(() => tag.classList.remove('on'), 800);
        return s;
      });
      const head = h('div', { class: 'fh' }, h('div', { class: 'ft' }, h('span', { class: 'fn', textContent: title }), tag), desc ? h('p', { class: 'fd', textContent: desc }) : null);
      const ctrl = make(commit);
      return h('section', { class: `field ${inline ? 'inline' : ''} ${cls}`.trim() }, head, ctrl);
    }

    // ----- 탭: 화면 -----
    function themeCards(commit) {
      const wrap = h('div', { class: 'themes' });
      const cards = THEMES.map((id) => {
        const img = h('img', { alt: '', draggable: false });
        const c = h('button', { type: 'button', class: 'tcard', 'aria-pressed': String(S.theme === id), 'data-id': id, on: { click: () => {
          cards.forEach((x) => x.setAttribute('aria-pressed', String(x === c)));
          commit({ theme: id });
        } } }, h('span', { class: 'timg' }, img), h('span', { class: 'tname', textContent: I.t(S.lang, `theme.${id}`) }));
        return c;
      });
      paintThumbs = () => {
        const mode = M.effectiveMode(new Date(), S);
        cards.forEach((c) => { c.querySelector('img').src = `thumbs/${c.dataset.id}-${mode}.webp`; });
      };
      wrap.append(...cards);
      paintThumbs();
      return wrap;
    }

    function screen() {
      const range = (commit) => {
        const n = Math.max(0, Math.min(30, Math.round(Number(S.minBrightness) || 0)));
        const out = h('output', { class: 'rv', textContent: `${n}%` });
        const r = h('input', { type: 'range', min: 0, max: 30, step: 1, value: n, 'aria-label': U('minBrightness'), on: {
          input: () => { out.textContent = `${r.value}%`; },
          change: () => commit({ minBrightness: Number(r.value) }),
        } });
        return h('div', { class: 'rng' }, r, out);
      };
      return [
        field(U('lang'), '', (c) => {
          const g = seg(I.langs, S.lang, (v) => c({ lang: v }), U('lang'), 'lang');
          g.querySelectorAll('button').forEach((b) => { b.lang = I.htmlLang(b.dataset.v); });   // 각 이름을 자기 언어의 서체로
          return g;
        }, { cls: 'stack' }),
        field(U('theme'), '', (c) => themeCards(c), { cls: 'stack' }),
        field(U('mode'), '', (c) => seg(['light', 'dark', 'auto'].map((v) => [v, U(`mode.${v}`)]), S.mode, (v) => c({ mode: v }), U('mode')), { cls: 'stack' }),
        field(U('night'), U('nightNote'), (c) => h('div', { class: 'times' },
          h('label', {}, h('span', { textContent: U('nightFrom') }), h('input', { type: 'time', value: S.nightStart, on: { change: (e) => e.target.value && c({ nightStart: e.target.value }) } })),
          h('label', {}, h('span', { textContent: U('nightTo') }), h('input', { type: 'time', value: S.nightEnd, on: { change: (e) => e.target.value && c({ nightEnd: e.target.value }) } }))), { cls: 'stack' }),
        field(U('nightDim'), U('nightDimNote'), (c) => toggle(S.nightDim, (v) => c({ nightDim: v }), U('nightDim')), { inline: true }),
        field(U('minBrightness'), '', range, { cls: 'stack' }),
        field(U('autoStart'), avail === false ? U('autoStartOnly') : U('autoStartNote'), (c) => toggle(avail ? S.autoStart : false, (v) => c({ autoStart: v }), U('autoStart'), !avail), { inline: true }),
      ];
    }

    // ----- 탭: 단축키 -----
    // 사용자 의도 [2026-11-11 요청]: 보낼 키를 글로 적지 않고 실제로 눌러서 정한다. 녹화 중 Esc 는 서랍을 닫지 않고 녹화만 취소한다.
    // 개발 판단: 녹화 중에는 document 캡처 단계에서 키를 가로채 app.js 의 키 라우팅(Esc 닫기·숫자패드 실행)에 닿지 않게 한다. 수정키만 눌린 것은 무시한다.
    function sendKeysRow(s, save, returning = false, onState = () => {}) {
      let cur = KC.formatCombo(s.sendKeys), t = null;
      const none = U(returning ? 'customNone' : 'sendNone');
      const val = h('span', { class: 'kv', title: cur, textContent: cur || none });
      const show = (txt) => { val.textContent = txt; val.classList.toggle('none', !cur && txt === none); };
      const rec = btn(U('sendRec'), () => (recording ? stopRec() : start()), 'sm');
      const clear = btn(U('sendClear'), () => { stopRec(); cur = ''; show(none); save(returning ? { combo: '' } : { sendKeys: '' }); }, 'sm');
      let recording = false;
      const onKey = async (e) => {
        e.preventDefault(); e.stopImmediatePropagation();
        if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return;
        if (e.key === 'Escape') return stopRec();
        if (e.key === 'Backspace' || e.key === 'Delete') { stopRec(); cur = ''; show(none); return save(returning ? { combo: '' } : { sendKeys: '' }); }
        const combo = KC.comboFromEvent(e);
        await stopRec();
        if (returning && !KC.toAccelerator(combo)) { onState('invalid'); return; }
        if (!combo) { show(U('sendBad')); clearTimeout(t); t = setTimeout(() => show(cur || none), 1500); return; }
        cur = combo; show(cur); val.title = cur; save(returning ? { combo: cur } : { sendKeys: cur });
      };
      const end = () => {
        recording = false;
        document.removeEventListener('keydown', onKey, true);
        rec.removeEventListener('blur', end);
        rec.setAttribute('aria-pressed', 'false'); rec.textContent = U('sendRec');
        val.classList.remove('wait'); show(cur || none);
        stopRec = () => {};
        return resumeHotkeys();
      };
      async function start() {
        stopRec();
        recording = true;
        stopRec = end;
        rec.addEventListener('blur', end);
        await api.hotkeySuspend(true);
        if (!recording) return;
        if (!isOpen || tab !== 'keys' || !rec.isConnected) { end(); return; }
        rec.setAttribute('aria-pressed', 'true'); rec.textContent = '…';
        show(U('sendWait')); val.classList.add('wait');
        document.addEventListener('keydown', onKey, true);
      }
      return returning ? h('div', { class: 'l4 custom-rec' }, val, rec) : h('div', { class: 'l4' }, h('span', { class: 'kl', textContent: U('sendKeys') }), val, h('span', { class: 'grow' }), rec, clear);
    }

    function slotCard(s) {
      const tag = h('span', { class: 'saved', textContent: U('saved'), role: 'status' });
      let tt = null;
      const save = (patch) => set({ slots: S.slots.map((x) => (x.key === s.key ? { ...x, ...patch } : x)) }).then(() => {
        tag.classList.add('on'); clearTimeout(tt); tt = setTimeout(() => tag.classList.remove('on'), 800);
      });
      const card = h('div', { class: 'slot', 'data-kind': s.kind });
      const name = text(s.name, U('slotName'), (v) => save({ name: v }), { 'aria-label': U('slotNameAria', { key: s.key }) });
      const target = text(s.target, s.kind === 'web' ? U('slotWebTarget') : U('slotProgramTarget'), (v) => save({ target: v }), { 'aria-label': U('slotTargetAria', { key: s.key }) });
      const dim = () => card.classList.toggle('empty', !name.value.trim() && !target.value.trim());
      name.addEventListener('input', dim); target.addEventListener('input', dim);
      dim();
      const kind = seg([['web', U('slotWeb')], ['program', U('slotProgram')]], s.kind, (v) => {
        card.dataset.kind = v;
        target.placeholder = v === 'web' ? U('slotWebTarget') : U('slotProgramTarget');
        save({ kind: v });
      }, U('slotKindAria', { key: s.key }));
      card.append(
        h('span', { class: 'badge', textContent: s.key }),
        h('div', { class: 'sc' },
          h('div', { class: 'l1' }, name, kind),
          h('div', { class: 'l2' }, target, h('button', { type: 'button', class: 'btn only-program', textContent: U('slotBrowse'), on: { click: async () => {
            const p = await api.pickProgram();
            if (p) { target.value = p; target.dispatchEvent(new Event('input')); target.dispatchEvent(new Event('change')); }
          } } })),
          sendKeysRow(s, save),
          h('div', { class: 'l4' }, check(U('returnToClock'), s.returnToClock === true, (v) => save({ returnToClock: v }))),
          h('div', { class: 'l3' },
            h('span', { class: 'only-web' }, check(U('slotApp'), s.appWindow, (v) => save({ appWindow: v }))),
            h('span', { class: 'grow' }), tag,
            h('button', { type: 'button', class: 'btn sm', textContent: U('slotTest'), on: { click: () => { target.dispatchEvent(new Event('change')); api.launch(s.key, true); } } }))));
      return card;
    }

    function keys() {
      return [
        customHotkeys(),
        field(U('hotkeys'), U('hotkeysNote'), (c) => toggle(S.hotkeysOn, (v) => c({ hotkeysOn: v }), U('hotkeys')), { inline: true }),
        field(U('browser'), '', (c) => seg([['brave', 'Brave'], ['chrome', 'Chrome'], ['edge', 'Edge'], ['default', U('browser.default')]], S.browser, (v) => c({ browser: v }), U('browser')), { cls: 'stack' }),
        h('section', { class: 'field stack' }, h('div', { class: 'fh' }, h('div', { class: 'ft' }, h('span', { class: 'fn', textContent: U('slots') }))), h('div', { class: 'slots' }, S.slots.map(slotCard))),
      ];
    }

    function customHotkeys() {
      const actions = ['return', 'minimizeOthers', 'closeOthers', 'volumeUp', 'volumeDown', 'mute', 'playPause', 'nextTrack', 'prevTrack', 'slot', 'timer', 'night', 'fullscreen', 'screenOff'];
      const messages = {};
      paintHotkeyStates = (states) => {
        for (const [id, node] of Object.entries(messages)) {
          const key = { taken: 'customTaken', dup: 'customDup', invalid: 'customInvalid' }[states[id]];
          node.textContent = key ? U(key) : '';
        }
      };
      const refreshStates = async () => paintHotkeyStates(await api.hotkeyStates());
      const save = async (id, patch) => {
        await set({ customHotkeys: S.customHotkeys.map((entry) => entry.id === id ? { ...entry, ...patch } : entry) });
        await refreshStates();
      };
      const rows = S.customHotkeys.map((entry) => {
        const msg = h('p', { class: 'hint custom-state', role: 'status' });
        messages[entry.id] = msg;
        const action = h('select', { class: 'custom-action', 'aria-label': U('customHotkeys'), on: { change: async (e) => {
          stopRec(); await save(entry.id, { action: e.target.value, arg: e.target.value === 'slot' ? 1 : null }); render();
        } } }, actions.map((id) => h('option', { value: id, selected: entry.action === id, textContent: U(`action.${id}`) })));
        action.title = U(`action.${entry.action}`);
        const slot = entry.action === 'slot' ? h('select', { class: 'custom-slot', 'aria-label': U('action.slot'), on: { change: (e) => save(entry.id, { arg: Number(e.target.value) }) } },
          Array.from({length:9}, (_, i) => h('option', { value: i + 1, selected: entry.arg === i + 1, textContent: i + 1 }))) : null;
        const rec = sendKeysRow({ sendKeys: entry.combo }, (patch) => save(entry.id, patch), true, () => { msg.textContent = U('customInvalid'); });
        const del = btn(U('customDelete'), async () => { stopRec(); await set({customHotkeys:S.customHotkeys.filter((x) => x.id !== entry.id)}); render(); }, 'sm');
        return h('div', { class: 'custom-entry', 'data-id': entry.id }, h('div', { class: 'custom-row' }, action, slot, rec, del), msg,
          entry.action === 'closeOthers' ? hint(U('customCloseWarning')) : null);
      });
      const add = btn(U('customAdd'), async () => {
        stopRec(); if (S.customHotkeys.length >= 12) return;
        let n = 1; while (S.customHotkeys.some((x) => x.id === `h${n}`)) n++;
        await set({customHotkeys:[...S.customHotkeys,{id:`h${n}`,action:'return',arg:null,combo:''}]}); render();
      }, 'wide');
      add.disabled = S.customHotkeys.length >= 12;
      refreshStates();
      return h('section', { class: 'field stack custom-hotkeys' }, h('div', { class:'fh' }, h('span', { class:'fn', textContent:U('customHotkeys') }), hint(U('customNote'))), rows, add);
    }

    // ----- 탭: 연결 -----
    // 사용자 의도 [docs/v1.4-people-brief.md §설정창]: 사람 카드 목록(이름·구글 연결/해제·캘린더 켜기+선택·메모 켜기+목록·삭제)과 하단 '사람 추가'(최대 4명).
    // 개발 판단: 클라이언트 파일은 모든 사람이 함께 쓰므로 카드 위 '구글' 항목에 한 번만 둔다. 캘린더·메모 목록은 연결된 사람마다 연결 탭을 열 때 한 번 불러온다.
    async function loadLists(id) {
      if (loading[id]) return;
      loading[id] = true;
      const r = await api.googleLists(id);
      loading[id] = false;
      if (S.people.some((p) => p.id === id && p.google.connected)) lists[id] = r;
      else delete lists[id];
      render();
    }
    function ensureLists() {
      if (!isOpen || tab !== 'links' || !S) return;
      S.people.forEach((p) => { if (p.google.connected && lists[p.id] === undefined && !loading[p.id]) loadLists(p.id); });
    }

    function googleClient() {
      return field(U('google'), '', () => h('div', { class: 'blk' },
        h('p', { class: 'status' }, h('i', { class: `sdot ${S.google.hasClient ? 'ok' : ''}` }), S.google.hasClient ? U('gClientOk') : U('gNoClient')),
        hint(note.client),
        h('div', { class: 'btns' }, btn(U('gPick'), async () => { const r = await api.pickClient(); note.client = !r.ok && !r.canceled ? r.error : ''; render(); }))), { cls: 'stack' });
    }

    function personCard(p, i, save) {
      const expired = !p.google.connected && p.google.expired;
      const conn = p.google.connected, k = `g${p.id}`, L = lists[p.id];
      const state = expired ? U('gExpired') : !S.google.hasClient ? U('gNoClient') : conn ? U('gConnected') : U('gDisconnected');
      const name = text(p.name, U('personName'), (v) => save(p.id, (x) => ({ ...x, name: v })), { 'aria-label': U('personNameAria', { n: i + 1 }), maxLength: 20 });
      const btns = [];
      if (S.google.hasClient && !conn) {
        btns.push(btn(U(expired ? 'gReconnect' : 'gConnect'), async () => {
          note[k] = U('gWaiting'); render();
          const r = await api.googleConnect(p.id);
          note[k] = r.ok ? '' : r.error;
          delete lists[p.id];
          render();
        }, 'primary sm'));
      }
      if (conn) btns.push(btn(U('gDisconnect'), async () => { await api.googleDisconnect(p.id); delete lists[p.id]; note[k] = ''; render(); }, 'danger sm'));
      const rows = [];
      // 캘린더: 켜기 + (연결됨·목록을 불러왔을 때) 체크 목록
      rows.push(h('div', { class: 'prow' }, h('span', { textContent: U('calOn') }), toggle(p.calendar.on, (v) => save(p.id, (x) => ({ ...x, calendar: { ...x.calendar, on: v } })).then(render), `${p.name} ${U('calOn')}`)));
      if (p.calendar.on && (conn || expired) && L) {
        const ids = p.calendar.ids || [];
        const shared = p.calendar.shared || [];
        const boxes = L.calendars.map((c) => h('input', { type: 'checkbox', value: c.id, checked: ids.includes(c.id) || (!ids.length && c.primary) }));
        const sharedBoxes = L.calendars.map((c) => h('input', { type: 'checkbox', value: c.id, checked: shared.includes(c.id) }));
        boxes.forEach((b) => b.addEventListener('change', () => save(p.id, (x) => ({ ...x, calendar: { ...x.calendar, ids: boxes.filter((y) => y.checked).map((y) => y.value) } }))));
        sharedBoxes.forEach((b) => b.addEventListener('change', () => save(p.id, (x) => ({ ...x, calendar: { ...x.calendar, shared: sharedBoxes.filter((y) => y.checked).map((y) => y.value) } }))));
        rows.push(h('div', { class: 'plist' },
          h('p', { class: 'sub', textContent: U('gCalendars') }),
          L.calendars.map((c, j) => h('div', { class: 'cal-item' },
            h('label', { class: 'check' }, boxes[j], h('span', { textContent: c.name })),
            h('label', { class: 'check cal-shared' }, sharedBoxes[j], h('span', { textContent: U('calShared') }))
          ))
        ));
      }
      // 메모: 켜기 + 메모 목록 고르기
      rows.push(h('div', { class: 'prow' }, h('span', { textContent: U('memoOn') }), toggle(p.tasks.on, (v) => save(p.id, (x) => ({ ...x, tasks: { ...x.tasks, on: v } })).then(render), `${p.name} ${U('memoOn')}`)));
      if (p.tasks.on && (conn || expired) && L) {
        rows.push(h('div', { class: 'plist' }, h('select', { 'aria-label': U('gTaskList'), on: { change: (e) => save(p.id, (x) => ({ ...x, tasks: { ...x.tasks, listId: e.target.value } })) } },
          [['', U('gDefaultList')], ...L.taskLists.map((t) => [t.id, t.name])].map(([v, t]) => h('option', { value: v, textContent: t, selected: v === p.tasks.listId })))));
      }
      if (expired && !L) {
        if (p.calendar.on) rows.push(h('div', { class: 'plist' }, hint(U('gCalendars')), ...(p.calendar.ids.length ? p.calendar.ids : ['primary']).map((id) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: true, disabled: true }), id))));
        if (p.tasks.on) rows.push(h('div', { class: 'plist' }, hint(U('gTaskList')), h('span', { textContent: p.tasks.listId || U('gDefaultList') })));
      }
      if (conn && L === null) rows.push(h('div', { class: 'btns' }, btn(U('gLists'), () => { delete lists[p.id]; loadLists(p.id); }, 'sm')));
      // 삭제: 한 번 더 눌러야 지움, 한 명뿐이면 삭제 불가
      const only = S.people.length < 2;
      const del = h('button', { type: 'button', class: `btn danger sm${delArmed === p.id ? ' armed' : ''}`, textContent: delArmed === p.id ? U('personDelSure') : U('personDel'), disabled: only, title: only ? U('personLast') : '', on: { click: async () => {
        if (delArmed !== p.id) {
          delArmed = p.id; del.textContent = U('personDelSure'); del.classList.add('armed');
          clearTimeout(delTimer);
          delTimer = setTimeout(() => { delArmed = null; del.textContent = U('personDel'); del.classList.remove('armed'); }, 4000);
          return;
        }
        delArmed = null; clearTimeout(delTimer);
        S = await api.removePerson(p.id); ownAt = Date.now();
        delete lists[p.id]; delete note[k];
        render();
      } } });
      return h('div', { class: 'person', 'data-id': p.id },
        name,
        h('div', { class: 'prow' }, h('p', { class: 'status' }, h('i', { class: `sdot ${expired ? 'expired' : conn ? 'ok' : ''}` }), state), h('div', { class: 'btns' }, btns)),
        expired && p.google.account ? hint(p.google.account) : null,
        hint(note[k] || (L === null ? U('gListFail') : '')),
        rows,
        h('div', { class: 'pfoot' }, del));
    }

    function people() {
      return field(U('people'), U('peopleNote'), (commit) => {
        const save = (id, fn) => commit({ people: S.people.map((p) => (p.id === id ? fn(p) : p)) });
        const full = S.people.length >= 4;
        const add = btn(U('personAdd'), async () => { S = await api.addPerson(); ownAt = Date.now(); render(); });
        add.disabled = full;
        const sharedInp = text(S.sharedLabel || '', I.t(S.lang, 'person.us'), (v) => commit({ sharedLabel: v.slice(0, 6) }), { maxLength: 6, 'aria-label': U('sharedLabel') });
        const sharedRow = h('div', { class: 'prow shared-label-row' }, h('span', { textContent: U('sharedLabel') }), sharedInp);
        return h('div', { class: 'blk' }, sharedRow, S.people.map((p, i) => personCard(p, i, save)), h('div', { class: 'btns' }, add), full ? hint(U('personMax')) : null);
      }, { cls: 'stack' });
    }

    // 커플 앱(테토커플): 주소·토큰을 받아 시험한 뒤 연결(토큰은 메인이 암호화 저장하고 설정·화면에는 남지 않음). 상태는 메인이 보낸 data.couple.sync 로 갱신
    let DATA = null, coupleStatusEl = null;
    function coupleState() {
      const c = S.couple || {}, st = DATA && DATA.couple && DATA.couple.sync;
      if (!c.connected) return ['', U('coupleNone')];
      if (!c.on) return ['', U('coupleConnected')];
      const at = st && st.at ? ` · ${M.hhmm(st.at)}` : '';
      if (!st || st.state === 'pending') return ['', U('couplePending')];
      if (st.state === 'ok') return ['ok', U('coupleConnected') + at];
      if (st.state === 'failed') return ['expired', U('coupleFailed') + at];
      return ['expired', U('coupleNeed')];
    }
    function paintCoupleStatus() {
      if (!coupleStatusEl || !coupleStatusEl.isConnected) return;
      const [cls, txt] = coupleState();
      coupleStatusEl.replaceChildren(h('i', { class: `sdot ${cls}` }), txt);
    }
    function couple() {
      return field(U('couple'), U('coupleNote'), (commit) => {
        const c = S.couple || { on: false, url: '', connected: false };
        const status = h('p', { class: 'status' });
        coupleStatusEl = status; paintCoupleStatus();
        const rows = [h('div', { class: 'prow' }, status, h('div', { class: 'btns' }))];
        if (c.connected) {
          rows.push(h('div', { class: 'prow' }, h('span', { textContent: U('coupleOn') }), toggle(c.on, (v) => commit({ couple: { on: v } }).then(render), U('coupleOn'))));
          rows.push(hint(c.url));
          rows[0].lastChild.append(btn(U('coupleDisconnect'), async () => { await api.coupleDisconnect(); note.couple = ''; render(); }, 'danger sm'));
        } else {
          const url = h('input', { type: 'text', value: c.url, placeholder: U('coupleUrl'), spellcheck: false, 'aria-label': U('coupleUrl'), inputMode: 'url' });
          const token = h('input', { type: 'password', placeholder: U('coupleToken'), autocomplete: 'off', spellcheck: false, 'aria-label': U('coupleToken') });
          const go = btn(U('coupleConnect'), async () => {
            go.disabled = true; note.couple = U('coupleWaiting'); render();
            const r = await api.coupleConnect(url.value.trim(), token.value.trim());
            note.couple = r.ok ? '' : r.error;
            render();
          }, 'primary sm');
          rows.push(url, token, hint(note.couple), h('div', { class: 'btns' }, go));
        }
        return h('div', { class: 'blk' }, rows);
      }, { cls: 'stack' });
    }

    function weather() {
      return field(U('weather'), '', (commit) => {
        const manual = S.location.mode === 'manual';
        const q = h('input', { type: 'text', placeholder: U('locSearch'), spellcheck: false });
        const go = async () => {
          const r = await api.searchPlace(q.value);
          places = r || [];
          note.weather = r === null ? U('locFail') : r.length ? '' : U('locNone');
          render();
        };
        q.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
        return h('div', { class: 'blk' },
          h('p', { class: 'status' }, h('i', { class: 'sdot ok' }), manual ? `${S.location.name} (${U('locManual')})` : U('locAuto')),
          manual ? h('div', { class: 'btns' }, btn(U('locReset'), () => commit({ location: { mode: 'auto' } }).then(render))) : null,
          h('div', { class: 'srch' }, q, btn(U('locGo'), go)),
          hint(note.weather),
          (places || []).length ? h('div', { class: 'places' }, places.map((p) => h('button', { type: 'button', class: 'place', textContent: [p.name, p.admin].filter(Boolean).join(' · '), on: { click: () => {
            places = null; note.weather = '';
            commit({ location: { mode: 'manual', name: p.name, lat: p.lat, lon: p.lon, id: p.id } }).then(render);
          } } }))) : null);
      }, { cls: 'stack' });
    }

    function servers() {
      return field(U('servers'), '', (commit) => {
        const save = (i, patch) => commit({ servers: S.servers.map((s, j) => (j === i ? { ...s, ...patch } : s)) }).then(refreshServers);
        const dots = [];
        const rows = S.servers.map((s, i) => {
          const dot = h('i', { class: 'sdot', role: 'img' });
          dots[i] = dot;
          return h('div', { class: 'srv' }, dot,
            text(s.name, U('serverName'), (v) => save(i, { name: v }), { class: 'sname', 'aria-label': `${U('serverName')} ${i + 1}` }),
            text(s.url, U('serverUrl'), (v) => save(i, { url: v }), { 'aria-label': `${U('serverUrl')} ${i + 1}` }),
            h('button', { type: 'button', class: 'icon', 'aria-label': `${U('serverDel')} ${i + 1}`, title: U('serverDel'), on: { click: () => commit({ servers: S.servers.filter((_, j) => j !== i) }).then(() => { svStates = []; render(); refreshServers(); }) } }, svg('M6 6l12 12M18 6L6 18')));
        });
        paintDots = () => dots.forEach((d, i) => {
          const v = svStates[i];
          const st = v === true ? 'up' : v === false ? 'down' : '';
          d.className = `sdot ${st}`;
          d.setAttribute('aria-label', v === true ? U('serverUp') : v === false ? U('serverDown') : U('serverWait'));
          d.title = d.getAttribute('aria-label');
        });
        paintDots();
        return h('div', { class: 'blk' },
          S.servers.length ? null : hint(U('serverNone')),
          rows,
          h('div', { class: 'btns' }, btn(U('serverAdd'), () => commit({ servers: [...S.servers, { name: '', url: '' }] }).then(render))));
      }, { cls: 'stack' });
    }
    let paintDots = () => {};
    // 서버 상태 점: 연결 탭이 열려 있는 동안 15초마다 확인
    async function refreshServers() {
      if (!isOpen || tab !== 'links' || !S.servers.length) return;
      const my = ++svSeq;                 // 늦게 도착한 옛 결과가 새 결과를 덮지 않게 함
      let r;
      try { r = await api.serverStates(); } catch { r = []; }
      if (my !== svSeq) return;
      svStates = r;
      if (isOpen && tab === 'links') paintDots();
    }
    function watchServers() {
      clearInterval(svTimer); svTimer = null;
      if (isOpen && tab === 'links') { refreshServers(); svTimer = setInterval(refreshServers, 15000); }
    }

    // ----- 탭: 정보 -----
    function updatePanel() {
      const s = updateState, p = s.phase;
      const action = ['idle', 'latest', 'error'].includes(p) ? () => api.updateCheck().then(receiveUpdate) : p === 'available' ? () => api.updateDownload().then(receiveUpdate) : p === 'ready' ? installUpdate : p === 'unsupported' ? () => api.updateReleases() : null;
      const label = { idle: 'check', latest: 'again', error: 'retry', available: 'download', ready: 'install', unsupported: 'github', checking: 'checking', downloading: 'downloading', installing: 'installing' }[p];
      const b = btn(U(`update.${label}`, { percent: s.percent || 0 }), action || (() => {}));
      b.disabled = !action;
      return h('section', { class: 'field stack update-panel' },
        h('span', { class: 'fn', textContent: U('update.title') }),
        h('p', { class: 'fd', role: 'status', textContent: p === 'idle' ? '' : U(`update.${s.message === 'ui.update.timer' ? 'timer' : p}`, { version: s.version || '', percent: s.percent || 0 }) }),
        p === 'available' && s.notes ? h('p', { class: 'update-notes', textContent: s.notes }) : null,
        p === 'unsupported' && portable ? hint(U('update.portable')) : null,
        p === 'downloading' ? h('progress', { max: 100, value: s.percent || 0, 'aria-label': U('update.title') }) : null, b);
    }
    function about() {
      const q = h('button', { type: 'button', class: 'btn danger wide', textContent: U('quit'), on: { click: () => {
        if (!quitArmed) {
          quitArmed = true; q.textContent = U('quitSure'); q.classList.add('armed');
          clearTimeout(quitTimer);
          quitTimer = setTimeout(() => { quitArmed = false; q.textContent = U('quit'); q.classList.remove('armed'); }, 4000);
        } else api.quit();
      } } });
      return [
        h('section', { class: 'field inline' }, h('div', { class: 'fh' }, h('div', { class: 'ft' }, h('span', { class: 'fn', textContent: U('version') }))), h('span', { class: 'val', textContent: version || '—' })),
        updatePanel(),
        h('section', { class: 'field inline' }, h('div', { class: 'fh' }, h('div', { class: 'ft' }, h('span', { class: 'fn', textContent: U('folder') }))), btn(U('folderOpen'), () => api.openFolder())),
        h('section', { class: 'field stack' }, h('div', { class: 'fh' }, h('p', { class: 'fd', textContent: U('quitNote') })), q),
      ];
    }

    // ----- 뼈대 -----
    function selectTab(id, focus) {
      tab = id; quitArmed = false; places = null; delArmed = null;
      render(true);
      watchServers();
      if (focus) root.querySelector('[role=tab][aria-selected=true]').focus();
    }

    function render(resetScroll = false) {
      if (!isOpen || !S) return;
      stopRec();
      const inLang = document.activeElement && document.activeElement.closest && document.activeElement.closest('[data-seg=lang]');
      const old = root.querySelector('.body');
      const top = old && !resetScroll ? old.scrollTop : 0;
      const body = h('div', { class: 'body', role: 'tabpanel', 'aria-labelledby': `tab-${tab}` },
        ...({ screen, keys, links: () => [googleClient(), people(), couple(), weather(), servers()], about }[tab]()).flat(Infinity).filter(Boolean));
      const tabs = h('div', { class: 'tabs', role: 'tablist' }, TABS.map((id) => h('button', { type: 'button', role: 'tab', id: `tab-${id}`, class: 'tab', textContent: U(`tab.${id}`), 'aria-selected': String(id === tab), tabIndex: id === tab ? 0 : -1, on: {
        click: () => selectTab(id, true),
        keydown: (e) => {
          const i = TABS.indexOf(id);
          const n = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : null;
          if (n !== null) { e.preventDefault(); selectTab(TABS[(n + TABS.length) % TABS.length], true); }
        },
      } })));
      root.replaceChildren(
        h('header', { class: 'head' }, h('h2', { textContent: U('title') }), h('button', { type: 'button', class: 'x', 'aria-label': U('close'), title: U('close'), on: { click: close } }, svg('M6 6l12 12M18 6L6 18'))),
        tabs, body);
      body.scrollTop = top;
      if (inLang) { const b = root.querySelector('[data-seg=lang] [aria-checked=true]'); if (b) b.focus({ preventScroll: true }); }   // 언어를 고른 직후에도 키보드 위치 유지
      ensureLists();
    }

    function open() {
      if (isOpen || !S) return;
      isOpen = true; places = null; quitArmed = false; delArmed = null; closeToken++;
      const expired = S.people.find((p) => !p.google.connected && p.google.expired);
      if (expired) tab = 'links';
      root.hidden = false; scrim.hidden = false;
      onToggle(true);
      render(true);
      if (expired) root.querySelector(`.person[data-id="${expired.id}"]`).scrollIntoView({ block: 'nearest' });
      void root.offsetWidth;                  // 숨김 해제 직후 시작 위치를 확정해야 슬라이드 전환이 보임
      root.classList.add('open'); scrim.classList.add('open');
      root.querySelector('[role=tab][aria-selected=true]').focus({ preventScroll: true });
      if (avail === null) api.autoStartAvailable().then((v) => { avail = !!v; render(); });
      if (!version) api.version().then((v) => { version = v; if (tab === 'about') render(); });
      if (api.updateState) api.updateState().then((s) => { portable = !!s.portable; receiveUpdate(s); });
      watchServers();
    }
    function close() {
      if (!isOpen) return;
      stopRec();
      if (document.activeElement && root.contains(document.activeElement)) document.activeElement.blur();   // 입력 중인 글을 먼저 저장
      isOpen = false;
      clearInterval(svTimer); clearTimeout(quitTimer);
      root.classList.remove('open'); scrim.classList.remove('open');
      onToggle(false);
      const token = ++closeToken;
      setTimeout(() => { if (token === closeToken) { root.hidden = true; scrim.hidden = true; } }, 220);
    }
    // 사용자 의도 [v1.2.1 지시]: 시계 화면 아무 곳이나 눌러도 서랍이 닫히고, 그 클릭이 시계에는 전달되지 않는다.
    // 개발 판단: 닫는 클릭은 여기서 끝낸다(전파·기본 동작 차단). 실제 앱(개발 실행·설치본)에서 마우스·터치로 확인했을 때 막는 요소는 없었음.
    scrim.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); close(); });

    // 메인에서 온 설정 갱신. 서랍 안에 포커스가 있으면(조작 중) 화면을 다시 그리지 않아 포커스를 지킴
    function update(s) {
      const expired = s.people.filter((p) => !p.google.connected && p.google.expired);
      const becameExpired = expired.some((p) => S && S.people.some((old) => old.id === p.id && (old.google.connected || !old.google.expired)));
      expired.forEach((p) => { delete lists[p.id]; });
      S = s;
      if (isOpen && becameExpired) { render(); return; }
      // 내가 방금 저장한 값이 돌아온 것이면 다시 그리지 않음('저장됨' 표시와 포커스를 지킴)
      if (isOpen && !root.contains(document.activeElement) && Date.now() - ownAt > 1500) render();
    }
    return { open, close, update, setData(d) { DATA = d; paintCoupleStatus(); } };
  }

  window.ClockSettings = { create };
})();
// 개정 기록 | 2026-11-11 | 최초 작성 | 설계서 §10 설정 서랍
// 개정 기록 | 2026-11-11 | v1.2 | 전면 재작성: 탭 4개·테마 카드·스위치/분절 버튼·저장됨 표시·자동 실행·서버 상태 점 | docs/v1.2-brief.md §2
// 개정 기록 | 2026-11-11 | v1.2.1 | 바깥 눌러 닫기: 닫는 클릭이 아래 시계로 전달되지 않게 차단 | 대표 지시
// 개정 기록 | 2026-11-11 | 실행 후 키 보내기 | 사용자 요청: 슬롯 행에 '실행 후 보낼 키' 읽기 전용 값·녹화·지우기 추가
// 개정 기록 | 2026-11-11 | 실행 후 시계로 돌아오기 | 사용자 요청: 슬롯 행에 실행 후 시계로 돌아오기 체크 추가
// 개정 기록 | 2026-11-11 | v1.3 | 화면 탭 맨 위에 언어 선택(한국어·中文·English), 모든 문구를 사전(ClockI18n)에서 읽고 언어를 바꾸면 즉시 다시 그림 | docs/v1.3-i18n-brief.md
// 개정 기록 | 2026-11-12 | 사람 여러 명 | 사용자 결정: 연결 탭을 구글(클라이언트 파일) + 사람 카드 목록(이름·연결/해제·캘린더·메모·삭제)과 '사람 추가'로 개편 | docs/v1.4-people-brief.md
// 개정 기록 | 2026-11-15 | 캘린더별 공유 체크 및 sharedLabel 입력칸 추가 | 사용자 요청

// 개정 기록 | 2026-11-16 | 전역 복귀 단축키 설정·녹화·배선 | 사용자 요청

// 개정 기록 | 2026-11-16 | 구글 만료 감지와 간편 재로그인 | 사용자 요청

// 개정 기록 | 2026-11-16 | 만료 설정 푸시 즉시 카드 갱신과 오래된 목록 제거 | 사용자 요청

// 개정 기록 | 2026-11-16 | 사용자 단축키 목록 UI 3언어 | 사용자 요청

// 개정 기록 | 2026-11-16 | 감사 후속: 상태 복구와 반복 실행 제한 | 사용자 요청
// 개정 기록 | 2026-11-17 | 정보 탭 업데이트 흐름 | 사용자 요청
// 개정 기록 | 2026-12-03 | 커플 앱 연동 | 사용자 요청: 연결 탭에 '커플 앱' 섹션(주소·토큰·연결/해제·상태), 메인이 보낸 data 로 상태 갱신
