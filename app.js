/* 초코 아침 브리핑 — 정적 PWA(빌드 없음).
   브리핑 데이터는 AES-GCM(PBKDF2)로 암호화되어 있고, 시세는 quotes.json(GitHub Actions가 갱신),
   날씨는 Open-Meteo를 브라우저에서 직접 호출한다. 개인 키·토큰은 localStorage에만 둔다. */
(function () {
  'use strict';

  var DATA_URL = 'data.enc.json';
  var QUOTES_URL = 'quotes.json';
  var LS_PIN = 'chocoHub.pin.v3';
  var LS_SETTINGS = 'chocoHub.settings.v3';
  var LS_ALERTLOG = 'chocoHub.alertlog.v1';
  var WORKFLOW_FILE = 'update-quotes.yml';

  /* 브리핑 데이터에 관심종목 목록이 없을 때 쓰는 기본값(이름은 화면 표시용). */
  var DEFAULT_WATCHLIST = {
    us: [
      { symbol: 'SOXL', name: 'SOXL', note: '반도체 3배(속쓸)' },
      { symbol: 'IMVT', name: '이뮤노반트', note: 'IMVT' },
      { symbol: 'KORU', name: 'KORU', note: '한국 3배(코루)' },
      { symbol: 'TQQQ', name: 'TQQQ', note: '나스닥 3배' }
    ],
    kr: [
      { symbol: '368600.KQ', name: '아이씨에이치', note: 'KOSDAQ 368600' },
      { symbol: '009420.KS', name: '한올바이오파마', note: 'KOSPI 009420' },
      { symbol: '298830.KQ', name: '슈어소프트테크', note: 'KOSDAQ 298830' },
      { symbol: '204320.KS', name: 'HL만도', note: 'KOSPI 204320' },
      { symbol: '195940.KQ', name: 'HK이노엔', note: 'KOSDAQ 195940' },
      { symbol: '259630.KQ', name: '엠플러스', note: 'KOSDAQ 259630' },
      { symbol: '247540.KQ', name: '에코프로비엠', note: 'KOSDAQ 247540' },
      { symbol: '090460.KS', name: '비에이치', note: 'KOSPI 090460' },
      { symbol: '089030.KQ', name: '테크윙', note: 'KOSDAQ 089030' },
      { symbol: '000660.KS', name: 'SK하이닉스', note: 'KOSPI 000660' },
      { symbol: '005930.KS', name: '삼성전자', note: 'KOSPI 005930' }
    ]
  };

  var DEFAULT_SETTINGS = {
    googleClientId: '',
    autoQuotes: false,
    github: { owner: 'happystoryofsean-eng', repo: 'choco-topic-hub', token: '' }
  };

  var ALERT_PCT = 5;

  var state = {
    key: null,
    payload: null,
    quotes: null,
    quotesAt: 0,
    weather: null,
    weatherAt: 0,
    calendarOverride: null,
    tab: 'today',
    settings: null,
    filter: 'all',
    busy: { quotes: false, weather: false, calendar: false, all: false },
    gisLoaded: false
  };

  /* ── helpers ─────────────────────────────────────────────── */
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  function readJSON(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) { return fallback; }
  }
  function writeJSON(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
  }
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function num(v) { return typeof v === 'number' && isFinite(v) ? v : null; }
  function fmtNumber(v, digits) {
    var x = num(v);
    if (x === null) return '—';
    return x.toLocaleString('ko-KR', { minimumFractionDigits: digits || 0, maximumFractionDigits: digits || 0 });
  }
  function fmtPct(v) {
    var x = num(v);
    if (x === null) return '—';
    return (x > 0 ? '+' : '') + x.toFixed(2) + '%';
  }
  function todayLabel(d) {
    d = d || new Date();
    var days = ['일', '월', '화', '수', '목', '금', '토'];
    return (d.getMonth() + 1) + '월 ' + d.getDate() + '일 ' + days[d.getDay()] + '요일';
  }
  function hhmm(ts) {
    if (!ts) return '';
    var d = new Date(ts * 1000);
    if (isNaN(d.getTime())) return '';
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function relTime(ms) {
    if (!ms) return '';
    var diff = Math.round((Date.now() - ms) / 1000);
    if (diff < 60) return '방금';
    if (diff < 3600) return Math.round(diff / 60) + '분 전';
    if (diff < 86400) return Math.round(diff / 3600) + '시간 전';
    return Math.round(diff / 86400) + '일 전';
  }

  var toastTimer = null;
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 2800);
  }

  /* ── crypto ──────────────────────────────────────────────── */
  function hasCrypto() {
    return !!(window.crypto && window.crypto.subtle && window.TextEncoder);
  }
  function b64ToBytes(b64) {
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function deriveKey(passcode, salt, iterations) {
    var enc = new TextEncoder();
    return window.crypto.subtle.importKey('raw', enc.encode(passcode), 'PBKDF2', false, ['deriveKey'])
      .then(function (base) {
        return window.crypto.subtle.deriveKey(
          { name: 'PBKDF2', salt: salt, iterations: iterations, hash: 'SHA-256' },
          base,
          { name: 'AES-GCM', length: 256 },
          false,
          ['decrypt']
        );
      });
  }
  function decryptEnvelope(envelope, passcode) {
    if (!envelope || !envelope.kdf || !envelope.cipher || !envelope.data) {
      return Promise.reject(new Error('데이터 파일 형식을 읽을 수 없어요.'));
    }
    var salt = b64ToBytes(envelope.kdf.salt);
    var iv = b64ToBytes(envelope.cipher.iv);
    return deriveKey(passcode, salt, envelope.kdf.iterations).then(function (key) {
      return window.crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv }, key, b64ToBytes(envelope.data))
        .then(function (plain) {
          return { key: key, payload: JSON.parse(new TextDecoder().decode(plain)) };
        });
    });
  }

  /* ── 잠금/해제 ───────────────────────────────────────────── */
  function setLockMsg(msg, ok) {
    var m = $('lock-msg');
    m.textContent = msg || '';
    m.className = 'lock-msg' + (ok ? ' ok' : '');
  }
  function setLockBusy(busy) {
    var b = $('lock-submit');
    b.disabled = busy;
    b.textContent = busy ? '여는 중…' : '열기';
  }

  function unlock(passcode, remember, silent) {
    if (!hasCrypto()) {
      setLockMsg('이 브라우저에서는 암호화 기능을 쓸 수 없어요. https 주소로 열어 주세요.');
      return Promise.resolve(false);
    }
    setLockBusy(!silent);
    if (!silent) setLockMsg('확인 중…', true);
    return fetch(DATA_URL + '?v=' + Date.now(), { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('브리핑 데이터를 불러오지 못했어요. (HTTP ' + res.status + ')');
        return res.json();
      })
      .then(function (envelope) { return decryptEnvelope(envelope, passcode); })
      .then(function (result) {
        state.key = result.key;
        state.payload = result.payload;
        state.calendarOverride = null;
        if (remember) {
          try { localStorage.setItem(LS_PIN, passcode); } catch (e) {}
        } else {
          try { localStorage.removeItem(LS_PIN); } catch (e) {}
        }
        showApp();
        return true;
      })
      .catch(function (err) {
        if (!silent) {
          var name = err && err.name ? String(err.name) : '';
          var msg = String(err && err.message || err);
          if (name === 'OperationError' || msg.indexOf('decrypt') >= 0) {
            setLockMsg('패스코드가 맞지 않아요.');
          } else {
            setLockMsg(msg);
          }
        }
        return false;
      })
      .then(function (ok) {
        setLockBusy(false);
        if (ok) setLockMsg('', false);
        return ok;
      });
  }

  function showApp() {
    $('lock').hidden = true;
    $('app').hidden = false;
    renderAll();
    window.scrollTo(0, 0);
    loadWeather(false);
    loadQuotes(false);
    if (state.settings.googleClientId && state.payload && state.payload.today && state.payload.today.calendar) {
      /* 클라이언트 ID가 있으면 조용히 한 번 직접 동기화를 시도하지 않고, 사용자가 버튼을 누를 때만 호출한다. */
    }
  }

  function lockNow() {
    try { localStorage.removeItem(LS_PIN); } catch (e) {}
    state.key = null;
    state.payload = null;
    closeSheet('settings');
    $('app').hidden = true;
    $('lock').hidden = false;
    $('lock-input').value = '';
    setLockMsg('');
    toast('잠갔어요.');
  }

  /* ── 설정 ────────────────────────────────────────────────── */
  function loadSettings() {
    var saved = readJSON(LS_SETTINGS, null) || {};
    state.settings = {
      googleClientId: saved.googleClientId || '',
      autoQuotes: !!saved.autoQuotes,
      github: Object.assign({}, DEFAULT_SETTINGS.github, saved.github || {})
    };
  }
  function persistSettings() { writeJSON(LS_SETTINGS, state.settings); }

  function fillSettingsForm() {
    $('oauth-client').value = state.settings.googleClientId || '';
    $('gh-owner').value = state.settings.github.owner || '';
    $('gh-repo').value = state.settings.github.repo || '';
    $('gh-token').value = state.settings.github.token || '';
    $('origin-hint').textContent = location.origin + location.pathname;
    $('settings-updated').textContent = state.payload
      ? '브리핑 데이터 ' + (state.payload.updated || '—') + ' 기준'
      : '';
    setStatus('oauth-status', '', '');
    setStatus('gh-status', '', '');
  }
  function readSettingsForm() {
    state.settings.googleClientId = $('oauth-client').value.trim();
    state.settings.github.owner = $('gh-owner').value.trim();
    state.settings.github.repo = $('gh-repo').value.trim();
    state.settings.github.token = $('gh-token').value.trim();
  }
  function setStatus(id, msg, cls) {
    var n = $(id);
    n.textContent = msg || '';
    n.className = 'hint ' + (cls || '');
  }
  function ghReady() {
    var g = state.settings.github;
    return !!(g.owner && g.repo && g.token);
  }

  function testGithub() {
    readSettingsForm();
    persistSettings();
    if (!ghReady()) { setStatus('gh-status', '소유자·저장소·토큰을 모두 넣어 주세요.', 'err'); return; }
    setStatus('gh-status', '확인 중…', '');
    var g = state.settings.github;
    fetch('https://api.github.com/repos/' + encodeURIComponent(g.owner) + '/' + encodeURIComponent(g.repo), {
      headers: { 'Authorization': 'Bearer ' + g.token, 'Accept': 'application/vnd.github+json' }
    }).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (json) {
        if (!res.ok) {
          setStatus('gh-status', res.status === 401 ? '토큰이 유효하지 않아요. (401)'
            : res.status === 404 ? '저장소를 찾지 못했어요. (404)' : 'HTTP ' + res.status, 'err');
          return;
        }
        setStatus('gh-status', '연결됨 · ' + (json.full_name || '') + ' (Actions 실행은 토큰 권한에 따릅니다)', 'ok');
      });
    }).catch(function () { setStatus('gh-status', '네트워크 오류로 확인하지 못했어요.', 'err'); });
  }

  /* ── 시세 ──────────────────────────────────────────────────── */
  /* 실시간 직접 조회:
     - 미장(US): 공개 시세(Yahoo)를 r.jina.ai 리더(ACAO 허용)를 거쳐 받아온다.
     - 국장(KR): Yahoo spark는 장중 한국 종목이 지연/고정되는 경우가 있어 네이버 실시간 API를 r.jina.ai로 직접 조회한다.
     보내는 정보는 종목 티커/코드뿐이다(개인정보 없음). */
  var LIVE_PROXY = 'https://r.jina.ai/https://query1.finance.yahoo.com/v8/finance/spark';
  var NAVER_LIVE_PROXY = 'https://r.jina.ai/http://polling.finance.naver.com/api/realtime';

  function parseSparkText(text) {
    var marker = 'Markdown Content:';
    var i = text.indexOf(marker);
    var body = i >= 0 ? text.slice(i + marker.length) : text;
    body = body.trim();
    var start = body.indexOf('{');
    if (start < 0) throw new Error('시세 응답 형식이 달라졌어요.');
    return JSON.parse(body.slice(start));
  }

  function fetchYahooUsQuotes() {
    var usSymbols = watchlist('us').map(function (x) { return x.symbol; });
    if (!usSymbols.length) return Promise.resolve({});
    var url = LIVE_PROXY + '?symbols=' + usSymbols.join(',') + '&range=1d&interval=1d&_t=' + Date.now();
    return fetch(url, { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.text();
      })
      .then(function (text) {
        var data = parseSparkText(text);
        var out = {};
        Object.keys(data || {}).forEach(function (symbol) {
          var row = data[symbol] || {};
          var stamps = row.timestamp || [];
          var price = num(row.fulldayPrice);
          if (price === null && row.close && row.close.length) price = num(row.close[row.close.length - 1]);
          if (price === null) return;
          var prev = num(row.chartPreviousClose);
          var change = num(row.fulldayChange);
          var pct = num(row.fulldayChangePercent);
          if (change === null && prev) change = price - prev;
          if (pct === null && prev) pct = (price - prev) / prev * 100;
          out[symbol] = {
            price: price,
            prevClose: prev,
            change: change,
            pct: pct,
            currency: 'USD',
            ts: stamps.length ? stamps[stamps.length - 1] : null,
            source: 'yahoo-live'
          };
        });
        return out;
      });
  }

  function fetchNaverKrQuotes() {
    var krList = watchlist('kr');
    if (!krList.length) return Promise.resolve({});
    var codeToSymbol = {};
    var codes = krList.map(function (x) {
      var code = String(x.symbol || '').split('.')[0];
      codeToSymbol[code] = x.symbol;
      return code;
    }).filter(Boolean);
    var url = NAVER_LIVE_PROXY + '?query=SERVICE_ITEM:' + codes.join(',') + '&_t=' + Date.now();
    return fetch(url, { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.text();
      })
      .then(function (text) {
        var payload = parseSparkText(text);
        if (payload.resultCode !== 'success') throw new Error('네이버 시세 오류');
        var out = {};
        var areas = (payload.result && payload.result.areas) || [];
        areas.forEach(function (area) {
          (area.datas || []).forEach(function (row) {
            var symbol = codeToSymbol[row.cd];
            if (!symbol) return;
            var price = num(row.nv);
            if (price === null) return;
            var prev = num(row.pcv);
            if (prev === null) prev = num(row.sv);
            var rf = String(row.rf || '');
            var sign = (rf === '4' || rf === '5') ? -1 : (rf === '3' ? 0 : 1);
            var cv = num(row.cv);
            var cr = num(row.cr);
            var change = cv !== null ? sign * Math.abs(cv) : (prev ? price - prev : null);
            var pct = cr !== null ? sign * Math.abs(cr) : (prev ? (price - prev) / prev * 100 : null);
            out[symbol] = {
              price: price,
              prevClose: prev,
              change: change,
              pct: pct,
              currency: 'KRW',
              ts: Math.floor(Date.now() / 1000),
              source: 'naver-live'
            };
          });
        });
        return out;
      });
  }

  function fetchLiveQuotes() {
    return Promise.all([
      fetchNaverKrQuotes().catch(function () { return {}; }),
      fetchYahooUsQuotes().catch(function () { return {}; })
    ]).then(function (results) {
      var out = Object.assign({}, results[0], results[1]);
      if (!Object.keys(out).length) throw new Error('받아온 시세가 비어 있어요.');
      return out;
    });
  }

  function mergeLive(live) {
    var base = state.quotes || { quotes: {} };
    var quotes = Object.assign({}, base.quotes || {});
    Object.keys(live).forEach(function (symbol) {
      var old = quotes[symbol] || {};
      quotes[symbol] = Object.assign({}, old, live[symbol], {
        name: old.name,
        market: old.market
      });
    });
    var now = new Date();
    state.quotes = {
      updated: now.toISOString(),
      updatedKst: '방금 직접 조회',
      sessions: base.sessions || {},
      quotes: quotes,
      live: true
    };
    state.quotesAt = Date.now();
    state.liveAtLabel = pad2(now.getHours()) + ':' + pad2(now.getMinutes());
    renderQuotes();
    renderAlert();
  }

  function loadQuotes(announce) {
    state.busy.quotes = true;
    updateQuoteButtons();
    return fetch(QUOTES_URL + '?t=' + Date.now(), { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (json) {
        if (!state.quotes || !state.quotes.live) {
          state.quotes = json;
          state.quotesAt = Date.now();
        }
        renderQuotes();
        renderAlert();
        return refreshLiveQuotes(announce);
      })
      .catch(function (err) {
        return refreshLiveQuotes(announce).then(function (ok) {
          if (!ok && announce) toast('시세를 불러오지 못했어요: ' + String(err && err.message || err));
        });
      })
      .then(function () {
        state.busy.quotes = false;
        updateQuoteButtons();
      });
  }

  function refreshLiveQuotes(announce) {
    return fetchLiveQuotes().then(function (live) {
      mergeLive(live);
      if (announce) {
        var now = new Date();
        toast('시세를 새로 불러왔어요 · ' + pad2(now.getHours()) + ':' + pad2(now.getMinutes()) + ' 기준');
      }
      return true;
    }).catch(function () {
      if (announce && state.quotes) {
        var base = state.quotes.updatedKst || '';
        toast('실시간 조회가 안 돼 quotes.json 기준으로 보여드려요' + (base ? ' · ' + base : ''));
      }
      return false;
    });
  }

  function updateQuoteButtons() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-act="quotes-refresh"]'), function (b) {
      b.textContent = state.busy.quotes ? '불러오는 중…' : '⟳ 시세 새로고침';
      b.classList.toggle('busy', !!state.busy.quotes);
    });
  }

  /* GitHub Actions를 즉시 실행해 시세를 갱신 (토큰이 있을 때만). */
  function dispatchQuotes() {
    if (!ghReady()) { toast('설정에 GitHub 토큰을 넣으면 즉시 갱신을 쓸 수 있어요.'); return Promise.resolve(false); }
    var g = state.settings.github;
    var prevUpdated = state.quotes && state.quotes.updated ? state.quotes.updated : '';
    toast('시세 갱신을 요청했어요…');
    return fetch('https://api.github.com/repos/' + encodeURIComponent(g.owner) + '/' + encodeURIComponent(g.repo)
      + '/actions/workflows/' + WORKFLOW_FILE + '/dispatches', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + g.token,
        'Accept': 'application/vnd.github+json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ ref: 'main' })
    }).then(function (res) {
      if (!res.ok) throw new Error(res.status === 401 ? '토큰 권한을 확인해 주세요. (401)'
        : res.status === 404 ? '워크플로우를 찾지 못했어요. (404)' : 'HTTP ' + res.status);
      return pollQuotes(prevUpdated, 0);
    }).catch(function (err) {
      toast('즉시 갱신 실패: ' + String(err && err.message || err));
      return false;
    });
  }
  function pollQuotes(prevUpdated, attempt) {
    if (attempt > 8) { toast('갱신이 늦어지고 있어요. 잠시 뒤 ⟳ 를 다시 눌러 주세요.'); return Promise.resolve(false); }
    return new Promise(function (resolve) { setTimeout(resolve, 4000); })
      .then(function () {
        return fetch(QUOTES_URL + '?t=' + Date.now(), { cache: 'no-store' })
          .then(function (r) { return r.json(); })
          .then(function (json) {
            if (json && json.updated && json.updated !== prevUpdated) {
              state.quotes = json;
              state.quotesAt = Date.now();
              renderQuotes();
              renderAlert();
              toast('최신 시세로 갱신했어요 · ' + (json.updatedKst || ''));
              return true;
            }
            return pollQuotes(prevUpdated, attempt + 1);
          });
      });
  }

  function watchlist(market) {
    var w = state.payload && state.payload.watchlist;
    var list = w && w[market];
    if (!list || !list.length) list = DEFAULT_WATCHLIST[market];
    return list;
  }

  function quoteFor(symbol) {
    if (!state.quotes || !state.quotes.quotes) return null;
    return state.quotes.quotes[symbol] || null;
  }

  function fmtPrice(q, digitsOverride) {
    var x = num(q.price);
    if (x === null) return '—';
    var digits = digitsOverride !== undefined ? digitsOverride : (q.currency === 'KRW' ? 0 : 2);
    return fmtNumber(x, digits);
  }

  function quoteCard(item) {
    var q = quoteFor(item.symbol) || {};
    var pct = num(q.pct);
    var up = pct !== null && pct > 0;
    var down = pct !== null && pct < 0;
    var card = el('article', 'quote-card' + (pct !== null && pct >= ALERT_PCT ? ' hot-up' : '') + (pct !== null && pct <= -ALERT_PCT ? ' hot-down' : ''));

    if (pct !== null && pct >= ALERT_PCT) card.appendChild(el('span', 'q-badge', '🔥 ' + fmtPct(pct)));
    else if (pct !== null && pct <= -ALERT_PCT) card.appendChild(el('span', 'q-badge down', '❄️ ' + fmtPct(pct)));

    card.appendChild(el('div', 'q-name', item.name || item.symbol));
    card.appendChild(el('div', 'q-sym', item.note || item.symbol));

    var price = el('div', 'q-price');
    price.appendChild(document.createTextNode(fmtPrice(q)));
    var unit = q.currency === 'KRW' ? '원' : (q.currency || '');
    if (unit) price.appendChild(el('small', '', (q.currency === 'KRW' ? '' : ' ') + unit));
    card.appendChild(price);

    var delta = el('div', 'q-delta ' + (up ? 'up' : down ? 'down' : 'flat'));
    if (num(q.price) === null) {
      delta.appendChild(document.createTextNode('시세 없음'));
    } else {
      var chg = num(q.change);
      var sign = up ? '▲' : down ? '▼' : '–';
      delta.appendChild(document.createTextNode(
        sign + ' ' + (chg === null ? '—' : fmtNumber(Math.abs(chg), q.currency === 'KRW' ? 0 : 2))
        + ' (' + fmtPct(pct) + ')'
      ));
    }
    card.appendChild(delta);
    card.appendChild(el('div', 'q-time', q.ts ? hhmm(q.ts) + ' 기준' : '시세 대기'));
    return card;
  }

  function renderQuotes() {
    ['us', 'kr'].forEach(function (market) {
      var host = $('quotes-' + market);
      if (!host) return;
      host.innerHTML = '';
      watchlist(market).forEach(function (item) { host.appendChild(quoteCard(item)); });
      var stamp = $('stamp-' + market);
      if (stamp) {
        var q = state.quotes;
        if (!q) stamp.textContent = '시세 대기';
        else if (q.live) stamp.textContent = '실시간 ' + (state.liveAtLabel || '방금') + ' 기준' + (q.sessions && q.sessions[market] ? ' · ' + q.sessions[market] : '');
        else stamp.textContent = '시세 ' + (q.updatedKst || '—') + (q.sessions && q.sessions[market] ? ' · ' + q.sessions[market] : '');
      }
    });
    updateAutoButtons();
  }

  /* ── ±5% 알림 배너 ───────────────────────────────────────── */
  function movers() {
    var out = [];
    ['us', 'kr'].forEach(function (market) {
      watchlist(market).forEach(function (item) {
        var q = quoteFor(item.symbol);
        var pct = q ? num(q.pct) : null;
        if (pct !== null && Math.abs(pct) >= ALERT_PCT) {
          out.push({ name: item.name || item.symbol, symbol: item.symbol, pct: pct, market: market });
        }
      });
    });
    out.sort(function (a, b) { return Math.abs(b.pct) - Math.abs(a.pct); });
    return out;
  }

  function renderAlert() {
    var bar = $('alert-bar');
    var list = movers();
    recordMovers(list);
    if (!bar) return;
    if (!list.length) {
      bar.hidden = true;
      bar.innerHTML = '';
      bar.className = 'alert-bar';
      return;
    }
    var ups = list.filter(function (x) { return x.pct > 0; }).length;
    var downs = list.length - ups;
    var cls = ups && downs ? 'mixed' : ups ? 'up' : 'down';
    var icon = ups && !downs ? '🔥' : downs && !ups ? '❄️' : '⚠️';

    bar.className = 'alert-bar ' + cls;
    bar.hidden = false;
    bar.innerHTML = '';
    bar.appendChild(el('span', 'alert-icon', icon));

    var body = el('div', 'alert-body');
    var strong = el('strong', '', '±' + ALERT_PCT + '% ' + list.length + '개');
    body.appendChild(strong);
    var items = el('div', 'alert-items');
    list.slice(0, 12).forEach(function (x) {
      var chip = el('span', 'alert-chip ' + (x.pct > 0 ? 'up' : 'down'),
        (x.pct > 0 ? '🔥 ' : '❄️ ') + x.name + ' ' + fmtPct(x.pct));
      items.appendChild(chip);
    });
    if (list.length > 12) {
      items.appendChild(el('span', 'alert-chip', '+' + (list.length - 12) + '개 더'));
    }
    body.appendChild(items);
    bar.appendChild(body);
  }

  /* ── 1분 자동 갱신 (장중에만) ───────────────────────────────── */
  var autoTimer = null;

  function kstNow() { return new Date(Date.now() + 9 * 3600 * 1000); }

  function krSessionOpen() {
    var d = kstNow();
    var wd = d.getUTCDay();
    if (wd === 0 || wd === 6) return false;
    var m = d.getUTCHours() * 60 + d.getUTCMinutes();
    return m >= 9 * 60 && m <= 15 * 60 + 35;
  }

  function etMinutes() {
    try {
      var parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false
      }).formatToParts(new Date());
      var o = {};
      parts.forEach(function (p) { o[p.type] = p.value; });
      if (o.weekday === 'Sat' || o.weekday === 'Sun') return null;
      return (parseInt(o.hour, 10) % 24) * 60 + parseInt(o.minute, 10);
    } catch (e) { return null; }
  }

  function usSessionOpen() {
    var m = etMinutes();
    return m !== null && m >= 9 * 60 + 30 && m <= 16 * 60;
  }

  function autoMarketOpen() { return krSessionOpen() || usSessionOpen(); }

  function autoLabel() {
    if (!state.settings.autoQuotes) return '⏱ 1분 자동';
    return autoMarketOpen() ? '⏱ 자동 켜짐' : '⏱ 자동 · 장 마감';
  }

  function updateAutoButtons() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-act="quotes-auto"]'), function (b) {
      b.textContent = autoLabel();
      b.classList.toggle('on', !!state.settings.autoQuotes);
    });
  }

  function tickAuto() {
    if (!state.settings.autoQuotes || document.hidden || state.busy.quotes) return;
    updateAutoButtons();
    if (!autoMarketOpen()) return;
    if (state.quotesAt && Date.now() - state.quotesAt < 45000) return;
    refreshLiveQuotes(false);
  }

  function startAuto() {
    if (autoTimer) { clearInterval(autoTimer); autoTimer = null; }
    if (state.settings.autoQuotes) autoTimer = setInterval(tickAuto, 60000);
    updateAutoButtons();
  }

  function toggleAuto() {
    state.settings.autoQuotes = !state.settings.autoQuotes;
    persistSettings();
    startAuto();
    if (!state.settings.autoQuotes) { toast('자동 갱신을 껐어요.'); return; }
    if (autoMarketOpen()) {
      toast('1분마다 자동 갱신해요 · 장중에만 돕니다');
      refreshLiveQuotes(false);
    } else {
      toast('자동 갱신을 켰어요 · 장이 열리면 1분마다 갱신해요');
    }
  }

  /* ── 오늘 ±5% 기록 ───────────────────────────────────────── */
  function logDateKey() { return kstNow().toISOString().slice(0, 10); }

  function loadAlertLog() {
    var log = readJSON(LS_ALERTLOG, null);
    if (!log || log.date !== logDateKey() || !Array.isArray(log.entries)) {
      return { date: logDateKey(), entries: [] };
    }
    return log;
  }

  function recordMovers(list) {
    if (!list || !list.length) return;
    var log = loadAlertLog();
    var byKey = {};
    log.entries.forEach(function (e) { byKey[e.symbol] = e; });
    var changed = false;
    list.forEach(function (x) {
      var e = byKey[x.symbol];
      var now = Date.now();
      if (!e) {
        log.entries.push({ symbol: x.symbol, name: x.name, market: x.market, pct: x.pct, first: now, last: now });
        byKey[x.symbol] = log.entries[log.entries.length - 1];
        changed = true;
      } else if (Math.abs(x.pct) > Math.abs(e.pct) + 0.001) {
        e.pct = x.pct;
        e.name = x.name;
        e.last = now;
        changed = true;
      }
    });
    if (!changed) return;
    log.entries.sort(function (a, b) { return (a.first || 0) - (b.first || 0); });
    writeJSON(LS_ALERTLOG, log);
    renderAlertLog();
  }

  function renderAlertLog() {
    var log = loadAlertLog();
    ['us', 'kr'].forEach(function (market) {
      var host = $('alertlog-' + market);
      if (!host) return;
      host.innerHTML = '';
      var items = log.entries.filter(function (e) { return e.market === market; });
      if (!items.length) { host.hidden = true; return; }
      host.hidden = false;
      host.appendChild(sectionHead('오늘 ±' + ALERT_PCT + '% 기록', items.length + '건 · 넘은 순서'));
      var list = el('div', 'alertlog-card');
      items.forEach(function (e) {
        var row = el('div', 'alertlog-row');
        var d = new Date(e.first);
        row.appendChild(el('span', 'alertlog-time', pad2(d.getHours()) + ':' + pad2(d.getMinutes())));
        row.appendChild(el('span', 'alertlog-name', e.name || e.symbol));
        row.appendChild(el('span', 'alertlog-pct ' + (e.pct > 0 ? 'up' : 'down'), fmtPct(e.pct)));
        list.appendChild(row);
      });
      host.appendChild(list);
    });
  }

  /* ── 날씨 (Open-Meteo 직접 호출) ─────────────────────────── */
  function wmo(code) {
    var map = {
      0: ['☀️', '맑음'], 1: ['🌤️', '대체로 맑음'], 2: ['⛅', '구름 조금'], 3: ['☁️', '흐림'],
      45: ['🌫️', '안개'], 48: ['🌫️', '서리 안개'], 51: ['🌦️', '약한 이슬비'], 53: ['🌦️', '이슬비'],
      55: ['🌦️', '강한 이슬비'], 56: ['🌧️', '어는 이슬비'], 57: ['🌧️', '어는 이슬비'],
      61: ['🌧️', '약한 비'], 63: ['🌧️', '비'], 65: ['🌧️', '강한 비'],
      66: ['🌧️', '어는 비'], 67: ['🌧️', '어는 비'], 71: ['🌨️', '약한 눈'], 73: ['🌨️', '눈'],
      75: ['❄️', '강한 눈'], 77: ['🌨️', '싸락눈'], 80: ['🌦️', '소나기'], 81: ['🌧️', '소나기'],
      82: ['⛈️', '강한 소나기'], 85: ['🌨️', '눈 소나기'], 86: ['❄️', '강한 눈 소나기'],
      95: ['⛈️', '뇌우'], 96: ['⛈️', '뇌우·우박'], 99: ['⛈️', '강한 뇌우·우박']
    };
    return map[code] || ['🌡️', '—'];
  }
  function pmClass(v) {
    if (v === null) return '';
    if (v <= 15) return 'pm-good';
    if (v <= 35) return 'pm-mid';
    if (v <= 75) return 'pm-bad';
    return 'pm-verybad';
  }
  function pmLabel(v) {
    if (v === null) return '—';
    if (v <= 15) return '좋음';
    if (v <= 35) return '보통';
    if (v <= 75) return '나쁨';
    return '매우 나쁨';
  }

  function loadWeather(announce) {
    var w = (state.payload && state.payload.weather) || {};
    var lat = w.lat || 36.7853;
    var lon = w.lon || 127.5815;
    state.busy.weather = true;
    renderWeather();
    var forecastUrl = 'https://api.open-meteo.com/v1/forecast?latitude=' + lat + '&longitude=' + lon
      + '&current=temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m'
      + '&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code'
      + '&timezone=Asia%2FSeoul&forecast_days=3';
    var airUrl = 'https://air-quality-api.open-meteo.com/v1/air-quality?latitude=' + lat + '&longitude=' + lon
      + '&current=pm10,pm2_5,us_aqi&timezone=Asia%2FSeoul';

    return Promise.all([
      fetch(forecastUrl, { cache: 'no-store' }).then(function (r) { return r.json(); }),
      fetch(airUrl, { cache: 'no-store' }).then(function (r) { return r.json(); }).catch(function () { return null; })
    ]).then(function (res) {
      var f = res[0] || {};
      var a = res[1] || {};
      state.weather = {
        current: f.current || null,
        daily: f.daily || null,
        air: a && a.current ? a.current : null,
        fetchedAt: Date.now(),
        place: w.label || '충북 증평군 증평읍'
      };
      state.weatherAt = Date.now();
      renderWeather();
      if (announce) toast('날씨를 새로 불러왔어요 · ' + relTime(state.weatherAt));
    }).catch(function (err) {
      renderWeather();
      if (announce) toast('날씨를 불러오지 못했어요: ' + String(err && err.message || err));
    }).then(function () {
      state.busy.weather = false;
      renderWeather();
    });
  }

  function renderWeather() {
    var host = $('weather-card');
    if (!host) return;
    host.innerHTML = '';
    var wx = state.weather;
    if (!wx || !wx.current) {
      var erow = el('div', 'wx-row');
      erow.appendChild(el('span', 'wx-emoji', '🌤️'));
      erow.appendChild(el('div', 'wx-main', state.busy.weather
        ? '날씨를 불러오는 중이에요…'
        : '날씨를 아직 못 불러왔어요.'));
      var rbtn = el('button', 'wx-btn', '⟳');
      rbtn.type = 'button';
      rbtn.addEventListener('click', function () { loadWeather(true); });
      erow.appendChild(rbtn);
      host.appendChild(erow);
      return;
    }
    var c = wx.current;
    var d = wx.daily || {};
    var wm = wmo(c.weather_code);
    var maxT = d.temperature_2m_max && d.temperature_2m_max[0];
    var minT = d.temperature_2m_min && d.temperature_2m_min[0];
    var pop = d.precipitation_probability_max && d.precipitation_probability_max[0];
    var air = wx.air || {};
    var pm10 = num(air.pm10);

    /* 압축형 한 줄 요약 — 오늘 챙길 것이 먼저 보이도록 */
    var row = el('div', 'wx-row');
    row.appendChild(el('span', 'wx-emoji', wm[0]));
    var main = el('div', 'wx-main');
    var line1 = el('div', 'wx-temp', (num(c.temperature_2m) === null ? '—' : Math.round(c.temperature_2m)) + '°');
    line1.appendChild(el('span', 'wx-desc', wm[1] + ' · 체감 ' + (num(c.apparent_temperature) === null ? '—' : Math.round(c.apparent_temperature)) + '°'));
    line1.appendChild(el('span', 'wx-range', (num(minT) === null ? '—' : Math.round(minT)) + '°/' + (num(maxT) === null ? '—' : Math.round(maxT)) + '°'));
    main.appendChild(line1);
    main.appendChild(el('div', 'wx-sub',
      '강수 ' + (num(pop) === null ? '—' : Math.round(pop) + '%')
      + ' · 습도 ' + (num(c.relative_humidity_2m) === null ? '—' : Math.round(c.relative_humidity_2m) + '%')
      + ' · 미세먼지 ' + (pm10 === null ? '—' : Math.round(pm10)) + ' ' + pmLabel(pm10)
      + ' (' + relTime(wx.fetchedAt) + ')'));
    row.appendChild(main);
    var btn2 = el('button', 'wx-btn' + (state.busy.weather ? ' busy' : ''), '⟳');
    btn2.type = 'button';
    btn2.title = '날씨 새로고침';
    btn2.addEventListener('click', function () { loadWeather(true); });
    row.appendChild(btn2);
    host.appendChild(row);
  }

  /* ── 오늘 탭 ─────────────────────────────────────────────── */
  function renderToday() {
    var host = $('panel-today');
    host.innerHTML = '';
    var p = state.payload || {};
    var today = p.today || {};

    var hero = el('section', 'hero');
    hero.appendChild(el('div', 'hero-kicker', p.headline && p.headline.kicker ? p.headline.kicker : todayLabel()));
    hero.appendChild(el('h2', 'hero-title', (p.headline && p.headline.title) || '오늘의 브리핑'));
    hero.appendChild(el('p', 'hero-line', (p.headline && p.headline.line) || ''));
    if (p.updated) hero.appendChild(el('div', 'hero-meta', '브리핑 생성 ' + p.updated));
    host.appendChild(hero);

    /* 날씨 */
    var weatherCard = el('section', 'card wx-card');
    weatherCard.id = 'weather-card';
    host.appendChild(weatherCard);
    renderWeather();

    /* 오늘 챙김 */
    var picks = today.picks || [];
    host.appendChild(sectionHead('오늘 챙길 것', picks.length ? picks.length + '개' : ''));
    var pickCard = el('section', 'card');
    if (!picks.length) {
      pickCard.appendChild(el('div', 'empty-note', today.keyLine || '오늘 따로 챙길 항목은 없어요.'));
    } else {
      var ul = el('ul', 'pick-list');
      picks.forEach(function (it) {
        var li = el('li', 'pick');
        li.appendChild(el('div', 'pick-time', it.time || '—'));
        var body = el('div', 'pick-body');
        var title = el('div', 'pick-title', (it.emoji ? it.emoji + ' ' : '') + (it.title || ''));
        if (it.tag) title.appendChild(el('span', 'tag ' + (it.tagClass || ''), it.tag));
        body.appendChild(title);
        if (it.note) body.appendChild(el('div', 'pick-note', it.note));
        li.appendChild(body);
        ul.appendChild(li);
      });
      pickCard.appendChild(ul);
    }
    host.appendChild(pickCard);

    /* 구글 캘린더 */
    host.appendChild(sectionHead('구글 캘린더 · 오늘', ''));
    host.appendChild(calendarCard());
  }

  function sectionHead(title, meta) {
    var h = el('div', 'section-head');
    h.appendChild(el('div', 'section-title', title));
    if (meta) h.appendChild(el('div', 'section-meta', meta));
    return h;
  }

  function calendarCard() {
    var card = el('section', 'card');
    var cal = (state.calendarOverride) || (state.payload && state.payload.today && state.payload.today.calendar) || {};
    var head = el('div', 'card-head');
    head.appendChild(el('div', 'card-title', '📅 오늘 일정'));
    var btn = el('button', 'mini-btn' + (state.busy.calendar ? ' busy' : ''),
      state.busy.calendar ? '확인 중…' : (state.settings.googleClientId ? '캘린더 새로고침' : '동기화 시각 확인'));
    btn.type = 'button';
    btn.addEventListener('click', function () {
      if (state.settings.googleClientId) refreshGoogleCalendar();
      else toast('매일 아침 자동 동기화 데이터예요. 마지막 동기화 ' + (cal.syncedAt || '—') + '. 설정에 Google OAuth Client ID를 넣으면 직접 새로고침할 수 있어요.');
    });
    head.appendChild(btn);
    card.appendChild(head);

    var events = (cal.events || []).slice().sort(function (a, b) {
      return String(a.start || '').localeCompare(String(b.start || ''));
    });
    if (!events.length) {
      card.appendChild(el('div', 'empty-note', cal.note || '오늘은 등록된 일정이 없습니다.'));
    } else {
      events.forEach(function (ev) {
        var row = el('div', 'cal-event');
        row.appendChild(el('div', 'cal-time', ev.allDay ? '종일' : (ev.time || hhmmFromIso(ev.start))));
        var main = el('div', 'cal-main');
        main.appendChild(el('div', 'cal-title', ev.title || '(제목 없음)'));
        if (ev.memo) main.appendChild(el('div', 'cal-memo', ev.memo));
        row.appendChild(main);
        card.appendChild(row);
      });
    }
    var upcoming = cal.upcoming || [];
    if (upcoming.length) {
      var upHead = el('div', 'section-meta', '이번 주 예정');
      upHead.style.margin = '12px 0 2px';
      card.appendChild(upHead);
      upcoming.forEach(function (ev) {
        var row = el('div', 'cal-event');
        row.appendChild(el('div', 'cal-time', ev.date || ''));
        var main = el('div', 'cal-main');
        main.appendChild(el('div', 'cal-title', (ev.time ? ev.time + ' · ' : '') + (ev.title || '')));
        row.appendChild(main);
        card.appendChild(row);
      });
    }

    var foot = el('div', 'weather-foot');
    foot.appendChild(el('span', '', cal.source || 'Google Calendar'));
    foot.appendChild(el('span', '', cal.syncedAt ? '동기화 ' + cal.syncedAt : ''));
    card.appendChild(foot);
    return card;
  }

  function hhmmFromIso(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso).slice(11, 16);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  /* Google OAuth(선택): 클라이언트 ID가 있을 때만 브라우저에서 직접 오늘 일정을 읽는다. */
  function loadGis() {
    if (state.gisLoaded) return Promise.resolve(true);
    return new Promise(function (resolve, reject) {
      if (window.google && window.google.accounts && window.google.accounts.oauth2) { state.gisLoaded = true; resolve(true); return; }
      var s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.onload = function () {
        if (window.google && window.google.accounts && window.google.accounts.oauth2) {
          state.gisLoaded = true; resolve(true);
        } else reject(new Error('Google 로그인 스크립트를 읽지 못했어요.'));
      };
      s.onerror = function () { reject(new Error('Google 로그인 스크립트를 불러오지 못했어요.')); };
      document.head.appendChild(s);
    });
  }

  function refreshGoogleCalendar() {
    var clientId = state.settings.googleClientId;
    if (!clientId) { toast('설정에 Google OAuth Client ID를 먼저 넣어 주세요.'); return; }
    state.busy.calendar = true;
    renderToday();
    loadGis().then(function () {
      return new Promise(function (resolve, reject) {
        var settled = false;
        var client = window.google.accounts.oauth2.initTokenClient({
          client_id: clientId,
          scope: 'https://www.googleapis.com/auth/calendar.readonly',
          callback: function (resp) {
            settled = true;
            if (resp && resp.access_token) resolve(resp.access_token);
            else reject(new Error(resp && resp.error ? resp.error : '권한 승인이 취소됐어요.'));
          },
          error_callback: function (err) {
            if (!settled) reject(new Error(err && err.type ? ('로그인 오류: ' + err.type) : '로그인 창을 열지 못했어요.'));
          }
        });
        client.requestAccessToken({ prompt: '' });
        setTimeout(function () { if (!settled) reject(new Error('로그인 응답이 없어요. 다시 시도해 주세요.')); }, 60000);
      });
    }).then(function (token) {
      var now = new Date();
      var start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      var end = new Date(start.getTime() + 86400000);
      var url = 'https://www.googleapis.com/calendar/v3/calendars/primary/events'
        + '?timeMin=' + encodeURIComponent(start.toISOString())
        + '&timeMax=' + encodeURIComponent(end.toISOString())
        + '&singleEvents=true&orderBy=startTime&maxResults=25';
      return fetch(url, { headers: { 'Authorization': 'Bearer ' + token } })
        .then(function (res) {
          if (!res.ok) throw new Error('캘린더 조회 실패 (HTTP ' + res.status + ')');
          return res.json();
        }).then(function (json) {
          var events = (json.items || []).map(function (ev) {
            var allDay = !!(ev.start && ev.start.date);
            var startStr = allDay ? ev.start.date : ev.start.dateTime;
            return {
              start: startStr,
              time: allDay ? '' : hhmmFromIso(startStr),
              allDay: allDay,
              title: ev.summary || '(제목 없음)',
              memo: ev.description ? String(ev.description).split('\n').slice(0, 3).join('\n') : ''
            };
          });
          var nowD = new Date();
          state.calendarOverride = {
            events: events,
            source: 'Google Calendar · 브라우저 직접 조회',
            syncedAt: todayLabel(nowD) + ' ' + pad2(nowD.getHours()) + ':' + pad2(nowD.getMinutes()),
            note: '오늘은 등록된 일정이 없습니다.'
          };
          renderToday();
          toast('캘린더를 새로 불러왔어요 · ' + events.length + '건');
        });
    }).catch(function (err) {
      toast(String(err && err.message || err));
    }).then(function () {
      state.busy.calendar = false;
      renderToday();
    });
  }

  /* ── 시장 탭 (미장/국장) ─────────────────────────────────── */
  function renderMarket(market) {
    var host = $('panel-' + market);
    host.innerHTML = '';
    var p = state.payload || {};
    var m = market === 'us' ? (p.market || {}) : (p.krMarket || {});

    var hero = el('section', 'hero');
    hero.appendChild(el('div', 'hero-kicker', market === 'us' ? '밤사이 미장' : '오늘 국장'));
    hero.appendChild(el('h2', 'hero-title', m.title || (market === 'us' ? '밤사이 미 증시' : '국내 증시')));
    hero.appendChild(el('p', 'hero-line', m.line || ''));
    if (m.asOf) hero.appendChild(el('div', 'hero-meta', m.asOf));
    host.appendChild(hero);

    if (m.indices && m.indices.length) {
      var grid = el('div', 'weather-grid');
      m.indices.slice(0, 4).forEach(function (ix) {
        var cell = el('div', 'weather-cell');
        cell.appendChild(el('span', 'k', ix.name || ''));
        var v = el('span', 'v', ix.value || '—');
        cell.appendChild(v);
        var pct = num(ix.pct);
        cell.appendChild(el('span', 'k', pct === null ? (ix.chg || '') : fmtPct(pct)));
        grid.appendChild(cell);
      });
      var ixCard = el('section', 'card');
      ixCard.appendChild(grid);
      if (m.summary) ixCard.appendChild(el('div', 'hint', m.summary));
      host.appendChild(ixCard);
    }

    var head = el('div', 'quotes-head');
    head.appendChild(el('div', 'section-title', market === 'us' ? '관심 4종목' : '관심 11종목'));
    var right = el('div', '');
    var stamp = el('div', 'stamp', '시세 대기');
    stamp.id = 'stamp-' + market;
    right.appendChild(stamp);
    head.appendChild(right);
    host.appendChild(head);

    var actions = el('div', 'quotes-head');
    var refresh = el('button', 'mini-btn' + (state.busy.quotes ? ' busy' : ''), state.busy.quotes ? '불러오는 중…' : '⟳ 시세 새로고침');
    refresh.type = 'button';
    refresh.setAttribute('data-act', 'quotes-refresh');
    refresh.addEventListener('click', function () { loadQuotes(true); });
    actions.appendChild(refresh);
    var auto = el('button', 'mini-btn' + (state.settings.autoQuotes ? ' on' : ''), autoLabel());
    auto.type = 'button';
    auto.setAttribute('data-act', 'quotes-auto');
    auto.addEventListener('click', toggleAuto);
    actions.appendChild(auto);
    if (ghReady()) {
      var live = el('button', 'mini-btn', '⚡ Actions 즉시 갱신');
      live.type = 'button';
      live.addEventListener('click', function () { dispatchQuotes(); });
      actions.appendChild(live);
    }
    host.appendChild(actions);

    var quoteGrid = el('div', 'quote-grid');
    quoteGrid.id = 'quotes-' + market;
    host.appendChild(quoteGrid);

    var logHost = el('div', 'alertlog');
    logHost.id = 'alertlog-' + market;
    logHost.hidden = true;
    host.appendChild(logHost);

    renderQuotes();
    renderAlertLog();

    var list = movers();
    if (!list.length && state.quotes) {
      host.appendChild(el('div', 'hint', '지금은 ±' + ALERT_PCT + '%를 넘은 종목이 없어요.'));
    }

    var news = m.news || [];
    if (news.length) {
      host.appendChild(sectionHead('밤사이 주요 이슈', news.length + '장 · 좌우로 넘기기'));
      host.appendChild(cardNews(news, 'market-' + market));
    }
  }

  /* ── 경제·이슈 탭 ────────────────────────────────────────── */
  function renderNews() {
    var host = $('panel-news');
    host.innerHTML = '';
    var p = state.payload || {};
    var econ = p.econ || {};
    var news = econ.news || [];

    var hero = el('section', 'hero');
    hero.appendChild(el('div', 'hero-kicker', econ.kicker || '경제 · 이슈'));
    hero.appendChild(el('h2', 'hero-title', econ.title || '오늘의 경제 카드뉴스'));
    hero.appendChild(el('p', 'hero-line', econ.line || ''));
    if (econ.asOf) hero.appendChild(el('div', 'hero-meta', econ.asOf));
    host.appendChild(hero);

    var tags = [];
    news.forEach(function (n) { if (n.tag && tags.indexOf(n.tag) < 0) tags.push(n.tag); });
    if (tags.length > 1) {
      var chips = el('div', 'chips');
      var all = el('button', 'chip' + (state.filter === 'all' ? ' on' : ''), '전체');
      all.type = 'button';
      all.addEventListener('click', function () { state.filter = 'all'; renderNews(); });
      chips.appendChild(all);
      tags.forEach(function (t) {
        var c = el('button', 'chip' + (state.filter === t ? ' on' : ''), t);
        c.type = 'button';
        c.addEventListener('click', function () { state.filter = t; renderNews(); });
        chips.appendChild(c);
      });
      host.appendChild(chips);
    }

    var shown = state.filter === 'all' ? news : news.filter(function (n) { return n.tag === state.filter; });
    if (!shown.length) {
      host.appendChild(el('div', 'empty-note', '이 분류의 카드가 없어요.'));
      return;
    }
    host.appendChild(cardNews(shown, 'econ'));
  }

  /* ── 카드뉴스 컴포넌트 ───────────────────────────────────── */
  function cardNews(cards, key) {
    var wrap = el('div', 'news-wrap');
    var track = el('div', 'news-track');
    track.id = 'track-' + key;
    cards.forEach(function (n, idx) {
      var card = el('article', 'news-card');
      var top = el('div', 'nc-top');
      if (n.tag) top.appendChild(el('span', 'nc-tag ' + (n.tone || ''), n.tag));
      if (n.date) top.appendChild(el('span', 'nc-date', n.date));
      card.appendChild(top);
      card.appendChild(el('h3', 'nc-title', n.title || ''));
      if (n.body) card.appendChild(el('p', 'nc-body', n.body));
      if (n.points && n.points.length) {
        var ul = el('ul', 'nc-points');
        n.points.forEach(function (pt) { ul.appendChild(el('li', '', pt)); });
        card.appendChild(ul);
      }
      if (n.foot) card.appendChild(el('div', 'nc-foot', n.foot));
      card.setAttribute('data-idx', String(idx));
      track.appendChild(card);
    });
    wrap.appendChild(track);

    var nav = el('div', 'news-nav');
    var left = el('div', 'news-arrows');
    var prev = el('button', 'arrow-btn', '‹');
    prev.type = 'button';
    prev.setAttribute('aria-label', '이전 카드');
    var next = el('button', 'arrow-btn', '›');
    next.type = 'button';
    next.setAttribute('aria-label', '다음 카드');
    left.appendChild(prev); left.appendChild(next);
    nav.appendChild(left);

    var dots = el('div', 'news-dots');
    cards.forEach(function () { dots.appendChild(document.createElement('i')); });
    nav.appendChild(dots);

    var counter = el('div', 'nc-index', '1 / ' + cards.length);
    nav.appendChild(counter);
    wrap.appendChild(nav);

    var live = { idx: 0 };
    function goTo(i) {
      var max = cards.length - 1;
      i = Math.max(0, Math.min(max, i));
      var target = track.children[i];
      if (target) {
        track.scrollTo({ left: target.offsetLeft - track.offsetLeft, behavior: 'smooth' });
      }
      update(i);
    }
    function update(i) {
      live.idx = i;
      counter.textContent = (i + 1) + ' / ' + cards.length;
      Array.prototype.forEach.call(dots.children, function (d, k) { d.classList.toggle('on', k === i); });
      prev.disabled = i <= 0;
      next.disabled = i >= cards.length - 1;
    }
    prev.addEventListener('click', function () { goTo(live.idx - 1); });
    next.addEventListener('click', function () { goTo(live.idx + 1); });

    var raf = null;
    track.addEventListener('scroll', function () {
      if (raf) return;
      raf = requestAnimationFrame(function () {
        raf = null;
        var w = track.clientWidth || 1;
        var i = Math.round(track.scrollLeft / w);
        if (i !== live.idx) update(i);
      });
    }, { passive: true });

    update(0);
    return wrap;
  }

  /* ── 전체 렌더 ───────────────────────────────────────────── */
  function renderAll() {
    var now = new Date();
    $('brand-date').textContent = todayLabel(now) + ' · ' + pad2(now.getHours()) + ':' + pad2(now.getMinutes());
    renderAlert();
    renderToday();
    renderMarket('us');
    renderMarket('kr');
    renderNews();
    setTab(state.tab);
  }

  function setTab(tab) {
    state.tab = tab;
    ['today', 'us', 'kr', 'news'].forEach(function (t) {
      var panel = $('panel-' + t);
      if (panel) panel.classList.toggle('on', t === tab);
    });
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) {
      b.classList.toggle('on', b.getAttribute('data-tab') === tab);
    });
    window.scrollTo(0, 0);
  }

  /* ── 시트 ────────────────────────────────────────────────── */
  function openSheet(name) {
    $(name + '-sheet').hidden = false;
    document.body.style.overflow = 'hidden';
  }
  function closeSheet(name) {
    $(name + '-sheet').hidden = true;
    document.body.style.overflow = '';
  }

  function refreshAll() {
    var btn = $('btn-refresh');
    var pin = null;
    try { pin = localStorage.getItem(LS_PIN); } catch (e) {}
    btn.classList.add('spin');
    var tasks = [loadQuotes(false), loadWeather(false)];
    var dataTask = pin
      ? unlock(pin, true, true).then(function (ok) { if (!ok) toast('브리핑 데이터를 새로 불러오지 못했어요.'); })
      : Promise.resolve(false);
    Promise.all(tasks.concat([dataTask])).then(function () {
      renderAlert();
      toast('새로고침 완료 · ' + todayLabel() + ' ' + pad2(new Date().getHours()) + ':' + pad2(new Date().getMinutes()));
    }).then(function () { btn.classList.remove('spin'); });
  }

  /* ── wiring ──────────────────────────────────────────────── */
  function wire() {
    $('lock-form').addEventListener('submit', function (e) {
      e.preventDefault();
      var pin = $('lock-input').value;
      if (!pin) { setLockMsg('패스코드를 입력해 주세요.'); return; }
      unlock(pin, $('lock-remember').checked, false);
    });

    $('btn-refresh').addEventListener('click', refreshAll);
    $('btn-settings').addEventListener('click', function () {
      fillSettingsForm();
      openSheet('settings');
    });
    $('settings-close').addEventListener('click', function () {
      readSettingsForm();
      persistSettings();
      closeSheet('settings');
      renderToday();
      startAuto();
      toast('설정을 저장했어요.');
    });
    $('btn-lock').addEventListener('click', lockNow);
    $('gh-test').addEventListener('click', testGithub);
    $('oauth-clear').addEventListener('click', function () {
      $('oauth-client').value = '';
      state.settings.googleClientId = '';
      persistSettings();
      setStatus('oauth-status', '지웠어요. 이제 아침 동기화 데이터로 표시됩니다.', 'ok');
    });

    document.querySelectorAll('[data-close]').forEach(function (n) {
      n.addEventListener('click', function () { closeSheet(n.getAttribute('data-close')); });
    });

    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) {
      b.addEventListener('click', function () { setTab(b.getAttribute('data-tab')); });
    });

    window.addEventListener('scroll', function () {
      var bar = document.querySelector('.topbar');
      if (bar) bar.classList.toggle('stuck', window.scrollY > 4);
    }, { passive: true });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !$('settings-sheet').hidden) closeSheet('settings');
    });
  }

  /* ── boot ────────────────────────────────────────────────── */
  function boot() {
    loadSettings();
    wire();
    startAuto();
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) tickAuto();
    });

    if (!hasCrypto()) {
      setLockMsg('이 브라우저에서는 암호화 기능을 쓸 수 없어요. https 주소로 열어 주세요.');
    }

    var remembered = null;
    try { remembered = localStorage.getItem(LS_PIN); } catch (e) {}
    if (remembered) {
      unlock(remembered, true, true).then(function (ok) {
        if (!ok) {
          try { localStorage.removeItem(LS_PIN); } catch (e) {}
          setLockMsg('저장된 패스코드로 열지 못했어요. 다시 입력해 주세요.');
        }
      });
    }

    if ('serviceWorker' in navigator) {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('sw.js').then(function (reg) {
          if (reg && reg.update) reg.update().catch(function () {});
        }).catch(function () {});
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
