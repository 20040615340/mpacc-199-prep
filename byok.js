/* ============================================================
   BYOK 模型接入模块 · 逻辑层
   把「填地址 / 验密钥 / 取模型 / 存配置」做成一个可复用的视图，
   同时向主应用暴露 BYOK.chat() 供写作点评调用。
   ============================================================ */
(function () {
  'use strict';
  if (window.BYOK) return;

  var STORE_KEY = 'opc199_byok_v2';
  var LEGACY_KEY = 'opc199_byok_v1';
  var BRIDGE_URLS = ['http://127.0.0.1:8765', 'http://localhost:8765'];
  var TEST_TIMEOUT = 20000;

  var PRESETS = [
    { id: 'deepseek', name: 'DeepSeek', base: 'https://api.deepseek.com/v1', protocol: 'openai', model: 'deepseek-chat' },
    { id: 'openai', name: 'OpenAI', base: 'https://api.openai.com/v1', protocol: 'openai', model: 'gpt-4o-mini' },
    { id: 'kimi', name: 'Kimi', base: 'https://api.moonshot.cn/v1', protocol: 'openai', model: 'moonshot-v1-8k' },
    { id: 'qwen', name: '通义千问', base: 'https://dashscope.aliyuncs.com/compatible-mode/v1', protocol: 'openai', model: 'qwen-plus' },
    { id: 'glm', name: '智谱 GLM', base: 'https://open.bigmodel.cn/api/paas/v4', protocol: 'openai', model: 'glm-4-flash' },
    { id: 'claude', name: 'Claude', base: 'https://api.anthropic.com/v1', protocol: 'anthropic', model: 'claude-3-5-sonnet-latest' },
    { id: 'custom', name: '自定义 / 中转', base: '', protocol: 'openai', model: '' }
  ];

  /* ---------------- 状态 ---------------- */

  /* ---------------- 多配置存储 ----------------
     一个账号可以并存多套接口配置（模块一 / 模块二 …），
     store = { version:2, activeId, profiles:[ 每套完整配置 ] }
     表单改动先进 drafts[id]，切换配置时不会互相覆盖。
     ------------------------------------------------ */

  var CN_DIGIT = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

  function cnNum(n) {
    if (n <= 10) return n === 10 ? '十' : CN_DIGIT[n];
    if (n < 20) return '十' + CN_DIGIT[n - 10];
    if (n < 100) return CN_DIGIT[Math.floor(n / 10)] + '十' + (n % 10 ? CN_DIGIT[n % 10] : '');
    return String(n);
  }

  function uid() {
    return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  function blankCfg() {
    return {
      baseUrl: '', apiKey: '', protocol: 'openai', model: '',
      models: [], multimodal: { vision: { model: '' }, audio: { model: '' } },
      savedAt: 0, lastTest: null
    };
  }

  function newProfile(name) {
    var p = blankCfg();
    p.id = uid();
    p.name = name || '';
    return p;
  }

  function normProfile(o) {
    var c = blankCfg();
    if (o && typeof o === 'object') {
      Object.keys(c).forEach(function (k) { if (o[k] !== undefined) c[k] = o[k]; });
      if (!c.multimodal || typeof c.multimodal !== 'object') c.multimodal = { vision: { model: '' }, audio: { model: '' } };
      if (!c.multimodal.vision) c.multimodal.vision = { model: '' };
      if (!c.multimodal.audio) c.multimodal.audio = { model: '' };
      if (!Array.isArray(c.models)) c.models = [];
    }
    c.id = (o && o.id) || uid();
    c.name = (o && o.name) || '';
    return c;
  }

  function loadStore() {
    var s = null;
    try {
      var raw = localStorage.getItem(STORE_KEY);
      if (raw) s = JSON.parse(raw);
    } catch (e) { s = null; }

    if (!s || !Array.isArray(s.profiles) || !s.profiles.length) {
      s = { version: 2, activeId: '', profiles: [] };
      var legacy = null;
      try { legacy = JSON.parse(localStorage.getItem(LEGACY_KEY) || 'null'); } catch (e) { legacy = null; }
      var first = (legacy && (legacy.baseUrl || legacy.apiKey || legacy.model)) ? normProfile(legacy) : newProfile();
      first.name = '模块一';
      s.profiles.push(first);
      s.activeId = first.id;
    }

    s.version = 2;
    s.profiles = s.profiles.map(function (p, i) {
      var q = normProfile(p);
      if (!q.name) q.name = '模块' + cnNum(i + 1);
      return q;
    });
    if (!s.profiles.some(function (p) { return p.id === s.activeId; })) s.activeId = s.profiles[0].id;
    return s;
  }

  var store = loadStore();

  function profileById(id) {
    var hit = store.profiles.filter(function (p) { return p.id === id; })[0];
    return hit || null;
  }

  function activeProfile() {
    return profileById(store.activeId) || store.profiles[0];
  }

  var cfg = activeProfile();
  var drafts = {};   // 每套配置未保存的表单值，切走再切回不丢

  var ui = {
    verdict: 'idle',          // idle | testing | ok | fail
    msg: '',
    result: null,             // 最近一次测试的完整返回
    models: (cfg.models || []).slice(),
    filter: '',
    showKey: false,
    busy: false,
    mmTab: 'vision',
    mmFile: null,
    mmBusy: false,
    mmOut: null,
    mmModel: {
      vision: (cfg.multimodal && cfg.multimodal.vision && cfg.multimodal.vision.model) || '',
      audio: (cfg.multimodal && cfg.multimodal.audio && cfg.multimodal.audio.model) || ''
    },
    bridge: { ok: false, url: '', saveDir: '', checking: false, tried: false },
    saveAt: 0,
    saveBytes: 0,
    savePath: '',
    confirmClear: false,
    renaming: '',             // 正在重命名的配置 id
    delId: '',                // 待二次确认删除的配置 id
    root: null
  };

  function persistStore() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); return true; }
    catch (e) { return false; }
  }

  /* ---------------- 工具 ---------------- */

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function $(sel) { return ui.root ? ui.root.querySelector(sel) : null; }
  function val(id) { var el = document.getElementById(id); return el ? el.value : ''; }
  function setVal(el, v) { if (el && el.value !== v) el.value = v; }

  function normBase(url) {
    var u = String(url || '').replace(/\s+/g, '').replace(/\/+$/, '');
    u = u.replace(/\/(models|chat\/completions|messages)$/i, '');
    if (/^https?:\/\/[^\/]+$/i.test(u)) u += '/v1';
    return u.replace(/\/+$/, '');
  }

  function headersFor(protocol, key, json) {
    var h = {};
    if (protocol === 'anthropic') {
      h['x-api-key'] = key;
      h['anthropic-version'] = '2023-06-01';
      h['anthropic-dangerous-direct-browser-access'] = 'true';
    } else {
      h['Authorization'] = 'Bearer ' + key;
    }
    if (json) h['Content-Type'] = 'application/json';
    return h;
  }

  function extractModels(payload) {
    var arr = [];
    if (Array.isArray(payload)) arr = payload;
    else if (payload && typeof payload === 'object') {
      ['data', 'models', 'result'].some(function (k) {
        var v = payload[k];
        if (Array.isArray(v)) { arr = v; return true; }
        if (v && Array.isArray(v.data)) { arr = v.data; return true; }
        return false;
      });
    }
    var out = [], seen = {};
    arr.forEach(function (item) {
      var id = typeof item === 'string' ? item
        : (item && (item.id || item.name || item.model)) || '';
      id = String(id);
      if (!id || seen[id]) return;
      seen[id] = 1;
      out.push(id);
    });
    return out.sort();
  }

  function pickDefault(ids) {
    var bad = /(embed|whisper|tts|dall-e|rerank|moderation|image|audio|vision-only)/i;
    var good = /(chat|deepseek|gpt-4|gpt-4o|gpt-5|qwen|glm|moonshot|claude|gemini|llama)/i;
    var chat = ids.filter(function (m) { return !bad.test(m); });
    var preferred = chat.find(function (m) { return good.test(m) && !/mini-latest$/.test(m); });
    return preferred || chat[0] || ids[0] || '';
  }

  function explainStatus(code, body, kind) {
    var s = String(body || '');
    if ((code === 400 || code === 422) && kind === 'vision' && /(image|vision|modality|multimodal|content)/i.test(s)) {
      return '当前模型不接受图片输入（HTTP ' + code + '）。换成 gpt-4o / qwen-vl-max / glm-4v 这类多模态模型再试。';
    }
    if (code === 404 && kind === 'audio') {
      return '这个地址没有语音转写接口（HTTP 404）。语音转写走的是 /audio/transcriptions，和聊天接口不是一回事；纯文本服务商（如 DeepSeek）本来就没有这个能力。';
    }
    if (code === 404 && kind === 'vision') {
      return '地址不对（HTTP 404）。确认 Base URL 是否漏了 /v1，或该服务不提供聊天补全接口。';
    }
    if (code === 401 || code === 403) {
      return 'API Key 无效或没有这个接口的权限（HTTP ' + code + '）。确认 Key 复制完整、未过期、账户已开通对应模型。';
    }
    if (code === 404) {
      return '地址不对（HTTP 404）。确认 Base URL 有没有漏写 /v1，或该服务是否提供 /models 接口。';
    }
    if (code === 429) {
      return '请求过于频繁或额度不足（HTTP 429）。稍后再试，或去服务商后台看余额与限流。';
    }
    if (code === 400 || code === 422) {
      return '请求参数被拒绝（HTTP ' + code + '）。检查协议选项（OpenAI 兼容 / Anthropic）是否和地址匹配。';
    }
    if (code >= 500) {
      return '服务端出错（HTTP ' + code + '），不是你的配置问题。稍后重试，或看服务商状态页。';
    }
    return '接口返回 HTTP ' + code + '，未按预期成功。看下方原始片段定位原因。';
  }

  function explainNetwork(err) {
    var m = String((err && err.message) || err || '');
    if (/abort|timeout/i.test(m)) {
      return '请求超时（20 秒没有响应）。先确认网络能打开服务商官网，再检查地址是否可访问。';
    }
    if (/failed to fetch|networkerror|load failed|fetch/i.test(m)) {
      return '请求被浏览器拦住了，最常见的原因是跨域（CORS）——服务商不允许网页直接调用。两个办法：换支持跨域的中转地址，或在本机启动 BYOK 本地桥（byok-lab 里的 start.bat）后点「重新检测」。';
    }
    if (/dns|getaddrinfo|name not resolved/i.test(m)) return '域名解析失败，检查地址拼写是否正确。';
    return m || '请求失败，原因未知。';
  }

  function maskKey(k) {
    k = String(k || '');
    if (!k) return '（未填写）';
    if (k.length <= 10) return k.slice(0, 2) + '••••';
    return k.slice(0, 4) + '••••••' + k.slice(-4);
  }

  function fmtTime(ts) {
    if (!ts) return '—';
    var d = new Date(ts);
    function p(n) { return n < 10 ? '0' + n : '' + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function bytesText(n) {
    if (!n) return '—';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(1) + ' MB';
  }

  var toastTimer = null;
  function toast(msg, bad) {
    var el = document.getElementById('byokToast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'byokToast';
      el.className = 'byok-toast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.className = 'byok-toast show' + (bad ? ' bad' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.className = 'byok-toast' + (bad ? ' bad' : ''); }, 2600);
  }

  function postJSON(url, body, timeout) {
    var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, timeout || 30000) : null;
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
      signal: ctl ? ctl.signal : undefined
    }).then(function (r) {
      return r.text().then(function (t) {
        var obj = null;
        try { obj = JSON.parse(t); } catch (e) { obj = { ok: false, error: '返回的不是 JSON', snippet: t.slice(0, 300) }; }
        return obj;
      });
    }).finally(function () { if (timer) clearTimeout(timer); });
  }

  /* ---------------- 本地桥 ---------------- */

  function detectBridge(silent) {
    if (ui.bridge.checking) return Promise.resolve();
    ui.bridge.checking = true;
    var i = 0;
    function next() {
      if (i >= BRIDGE_URLS.length) {
        ui.bridge = { ok: false, url: '', saveDir: '', checking: false, tried: true };
        refreshBridgeLine(); refreshSaved();
        if (!silent) toast('没检测到本地桥，继续用浏览器直连');
        return Promise.resolve();
      }
      var base = BRIDGE_URLS[i++];
      var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      var timer = ctl ? setTimeout(function () { ctl.abort(); }, 1500) : null;
      return fetch(base + '/api/health', { signal: ctl ? ctl.signal : undefined, mode: 'cors' })
        .then(function (r) { return r.json(); })
        .then(function (j) {
          if (timer) clearTimeout(timer);
          if (j && j.ok) {
            ui.bridge = { ok: true, url: base, saveDir: j.saveDir || '', checking: false, tried: true };
            refreshBridgeLine(); refreshSaved();
            if (!silent) toast('已连上本地桥：' + base);
            return;
          }
          throw new Error('bad health');
        })
        .catch(function () { if (timer) clearTimeout(timer); return next(); });
    }
    return next();
  }

  /* ---------------- 请求：测试连接 ---------------- */

  function readDraft() {
    return {
      baseUrl: normBase(val('bkBase')),
      apiKey: val('bkKey').trim(),
      protocol: val('bkProtocol') || 'openai',
      model: val('bkModel').trim()
    };
  }

  function testDirect(d) {
    var url = d.baseUrl + '/models';
    var t0 = (window.performance && performance.now) ? performance.now() : Date.now();
    var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, TEST_TIMEOUT) : null;
    function ms() { return Math.round(((window.performance && performance.now) ? performance.now() : Date.now()) - t0); }
    return fetch(url, { headers: headersFor(d.protocol, d.apiKey), signal: ctl ? ctl.signal : undefined, mode: 'cors' })
      .then(function (r) {
        return r.text().then(function (text) {
          if (timer) clearTimeout(timer);
          var models = [];
          try { models = extractModels(JSON.parse(text)); } catch (e) { /* 非 JSON 也要给出提示 */ }
          if (!r.ok) {
            return { ok: false, status: r.status, ms: ms(), requestUrl: url, models: [], modelCount: 0,
              error: explainStatus(r.status, text), snippet: String(text).slice(0, 400), via: 'direct' };
          }
          return {
            ok: r.status === 200, status: r.status, ms: ms(), requestUrl: url,
            modelCount: models.length, models: models,
            error: models.length ? '' : '接口可达，但没返回模型列表——手动填模型名也能用。',
            snippet: models.length ? '' : String(text).slice(0, 300), via: 'direct'
          };
        });
      })
      .catch(function (e) {
        if (timer) clearTimeout(timer);
        return { ok: false, status: 0, ms: ms(), requestUrl: url, models: [], modelCount: 0,
          error: explainNetwork(e), snippet: '', via: 'direct' };
      });
  }

  function runTest() {
    if (ui.busy) return;
    var d = readDraft();
    if (!d.baseUrl) { toast('先填接口地址', true); return; }
    if (!/^https?:\/\//i.test(d.baseUrl)) { toast('地址要以 http:// 或 https:// 开头', true); return; }
    if (!d.apiKey) { toast('先填 API Key', true); return; }

    ui.busy = true; ui.verdict = 'testing'; ui.msg = '正在请求 ' + d.baseUrl + '/models'; ui.result = null;
    refreshStatus(); refreshResult();

    // 还没检测过本地桥时先等一下：桥可用就走桥（真实状态码、绕开跨域）
    var gate = ui.bridge.tried ? Promise.resolve() : detectBridge(true);

    gate.then(function () {
      var p = ui.bridge.ok
        ? postJSON(ui.bridge.url + '/api/test', { baseUrl: d.baseUrl, apiKey: d.apiKey, protocol: d.protocol }, 30000)
            .then(function (r) { r.via = 'bridge'; return r; })
            .catch(function () { return testDirect(d); })
        : testDirect(d);
      return p;
    }).then(function (res) {
      ui.busy = false;
      ui.result = res;
      ui.verdict = res.ok ? 'ok' : 'fail';
      ui.models = (res.models || []).slice();
      if (res.ok && ui.models.length) {
        var cur = val('bkModel');
        if (!cur) setVal(document.getElementById('bkModel'), pickDefault(ui.models));
      }
      cfg.lastTest = { ok: res.ok, status: res.status, ms: res.ms, at: Date.now(), via: res.via, requestUrl: res.requestUrl, modelCount: res.modelCount || 0 };
      refreshStatus(); refreshResult(); refreshModels(); refreshMM(); refreshSlots();
      if (res.ok) toast('连接正常 · ' + (res.modelCount || 0) + ' 个模型 · ' + res.ms + ' ms');
      else toast(res.status ? '连接失败：HTTP ' + res.status : '连接失败', true);
    });
  }

  /* ---------------- 请求：聊天（供写作点评） ---------------- */

  function parseChat(payload, protocol) {
    if (!payload) return '';
    if (protocol === 'anthropic') {
      return (payload.content || []).map(function (p) { return p && p.type === 'text' ? p.text : ''; }).join('').trim();
    }
    var ch = (payload.choices || [])[0] || {};
    var msg = ch.message || {};
    var c = msg.content;
    if (typeof c === 'string') return c.trim();
    if (Array.isArray(c)) {
      return c.map(function (p) { return (p && (p.text || (p.type === 'text' ? '' : ''))) || ''; }).join('').trim();
    }
    return String(ch.text || '').trim();
  }

  function chatDirect(base, key, protocol, model, messages, maxTokens) {
    var isAnthropic = protocol === 'anthropic';
    var url = base + (isAnthropic ? '/messages' : '/chat/completions');
    var body = { model: model, max_tokens: maxTokens || 1200 };
    if (isAnthropic) {
      body.system = messages.filter(function (m) { return m.role === 'system'; }).map(function (m) { return m.content; }).join('\n');
      body.messages = messages.filter(function (m) { return m.role !== 'system'; });
    } else {
      body.messages = messages;
    }
    var t0 = (window.performance && performance.now) ? performance.now() : Date.now();
    var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 120000) : null;
    function ms() { return Math.round(((window.performance && performance.now) ? performance.now() : Date.now()) - t0); }
    return fetch(url, { method: 'POST', headers: headersFor(protocol, key, true), body: JSON.stringify(body), signal: ctl ? ctl.signal : undefined })
      .then(function (r) {
        return r.text().then(function (text) {
          if (timer) clearTimeout(timer);
          if (!r.ok) return { ok: false, status: r.status, ms: ms(), requestUrl: url, text: '', error: explainStatus(r.status, text, 'chat'), snippet: text.slice(0, 400) };
          var payload = null;
          try { payload = JSON.parse(text); } catch (e) {
            return { ok: false, status: r.status, ms: ms(), requestUrl: url, text: '', error: '返回的不是 JSON，可能连到了网页而不是 API。', snippet: text.slice(0, 300) };
          }
          var out = parseChat(payload, protocol);
          if (!out) return { ok: false, status: r.status, ms: ms(), requestUrl: url, text: '', error: '模型返回了空内容，换一个模型再试。', snippet: text.slice(0, 300) };
          return { ok: true, status: r.status, ms: ms(), requestUrl: url, text: out, error: '', snippet: '' };
        });
      })
      .catch(function (e) {
        if (timer) clearTimeout(timer);
        return { ok: false, status: 0, ms: ms(), requestUrl: url, text: '', error: explainNetwork(e), snippet: '' };
      });
  }

  function chat(messages, opts) {
    opts = opts || {};
    var base = normBase(opts.baseUrl || cfg.baseUrl);
    var key = opts.apiKey || cfg.apiKey;
    var protocol = opts.protocol || cfg.protocol || 'openai';
    var model = opts.model || cfg.model;
    if (!base) return Promise.resolve({ ok: false, error: '还没配置接口地址。先到「模型配置」里填一个。' });
    if (!key) return Promise.resolve({ ok: false, error: '还没填 API Key。先到「模型配置」里填一个。' });
    if (!model) return Promise.resolve({ ok: false, error: '还没选默认模型。先到「模型配置」里测一次连接、点选一个模型。' });

    if (ui.bridge.ok) {
      return postJSON(ui.bridge.url + '/api/chat', {
        baseUrl: base, apiKey: key, protocol: protocol, model: model,
        messages: messages, maxTokens: opts.maxTokens || 1200
      }, 130000).catch(function () {
        return chatDirect(base, key, protocol, model, messages, opts.maxTokens);
      });
    }
    return chatDirect(base, key, protocol, model, messages, opts.maxTokens);
  }

  /* ---------------- 渲染：状态条 ---------------- */

  function statusInfo() {
    var d = readDraftFromState();
    if (ui.busy) return { dot: 'testing', title: '正在连接…', sub: ui.msg || '正在请求模型列表', cls: '' };
    if (ui.verdict === 'ok' && ui.result) {
      return {
        dot: 'ok', title: '连接正常',
        sub: 'HTTP ' + ui.result.status + ' · ' + (ui.result.modelCount || 0) + ' 个模型 · ' + ui.result.ms + ' ms · ' + (ui.result.via === 'bridge' ? '经本地桥' : '浏览器直连'),
        cls: ''
      };
    }
    if (ui.verdict === 'fail' && ui.result) {
      return { dot: 'fail', title: '连接失败', sub: ui.result.error || '看下方说明定位原因', cls: 'bad' };
    }
    if (cfg.baseUrl && cfg.apiKey) {
      var lt = cfg.lastTest;
      if (lt && lt.at) {
        return {
          dot: lt.ok ? 'ok' : 'fail',
          title: lt.ok ? '上次测试通过' : '上次测试未通过',
          sub: (lt.status ? 'HTTP ' + lt.status : '未连上') +
            (lt.modelCount ? ' · ' + lt.modelCount + ' 个模型' : '') +
            (lt.ms != null ? ' · ' + lt.ms + ' ms' : '') +
            ' · ' + fmtTime(lt.at) + ' · 换过 Key 的话点「测试连接」复测',
          cls: lt.ok ? '' : 'bad'
        };
      }
      return { dot: 'idle', title: '已保存配置，尚未测试', sub: '当前默认模型：' + (cfg.model || '未选择') + ' · 点「测试连接」确认还是通的', cls: '' };
    }
    return { dot: 'idle', title: '尚未连接', sub: '填入接口地址与 API Key，点「测试连接」', cls: '' };
  }

  function refreshStatus() {
    var box = $('#byokStatus');
    if (!box) return;
    var st = statusInfo();
    var dirty = isDirty();
    var savePrimary = (ui.verdict === 'ok') || dirty;

    box.innerHTML =
      '<div class="bs-left">' +
        '<span class="bs-dot ' + st.dot + '"></span>' +
        '<div style="min-width:0">' +
          '<div class="bs-title">' + esc(st.title) + '</div>' +
          '<div class="bs-sub ' + st.cls + '">' + esc(st.sub) +
            (dirty ? ' <span style="color:var(--accent)">· 有未保存的修改</span>' : '') +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="bs-actions">' +
        '<button class="btn ' + (savePrimary ? 'btn-ghost' : 'btn-primary') + '" data-act="test"' + (ui.busy ? ' disabled' : '') + '>' +
          (ui.busy ? '<span class="byok-spin"></span>连接中…' : '测试连接') + '</button>' +
        '<button class="btn ' + (savePrimary ? 'btn-primary' : 'btn-ghost') + '" data-act="save"' + (ui.busy ? ' disabled' : '') + '>保存配置</button>' +
      '</div>';
  }

  function readDraftFromState() {
    return { baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, protocol: cfg.protocol, model: cfg.model };
  }

  function isDirty() {
    if (!ui.root) return false;
    var d = readDraft();
    if (!d.baseUrl && !d.apiKey) return false;
    return d.baseUrl !== normBase(cfg.baseUrl) || d.apiKey !== cfg.apiKey ||
      d.protocol !== (cfg.protocol || 'openai') || d.model !== (cfg.model || '');
  }

  /* ---------------- 渲染：结果卡 ---------------- */

  function refreshResult() {
    var box = $('#byokResult');
    if (!box) return;
    var r = ui.result;
    if (ui.busy) {
      box.innerHTML = '<h2>请求结果</h2><div class="byok-empty"><span class="byok-spin"></span>正在请求 ' +
        '<code>' + esc(readDraft().baseUrl || '') + '/models</code>，通常 1-2 秒。</div>';
      return;
    }
    if (!r) {
      box.innerHTML = '<h2>请求结果</h2><div class="byok-empty">还没有发起过请求。上面点「测试连接」后，这里会显示<b>实际请求的链接</b>、HTTP 状态码、耗时与原始返回片段。</div>';
      return;
    }
    var badge = r.status === 200 && r.ok ? 'ok' : (r.status ? 'bad' : 'warn');
    var badgeText = r.status ? ('HTTP ' + r.status) : '未连上';
    var explainCls = r.ok ? 'ok' : 'bad';

    box.innerHTML =
      '<h2>请求结果</h2>' +
      '<div class="byok-result-head">' +
        '<span class="byok-badge ' + badge + '">' + esc(badgeText) + '</span>' +
        '<span class="byok-badge idle">' + (r.via === 'bridge' ? '本地桥转发' : '浏览器直连') + '</span>' +
        '<span class="byok-count">耗时 <b>' + (r.ms || 0) + '</b> ms</span>' +
      '</div>' +
      '<div class="byok-url">' +
        '<code title="' + esc(r.requestUrl || '') + '">' + esc(r.requestUrl || '（未发出请求）') + '</code>' +
        '<button class="byok-copy" data-act="copy-url">复制</button>' +
      '</div>' +
      '<div class="byok-meta">' +
        '<span>模型数量 <b>' + (r.modelCount || 0) + '</b></span>' +
        '<span>返回字段 <b>' + (r.models && r.models.length ? 'data[].id' : '未解析到列表') + '</b></span>' +
      '</div>' +
      (r.error ? '<div class="byok-explain ' + explainCls + '">' + esc(r.error) + '</div>' : '') +
      (r.ok ? '<div class="byok-explain ok">Key 有效，地址层级也对。注意：能列出模型不等于每个模型都能调用，是否可用还要看账户权限。</div>' : '') +
      (r.snippet ? '<details class="byok-raw"><summary>原始返回片段（排错用）</summary><pre>' + esc(r.snippet) + '</pre></details>' : '');
  }

  /* ---------------- 渲染：模型列表 ---------------- */

  function refreshModels() {
    var box = $('#byokModels');
    if (!box) return;
    var list = ui.models || [];
    var kw = ui.filter.trim().toLowerCase();
    var shown = kw ? list.filter(function (m) { return m.toLowerCase().indexOf(kw) >= 0; }) : list;
    var cur = val('bkModel');

    var head = '<div class="byok-models-top">' +
      '<div class="byok-count"><b>' + list.length + '</b> 个模型' + (kw ? '（筛选出 ' + shown.length + '）' : '') + '</div>' +
      (list.length ? '<div class="byok-search"><input class="byok-input" id="bkFilter" placeholder="搜索模型名，如 qwen / gpt" value="' + esc(ui.filter) + '"></div>' : '') +
      '</div>';

    var body;
    if (ui.busy) {
      body = '<div class="byok-empty"><span class="byok-spin"></span>正在拉取模型列表…</div>';
    } else if (!list.length) {
      if (ui.result && !ui.result.ok) {
        body = '<div class="byok-empty"><b>测试没通过，先修上面的问题。</b><br>常见顺序：① 地址是否以 http(s) 开头、有没有漏 /v1 ② Key 是否复制完整 ③ 协议是否选对。</div>';
      } else if (ui.result && ui.result.ok) {
        body = '<div class="byok-empty"><b>接口通了，但这个服务没返回模型列表。</b><br>直接在「默认模型」里手填模型名（例如 deepseek-chat）即可，不影响使用。</div>';
      } else {
        body = '<div class="byok-empty">还没测试。<b>填好地址和 Key，点上面的「测试连接」</b>，这里会列出接口返回的全部模型。</div>';
      }
    } else if (!shown.length) {
      body = '<div class="byok-empty">没有匹配「' + esc(ui.filter) + '」的模型。清空搜索框，或直接手填模型名。</div>';
    } else {
      body = '<div class="byok-model-list">' + shown.map(function (m) {
        return '<button class="model-row' + (m === cur ? ' on' : '') + '" data-model="' + esc(m) + '">' +
          '<span class="mr-name" title="' + esc(m) + '">' + esc(m) + '</span>' +
          '<span class="mr-check">✓</span></button>';
      }).join('') + '</div>';
    }

    box.innerHTML = '<h2>可用模型</h2>' + head + body +
      '<div class="byok-hint" style="margin-top:10px">点某个模型即设为默认；选中后会同步到上面的「默认模型」，记得点「保存配置」。</div>';
  }

  /* ---------------- 渲染：多模态 ---------------- */

  function mmKind() { return ui.mmTab === 'vision' ? '图片理解' : '语音转写'; }

  function mmModelValue() { return ui.mmModel[ui.mmTab] || ''; }

  function mmSuggest() {
    var re = ui.mmTab === 'vision'
      ? /(vl|vision|4o|4\.1|5|glm-4v|qwen.*vl|gemini|claude|omni)/i
      : /(whisper|transcribe|audio|asr|paraformer|sensevoice)/i;
    return (ui.models || []).filter(function (m) { return re.test(m); }).slice(0, 6);
  }

  function refreshMM() {
    var box = $('#byokMM');
    if (!box) return;
    var isV = ui.mmTab === 'vision';
    var base = normBase(val('bkBase') || cfg.baseUrl);
    var endpoint = isV ? (cfg.protocol === 'anthropic' || val('bkProtocol') === 'anthropic' ? '/messages' : '/chat/completions') : '/audio/transcriptions';
    var file = ui.mmFile;
    var sugg = mmSuggest();

    var fileHtml;
    if (file) {
      fileHtml = '<div class="byok-file">' +
        (isV && file.dataUrl ? '<img src="' + file.dataUrl + '" alt="预览">' : '<div style="width:46px;height:46px;border-radius:7px;background:#eef3ff;display:flex;align-items:center;justify-content:center"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#2563eb" stroke-width="1.8" stroke-linecap="round"><rect x="9" y="2.5" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg></div>') +
        '<div class="f-meta"><div class="f-name">' + esc(file.name) + '</div>' +
        '<div class="f-size">' + bytesText(file.bytes) + (file.note ? ' · ' + esc(file.note) : '') + '</div></div>' +
        '<button class="f-x" data-act="mm-remove" title="移除">✕</button></div>';
    } else {
      var ico = isV
        ? '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#98a2b3" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="M21 16l-5-5-6.5 6.5-2.5-2.5L3 19"/></svg>'
        : '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#98a2b3" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2.5" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7"/></svg>';
      fileHtml = '<div class="byok-drop" data-act="mm-pick">' +
        '<div class="d-ico">' + ico + '</div>' +
        '<div class="d-main">' + (isV ? '点这里选一张图片，或把图片拖进来' : '点这里选一段录音，或把音频拖进来') + '</div>' +
        '<div class="d-sub">' + (isV ? '作文纸照片、题目截图都行；本地会先压缩到长边 1400px' : 'mp3 / wav / m4a / webm，单文件不超过 25MB') + '</div>' +
        '</div>';
    }

    var outHtml = '';
    if (ui.mmBusy) {
      outHtml = '<div class="byok-out"><span class="byok-spin"></span>' + (isV ? '模型正在看图…' : '正在转写音频…') + '（可能要十几秒）</div>';
    } else if (ui.mmOut) {
      var o = ui.mmOut;
      outHtml = '<div class="byok-result-head" style="margin-top:14px">' +
          '<span class="byok-badge ' + (o.ok ? 'ok' : (o.status ? 'bad' : 'warn')) + '">' + (o.status ? 'HTTP ' + o.status : '未连上') + '</span>' +
          '<span class="byok-count">' + (o.ms || 0) + ' ms · ' + (o.via === 'bridge' ? '本地桥' : '直连') + '</span>' +
        '</div>' +
        (o.requestUrl ? '<div class="byok-url"><code>' + esc(o.requestUrl) + '</code></div>' : '') +
        '<div class="byok-out">' + (o.ok ? esc(o.text) : '<span class="o-err">' + esc(o.error) + '</span>') + '</div>' +
        (o.ok && isV ? '<div class="byok-hint" style="margin-top:8px">返回 ' + (o.text || '').length + ' 个字符。可以把识别结果贴到写作框里继续评分。</div>' : '') +
        (!o.ok && o.snippet ? '<details class="byok-raw"><summary>原始返回片段</summary><pre>' + esc(o.snippet) + '</pre></details>' : '');
    }

    box.innerHTML =
      '<h2>多模态能力</h2>' +
      '<div class="byok-hint" style="margin:-4px 0 12px">拍一张作文让模型现场批改，或者把口述的思路转成文字。两项都复用上面的地址与 Key，只换模型名。</div>' +
      '<div class="byok-tabs">' +
        '<button class="byok-tab' + (isV ? ' on' : '') + '" data-mm="vision">图片理解</button>' +
        '<button class="byok-tab' + (ui.mmTab === 'audio' ? ' on' : '') + '" data-mm="audio">语音转写</button>' +
      '</div>' +
      '<div class="byok-grid">' +
        '<div class="byok-field full">' +
          '<label class="byok-label" for="bkMmModel">' + mmKind() + '用的模型' + (ui.mmTab === 'vision' ? '' : '<span class="opt">（多数服务商需要单独指定）</span>') + '</label>' +
          '<input class="byok-input mono" id="bkMmModel" placeholder="' + (isV ? 'gpt-4o / qwen-vl-max / glm-4v' : 'whisper-1') + '" value="' + esc(mmModelValue()) + '">' +
          (sugg.length ? '<div class="byok-chips" style="margin:6px 0 0">' + sugg.map(function (m) {
            return '<button class="byok-chip' + (m === mmModelValue() ? ' on' : '') + '" data-mm-model="' + esc(m) + '">' + esc(m) + '</button>';
          }).join('') + '</div>' : '') +
          '<div class="byok-hint">不填则用默认模型；模型列表里带 vl / vision / 4o 字样的通常能看图，whisper 类才能转写。</div>' +
        '</div>' +
        '<div class="byok-field full">' + fileHtml + '</div>' +
      '</div>' +
      '<div class="byok-hint" style="margin-top:12px">实际请求：<code>' + esc((base || '你的地址') + endpoint) + '</code>' +
        (ui.mmTab === 'audio' ? '（multipart 上传 file + model）' : '（图片以 base64 内联在 messages 里）') + '</div>' +
      '<div class="bar" style="margin:14px 0 0">' +
        '<button class="btn btn-primary" data-act="mm-run"' + (ui.mmBusy || !file ? ' disabled' : '') + '>' +
          (ui.mmBusy ? '<span class="byok-spin"></span>处理中…' : (isV ? '开始识图' : '开始转写')) + '</button>' +
        '<button class="btn btn-ghost" data-act="mm-clear"' + (ui.mmBusy ? ' disabled' : '') + '>清空结果</button>' +
      '</div>' +
      outHtml;
  }

  /* ---------------- 渲染：保存区 ---------------- */

  function refreshBridgeLine() {
    var el = $('#byokBridge');
    if (!el) return;
    if (ui.bridge.ok) {
      el.innerHTML = '<span style="color:var(--good)">●</span> 本地桥已连接 · ' + esc(ui.bridge.url) +
        (ui.bridge.saveDir ? ' · 配置写入 <code>' + esc(ui.bridge.saveDir) + '</code>' : '') +
        ' <button class="byok-copy" data-act="bridge-retry">重新检测</button>';
    } else {
      el.innerHTML = '<span style="color:#b6b0a3">●</span> 未检测到本地桥，当前为<b>浏览器直连</b>（配置存在本机浏览器；部分服务商会拦跨域）' +
        ' <button class="byok-copy" data-act="bridge-retry">重新检测</button>' +
        '<div style="margin-top:6px">想要「真实状态码 + 写盘保存 + 绕开跨域」，双击 <code>byok-lab/start.bat</code> 启动本地桥即可，页面会自动识别。</div>';
    }
  }

  function refreshSaved() {
    var box = $('#byokSaved');
    if (!box) return;
    var has = !!(cfg.baseUrl && cfg.apiKey);

    var head = '<h2 id="byokSavedTitle">已保存的配置<span class="byok-count" style="margin-left:8px">' + esc(cfg.name) + '</span></h2>';

    var rows = store.profiles.map(function (p) {
      var on = p.id === store.activeId;
      return '<tr' + (on ? ' class="on"' : ' class="click"') + (on ? '' : ' data-slot="' + p.id + '"') + '>' +
        '<td class="c-name">' + esc(p.name) + (on ? '<span class="t-now">当前</span>' : '') + '</td>' +
        '<td class="c-url">' + (p.baseUrl ? esc(p.baseUrl) : '<span class="t-dim">未填</span>') + '</td>' +
        '<td class="c-key">' + (p.apiKey ? esc(maskKey(p.apiKey)) : '<span class="t-dim">未填</span>') + '</td>' +
        '<td class="c-model">' + (p.model ? esc(p.model) : '<span class="t-dim">未选</span>') + '</td>' +
        '<td class="c-act">' + (on ? '<span class="t-dim">正在编辑</span>' :
          '<button class="byok-copy" data-slot="' + p.id + '">切到这</button>') + '</td>' +
      '</tr>';
    }).join('');

    var table = '<div class="byok-tbl-wrap"><table class="byok-tbl">' +
      '<thead><tr><th>配置</th><th>接口地址</th><th>API Key</th><th>默认模型</th><th></th></tr></thead>' +
      '<tbody>' + rows + '</tbody></table></div>';

    var bar = '<div class="bar" style="margin:16px 0 0">' +
      '<button class="btn btn-ghost" data-act="export">导出全部配置</button>' +
      '<button class="btn btn-ghost" data-act="import">从文件导入</button>' +
      '<button class="btn btn-ghost" data-act="clear" style="color:' + (ui.confirmClear ? 'var(--bad)' : '#666') + '">' +
        (ui.confirmClear ? '再点一次确认清空' : '清空这一套') + '</button>' +
    '</div>';

    if (!has) {
      box.innerHTML = head + table +
        '<div class="byok-empty" style="margin-top:12px"><b>「' + esc(cfg.name) + '」还没存内容。</b><br>填好地址和 Key、测通之后点「保存配置」。清空或删除某套配置不会影响其他几套。</div>' +
        bar;
      return;
    }

    var preview = {
      app: '199 管综备考助手 · BYOK',
      version: 2,
      activeId: store.activeId,
      savedAt: cfg.savedAt ? fmtTime(cfg.savedAt) : '未保存',
      notice: '本文件包含明文 API Key，仅供本机使用，请勿提交到仓库或分享给他人。',
      profiles: [{
        id: cfg.id, name: cfg.name, baseUrl: cfg.baseUrl, apiKey: maskKey(cfg.apiKey),
        protocol: cfg.protocol, model: cfg.model,
        models: (cfg.models || []).slice(0, 40),
        multimodal: cfg.multimodal || null, lastTest: cfg.lastTest || null
      }]
    };

    var where = ui.bridge.ok
      ? (ui.bridge.saveDir || '本地桥目录') + '/config.json（含全部 ' + store.profiles.length + ' 套）'
      : '本机浏览器 localStorage · ' + STORE_KEY;

    box.innerHTML = head + table +
      '<div class="byok-path" style="margin-top:14px"><span>保存位置</span><code>' + esc(where) + '</code>' +
        '<button class="byok-copy" data-act="copy-path">复制</button></div>' +
      '<dl class="kv" style="margin-top:14px">' +
        '<dt>当前这套</dt><dd>' + esc(cfg.name) + '</dd>' +
        '<dt>保存时间</dt><dd>' + esc(fmtTime(cfg.savedAt)) + '</dd>' +
        '<dt>全部大小</dt><dd>' + bytesText(ui.saveBytes || JSON.stringify(store).length) + '</dd>' +
        '<dt>接口地址</dt><dd>' + esc(cfg.baseUrl) + '</dd>' +
        '<dt>协议</dt><dd>' + esc(cfg.protocol === 'anthropic' ? 'Anthropic' : 'OpenAI 兼容') + '</dd>' +
        '<dt>API Key</dt><dd>' + esc(maskKey(cfg.apiKey)) + '</dd>' +
        '<dt>默认模型</dt><dd>' + esc(cfg.model || '（未选）') + '</dd>' +
        '<dt>模型数量</dt><dd>' + (cfg.models || []).length + '</dd>' +
        '<dt>上次测试</dt><dd>' + (cfg.lastTest ? (cfg.lastTest.ok ? '通过 · HTTP ' + cfg.lastTest.status : '未通过') + ' · ' + fmtTime(cfg.lastTest.at) : '未测试') + '</dd>' +
      '</dl>' +
      '<details class="byok-raw" style="margin-top:14px"><summary>当前配置预览（Key 已打码）</summary>' +
        '<div class="byok-preview">' + esc(JSON.stringify(preview, null, 2)) + '</div>' +
        '<div class="byok-hint" style="margin-top:6px">预览已打码；真实保存的内容里 Key 是明文，这也是它能自动带出的原因。别把配置文件发到群里或提交到仓库。</div>' +
      '</details>' +
      bar;
  }

  /* ---------------- 骨架 ---------------- */

  function skeleton() {
    return '' +
      '<div class="byok">' +
        '<div class="crumb"><span class="tag">BYOK</span> / BRING YOUR OWN KEY</div>' +
        '<h1>模型配置</h1>' +
        '<div class="notice">用自己的接口地址和 API Key 接入大模型，<b>Key 只存在你的设备上</b>，不经过任何第三方。可以并存多套配置（模块一、模块二…）分别指向不同服务商，写作点评会用当前选中的那一套。' +
          '<div id="byokBridge" class="byok-hint" style="margin-top:8px"></div>' +
        '</div>' +

        '<div class="panel" id="byokSlots"></div>' +

        '<div class="panel byok-status" id="byokStatus"></div>' +

        '<div class="panel" id="byokForm">' +
          '<h2 id="byokFormTitle">接口配置</h2>' +
          '<div class="byok-hint" style="margin:-6px 0 14px">选一个服务商会自动填好地址与协议；用中转站就选「自定义」，把中转地址粘进去。</div>' +
          '<div class="byok-chips" id="bkChips">' + PRESETS.map(function (p) {
            return '<button class="byok-chip" data-preset="' + p.id + '">' + esc(p.name) + '</button>';
          }).join('') + '</div>' +
          '<div class="byok-grid">' +
            '<div class="byok-field full">' +
              '<label class="byok-label" for="bkBase">Base URL<span class="req">*</span><span class="opt">填到 /v1 这一层</span></label>' +
              '<input class="byok-input mono" id="bkBase" placeholder="https://api.deepseek.com/v1" autocomplete="off" spellcheck="false">' +
              '<div class="byok-hint">只填域名时会自动补 <code>/v1</code>；末尾误粘了 <code>/models</code>、<code>/chat/completions</code> 也会自动剥掉。</div>' +
            '</div>' +
            '<div class="byok-field">' +
              '<label class="byok-label" for="bkKey">API Key<span class="req">*</span></label>' +
              '<div class="byok-keywrap">' +
                '<input class="byok-input mono" id="bkKey" type="password" placeholder="sk-..." autocomplete="off" spellcheck="false">' +
                '<button class="byok-eye" data-act="toggle-key">显示</button>' +
              '</div>' +
              '<div class="byok-hint">只在本机保存，不会上传到别处。</div>' +
            '</div>' +
            '<div class="byok-field">' +
              '<label class="byok-label" for="bkProtocol">协议</label>' +
              '<select class="byok-input" id="bkProtocol">' +
                '<option value="openai">OpenAI 兼容（多数服务商用这个）</option>' +
                '<option value="anthropic">Anthropic</option>' +
              '</select>' +
              '<div class="byok-hint">Claude 官方接口选 Anthropic，其余基本都选 OpenAI 兼容。</div>' +
            '</div>' +
            '<div class="byok-field full">' +
              '<label class="byok-label" for="bkModel">默认模型<span class="opt">测通后可从下面的列表点选</span></label>' +
              '<input class="byok-input mono" id="bkModel" placeholder="deepseek-chat" autocomplete="off" spellcheck="false">' +
            '</div>' +
          '</div>' +
        '</div>' +

        '<div class="panel" id="byokResult"></div>' +
        '<div class="panel" id="byokModels"></div>' +
        '<div class="panel" id="byokMM"></div>' +
        '<div class="panel" id="byokSaved"></div>' +
        '<input type="file" id="bkFilePick" accept="image/*" style="display:none">' +
        '<input type="file" id="bkCfgPick" accept=".json,application/json" style="display:none">' +
      '</div>';
  }

  function fillForm(p, d) {
    p = p || cfg;
    setVal(document.getElementById('bkBase'), d ? d.baseUrl : (p.baseUrl || ''));
    setVal(document.getElementById('bkKey'), d ? d.apiKey : (p.apiKey || ''));
    setVal(document.getElementById('bkProtocol'), (d ? d.protocol : p.protocol) || 'openai');
    setVal(document.getElementById('bkModel'), d ? d.model : (p.model || ''));
    ui.models = ((d && d.models) || p.models || []).slice();
    ui.showKey = false;
    var keyEl = document.getElementById('bkKey');
    if (keyEl) keyEl.type = 'password';
    var eye = $('[data-act="toggle-key"]');
    if (eye) eye.textContent = '显示';
    ui.mmModel = {
      vision: (d && d.mmVision) || (p.multimodal && p.multimodal.vision && p.multimodal.vision.model) || '',
      audio: (d && d.mmAudio) || (p.multimodal && p.multimodal.audio && p.multimodal.audio.model) || ''
    };
    markPreset();
  }

  function syncForm() { fillForm(cfg, drafts[cfg.id]); }

  /* ---------------- 多配置：切 / 增 / 删 / 改名 ---------------- */

  function syncFormTitle() {
    var el = document.getElementById('byokFormTitle');
    if (el) el.innerHTML = '接口配置<span class="byok-count" style="margin-left:8px">' + esc(cfg.name) + '</span>';
    var sv = document.getElementById('byokSavedTitle');
    if (sv) sv.innerHTML = '已保存的配置<span class="byok-count" style="margin-left:8px">' + esc(cfg.name) + '</span>';
  }

  function slotDot(p) {
    if (p.baseUrl && p.apiKey) {
      if (p.lastTest) return p.lastTest.ok ? 'ok' : 'fail';
      return 'idle';
    }
    return 'blank';
  }

  function refreshSlots() {
    var box = $('#byokSlots');
    if (!box) return;

    var chips = store.profiles.map(function (p) {
      var on = p.id === store.activeId;

      if (ui.renaming === p.id) {
        return '<div class="byok-slot editing">' +
          '<input class="s-input" id="bkSlotName" maxlength="16" value="' + esc(p.name) + '" data-slot-input="' + p.id + '">' +
          '</div>';
      }
      if (ui.delId === p.id) {
        return '<div class="byok-slot danger">' +
          '<span class="s-name">删除「' + esc(p.name) + '」？</span>' +
          '<button class="s-btn" data-slot-del-ok="' + p.id + '">确认</button>' +
          '<button class="s-btn" data-slot-del-cancel="1">取消</button>' +
          '</div>';
      }
      return '<div class="byok-slot' + (on ? ' on' : '') + '" data-slot="' + p.id + '" role="button" tabindex="0" title="' + esc(p.name) + '">' +
        '<span class="s-dot ' + slotDot(p) + '"></span>' +
        '<span class="s-name">' + esc(p.name) + '</span>' +
        (on ? '<button class="s-ico" data-slot-rename="' + p.id + '" title="重命名">✎</button>' : '') +
        '<button class="s-ico s-x" data-slot-del="' + p.id + '" title="删除这套配置">✕</button>' +
        '</div>';
    }).join('');

    box.innerHTML =
      '<h2>配置列表<span class="byok-count" style="margin-left:8px">共 <b>' + store.profiles.length + '</b> 套</span></h2>' +
      '<div class="byok-hint" style="margin:-8px 0 12px">每套配置的地址、Key、默认模型互相独立；写作点评用的是<b>当前选中</b>这一套。先点一下选中，再点 ✎ 改名；✕ 删除这套。</div>' +
      '<div class="byok-slots">' + chips +
        '<button class="byok-slot add" data-act="slot-add"><span class="s-plus">＋</span>新增一套</button>' +
      '</div>';
  }

  function snapshotForm() {
    drafts[store.activeId] = {
      baseUrl: val('bkBase'),
      apiKey: val('bkKey'),
      protocol: val('bkProtocol') || 'openai',
      model: val('bkModel'),
      models: (ui.models || []).slice(),
      mmVision: ui.mmModel.vision || '',
      mmAudio: ui.mmModel.audio || ''
    };
  }

  function nextName() {
    var n = store.profiles.length + 1;
    var used = {};
    store.profiles.forEach(function (p) { used[p.name] = 1; });
    var name = '模块' + cnNum(n);
    while (used[name]) { n++; name = '模块' + cnNum(n); }
    return name;
  }

  function uniqueName(base) {
    base = String(base || '').trim() || nextName();
    var used = {};
    store.profiles.forEach(function (p) { used[p.name] = 1; });
    if (!used[base]) return base;
    var i = 2;
    while (used[base + '（' + i + '）']) i++;
    return base + '（' + i + '）';
  }

  function resetViewState() {
    ui.result = null; ui.verdict = 'idle'; ui.msg = ''; ui.filter = '';
    ui.mmFile = null; ui.mmOut = null; ui.confirmClear = false;
    ui.delId = ''; ui.renaming = '';
  }

  function repaint() {
    refreshSlots(); syncFormTitle(); refreshStatus(); refreshResult();
    refreshModels(); refreshMM(); refreshSaved(); paintFooter();
  }

  function switchProfile(id) {
    if (!id || id === store.activeId) return;
    var p = profileById(id);
    if (!p) return;
    snapshotForm();
    store.activeId = p.id;
    cfg = p;
    persistStore();
    fillForm(p, drafts[p.id]);
    resetViewState();
    repaint();
    toast('已切换到「' + p.name + '」');
  }

  function addProfile() {
    snapshotForm();
    var p = newProfile(nextName());
    store.profiles.push(p);
    store.activeId = p.id;
    cfg = p;
    persistStore();
    fillForm(p, null);
    resetViewState();
    repaint();
    var base = document.getElementById('bkBase');
    if (base) base.focus();
    toast('已新增「' + p.name + '」，填好地址和 Key 后保存');
    return p;
  }

  function deleteProfile(id) {
    if (store.profiles.length <= 1) { toast('至少要保留一套配置', true); ui.delId = ''; refreshSlots(); return; }
    var idx = store.profiles.findIndex(function (p) { return p.id === id; });
    if (idx < 0) return;
    var gone = store.profiles[idx];
    store.profiles.splice(idx, 1);
    delete drafts[id];
    ui.delId = '';
    if (store.activeId === id) {
      var next = store.profiles[Math.min(idx, store.profiles.length - 1)];
      store.activeId = next.id;
      cfg = next;
      fillForm(next, drafts[next.id]);
      resetViewState();
    }
    persistStore();
    repaint();
    if (ui.bridge.ok) {
      postJSON(ui.bridge.url + '/api/save', bridgePayload(), 15000).catch(function () { /* 磁盘同步失败不影响本机 */ });
    }
    toast('已删除「' + gone.name + '」');
  }

  function renameProfile(id, name) {
    var p = profileById(id);
    ui.renaming = '';
    if (!p) { refreshSlots(); return; }
    var v = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 16);
    if (!v || v === p.name) { refreshSlots(); return; }
    p.name = v;
    persistStore();
    refreshSlots(); syncFormTitle(); refreshSaved(); paintFooter();
    toast('已改名为「' + v + '」');
  }

  function markPreset() {
    var base = normBase(val('bkBase'));
    var hit = PRESETS.filter(function (p) { return p.base && normBase(p.base) === base; })[0];
    var id = hit ? hit.id : (base ? 'custom' : '');
    var chips = $('#bkChips');
    if (!chips) return;
    Array.prototype.forEach.call(chips.children, function (b) {
      b.classList.toggle('on', b.getAttribute('data-preset') === id);
    });
  }

  /* ---------------- 交互 ---------------- */

  function applyPreset(id) {
    var p = PRESETS.filter(function (x) { return x.id === id; })[0];
    if (!p) return;
    if (p.base) {
      setVal(document.getElementById('bkBase'), p.base);
      setVal(document.getElementById('bkProtocol'), p.protocol);
      if (!val('bkModel') || PRESETS.some(function (x) { return x.model === val('bkModel'); })) {
        setVal(document.getElementById('bkModel'), p.model);
      }
      ui.verdict = 'idle'; ui.result = null; ui.models = [];
      refreshStatus(); refreshResult(); refreshModels();
    } else {
      document.getElementById('bkBase').focus();
    }
    markPreset();
  }

  function bridgePayload() {
    var p = cfg;
    return {
      baseUrl: p.baseUrl, apiKey: p.apiKey, protocol: p.protocol, model: p.model,
      models: p.models || [], multimodal: p.multimodal || null, lastTest: p.lastTest || null,
      activeId: store.activeId,
      profiles: store.profiles.map(function (x) {
        return {
          id: x.id, name: x.name, baseUrl: x.baseUrl, apiKey: x.apiKey, protocol: x.protocol,
          model: x.model, models: x.models || [], multimodal: x.multimodal || null,
          savedAt: x.savedAt, lastTest: x.lastTest || null
        };
      })
    };
  }

  function saveCfg() {
    var d = readDraft();
    if (!d.baseUrl) { toast('先填接口地址', true); return; }
    if (!/^https?:\/\//i.test(d.baseUrl)) { toast('地址要以 http:// 或 https:// 开头', true); return; }
    if (!d.apiKey) { toast('先填 API Key', true); return; }

    var p = cfg;
    var name = p.name;
    p.baseUrl = d.baseUrl;
    p.apiKey = d.apiKey;
    p.protocol = d.protocol;
    p.model = d.model;
    p.models = ui.models.length ? ui.models.slice() : (p.models || []);
    p.multimodal = { vision: { model: ui.mmModel.vision || '' }, audio: { model: ui.mmModel.audio || '' } };
    p.savedAt = Date.now();

    delete drafts[p.id];
    persistStore();
    ui.saveAt = p.savedAt;
    ui.saveBytes = JSON.stringify(store).length;
    ui.confirmClear = false;
    refreshSlots(); syncFormTitle(); refreshStatus(); refreshSaved(); paintFooter();

    if (!ui.bridge.ok) { toast('已保存到本机浏览器 · ' + name); return; }

    postJSON(ui.bridge.url + '/api/save', bridgePayload(), 15000)
      .then(function (r) {
        if (r && r.ok === false) { toast('已存在本机浏览器；写盘失败，可稍后重试', true); return; }
        ui.savePath = (r && r.path) || '';
        if (r && r.bytes) { ui.saveBytes = r.bytes; refreshSaved(); }
        toast('已写入 ' + ((r && r.path) || '本地桥'));
      })
      .catch(function () { toast('已存在本机浏览器；本地桥没响应', true); });
  }

  function clearCfg() {
    if (!ui.confirmClear) {
      ui.confirmClear = true;
      refreshSaved();
      toast('再点一次「确认清空」，就会清掉「' + cfg.name + '」的地址与 Key');
      setTimeout(function () {
        if (ui.confirmClear) { ui.confirmClear = false; refreshSaved(); }
      }, 5000);
      return;
    }
    var p = cfg;
    var blank = blankCfg();
    var wipe = function () {
      Object.keys(blank).forEach(function (k) { p[k] = blank[k]; });
      delete drafts[p.id];
      ui.models = []; ui.mmFile = null; ui.mmOut = null;
      ui.mmModel = { vision: '', audio: '' };
      ui.confirmClear = false; ui.filter = '';
      persistStore();
      fillForm(p, null);
      ui.result = null; ui.verdict = 'idle';
      repaint();
      if (ui.bridge.ok) {
        postJSON(ui.bridge.url + '/api/save', bridgePayload(), 15000).catch(function () { /* 磁盘同步失败不影响本机 */ });
      }
      toast('已清空「' + p.name + '」，其他配置没动');
    };
    wipe();
  }

  function exportCfg() {
    var data = {
      app: '199 管综备考助手 · BYOK', version: 2,
      exportedAt: new Date().toISOString(),
      notice: '包含明文 API Key，勿分享。',
      activeId: store.activeId,
      profiles: store.profiles.map(function (p) {
        return {
          id: p.id, name: p.name, baseUrl: p.baseUrl, apiKey: p.apiKey, protocol: p.protocol,
          model: p.model, models: p.models || [], multimodal: p.multimodal || null, savedAt: p.savedAt
        };
      })
    };
    var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'byok-configs.json';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 800);
    toast('已导出 ' + store.profiles.length + ' 套配置（明文 Key，注意保管）');
  }

  function importCfg(file) {
    var fr = new FileReader();
    fr.onload = function () {
      try {
        var o = JSON.parse(fr.result);
        var items = (o && Array.isArray(o.profiles) && o.profiles.length) ? o.profiles : [o];
        var added = [];

        items.forEach(function (it) {
          if (!it || typeof it !== 'object' || (!it.baseUrl && !it.apiKey)) return;
          snapshotForm();
          var p = normProfile(it);
          p.id = uid();
          p.name = uniqueName(it.name || nextName());
          store.profiles.push(p);
          added.push(p);
        });

        if (!added.length) { toast('文件里没有可导入的配置（缺 baseUrl 或 apiKey）', true); return; }

        var last = added[added.length - 1];
        store.activeId = last.id;
        cfg = last;
        persistStore();
        fillForm(cfg, null);
        resetViewState();
        repaint();
        toast('已导入 ' + added.length + ' 套配置，当前为「' + last.name + '」');
      } catch (e) {
        toast('这个文件读不出来：' + e.message, true);
      }
    };
    fr.readAsText(file);
  }

  /* ---------------- 图片压缩 / 文件读取 ---------------- */

  function readImage(file) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onerror = function () { reject(new Error('读取图片失败')); };
      fr.onload = function () {
        var img = new Image();
        img.onerror = function () { reject(new Error('这不是可识别的图片')); };
        img.onload = function () {
          var max = 1400, w = img.width, h = img.height;
          var scale = Math.min(1, max / Math.max(w, h));
          var cw = Math.round(w * scale), ch = Math.round(h * scale);
          var cv = document.createElement('canvas');
          cv.width = cw; cv.height = ch;
          cv.getContext('2d').drawImage(img, 0, 0, cw, ch);
          var out = cv.toDataURL('image/jpeg', 0.82);
          var b64 = out.split(',')[1] || '';
          resolve({
            name: file.name || 'image.jpg', mime: 'image/jpeg', dataUrl: out,
            bytes: Math.round(b64.length * 0.75),
            note: (w !== cw ? w + '×' + h + ' → ' + cw + '×' + ch : w + '×' + h),
            base64: b64
          });
        };
        img.src = fr.result;
      };
      fr.readAsDataURL(file);
    });
  }

  function readAudio(file) {
    return new Promise(function (resolve, reject) {
      if (file.size > 25 * 1024 * 1024) { reject(new Error('音频超过 25MB，剪短一点再试')); return; }
      var fr = new FileReader();
      fr.onerror = function () { reject(new Error('读取音频失败')); };
      fr.onload = function () {
        var s = String(fr.result), b64 = s.split(',')[1] || '';
        var mime = file.type || 'audio/mpeg';
        var ext = /mp4|m4a/.test(mime) ? 'm4a' : /ogg/.test(mime) ? 'ogg'
          : /wav/.test(mime) ? 'wav' : /mpeg|mp3/.test(mime) ? 'mp3' : 'webm';
        resolve({
          name: file.name || ('audio.' + ext),
          mime: mime,
          bytes: file.size,
          dataUrl: '', base64: b64, blob: file
        });
      };
      fr.readAsDataURL(file);
    });
  }

  function pickMMFile(file) {
    if (!file) return;
    var isV = ui.mmTab === 'vision';
    var task = isV ? readImage(file) : readAudio(file);
    task.then(function (f) {
      ui.mmFile = f;
      ui.mmOut = null;
      refreshMM();
    }).catch(function (e) {
      toast(e.message || '文件读取失败', true);
    });
  }

  /* ---------------- 多模态请求 ---------------- */

  // 识图请求的公共实现：先试本地桥，失败或没有桥就走浏览器直连。
  // img = { dataUrl, base64, mime }；o = { baseUrl, apiKey, protocol, model, maxTokens }
  function visionModelName() {
    return (cfg.multimodal && cfg.multimodal.vision && cfg.multimodal.vision.model) || cfg.model || '';
  }

  function audioModelName() {
    return (cfg.multimodal && cfg.multimodal.audio && cfg.multimodal.audio.model) || 'whisper-1';
  }

  function visionCall(img, prompt, o) {
    o = o || {};
    var base = normBase(o.baseUrl || cfg.baseUrl);
    var key = o.apiKey || cfg.apiKey;
    var protocol = o.protocol || cfg.protocol || 'openai';
    var model = o.model || visionModelName();
    var maxTokens = o.maxTokens || 1500;

    function bad(msg) {
      return Promise.resolve({ ok: false, status: 0, ms: 0, requestUrl: '', text: '', error: msg, snippet: '', via: 'local' });
    }
    if (!base) return bad('还没填接口地址。先到「模型配置」里填一个。');
    if (!key) return bad('还没填 API Key。先到「模型配置」里填一个。');
    if (!model) return bad('还没指定能看图的模型。先到「模型配置」里选一个多模态模型。');
    if (!img || !img.base64) return bad('没有可识别的图片。');

    var url = base + (protocol === 'anthropic' ? '/messages' : '/chat/completions');
    var t0 = (window.performance && performance.now) ? performance.now() : Date.now();
    function ms() { return Math.round(((window.performance && performance.now) ? performance.now() : Date.now()) - t0); }

    function direct() {
      var body;
      if (protocol === 'anthropic') {
        body = {
          model: model, max_tokens: maxTokens,
          messages: [{ role: 'user', content: [
            { type: 'image', source: { type: 'base64', media_type: img.mime, data: img.base64 } },
            { type: 'text', text: prompt }
          ] }]
        };
      } else {
        body = {
          model: model, max_tokens: maxTokens,
          messages: [{ role: 'user', content: [
            { type: 'text', text: prompt },
            { type: 'image_url', image_url: { url: img.dataUrl } }
          ] }]
        };
      }
      var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      var timer = ctl ? setTimeout(function () { ctl.abort(); }, 120000) : null;
      return fetch(url, { method: 'POST', headers: headersFor(protocol, key, true), body: JSON.stringify(body), signal: ctl ? ctl.signal : undefined })
        .then(function (r) {
          return r.text().then(function (text) {
            if (timer) clearTimeout(timer);
            if (!r.ok) {
              return { ok: false, status: r.status, ms: ms(), requestUrl: url, text: '', error: explainStatus(r.status, text, 'vision'), snippet: text.slice(0, 400), via: 'direct' };
            }
            var payload = null;
            try { payload = JSON.parse(text); } catch (e) {
              return { ok: false, status: r.status, ms: ms(), requestUrl: url, text: '', error: '返回的不是 JSON，可能连到了网页。', snippet: text.slice(0, 300), via: 'direct' };
            }
            var out = parseChat(payload, protocol);
            if (!out) return { ok: false, status: r.status, ms: ms(), requestUrl: url, text: '', error: '模型没返回文字内容。', snippet: text.slice(0, 300), via: 'direct' };
            return { ok: true, status: r.status, ms: ms(), requestUrl: url, text: out, error: '', snippet: '', via: 'direct' };
          });
        })
        .catch(function (e) {
          if (timer) clearTimeout(timer);
          return { ok: false, status: 0, ms: ms(), requestUrl: url, text: '', error: explainNetwork(e), snippet: '', via: 'direct' };
        });
    }

    if (ui.bridge.ok) {
      return postJSON(ui.bridge.url + '/api/vision', {
        baseUrl: base, apiKey: key, protocol: protocol, model: model,
        image: img.dataUrl, data: img.base64, mime: img.mime, prompt: prompt
      }, 120000).then(function (r) { r.via = 'bridge'; return r; })
        .catch(function () { return direct(); });
    }
    return direct();
  }

  function runVision() {
    var f = ui.mmFile;
    if (!f) return;
    var d = readDraft();
    var base = d.baseUrl || cfg.baseUrl;
    var key = d.apiKey || cfg.apiKey;
    var model = mmModelValue() || d.model || cfg.model;
    if (!base || !key) { toast('先在上面的接口配置里填地址和 Key', true); return; }
    if (!model) { toast('先指定一个能看图的模型', true); return; }

    var prompt = '请把这张图片里的内容逐条转写出来：如果是作文或手写文字，完整还原为文本，保留段落；如果是题目，抄清题干与选项。不要添加解释，只输出识别结果。';
    ui.mmBusy = true; ui.mmOut = null; refreshMM();

    visionCall(f, prompt, {
      baseUrl: base, apiKey: key,
      protocol: d.protocol || cfg.protocol || 'openai',
      model: model, maxTokens: 1500
    }).then(function (res) {
      ui.mmBusy = false;
      ui.mmOut = res;
      refreshMM();
      if (res.ok) toast('识别完成 · ' + res.ms + ' ms'); else toast('识图失败', true);
    });
  }

  // 对外：把一张图（File / blob / dataURL / {base64,dataUrl,mime}）转成文字。
  // 供写作拍照识别等页面复用，不需要先进「模型配置」的多模态页签。
  function vision(input, prompt, opts) {
    opts = opts || {};
    var prep;
    if (typeof input === 'string' && /^data:/.test(input)) {
      var b64s = input.split(',')[1] || '';
      prep = Promise.resolve({ dataUrl: input, base64: b64s, mime: (input.match(/^data:([^;]+)/) || [])[1] || 'image/jpeg', name: 'image.jpg', bytes: Math.round(b64s.length * 0.75) });
    } else if (input && (input.base64 || input.dataUrl)) {
      prep = Promise.resolve(input);
    } else {
      prep = readImage(input);
    }
    var text = String(prompt || '').trim() ||
      '请把这张图片里的文字完整转写出来，保留原有段落顺序；不要添加任何解释或评论，只输出转写结果。';

    return prep.then(function (img) {
      return visionCall(img, text, opts).then(function (r) {
        r.image = { name: img.name, bytes: img.bytes, note: img.note || '' };
        return r;
      });
    }).catch(function (e) {
      return { ok: false, status: 0, ms: 0, requestUrl: '', text: '', error: (e && e.message) || '图片读不出来', snippet: '', via: 'local', image: null };
    });
  }

  // 转写请求的公共实现：先试本地桥 /api/transcribe，失败或没有桥就走浏览器直连。
  // audio = { blob, base64, name, mime }；o = { baseUrl, apiKey, model }
  function transcribeCall(audio, o) {
    o = o || {};
    var base = normBase(o.baseUrl || cfg.baseUrl);
    var key = o.apiKey || cfg.apiKey;
    var model = o.model || audioModelName();

    function bad(msg) {
      return Promise.resolve({ ok: false, status: 0, ms: 0, requestUrl: '', text: '', error: msg, snippet: '', via: 'local' });
    }
    if (!base) return bad('还没填接口地址。先到「模型配置」里填一个。');
    if (!key) return bad('还没填 API Key。先到「模型配置」里填一个。');
    if (!audio || !audio.blob) return bad('没有可转写的录音。');

    var url = base + '/audio/transcriptions';
    var t0 = (window.performance && performance.now) ? performance.now() : Date.now();
    function ms() { return Math.round(((window.performance && performance.now) ? performance.now() : Date.now()) - t0); }

    function direct() {
      var fd = new FormData();
      fd.append('file', audio.blob, audio.name || 'audio.webm');
      fd.append('model', model);
      fd.append('response_format', 'json');
      var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      var timer = ctl ? setTimeout(function () { ctl.abort(); }, 120000) : null;
      return fetch(url, { method: 'POST', headers: headersFor('openai', key), body: fd, signal: ctl ? ctl.signal : undefined })
        .then(function (r) {
          return r.text().then(function (text) {
            if (timer) clearTimeout(timer);
            if (!r.ok) {
              return { ok: false, status: r.status, ms: ms(), requestUrl: url, text: '', error: explainStatus(r.status, text, 'audio'), snippet: text.slice(0, 400), via: 'direct' };
            }
            var out = '';
            try { var j = JSON.parse(text); out = String((j && j.text) || '').trim(); }
            catch (e) { out = text.trim(); }
            if (!out) return { ok: false, status: r.status, ms: ms(), requestUrl: url, text: '', error: '接口通了，但没返回转写文字。', snippet: text.slice(0, 300), via: 'direct' };
            return { ok: true, status: r.status, ms: ms(), requestUrl: url, text: out, error: '', snippet: '', via: 'direct' };
          });
        })
        .catch(function (e) {
          if (timer) clearTimeout(timer);
          return { ok: false, status: 0, ms: ms(), requestUrl: url, text: '', error: explainNetwork(e), snippet: '', via: 'direct' };
        });
    }

    if (ui.bridge.ok) {
      return postJSON(ui.bridge.url + '/api/transcribe', {
        baseUrl: base, apiKey: key, model: model,
        data: audio.base64, filename: audio.name || 'audio.webm', mime: audio.mime || 'audio/webm'
      }, 120000).then(function (r) { r.via = 'bridge'; return r; })
        .catch(function () { return direct(); });
    }
    return direct();
  }

  function runTranscribe() {
    var f = ui.mmFile;
    if (!f) return;
    var d = readDraft();
    var base = d.baseUrl || normBase(cfg.baseUrl);
    var key = d.apiKey || cfg.apiKey;
    var model = mmModelValue() || 'whisper-1';
    if (!base || !key) { toast('先在上面的接口配置里填地址和 Key', true); return; }

    ui.mmBusy = true; ui.mmOut = null; refreshMM();
    transcribeCall(f, { baseUrl: base, apiKey: key, model: model }).then(function (res) {
      ui.mmBusy = false;
      ui.mmOut = res;
      refreshMM();
      if (res.ok) toast('转写完成 · ' + res.ms + ' ms'); else toast('转写失败', true);
    });
  }

  // 对外：把一段录音（Blob / File / dataURL / {blob|base64}）转成文字。
  // 供写作语音输入等页面复用，不需要先进「模型配置」的语音转写页签。
  function transcribe(input, opts) {
    opts = opts || {};
    var prep;
    if (typeof input === 'string' && /^data:/.test(input)) {
      prep = fetch(input).then(function (r) { return r.blob(); }).then(function (b) {
        return dataUrlToAudio(b, input);
      });
    } else if (input && input.base64) {
      prep = Promise.resolve(input);
    } else {
      prep = readAudio(input);          // File / Blob / MediaRecorder 的 chunk
    }
    return prep
      .then(function (a) { return transcribeCall(a, opts); })
      .catch(function (e) {
        return { ok: false, status: 0, ms: 0, requestUrl: '', text: '', error: (e && e.message) || '音频读不出来', snippet: '', via: 'local' };
      });
  }

  function dataUrlToAudio(blob, dataUrl) {
    var b64 = String(dataUrl).split(',')[1] || '';
    return {
      blob: blob,
      base64: b64,
      name: 'audio.' + ((dataUrl.match(/^data:audio\/([a-z0-9]+)/i) || [])[1] || 'webm'),
      mime: (dataUrl.match(/^data:([^;,]+)/) || [])[1] || 'audio/webm',
      bytes: blob.size
    };
  }

  /* ---------------- 事件 ---------------- */

  function bind() {
    var root = ui.root;

    root.addEventListener('click', function (e) {
      var t = e.target.closest('[data-act],[data-preset],[data-model],[data-mm],[data-mm-model],[data-slot],[data-slot-del],[data-slot-del-ok],[data-slot-del-cancel],[data-slot-rename]');
      if (!t) return;

      if (t.hasAttribute('data-slot-del-cancel')) { ui.delId = ''; refreshSlots(); return; }
      if (t.hasAttribute('data-slot-del-ok')) { deleteProfile(t.getAttribute('data-slot-del-ok')); return; }
      if (t.hasAttribute('data-slot-del')) {
        if (store.profiles.length <= 1) { toast('至少要保留一套配置', true); return; }
        ui.delId = t.getAttribute('data-slot-del'); ui.renaming = '';
        refreshSlots();
        return;
      }
      if (t.hasAttribute('data-slot-rename')) {
        ui.renaming = t.getAttribute('data-slot-rename'); ui.delId = '';
        refreshSlots();
        setTimeout(function () {
          var inp = document.getElementById('bkSlotName');
          if (inp) { inp.focus(); inp.select(); }
        }, 0);
        return;
      }
      if (t.hasAttribute('data-slot')) { switchProfile(t.getAttribute('data-slot')); return; }

      if (t.hasAttribute('data-preset')) { applyPreset(t.getAttribute('data-preset')); return; }
      if (t.hasAttribute('data-mm')) {
        ui.mmTab = t.getAttribute('data-mm');
        ui.mmFile = null; ui.mmOut = null;
        document.getElementById('bkFilePick').accept = ui.mmTab === 'vision' ? 'image/*' : 'audio/*';
        refreshMM();
        return;
      }
      if (t.hasAttribute('data-mm-model')) {
        ui.mmModel[ui.mmTab] = t.getAttribute('data-mm-model');
        refreshMM();
        return;
      }
      if (t.hasAttribute('data-model')) {
        var m = t.getAttribute('data-model');
        setVal(document.getElementById('bkModel'), m);
        refreshModels(); refreshStatus();
        return;
      }

      var act = t.getAttribute('data-act');
      if (act === 'test') { runTest(); }
      else if (act === 'save') { saveCfg(); }
      else if (act === 'slot-add') { addProfile(); }
      else if (act === 'toggle-key') {
        var inp = document.getElementById('bkKey');
        ui.showKey = !ui.showKey;
        inp.type = ui.showKey ? 'text' : 'password';
        t.textContent = ui.showKey ? '隐藏' : '显示';
      }
      else if (act === 'copy-url') {
        var r = ui.result;
        if (r && r.requestUrl) {
          (navigator.clipboard ? navigator.clipboard.writeText(r.requestUrl) : Promise.reject())
            .then(function () { toast('已复制请求链接'); })
            .catch(function () { toast('浏览器不允许自动复制，手动选中吧', true); });
        }
      }
      else if (act === 'copy-path') {
        var p = ui.bridge.ok ? (ui.bridge.saveDir || '') + '/config.json' : 'localStorage:' + STORE_KEY;
        (navigator.clipboard ? navigator.clipboard.writeText(p) : Promise.reject())
          .then(function () { toast('已复制保存位置'); })
          .catch(function () { toast('浏览器不允许自动复制', true); });
      }
      else if (act === 'bridge-retry') { detectBridge(false); }
      else if (act === 'export') { exportCfg(); }
      else if (act === 'import') { document.getElementById('bkCfgPick').click(); }
      else if (act === 'clear') { clearCfg(); }
      else if (act === 'mm-pick') { document.getElementById('bkFilePick').click(); }
      else if (act === 'mm-remove') { ui.mmFile = null; refreshMM(); }
      else if (act === 'mm-clear') { ui.mmFile = null; ui.mmOut = null; refreshMM(); }
      else if (act === 'mm-run') { if (ui.mmTab === 'vision') runVision(); else runTranscribe(); }
    });

    root.addEventListener('input', function (e) {
      if (e.target.id === 'bkFilter') {
        ui.filter = e.target.value;
        var list = ui.models || [];
        var kw = ui.filter.trim().toLowerCase();
        var shown = kw ? list.filter(function (m) { return m.toLowerCase().indexOf(kw) >= 0; }) : list;
        var cur = val('bkModel');
        var box = root.querySelector('.byok-model-list');
        if (box) {
          box.innerHTML = shown.length ? shown.map(function (m) {
            return '<button class="model-row' + (m === cur ? ' on' : '') + '" data-model="' + esc(m) + '">' +
              '<span class="mr-name" title="' + esc(m) + '">' + esc(m) + '</span><span class="mr-check">✓</span></button>';
          }).join('') : '<div class="byok-empty" style="grid-column:1/-1">没有匹配的模型</div>';
        }
        return;
      }
      if (e.target.id === 'bkMmModel') {
        ui.mmModel[ui.mmTab] = e.target.value;
        return;
      }
      if (e.target.id === 'bkBase') { markPreset(); }
      refreshStatus();
    });

    root.addEventListener('change', function (e) {
      if (e.target.id === 'bkProtocol') { refreshStatus(); refreshMM(); }
    });

    root.addEventListener('keydown', function (e) {
      if (e.target.id !== 'bkSlotName') return;
      if (e.key === 'Enter') {
        e.preventDefault();
        renameProfile(e.target.getAttribute('data-slot-input'), e.target.value);
      } else if (e.key === 'Escape') {
        ui.renaming = '';
        refreshSlots();
      }
    });

    root.addEventListener('focusout', function (e) {
      if (e.target.id !== 'bkSlotName' || !ui.renaming) return;
      if (!document.body.contains(e.target)) return;   // Enter/Esc 已经重绘过
      renameProfile(e.target.getAttribute('data-slot-input'), e.target.value);
    });

    var filePick = document.getElementById('bkFilePick');
    filePick.addEventListener('change', function () {
      if (filePick.files && filePick.files[0]) pickMMFile(filePick.files[0]);
      filePick.value = '';
    });

    var cfgPick = document.getElementById('bkCfgPick');
    cfgPick.addEventListener('change', function () {
      if (cfgPick.files && cfgPick.files[0]) importCfg(cfgPick.files[0]);
      cfgPick.value = '';
    });

    var drop = root.querySelector('#byokMM');
    ['dragover', 'dragenter'].forEach(function (ev) {
      drop.addEventListener(ev, function (e) { e.preventDefault(); var z = drop.querySelector('.byok-drop'); if (z) z.classList.add('over'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      drop.addEventListener(ev, function (e) { e.preventDefault(); var z = drop.querySelector('.byok-drop'); if (z) z.classList.remove('over'); });
    });
    drop.addEventListener('drop', function (e) {
      var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) pickMMFile(f);
    });
  }

  /* ---------------- 从本地桥读回磁盘配置 ---------------- */

  function loadFromBridge() {
    if (!ui.bridge.ok) return Promise.resolve();
    return fetch(ui.bridge.url + '/api/config').then(function (r) { return r.json(); }).then(function (j) {
      if (!j || !j.exists || !j.config) return;
      var c = j.config;
      ui.savePath = j.path || '';

      // 本机已有可用配置时以本机为准，避免把用户刚改的冲掉
      var localReady = store.profiles.some(function (p) { return p.baseUrl && p.apiKey; });
      if (localReady) { refreshSaved(); return; }

      if (Array.isArray(c.profiles) && c.profiles.length) {
        store.profiles = c.profiles.map(function (p, i) {
          var q = normProfile(p);
          if (!q.name) q.name = '模块' + cnNum(i + 1);
          return q;
        });
        store.activeId = (c.activeId && profileById(c.activeId)) ? c.activeId : store.profiles[0].id;
        cfg = activeProfile();
        persistStore();
        fillForm(cfg, null);
        resetViewState();
        repaint();
        toast('已从本地桥读回 ' + store.profiles.length + ' 套配置');
        return;
      }

      if (!c.baseUrl || !c.apiKey) return;
      // 旧版单文件配置：填进当前这套
      cfg.baseUrl = normBase(c.baseUrl) || '';
      cfg.apiKey = c.apiKey || '';
      cfg.protocol = c.protocol === 'anthropic' ? 'anthropic' : 'openai';
      cfg.model = c.model || '';
      cfg.models = Array.isArray(c.models) ? c.models : [];
      cfg.multimodal = c.multimodal || cfg.multimodal;
      cfg.lastTest = c.lastTest || null;
      cfg.savedAt = c.savedAtUnix ? c.savedAtUnix * 1000 : Date.now();
      persistStore();
      fillForm(cfg, null);
      repaint();
      toast('已从本地桥读回配置');
    }).catch(function () { /* 读不到就继续用本机配置 */ });
  }

  /* ---------------- 对外 ---------------- */

  function mount(el) {
    if (!el) return;
    el.innerHTML = skeleton();
    ui.root = el.querySelector('.byok');
    fillForm(cfg, drafts[cfg.id]);
    bind();
    refreshSlots(); syncFormTitle(); paintFooter();
    refreshStatus(); refreshResult(); refreshModels(); refreshMM(); refreshSaved(); refreshBridgeLine();
    detectBridge(true).then(loadFromBridge);
  }

  function paintFooter() {
    var el = document.getElementById('byokFoot');
    if (!el) return;
    if (cfg.baseUrl && cfg.apiKey) {
      el.innerHTML = '<span style="color:var(--good)">●</span> ' + esc(cfg.name) + ' · ' + esc(cfg.model || '已配置模型') +
        '<div style="color:var(--muted);font-size:10.5px;margin-top:2px">BYOK · 共 ' + store.profiles.length + ' 套配置，点这里切换</div>';
    } else {
      el.innerHTML = '<span style="color:#c9c4b8">●</span> 未配置模型<div style="color:var(--muted);font-size:10.5px;margin-top:2px">写作点评需要先接入 Key</div>';
    }
  }

  window.BYOK = {
    mount: mount,
    paintFooter: paintFooter,
    chat: chat,
    vision: vision,
    transcribe: transcribe,
    readImage: readImage,
    readAudio: readAudio,
    audioModel: function () { return audioModelName(); },
    ready: function () { return !!(cfg.baseUrl && cfg.apiKey && cfg.model); },
    model: function () { return cfg.model || ''; },
    visionModel: function () { return visionModelName(); },
    config: function () { return JSON.parse(JSON.stringify(cfg)); },
    profiles: function () {
      return store.profiles.map(function (p) {
        return { id: p.id, name: p.name, model: p.model, baseUrl: p.baseUrl, hasKey: !!p.apiKey, active: p.id === store.activeId };
      });
    },
    active: function () { return cfg.name; },
    switchTo: switchProfile,
    test: runTest,
    detectBridge: detectBridge
  };
})();
