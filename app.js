/* 초코 주제별 허브 — static PWA, no build step.
   Data is AES-GCM encrypted (PBKDF2 key from the passcode); API keys stay in localStorage. */
(function () {
  'use strict';

  var DATA_URL = 'data.enc.json';
  var LS_PIN = 'chocoHub.pin.v1';
  var LS_MEMOS = 'chocoHub.memos.v1';
  var LS_SETTINGS = 'chocoHub.settings.v1';
  var LS_CHECKS = 'chocoHub.checks.v1';

  /* Gemini 기본 모델. 2.5-flash는 신규 사용자에게 닫혔고(v1beta 404), 이후 3.8-flash를 거쳐 4-neon으로 올렸다. */
  var GEMINI_DEFAULT_MODEL = 'gemini-4-neon';
  /* 은퇴한 모델 이름 → 최신 기본 모델로 자동 마이그레이션 */
  var GEMINI_RETIRED_MODELS = { 'gemini-2.5-flash': true, 'gemini-3.8-flash': true };

  var DEFAULT_SETTINGS = {
    github: { owner: '', repo: '', token: '', branch: 'main', auto: false },
    ai: {
      provider: 'gemini',
      geminiKey: '', openaiKey: '', anthropicKey: '',
      geminiModel: GEMINI_DEFAULT_MODEL,
      openaiModel: 'gpt-4o-mini',
      anthropicModel: 'claude-sonnet-4-5'
    }
  };

  var state = {
    topics: [],
    updated: '',
    memos: [],
    checks: {},
    settings: null,
    filter: 'all',
    query: '',
    key: null,
    unlocked: false,
    aiBusy: false,
    aiQuestion: {},
    aiAnswers: {},
    memoTopic: null
  };

  /* ── tiny helpers ─────────────────────────────────────────── */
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
  function clone(obj) { return JSON.parse(JSON.stringify(obj)); }
  /* 저장된 모델 이름을 정리한다: 'models/' 접두사 제거, 은퇴 모델은 최신 기본 모델로 승격. */
  function normalizeGeminiModel(model) {
    var v = String(model === undefined || model === null ? '' : model).trim();
    if (v.indexOf('models/') === 0) v = v.slice('models/'.length).trim();
    if (!v) return GEMINI_DEFAULT_MODEL;
    return GEMINI_RETIRED_MODELS[v] ? GEMINI_DEFAULT_MODEL : v;
  }
  function mergeSettings(saved) {
    var base = clone(DEFAULT_SETTINGS);
    if (!saved) return base;
    base.github = Object.assign(base.github, saved.github || {});
    base.ai = Object.assign(base.ai, saved.ai || {});
    return base;
  }
  function uid() {
    return 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }

  function fmtDate(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.getFullYear() + '.' + pad2(d.getMonth() + 1) + '.' + pad2(d.getDate());
  }
  function fmtTime(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function fmtWhen(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    var now = new Date();
    var sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    if (sameDay) return '오늘 ' + fmtTime(iso);
    return fmtDate(iso) + ' ' + fmtTime(iso);
  }
  function dday(dateStr) {
    if (!dateStr) return '';
    var parts = String(dateStr).split('-');
    if (parts.length !== 3) return dateStr;
    var d = new Date(+parts[0], +parts[1] - 1, +parts[2]);
    var now = new Date();
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var diff = Math.round((d - today) / 86400000);
    if (isNaN(diff)) return dateStr;
    if (diff === 0) return 'D-DAY';
    if (diff > 0) return 'D-' + diff;
    return 'D+' + Math.abs(diff);
  }
  function todayLine() {
    var d = new Date();
    var days = ['일', '월', '화', '수', '목', '금', '토'];
    return (d.getMonth() + 1) + '월 ' + d.getDate() + '일 ' + days[d.getDay()] + '요일';
  }

  var toastTimer = null;
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 2600);
  }

  /* ── crypto ───────────────────────────────────────────────── */
  function hasCrypto() {
    return !!(window.crypto && window.crypto.subtle && window.TextEncoder);
  }
  function b64ToBytes(b64) {
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bytesToB64(bytes) {
    var bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }
  function b64EncodeUtf8(str) {
    return bytesToB64(new TextEncoder().encode(str));
  }
  function b64DecodeUtf8(b64) {
    return new TextDecoder().decode(b64ToBytes(b64));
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
          ['encrypt', 'decrypt']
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
  function encryptLine(obj) {
    var iv = window.crypto.getRandomValues(new Uint8Array(12));
    return window.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: iv },
      state.key,
      new TextEncoder().encode(JSON.stringify(obj))
    ).then(function (ct) {
      return bytesToB64(iv) + '.' + bytesToB64(new Uint8Array(ct));
    });
  }

  /* ── lock / unlock ────────────────────────────────────────── */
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
        if (!res.ok) throw new Error('데이터를 불러오지 못했어요. (HTTP ' + res.status + ')');
        return res.json();
      })
      .then(function (envelope) { return decryptEnvelope(envelope, passcode); })
      .then(function (result) {
        state.key = result.key;
        state.topics = result.payload.topics || [];
        state.updated = result.payload.updated || '';
        state.unlocked = true;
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
          if (name === 'OperationError' || msg.indexOf('decrypt') >= 0 || msg.indexOf('OperationError') >= 0) {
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
    renderChips();
    renderMain();
    window.scrollTo(0, 0);
  }

  function lockNow() {
    try { localStorage.removeItem(LS_PIN); } catch (e) {}
    state.key = null;
    state.unlocked = false;
    state.topics = [];
    closeSheet('settings');
    $('app').hidden = true;
    $('lock').hidden = false;
    $('lock-input').value = '';
    setLockMsg('');
    toast('잠갔어요.');
  }

  /* ── settings ─────────────────────────────────────────────── */
  function loadSettings() {
    state.settings = mergeSettings(readJSON(LS_SETTINGS, null));
    // 예전 기본값(gemini-2.5-flash, gemini-3.8-flash)이 남아 있으면 새 기본 모델로 올려 저장한다.
    // 설정을 직접 고치지 않고 새로고침만 해도 바로 동작하게 하기 위함.
    var savedModel = state.settings.ai.geminiModel;
    var model = normalizeGeminiModel(savedModel);
    if (model !== savedModel) {
      state.settings.ai.geminiModel = model;
      persistSettings();
    }
    state.memos = readJSON(LS_MEMOS, []);
    state.checks = readJSON(LS_CHECKS, {});
  }
  function persistMemos() { writeJSON(LS_MEMOS, state.memos); }
  function persistSettings() { writeJSON(LS_SETTINGS, state.settings); }
  function persistChecks() { writeJSON(LS_CHECKS, state.checks); }

  function fillSettingsForm() {
    var s = state.settings;
    $('key-gemini').value = s.ai.geminiKey || '';
    $('key-openai').value = s.ai.openaiKey || '';
    $('key-anthropic').value = s.ai.anthropicKey || '';
    $('model-gemini').value = s.ai.geminiModel || DEFAULT_SETTINGS.ai.geminiModel;
    $('model-openai').value = s.ai.openaiModel || DEFAULT_SETTINGS.ai.openaiModel;
    $('model-anthropic').value = s.ai.anthropicModel || DEFAULT_SETTINGS.ai.anthropicModel;
    $('gh-owner').value = s.github.owner || '';
    $('gh-repo').value = s.github.repo || '';
    $('gh-branch').value = s.github.branch || 'main';
    $('gh-token').value = s.github.token || '';
    $('gh-auto').checked = !!s.github.auto;
    $('settings-updated').textContent = state.updated ? ('데이터 ' + state.updated + ' 기준') : '';
    setGhStatus('', '');
  }
  function readSettingsForm() {
    var s = state.settings;
    s.ai.geminiKey = $('key-gemini').value.trim();
    s.ai.openaiKey = $('key-openai').value.trim();
    s.ai.anthropicKey = $('key-anthropic').value.trim();
    s.ai.geminiModel = normalizeGeminiModel($('model-gemini').value);
    s.ai.openaiModel = $('model-openai').value.trim() || DEFAULT_SETTINGS.ai.openaiModel;
    s.ai.anthropicModel = $('model-anthropic').value.trim() || DEFAULT_SETTINGS.ai.anthropicModel;
    s.github.owner = $('gh-owner').value.trim();
    s.github.repo = $('gh-repo').value.trim();
    s.github.branch = $('gh-branch').value.trim() || 'main';
    s.github.token = $('gh-token').value.trim();
    s.github.auto = $('gh-auto').checked;
  }
  function setGhStatus(msg, cls) {
    var n = $('gh-status');
    n.textContent = msg || '';
    n.className = 'hint ' + (cls || '');
  }

  function ghConfigured() {
    var g = state.settings.github;
    return !!(g.owner && g.repo && g.token);
  }

  function ghRequest(path, opts) {
    var g = state.settings.github;
    var headers = {
      'Authorization': 'Bearer ' + g.token,
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    };
    if (opts && opts.body) headers['Content-Type'] = 'application/json';
    return fetch('https://api.github.com' + path, {
      method: (opts && opts.method) || 'GET',
      headers: headers,
      body: opts && opts.body ? opts.body : undefined
    }).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (json) {
        return { ok: res.ok, status: res.status, json: json };
      });
    });
  }
  function ghError(r) {
    var m = r.json && r.json.message ? r.json.message : ('HTTP ' + r.status);
    if (r.status === 401) return '토큰이 유효하지 않아요. (401)';
    if (r.status === 404) return '저장소를 찾지 못했어요. 이름·권한을 확인해 주세요. (404)';
    if (r.status === 403) return '권한이 부족해요. 토큰의 Contents 쓰기 권한을 확인해 주세요. (403)';
    return m;
  }

  function testGithub() {
    readSettingsForm();
    persistSettings();
    if (!ghConfigured()) { setGhStatus('소유자·저장소·토큰을 모두 넣어 주세요.', 'err'); return; }
    setGhStatus('확인 중…', '');
    ghRequest('/repos/' + state.settings.github.owner + '/' + state.settings.github.repo, {})
      .then(function (r) {
        if (!r.ok) { setGhStatus(ghError(r), 'err'); return; }
        var perms = r.json && r.json.permissions ? r.json.permissions : {};
        var canWrite = perms.push === true || perms.admin === true;
        setGhStatus('연결됨 · ' + (r.json.full_name || '') + (canWrite ? ' (쓰기 가능)' : ' (쓰기 권한 없음)'), canWrite ? 'ok' : 'err');
      })
      .catch(function () { setGhStatus('네트워크 오류로 확인하지 못했어요.', 'err'); });
  }

  /* ── memo helpers ─────────────────────────────────────────── */
  function findTopic(id) {
    for (var i = 0; i < state.topics.length; i++) if (state.topics[i].id === id) return state.topics[i];
    return null;
  }
  function memosFor(topicId) {
    return state.memos.filter(function (m) { return m.topicId === topicId; });
  }
  function memoPlainText(memo) {
    var t = findTopic(memo.topicId);
    var head = '[초코 허브 · ' + (t ? t.emoji + ' ' + t.name : memo.topicId) + ']\n' + fmtWhen(memo.createdAt) + '\n\n';
    return head + memo.text;
  }
  function copyText(text, okMsg) {
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      return ok;
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text)
        .then(function () { toast(okMsg || '복사했어요.'); return true; })
        .catch(function () {
          var ok = fallback();
          toast(ok ? (okMsg || '복사했어요.') : '복사하지 못했어요. 길게 눌러 복사해 주세요.');
          return ok;
        });
    }
    var ok = fallback();
    toast(ok ? (okMsg || '복사했어요.') : '복사하지 못했어요.');
    return Promise.resolve(ok);
  }

  /* ── AI ───────────────────────────────────────────────────── */
  function aiKeyFor(provider) {
    var ai = state.settings.ai;
    if (provider === 'openai') return ai.openaiKey;
    if (provider === 'anthropic') return ai.anthropicKey;
    return ai.geminiKey;
  }
  function providerLabel(provider) {
    if (provider === 'openai') return 'ChatGPT';
    if (provider === 'anthropic') return 'Claude';
    return 'Gemini';
  }
  function buildContext(topic) {
    var lines = [];
    lines.push('[주제] ' + topic.emoji + ' ' + topic.name + (topic.subtitle ? ' (' + topic.subtitle + ')' : ''));
    if (topic.summary) lines.push('[요약] ' + topic.summary);
    if (topic.todos && topic.todos.length) {
      lines.push('[할 일]');
      topic.todos.forEach(function (t) { lines.push('- ' + t); });
    }
    lines.push('[항목]');
    (topic.items || []).forEach(function (it) {
      lines.push('- [' + it.date + '] ' + it.title + ' :: ' + it.body);
    });
    if (topic.archives && topic.archives.length) {
      lines.push('[지난 대화 자료]');
      topic.archives.forEach(function (a) {
        lines.push('- [' + a.date + '] ' + a.title + ' :: ' + (a.summary || ''));
        if (a.links && a.links.length) {
          lines.push('  링크: ' + a.links.map(function (l) { return l.label + ' ' + l.url; }).join(' / '));
        }
        if (a.body) lines.push('  ' + String(a.body).replace(/\n/g, ' / '));
      });
    }
    var memos = memosFor(topic.id);
    if (memos.length) {
      lines.push('[내가 남긴 메모]');
      memos.forEach(function (m) { lines.push('- [' + fmtWhen(m.createdAt) + '] ' + m.text); });
    }
    var text = lines.join('\n');
    if (text.length > 9000) text = text.slice(0, 9000) + '\n…(이하 생략)';
    return text;
  }
  function buildPrompt(topic, question) {
    return '아래는 내가 모아 둔 한 주제의 자료야. 이 내용만 근거로 답해줘. 자료에 없는 사실은 추측하지 말고 모른다고 말해줘. 답은 한국어로 간결하게, 바로 실행할 수 있는 순서로 정리해줘.\n\n'
      + buildContext(topic)
      + '\n\n[질문]\n' + (question || '이 주제에서 지금 챙겨야 할 것을 우선순위로 정리해줘.');
  }
  function aiError(json, status) {
    if (json && json.error && json.error.message) return json.error.message;
    return 'HTTP ' + status;
  }
  function callGemini(system, user, key, model) {
    var url = 'https://generativelanguage.googleapis.com/v1beta/models/'
      + encodeURIComponent(normalizeGeminiModel(model)) + ':generateContent?key=' + encodeURIComponent(key);
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: { temperature: 0.4, maxOutputTokens: 1600 }
      })
    }).then(function (res) {
      return res.json().then(function (json) {
        if (!res.ok) throw new Error(aiError(json, res.status));
        var cand = json.candidates && json.candidates[0];
        var parts = (cand && cand.content && cand.content.parts) || [];
        var text = parts.map(function (p) { return p.text || ''; }).join('').trim();
        if (!text) throw new Error('빈 답변이 돌아왔어요. 모델 이름을 확인해 주세요.');
        return text;
      });
    });
  }
  function callOpenAI(system, user, key, model) {
    return fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key },
      body: JSON.stringify({
        model: model,
        temperature: 0.4,
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }]
      })
    }).then(function (res) {
      return res.json().then(function (json) {
        if (!res.ok) throw new Error(aiError(json, res.status));
        var text = json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
        if (!text) throw new Error('빈 답변이 돌아왔어요. 모델 이름을 확인해 주세요.');
        return String(text).trim();
      });
    });
  }
  function callAnthropic(system, user, key, model) {
    return fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true'
      },
      body: JSON.stringify({
        model: model,
        max_tokens: 1600,
        system: system,
        messages: [{ role: 'user', content: user }]
      })
    }).then(function (res) {
      return res.json().then(function (json) {
        if (!res.ok) throw new Error(aiError(json, res.status));
        var blocks = json.content || [];
        var text = blocks.filter(function (b) { return b.type === 'text'; })
          .map(function (b) { return b.text || ''; }).join('\n').trim();
        if (!text) throw new Error('빈 답변이 돌아왔어요. 모델 이름을 확인해 주세요.');
        return text;
      });
    });
  }
  function askAI(topic, question) {
    var ai = state.settings.ai;
    var provider = ai.provider;
    var key = aiKeyFor(provider);
    if (!key) {
      toast(providerLabel(provider) + ' 키가 없어요. 설정에서 넣거나 아래 바로가기를 써 주세요.');
      return;
    }
    var system = '너는 사용자의 개인 비서다. 제공된 자료는 사용자가 직접 모은 실제 일정과 메모다. '
      + '자료를 근거로만 답하고, 없는 내용은 추측하지 말고 모른다고 밝힌다. '
      + '날짜·예약번호·금액은 자료에 적힌 그대로 인용한다. 답은 한국어로, 짧은 소제목과 목록으로 정리한다.';
    var user = buildPrompt(topic, question);
    state.aiBusy = true;
    state.aiQuestion[topic.id] = question;
    state.aiAnswers[topic.id] = null;
    renderMain();

    var call;
    if (provider === 'openai') call = callOpenAI(system, user, ai.openaiKey, ai.openaiModel);
    else if (provider === 'anthropic') call = callAnthropic(system, user, ai.anthropicKey, ai.anthropicModel);
    else call = callGemini(system, user, ai.geminiKey, ai.geminiModel);

    call.then(function (text) {
      state.aiAnswers[topic.id] = { provider: provider, text: text, at: new Date().toISOString() };
    }).catch(function (err) {
      state.aiAnswers[topic.id] = { provider: provider, error: String(err && err.message || err) };
    }).then(function () {
      state.aiBusy = false;
      renderMain();
    });
  }

  /* ── memo sheet ───────────────────────────────────────────── */
  function openMemoSheet(topicId) {
    state.memoTopic = topicId || (state.filter !== 'all' ? state.filter : state.topics[0] && state.topics[0].id);
    var box = $('memo-topics');
    box.innerHTML = '';
    state.topics.forEach(function (t) {
      var b = el('button', 'chip' + (t.id === state.memoTopic ? ' on' : ''), t.emoji + ' ' + t.name);
      b.type = 'button';
      b.setAttribute('data-topic', t.id);
      b.addEventListener('click', function () {
        state.memoTopic = t.id;
        Array.prototype.forEach.call(box.children, function (c) { c.classList.remove('on'); });
        b.classList.add('on');
      });
      box.appendChild(b);
    });
    $('memo-text').value = '';
    $('memo-status').className = 'hint';
    $('memo-status').textContent = '';
    openSheet('memo');
    setTimeout(function () { $('memo-text').focus(); }, 160);
  }
  function saveMemo() {
    var text = $('memo-text').value.trim();
    if (!text) { $('memo-text').focus(); return; }
    var memo = { id: uid(), topicId: state.memoTopic, text: text, createdAt: new Date().toISOString() };
    state.memos.unshift(memo);
    persistMemos();
    closeSheet('memo');
    renderChips();
    renderMain();
    toast('메모를 저장했어요.');
    if (state.settings.github.auto && ghConfigured()) {
      sendMemo(memo, true);
    }
  }
  function deleteMemo(id) {
    var m = null;
    for (var i = 0; i < state.memos.length; i++) if (state.memos[i].id === id) m = state.memos[i];
    if (!m) return;
    if (!window.confirm('이 메모를 지울까요? 되돌릴 수 없어요.')) return;
    state.memos = state.memos.filter(function (x) { return x.id !== id; });
    persistMemos();
    renderChips();
    renderMain();
    toast('지웠어요.');
  }
  function sendMemo(memo, silent) {
    if (!ghConfigured()) {
      if (!silent) toast('설정에서 GitHub 저장소를 먼저 넣어 주세요.');
      return;
    }
    if (!state.key) { toast('먼저 잠금을 풀어 주세요.'); return; }
    var g = state.settings.github;
    var topic = findTopic(memo.topicId);
    var path = '/repos/' + g.owner + '/' + g.repo + '/contents/inbox.enc.jsonl';
    if (!silent) toast('암호화해서 보내는 중…');

    encryptLine({
      app: 'choco-hub',
      id: memo.id,
      topicId: memo.topicId,
      topicName: topic ? topic.name : '',
      text: memo.text,
      createdAt: memo.createdAt,
      savedAt: new Date().toISOString()
    }).then(function (line) {
      return ghRequest(path + '?ref=' + encodeURIComponent(g.branch || 'main'), {}).then(function (cur) {
        var existing = '';
        var sha = null;
        if (cur.ok && cur.json) {
          sha = cur.json.sha;
          if (cur.json.content) existing = b64DecodeUtf8(cur.json.content.replace(/\n/g, ''));
        } else if (cur.status !== 404) {
          throw new Error(ghError(cur));
        }
        var body = {
          message: 'hub: memo ' + new Date().toISOString(),
          content: b64EncodeUtf8(existing + line + '\n'),
          branch: g.branch || 'main'
        };
        if (sha) body.sha = sha;
        return ghRequest(path, { method: 'PUT', body: JSON.stringify(body) }).then(function (put) {
          if (!put.ok) throw new Error(ghError(put));
          memo.ghAt = new Date().toISOString();
          persistMemos();
          if (!silent) toast('GitHub에 암호화해 보냈어요.');
          renderMain();
        });
      });
    }).catch(function (err) {
      toast('보내지 못했어요: ' + String(err && err.message || err));
    });
  }

  /* ── rendering ────────────────────────────────────────────── */
  function renderChips() {
    var nav = $('chips');
    nav.innerHTML = '';
    var all = el('button', 'chip' + (state.filter === 'all' ? ' on' : ''));
    all.type = 'button';
    all.appendChild(document.createTextNode('전체'));
    all.appendChild(el('span', 'count', String(state.topics.length)));
    all.addEventListener('click', function () { state.filter = 'all'; state.query = ''; $('search').value = ''; $('search-clear').hidden = true; renderChips(); renderMain(); });
    nav.appendChild(all);

    state.topics.forEach(function (t) {
      var c = el('button', 'chip' + (state.filter === t.id ? ' on' : ''));
      c.type = 'button';
      c.appendChild(document.createTextNode(t.emoji + ' ' + t.name));
      c.appendChild(el('span', 'count', String((t.items || []).length + (t.archives || []).length + memosFor(t.id).length)));
      c.addEventListener('click', function () { state.filter = t.id; state.query = ''; $('search').value = ''; $('search-clear').hidden = true; renderChips(); renderMain(); });
      nav.appendChild(c);
    });
  }

  function tagClass(tag) {
    if (!tag) return 'tag';
    if (tag.indexOf('대기') >= 0 || tag.indexOf('확인') >= 0) return 'tag warn';
    if (tag.indexOf('완료') >= 0) return 'tag ok';
    return 'tag';
  }

  function itemNode(item) {
    var card = el('article', 'item');
    var top = el('div', 'item-top');
    if (item.date) {
      var d = el('span', 'item-date', fmtDate(item.date));
      top.appendChild(d);
      var dd = dday(item.date);
      if (dd) top.appendChild(el('span', 'item-date', dd));
    }
    if (item.tag) top.appendChild(el('span', tagClass(item.tag), item.tag));
    card.appendChild(top);
    card.appendChild(el('h3', 'item-title', item.title));
    if (item.body) card.appendChild(el('p', 'item-body', item.body));
    return card;
  }

  function memoNode(memo, showTopic) {
    var card = el('article', 'memo');
    var top = el('div', 'memo-top');
    var t = findTopic(memo.topicId);
    if (showTopic && t) top.appendChild(el('span', 'memo-who', t.emoji + ' ' + t.name));
    else top.appendChild(el('span', 'memo-who', '내 메모'));
    top.appendChild(el('span', 'memo-time', fmtWhen(memo.createdAt)));
    card.appendChild(top);
    card.appendChild(el('p', 'memo-text', memo.text));

    var acts = el('div', 'memo-actions');
    var copy = el('button', 'btn', '복사');
    copy.type = 'button';
    copy.addEventListener('click', function () { copyText(memoPlainText(memo)); });
    acts.appendChild(copy);

    var gh = el('button', 'btn', memo.ghAt ? 'GitHub에 다시' : 'GitHub로 보관');
    gh.type = 'button';
    gh.addEventListener('click', function () { sendMemo(memo, false); });
    acts.appendChild(gh);

    var del = el('button', 'btn', '삭제');
    del.type = 'button';
    del.addEventListener('click', function () { deleteMemo(memo.id); });
    acts.appendChild(del);

    card.appendChild(acts);
    return card;
  }

  /* ── 아카이브(지난 대화 자료) ─────────────────────────────── */
  function archiveLinks(a) {
    var wrap = el('div', 'arch-links');
    (a.links || []).forEach(function (l) {
      var link = document.createElement('a');
      link.className = 'arch-link';
      link.href = l.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.appendChild(document.createTextNode(l.label || l.url));
      link.appendChild(el('span', 'arch-link-go', '↗'));
      wrap.appendChild(link);
    });
    return wrap;
  }

  /* 아주 작은 마크다운: 문단, "- " 목록, "### " 소제목, | 파이프 | 표 | */
  function archiveBody(text) {
    var box = el('div', 'arch-text');
    var lines = String(text || '').split('\n');
    var i = 0;
    while (i < lines.length) {
      var line = lines[i];
      if (!line.trim()) { i++; continue; }

      if (/^###\s+/.test(line)) {
        box.appendChild(el('h4', 'arch-h', line.replace(/^###\s+/, '')));
        i++;
        continue;
      }

      if (/^\s*[-•]\s+/.test(line)) {
        var ul = el('ul', 'arch-ul');
        while (i < lines.length && /^\s*[-•]\s+/.test(lines[i])) {
          ul.appendChild(el('li', '', lines[i].replace(/^\s*[-•]\s+/, '')));
          i++;
        }
        box.appendChild(ul);
        continue;
      }

      if (/^\s*\|/.test(line)) {
        var rows = [];
        while (i < lines.length && /^\s*\|/.test(lines[i])) {
          rows.push(lines[i].trim());
          i++;
        }
        box.appendChild(archiveTable(rows));
        continue;
      }

      var para = [];
      while (i < lines.length && lines[i].trim() &&
             !/^###\s+/.test(lines[i]) && !/^\s*[-•]\s+/.test(lines[i]) && !/^\s*\|/.test(lines[i])) {
        para.push(lines[i]);
        i++;
      }
      box.appendChild(el('p', 'arch-p', para.join('\n')));
    }
    return box;
  }

  function splitRow(row) {
    var s = row.replace(/^\s*\|/, '').replace(/\|\s*$/, '');
    return s.split('|').map(function (c) { return c.trim(); });
  }

  function archiveTable(rows) {
    var wrap = el('div', 'arch-table-wrap');
    var table = el('table', 'arch-table');
    var bodyStart = 0;
    if (rows.length >= 2 && /^[\s|:\-]+$/.test(rows[1])) {
      var thead = el('thead');
      var trh = el('tr');
      splitRow(rows[0]).forEach(function (c) { trh.appendChild(el('th', '', c)); });
      thead.appendChild(trh);
      table.appendChild(thead);
      bodyStart = 2;
    }
    var tbody = el('tbody');
    for (var r = bodyStart; r < rows.length; r++) {
      var tr = el('tr');
      splitRow(rows[r]).forEach(function (c) { tr.appendChild(el('td', '', c)); });
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    return wrap;
  }

  function archivePlainText(a) {
    var out = [a.date ? fmtDate(a.date) + ' · ' + a.title : a.title];
    if (a.summary) out.push(a.summary);
    (a.links || []).forEach(function (l) { out.push('- ' + l.label + ': ' + l.url); });
    if (a.body) out.push('', a.body);
    return out.join('\n');
  }

  function archiveNode(a, topicLabel) {
    var card = el('article', 'arch');
    var head = el('div', 'arch-head');
    head.setAttribute('role', 'button');
    head.setAttribute('tabindex', '0');
    head.setAttribute('aria-expanded', 'false');

    var meta = el('div', 'arch-meta');
    if (a.date) meta.appendChild(el('span', 'arch-date', fmtDate(a.date)));
    if (topicLabel) meta.appendChild(el('span', 'arch-topic', topicLabel));
    if (a.links && a.links.length) meta.appendChild(el('span', 'arch-badge', '링크 ' + a.links.length));
    head.appendChild(meta);
    head.appendChild(el('h3', 'arch-title', a.title || ''));
    if (a.summary) head.appendChild(el('p', 'arch-sum', a.summary));
    head.appendChild(el('span', 'arch-caret', '⌄'));
    card.appendChild(head);

    var body = el('div', 'arch-body');
    body.hidden = true;
    if (a.links && a.links.length) body.appendChild(archiveLinks(a));
    if (a.body) body.appendChild(archiveBody(a.body));
    var acts = el('div', 'arch-actions');
    var cp = el('button', 'btn', '이 자료 복사');
    cp.type = 'button';
    cp.addEventListener('click', function () { copyText(archivePlainText(a)); });
    acts.appendChild(cp);
    body.appendChild(acts);
    card.appendChild(body);

    head.addEventListener('click', function () {
      var open = body.hidden;
      body.hidden = !open;
      card.classList.toggle('open', open);
      head.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    head.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        head.click();
      }
    });
    return card;
  }

  function archiveSection(topic) {
    var list = topic.archives || [];
    var frag = document.createDocumentFragment();
    frag.appendChild(sectionHead('📚 지난 대화 자료 · 링크', list.length ? list.length + '개 · 눌러서 펼치기' : ''));
    if (!list.length) {
      frag.appendChild(el('div', 'empty', '아직 모아 둔 지난 자료가 없습니다.'));
      return frag;
    }
    list.forEach(function (a) { frag.appendChild(archiveNode(a, null)); });
    return frag;
  }

  /* ── AI 앱 바로 열기 ─────────────────────────────────────── */
  var AI_APPS = [
    { key: 'chatgpt', label: 'ChatGPT 앱', scheme: 'chatgpt://', web: 'https://chatgpt.com', cls: 'app-chatgpt' },
    { key: 'claude', label: 'Claude 앱', scheme: 'claude://', web: 'https://claude.ai', cls: 'app-claude' },
    { key: 'gemini', label: 'Gemini 앱', scheme: 'googlegemini://', web: 'https://gemini.google.com', cls: 'app-gemini' }
  ];
  function copySync(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.contentEditable = 'true';
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    var ok = false;
    try {
      var range = document.createRange();
      range.selectNodeContents(ta);
      var sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      ta.setSelectionRange(0, text.length);
      ok = document.execCommand('copy');
    } catch (e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }
  function aiAppCard(topic) {
    var card = el('section', 'app-card');
    var head = el('div', 'app-head');
    head.appendChild(el('h3', 'app-title', '이 주제로 AI 앱에 물어보기'));
    head.appendChild(el('span', 'ai-badge', '질문은 선택'));
    card.appendChild(head);

    var q = el('textarea', 'textarea app-q');
    q.id = 'app-q-' + topic.id;
    q.rows = 2;
    q.placeholder = '질문을 적으면 함께 복사됩니다 (비워도 됩니다) — 예: 다음에 뭘 먼저 해야 해?';
    q.value = state.aiQuestion[topic.id] || '';
    q.addEventListener('input', function () { state.aiQuestion[topic.id] = q.value; });
    card.appendChild(q);

    var btns = el('div', 'app-btns');
    AI_APPS.forEach(function (app) {
      var b = el('button', 'app-btn ' + app.cls);
      b.type = 'button';
      b.appendChild(el('span', 'app-btn-name', app.label));
      b.appendChild(el('span', 'app-btn-sub', '열기'));
      b.addEventListener('click', function () {
        var text = buildPrompt(topic, (q.value || '').trim());
        var ok = copySync(text);
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).catch(function () {});
        }
        toast(ok ? '복사했어요. 앱에서 붙여넣으세요.' : '앱에서 길게 눌러 붙여넣으세요.');
        /* iOS PWA에서는 사용자 제스처 안에서 바로 넘겨야 앱이 열린다. 열리지 않으면 아래 웹 링크로. */
        window.location.href = app.scheme;
      });
      btns.appendChild(b);
    });
    card.appendChild(btns);

    card.appendChild(el('p', 'app-hint', '버튼을 누르면 이 주제의 요약·할 일·지난 자료·내 메모와 질문이 복사되고 해당 앱이 열립니다.'));

    var fb = el('div', 'app-fallback');
    fb.appendChild(el('span', 'app-fallback-label', '앱이 안 열리면 웹으로:'));
    AI_APPS.forEach(function (app) {
      var a = document.createElement('a');
      a.href = app.web;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = app.label.replace(' 앱', '');
      fb.appendChild(a);
    });
    card.appendChild(fb);
    return card;
  }

  function sectionHead(title, meta) {
    var h = el('div', 'section-head');
    h.appendChild(el('div', 'section-title', title));
    if (meta) h.appendChild(el('div', 'section-meta', meta));
    return h;
  }

  function aiCard(topic) {
    var ai = state.settings.ai;
    var card = el('section', 'ai-card');
    var head = el('div', 'ai-head');
    head.appendChild(el('h3', 'ai-title', 'AI에게 물어보기'));
    head.appendChild(el('span', 'ai-badge', '이 주제 맥락 자동 포함'));
    card.appendChild(head);

    var models = el('div', 'ai-models');
    ['gemini', 'openai', 'anthropic'].forEach(function (p) {
      var hasKey = !!aiKeyFor(p);
      var b = el('button', 'ai-model' + (ai.provider === p ? ' on' : ''));
      b.type = 'button';
      b.appendChild(document.createTextNode(providerLabel(p)));
      if (hasKey) b.appendChild(el('span', 'dot'));
      b.addEventListener('click', function () {
        ai.provider = p;
        persistSettings();
        renderMain();
      });
      models.appendChild(b);
    });
    card.appendChild(models);

    var q = el('textarea', 'textarea ai-ask');
    q.id = 'ai-q-' + topic.id;
    q.rows = 3;
    q.placeholder = '예: 1월 8일 도착 첫날 저녁 동선을 짜 줘 / 빠진 준비물만 정리해 줘';
    q.value = state.aiQuestion[topic.id] || '';
    q.addEventListener('input', function () { state.aiQuestion[topic.id] = q.value; });
    card.appendChild(q);

    var busy = state.aiBusy;
    var actions = el('div', 'ai-actions');
    var ask = el('button', 'btn btn-primary', busy ? '답변 만드는 중…' : providerLabel(ai.provider) + '에게 묻기');
    ask.type = 'button';
    ask.disabled = busy;
    ask.addEventListener('click', function () {
      var question = q.value.trim();
      if (!question) { toast('질문을 적어 주세요.'); q.focus(); return; }
      askAI(topic, question);
    });
    actions.appendChild(ask);

    var summarize = el('button', 'btn', '요약·정리');
    summarize.type = 'button';
    summarize.disabled = busy;
    summarize.addEventListener('click', function () {
      askAI(topic, '지금까지의 항목과 메모를 한눈에 보이게 요약하고, 다음에 할 일을 우선순위 3개로 정리해줘.');
    });
    actions.appendChild(summarize);
    card.appendChild(actions);

    var ans = state.aiAnswers[topic.id];
    if (busy) {
      var loading = el('div', 'ai-answer', '');
      loading.appendChild(el('span', 'who', providerLabel(ai.provider) + ' 생각 중…'));
      loading.appendChild(document.createTextNode('맥락을 정리해 물어보고 있어요.'));
      card.appendChild(loading);
    } else if (ans) {
      var box = el('div', 'ai-answer', '');
      box.appendChild(el('span', 'who', providerLabel(ans.provider) + ' · ' + fmtWhen(ans.at)));
      var bodyText = ans.error ? ('오류: ' + ans.error) : ans.text;
      box.appendChild(document.createTextNode(bodyText));
      card.appendChild(box);

      var ansActs = el('div', 'memo-actions');
      if (!ans.error) {
        var save = el('button', 'btn btn-primary', '메모로 저장');
        save.type = 'button';
        save.addEventListener('click', function () {
          var qtext = state.aiQuestion[topic.id] || '';
          var memo = {
            id: uid(),
            topicId: topic.id,
            text: '[' + providerLabel(ans.provider) + '] ' + (qtext || '요약·정리') + '\n\n' + ans.text,
            createdAt: new Date().toISOString()
          };
          state.memos.unshift(memo);
          persistMemos();
          renderChips();
          renderMain();
          toast('답변을 메모로 저장했어요.');
        });
        ansActs.appendChild(save);

        var cp = el('button', 'btn', '답변 복사');
        cp.type = 'button';
        cp.addEventListener('click', function () { copyText(ans.text); });
        ansActs.appendChild(cp);
      }
      card.appendChild(ansActs);
    }

    var links = el('div', 'ai-links');
    links.appendChild(el('div', 'ai-links-label', '키 없이 바로가기 — 맥락+질문을 복사하고 새 탭을 엽니다'));
    [['chatgpt', 'ChatGPT', 'https://chatgpt.com'], ['claude', 'Claude', 'https://claude.ai'], ['gemini', 'Gemini', 'https://gemini.google.com']]
      .forEach(function (row) {
        var b = el('button', 'btn', row[1] + '로 이어가기');
        b.type = 'button';
        b.addEventListener('click', function () {
          var question = (q.value || '').trim();
          var text = buildPrompt(topic, question);
          var win = window.open(row[2], '_blank');
          copyText(text, row[1] + ' 맥락을 복사했어요. 붙여넣기 하세요.');
          if (!win) toast('팝업이 막혔어요. 새 탭에서 ' + row[1] + '를 열어 주세요.');
        });
        links.appendChild(b);
      });
    card.appendChild(links);
    return card;
  }

  function topicView(topic) {
    var frag = document.createDocumentFragment();

    var summary = el('section', 'summary-card');
    var top = el('div', 'summary-top');
    top.appendChild(el('div', 'summary-emoji', topic.emoji));
    var box = el('div', '');
    box.appendChild(el('h2', 'summary-name', topic.name));
    box.appendChild(el('p', 'summary-sub', topic.subtitle || ''));
    top.appendChild(box);
    summary.appendChild(top);
    summary.appendChild(el('p', 'summary-text', topic.summary || ''));
    frag.appendChild(summary);

    var memos = memosFor(topic.id);
    if (topic.todos && topic.todos.length) {
      frag.appendChild(sectionHead('할 일', topic.todos.length + '개'));
      var card = el('section', 'summary-card');
      var list = el('ul', 'todos');
      topic.todos.forEach(function (todo, idx) {
        var key = topic.id + ':' + idx;
        var li = el('li', 'todo');
        var cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = !!state.checks[key];
        cb.addEventListener('change', function () {
          state.checks[key] = cb.checked;
          persistChecks();
        });
        li.appendChild(cb);
        li.appendChild(el('span', '', todo));
        list.appendChild(li);
      });
      card.appendChild(list);
      frag.appendChild(card);
    }

    frag.appendChild(aiAppCard(topic));

    frag.appendChild(archiveSection(topic));

    var adv = document.createElement('details');
    adv.className = 'adv';
    var advSum = document.createElement('summary');
    advSum.className = 'adv-sum';
    advSum.textContent = '고급 · API 키로 바로 묻기 (Gemini · ChatGPT · Claude)';
    adv.appendChild(advSum);
    adv.appendChild(aiCard(topic));
    frag.appendChild(adv);

    frag.appendChild(sectionHead('항목', (topic.items || []).length + '개'));
    if (!topic.items || !topic.items.length) {
      frag.appendChild(el('div', 'empty', '아직 정리된 항목이 없습니다.'));
    } else {
      topic.items.forEach(function (it) { frag.appendChild(itemNode(it)); });
    }

    frag.appendChild(sectionHead('내 메모', memos.length ? memos.length + '개' : ''));
    var addBtn = el('button', 'btn', '＋ 이 주제에 메모');
    addBtn.type = 'button';
    addBtn.className = 'btn btn-block';
    addBtn.style.marginBottom = '10px';
    addBtn.addEventListener('click', function () { openMemoSheet(topic.id); });
    frag.appendChild(addBtn);
    if (!memos.length) {
      frag.appendChild(el('div', 'empty', '아직 메모가 없어요. 떠오른 것을 여기에 남겨 두면 이 주제에 쌓입니다.'));
    } else {
      memos.forEach(function (m) { frag.appendChild(memoNode(m, false)); });
    }
    return frag;
  }

  function allView() {
    var frag = document.createDocumentFragment();
    var hero = el('section', 'hero');
    hero.appendChild(el('div', 'hero-date', todayLine()));
    hero.appendChild(el('h2', 'hero-title', '오늘의 허브'));
    var itemCount = 0;
    var archCount = 0;
    state.topics.forEach(function (t) {
      itemCount += (t.items || []).length;
      archCount += (t.archives || []).length;
    });
    hero.appendChild(el('p', 'hero-sub', '주제 ' + state.topics.length + '개 · 항목 ' + itemCount + '개 · 지난 자료 ' + archCount + '개 · 내 메모 ' + state.memos.length + '개'));
    frag.appendChild(hero);

    frag.appendChild(sectionHead('주제', '눌러서 펼치기'));
    var grid = el('div', 'grid');
    state.topics.forEach(function (t) {
      var card = el('button', 'topic-card');
      card.type = 'button';
      card.appendChild(el('div', 'topic-emoji', t.emoji));
      card.appendChild(el('div', 'topic-name', t.name));
      card.appendChild(el('div', 'topic-sub', t.subtitle || ''));
      var n = (t.items || []).length + (t.archives || []).length + memosFor(t.id).length;
      card.appendChild(el('div', 'topic-foot', n + '개 항목 · 자료 ' + (t.archives || []).length + ' · 메모 ' + memosFor(t.id).length));
      card.addEventListener('click', function () {
        state.filter = t.id;
        state.query = '';
        $('search').value = '';
        $('search-clear').hidden = true;
        renderChips();
        renderMain();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
      grid.appendChild(card);
    });
    frag.appendChild(grid);

    frag.appendChild(sectionHead('최근 메모', state.memos.length ? state.memos.length + '개' : ''));
    if (!state.memos.length) {
      frag.appendChild(el('div', 'empty', '아직 추가한 메모가 없어요. 오른쪽 아래 + 새 메모로 첫 메모를 남겨 보세요.'));
    } else {
      state.memos.slice(0, 12).forEach(function (m) { frag.appendChild(memoNode(m, true)); });
    }
    return frag;
  }

  function searchView(q) {
    var frag = document.createDocumentFragment();
    var needle = q.toLowerCase();
    var hits = 0;
    frag.appendChild(sectionHead('검색', '“' + q + '”'));

    state.topics.forEach(function (t) {
      var matched = (t.items || []).filter(function (it) {
        return (it.title + ' ' + it.body + ' ' + it.date + ' ' + (it.tag || '')).toLowerCase().indexOf(needle) >= 0;
      });
      if (!matched.length) return;
      hits += matched.length;
      frag.appendChild(el('div', 'section-meta', t.emoji + ' ' + t.name));
      matched.forEach(function (it) { frag.appendChild(itemNode(it)); });
    });

    state.topics.forEach(function (t) {
      var archHits = (t.archives || []).filter(function (a) {
        var links = (a.links || []).map(function (l) { return (l.label || '') + ' ' + (l.url || ''); }).join(' ');
        return ((a.title || '') + ' ' + (a.summary || '') + ' ' + (a.body || '') + ' ' + (a.date || '') + ' ' + links).toLowerCase().indexOf(needle) >= 0;
      });
      if (!archHits.length) return;
      hits += archHits.length;
      frag.appendChild(el('div', 'section-meta', '📚 ' + t.emoji + ' ' + t.name + ' · 지난 자료'));
      archHits.forEach(function (a) { frag.appendChild(archiveNode(a, t.emoji + ' ' + t.name)); });
    });

    var memoHits = state.memos.filter(function (m) { return m.text.toLowerCase().indexOf(needle) >= 0; });
    if (memoHits.length) {
      hits += memoHits.length;
      frag.appendChild(el('div', 'section-meta', '내 메모'));
      memoHits.forEach(function (m) { frag.appendChild(memoNode(m, true)); });
    }
    if (!hits) frag.appendChild(el('div', 'empty', '찾는 내용이 없어요. 다른 낱말로 검색해 보세요.'));
    return frag;
  }

  function renderMain() {
    var main = $('main');
    main.innerHTML = '';
    if (!state.topics.length) {
      main.appendChild(el('div', 'empty', '주제 데이터를 불러오지 못했어요. 새로고침해 주세요.'));
      return;
    }
    var q = state.query.trim();
    if (q) main.appendChild(searchView(q));
    else if (state.filter === 'all') main.appendChild(allView());
    else {
      var t = findTopic(state.filter);
      main.appendChild(t ? topicView(t) : allView());
    }
  }

  /* ── sheets ───────────────────────────────────────────────── */
  function openSheet(name) {
    $(name + '-sheet').hidden = false;
    document.body.style.overflow = 'hidden';
  }
  function closeSheet(name) {
    $(name + '-sheet').hidden = true;
    document.body.style.overflow = '';
  }

  /* ── wiring ───────────────────────────────────────────────── */
  function wire() {
    $('lock-form').addEventListener('submit', function (e) {
      e.preventDefault();
      var pin = $('lock-input').value;
      if (!pin) { setLockMsg('패스코드를 입력해 주세요.'); return; }
      unlock(pin, $('lock-remember').checked, false);
    });

    $('btn-settings').addEventListener('click', function () {
      fillSettingsForm();
      openSheet('settings');
    });
    $('settings-close').addEventListener('click', function () {
      readSettingsForm();
      persistSettings();
      closeSheet('settings');
      renderMain();
      toast('설정을 저장했어요.');
    });
    $('btn-lock').addEventListener('click', lockNow);
    $('gh-test').addEventListener('click', testGithub);

    document.querySelectorAll('[data-close]').forEach(function (n) {
      n.addEventListener('click', function () { closeSheet(n.getAttribute('data-close')); });
    });

    $('fab').addEventListener('click', function () { openMemoSheet(null); });
    $('memo-save').addEventListener('click', saveMemo);
    $('memo-copy').addEventListener('click', function () {
      var text = $('memo-text').value.trim();
      if (!text) { $('memo-text').focus(); return; }
      var t = findTopic(state.memoTopic);
      var memo = { topicId: state.memoTopic, text: text, createdAt: new Date().toISOString() };
      copyText(memoPlainText(memo), '복사했어요. 피클 채팅에 붙여넣으세요.');
    });

    var search = $('search');
    search.addEventListener('input', function () {
      state.query = search.value;
      $('search-clear').hidden = !search.value;
      renderMain();
    });
    $('search-clear').addEventListener('click', function () {
      search.value = '';
      state.query = '';
      $('search-clear').hidden = true;
      renderMain();
      search.focus();
    });

    $('btn-refresh').addEventListener('click', function () {
      var pin = null;
      try { pin = localStorage.getItem(LS_PIN); } catch (e) {}
      if (!pin) { toast('새로고침하려면 다시 잠금을 풀어 주세요.'); return; }
      $('app').hidden = true;
      unlock(pin, true, true).then(function (ok) {
        if (!ok) { $('app').hidden = false; toast('데이터를 새로 불러오지 못했어요.'); }
      });
    });

    window.addEventListener('scroll', function () {
      var bar = document.querySelector('.topbar');
      if (bar) bar.classList.toggle('stuck', window.scrollY > 4);
    }, { passive: true });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (!$('memo-sheet').hidden) closeSheet('memo');
        if (!$('settings-sheet').hidden) closeSheet('settings');
      }
    });
  }

  /* ── boot ─────────────────────────────────────────────────── */
  function boot() {
    loadSettings();
    wire();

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
        navigator.serviceWorker.register('sw.js').catch(function () {});
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
