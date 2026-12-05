/* ================= BYOK 学习沙盒 · 前端 =================
 * 页面只做三件事：收集配置、调用本地服务、把结果画出来。
 * 真正的请求转发与落盘在 server.py，浏览器不直接碰第三方接口，也不碰 D 盘。
 */

(function () {
  'use strict';

  var PRESETS = [
    { id: 'deepseek', name: 'DeepSeek', base: 'https://api.deepseek.com/v1', proto: 'openai' },
    { id: 'openai', name: 'OpenAI', base: 'https://api.openai.com/v1', proto: 'openai' },
    { id: 'kimi', name: 'Kimi', base: 'https://api.moonshot.cn/v1', proto: 'openai' },
    { id: 'qwen', name: '通义千问', base: 'https://dashscope.aliyuncs.com/compatible-mode/v1', proto: 'openai' },
    { id: 'glm', name: '智谱 GLM', base: 'https://open.bigmodel.cn/api/paas/v4', proto: 'openai' },
    { id: 'claude', name: 'Claude', base: 'https://api.anthropic.com/v1', proto: 'anthropic' },
    { id: 'custom', name: '自定义 / 中转', base: '', proto: 'openai' }
  ];

  var state = {
    provider: '',
    baseUrl: '',
    apiKey: '',
    protocol: 'openai',
    model: '',
    models: [],
    test: null,          // 最近一次测试结果
    filter: '',
    showKey: false,
    testing: false,
    saved: null,         // 最近一次落盘信息
    dirty: false,
    mm: {
      cap: 'vision',              // vision | audio
      separate: false,            // 是否走独立的多模态接口
      baseUrl: '',
      apiKey: '',
      protocol: 'openai',
      models: { vision: '', audio: '' },
      lang: '',
      image: null,                // {name, mime, size, data(base64)}
      audio: null,
      prompt: '请描述这张图片，并指出其中的关键信息。',
      busy: false,
      result: null
    }
  };

  var VISION_RE = /(gpt-4o|gpt-4\.1|gpt-4-vision|gpt-5|o3|o4|claude-3|claude-4|claude-sonnet|qwen.*vl|qwen-vl|glm-4v|glm-4\.5v|gemini|internvl|llava|pixtral|vision|-vl-|vl-|step-1v|yi-vision|kimi.*vl|doubao.*vision)/i;
  var AUDIO_RE = /(whisper|asr|transcri|paraformer|sensevoice|speech|audio)/i;

  var $ = function (id) { return document.getElementById(id); };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ---------------- 提示 ---------------- */

  var toastTimer = null;
  function toast(msg, bad) {
    var el = $('toast');
    el.textContent = msg;
    el.className = 'toast show' + (bad ? ' bad' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.className = 'toast'; }, 2600);
  }

  /* ---------------- 渲染：服务商 ---------------- */

  function renderPresets() {
    $('presets').innerHTML = PRESETS.map(function (p) {
      return '<button class="chip' + (state.provider === p.id ? ' on' : '') +
        '" data-preset="' + p.id + '" type="button">' + esc(p.name) + '</button>';
    }).join('');
  }

  /* ---------------- 渲染：状态条 ---------------- */

  function renderStatus() {
    var bar = $('statusbar');
    var title = $('sbTitle');
    var sub = $('sbSub');
    var t = state.test;

    if (state.testing) {
      bar.dataset.state = 'testing';
      title.textContent = '正在连接…';
      sub.innerHTML = '向接口请求模型列表，最多等 20 秒。';
    } else if (t && t.ok && t.status === 200) {
      bar.dataset.state = 'ok';
      title.textContent = '连接正常';
      sub.innerHTML = '返回 HTTP 200 · ' +
        (t.modelCount ? '拿到 <b>' + t.modelCount + ' 个模型</b>' : '接口可达但没给模型列表') +
        (t.ms ? ' · <b>' + t.ms + ' ms</b>' : '') +
        (state.model ? ' · 当前模型 <b>' + esc(state.model) + '</b>' : '');
    } else if (t && !t.ok) {
      bar.dataset.state = 'fail';
      title.textContent = '连接失败';
      sub.innerHTML = esc(t.error || '请求未通过，看看下方状态码。');
    } else if (state.apiKey) {
      bar.dataset.state = 'idle';
      title.textContent = '配置已填，尚未验证';
      sub.innerHTML = '点「测试连接」，确认真实能不能通。' +
        (state.dirty ? ' <span style="color:#a16207">· 有未保存的修改</span>' : '');
    } else {
      bar.dataset.state = 'idle';
      title.textContent = '尚未连接';
      sub.textContent = '填入接口地址与 API Key，点「测试连接」验证并拉取模型列表。';
    }

    var btnTest = $('btnTest');
    btnTest.disabled = state.testing;
    btnTest.textContent = state.testing ? '连接中…' : '测试连接';
    $('btnSave').disabled = state.testing;
  }

  /* ---------------- 渲染：结果面板 ---------------- */

  function pill(code) {
    if (!state.test) return '<span class="pill pill-idle">未测试</span>';
    if (code === 200) return '<span class="pill pill-ok">HTTP 200</span>';
    if (!code) return '<span class="pill pill-warn">未连上</span>';
    return '<span class="pill pill-bad">HTTP ' + code + '</span>';
  }

  function renderResult() {
    var t = state.test;

    $('resUrl').innerHTML = (t && t.requestUrl ? esc(t.requestUrl) : '—') +
      '<button class="mini" id="btnCopy" type="button">复制</button>';

    $('resStatus').innerHTML = pill(t ? t.status : null);
    $('resMs').textContent = t && t.ms ? t.ms + ' ms' : '—';
    $('resCount').textContent = t ? (t.models && t.models.length ? t.modelCount + ' 个' : '—') : '—';

    var msg = $('resMsg');
    if (!t) {
      msg.className = 'muted';
      msg.textContent = '点「测试连接」后显示接口的真实反馈。';
    } else if (t.ok && t.status === 200) {
      msg.className = '';
      msg.textContent = t.error || '地址与密钥都有效，下面就是该账号可用的模型。';
    } else {
      msg.className = '';
      msg.style.color = 'var(--bad)';
      msg.textContent = t.error || '请求未通过。';
    }
    if (t && (t.ok && t.status === 200)) msg.style.color = '';

    var wrap = $('resSnippetWrap');
    if (t && t.snippet) {
      wrap.hidden = false;
      $('resSnippet').textContent = t.snippet;
    } else {
      wrap.hidden = true;
      $('resSnippet').textContent = '';
    }
  }

  /* ---------------- 渲染：模型列表 ---------------- */

  function renderModels() {
    var grid = $('modelGrid');
    var count = $('modelCount');
    var f = state.filter.trim().toLowerCase();
    var list = state.models || [];

    if (!list.length) {
      count.innerHTML = '';
      var hint;
      if (state.test && state.test.status === 200) {
        hint = '接口通了，但没返回模型：可以在「默认模型」里手填，例如 <b>deepseek-chat</b>。';
      } else if (state.test && !state.test.ok) {
        hint = '连接没通过，先按上面的状态码修正地址或 Key，再测一次。';
      } else {
        hint = '还没有模型列表。填好地址和 Key，点「测试连接」自动拉取。';
      }
      grid.innerHTML = '<div class="empty">' + hint + '</div>';
      return;
    }

    var shown = f ? list.filter(function (m) { return m.toLowerCase().indexOf(f) >= 0; }) : list;
    count.innerHTML = '<b>' + list.length + '</b> 个' + (f ? ' · 显示 ' + shown.length : '');

    if (!shown.length) {
      grid.innerHTML = '<div class="empty">没有匹配「' + esc(state.filter) + '」的模型。</div>';
      return;
    }

    grid.innerHTML = '<div class="model-grid">' + shown.map(function (m) {
      var on = state.model === m;
      return '<div class="model' + (on ? ' on' : '') + '" data-model="' + esc(m) + '" title="' + esc(m) + '">' +
        '<i class="tick">' + (on ? '✓' : '') + '</i><span>' + esc(m) + '</span></div>';
    }).join('') + '</div>';
  }

  /* ---------------- 渲染：已保存 ---------------- */

  function renderSaved() {
    var card = $('savedCard');
    if (!state.saved) { card.hidden = true; return; }
    var s = state.saved;
    var cfg = s.config || {};
    card.hidden = false;
    $('savedTime').textContent = s.savedAt || '';
    $('savedPath').textContent = s.path || '';
    $('savedSize').textContent = s.bytes ? s.bytes + ' 字节' : '—';
    $('savedBackup').textContent = s.backupPath || '（首次保存，暂无备份）';

    var mm = cfg.multimodal || null;
    var preview = {
      savedAt: cfg.savedAt,
      baseUrl: cfg.baseUrl,
      apiKey: maskKey(cfg.apiKey),
      protocol: cfg.protocol,
      model: cfg.model,
      modelCount: cfg.modelCount,
      multimodal: mm ? {
        separate: mm.separate,
        baseUrl: mm.baseUrl || '（跟随主配置）',
        apiKey: mm.apiKey ? maskKey(mm.apiKey) : '（沿用主配置）',
        protocol: mm.protocol,
        visionModel: mm.visionModel,
        audioModel: mm.audioModel,
        language: mm.language
      } : null,
      lastTest: cfg.lastTest,
      notice: cfg.notice
    };
    $('savedPreview').textContent = JSON.stringify(preview, null, 2);
  }

  function maskKey(k) {
    k = String(k || '');
    if (k.length <= 10) return k ? '••••' : '';
    return k.slice(0, 4) + '••••••' + k.slice(-4);
  }

  /* ---------------- 渲染：多模态 ---------------- */

  function setVal(el, v) {
    if (!el) return;
    if (el.value !== v) el.value = v;
  }

  function mmBase() {
    var m = state.mm;
    var useOwn = m.separate && m.baseUrl.trim();
    return {
      baseUrl: useOwn ? m.baseUrl.trim() : state.baseUrl.trim(),
      apiKey: (m.separate && m.apiKey.trim()) ? m.apiKey.trim() : state.apiKey.trim(),
      protocol: m.protocol
    };
  }

  function renderMM() {
    var m = state.mm;
    var pill = $('mmState');
    if (m.busy) { pill.className = 'state-pill busy'; pill.textContent = '调用中'; }
    else if (m.result && m.result.ok) { pill.className = 'state-pill ok'; pill.textContent = '已跑通'; }
    else if (m.result && !m.result.ok) { pill.className = 'state-pill bad'; pill.textContent = '调用失败'; }
    else if (m.models.vision || m.models.audio) { pill.className = 'state-pill'; pill.textContent = '已填模型'; }
    else { pill.className = 'state-pill'; pill.textContent = '未配置'; }

    Array.prototype.forEach.call(document.querySelectorAll('.seg-btn'), function (b) {
      b.classList.toggle('on', b.dataset.cap === m.cap);
    });

    $('mmVisionPane').hidden = m.cap !== 'vision';
    $('mmAudioPane').hidden = m.cap !== 'audio';
    $('mmLead').innerHTML = m.cap === 'vision'
      ? '图片走聊天接口：把图片以 base64 内联进消息（OpenAI 的 <code>image_url</code>、Anthropic 的 <code>image</code> block），' +
        '模型直接看图作答。所以这里必须填一个多模态模型。'
      : '语音走独立接口：把音频文件以 <code>multipart/form-data</code> 上传到 <code>/audio/transcriptions</code>，' +
        '拿回纯文本。聊天模型不能直接听音频，得用 Whisper 这类转写模型。';

    $('mmAlt').hidden = !m.separate;
    $('mmSeparate').checked = !!m.separate;
    setVal($('mmBase'), m.baseUrl);
    setVal($('mmKey'), m.apiKey);
    setVal($('mmVisionModel'), m.models.vision);
    setVal($('mmAudioModel'), m.models.audio);
    setVal($('mmLang'), m.lang);
    setVal($('mmPrompt'), m.prompt);
    $('mmProtocol').value = m.protocol;

    renderMMSugg();
    renderMMMedia();
    renderMMResult();

    $('mmRunVision').disabled = m.busy;
    $('mmRunAudio').disabled = m.busy;
    $('mmRunVision').textContent = (m.busy && m.cap === 'vision') ? '发送中…' : '发送并理解图片';
    $('mmRunAudio').textContent = (m.busy && m.cap === 'audio') ? '转写中…' : '转写为文字';
  }

  function renderMMSugg() {
    var m = state.mm;
    var pool = state.models || [];
    var box = $('mmVisionSugg');
    var box2 = $('mmAudioSugg');

    if (m.cap === 'vision') {
      var vis = pool.filter(function (x) { return VISION_RE.test(x); }).slice(0, 6);
      box.innerHTML = vis.length
        ? '<span class="sugg-label">列表里看起来能看图的模型：</span>' + vis.map(function (x) {
            return '<button class="sugg-chip" type="button" data-mm-model="' + esc(x) + '">' + esc(x) + '</button>';
          }).join('')
        : '<span class="sugg-label">模型列表里没识别到视觉模型，先手动填写；不确定就先测试连接拉一次列表。</span>';
    }
    if (m.cap === 'audio') {
      var au = pool.filter(function (x) { return AUDIO_RE.test(x); }).slice(0, 6);
      box2.innerHTML = au.length
        ? '<span class="sugg-label">列表里的音频模型：</span>' + au.map(function (x) {
            return '<button class="sugg-chip" type="button" data-mm-model="' + esc(x) + '">' + esc(x) + '</button>';
          }).join('')
        : '<span class="sugg-label">音频模型通常不在 <code>/models</code> 里，直接填 <b>whisper-1</b> 就行。</span>';
    }
  }

  function humanSize(n) {
    if (!n) return '';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
    return (n / 1024 / 1024).toFixed(2) + ' MB';
  }

  function renderMMMedia() {
    var m = state.mm;

    var imgIdle = $('mmImageIdle'), imgPrev = $('mmImagePreview');
    if (m.image) {
      imgIdle.hidden = true; imgPrev.hidden = false;
      $('mmImageThumb').src = 'data:' + m.image.mime + ';base64,' + m.image.data;
      $('mmImageName').textContent = m.image.name;
      $('mmImageSize').textContent = m.image.mime + ' · ' + humanSize(m.image.size);
    } else {
      imgIdle.hidden = false; imgPrev.hidden = true;
      $('mmImageThumb').removeAttribute('src');
    }

    var auIdle = $('mmAudioIdle'), auPrev = $('mmAudioPreview');
    if (m.audio) {
      auIdle.hidden = true; auPrev.hidden = false;
      $('mmAudioName').textContent = m.audio.name;
      $('mmAudioSize').textContent = m.audio.mime + ' · ' + humanSize(m.audio.size);
    } else {
      auIdle.hidden = false; auPrev.hidden = true;
    }
  }

  function renderMMResult() {
    var box = $('mmResult');
    var banner = $('mmBanner');
    var r = state.mm.result;

    if (!r) {
      box.hidden = true;
      banner.hidden = true;
      return;
    }

    if (r.ok) {
      box.hidden = false;
      $('mmMeta').innerHTML = '<span class="pill pill-ok">HTTP ' + r.status + '</span>' +
        '<span>' + (r.ms ? r.ms + ' ms' : '') + '</span>' +
        '<span class="mono">' + esc(r.requestUrl) + '</span>';
      $('mmText').textContent = r.text;
      $('mmText').style.color = '';
      banner.hidden = false;
      banner.className = 'banner';
      banner.textContent = '调用成功，返回 ' + r.text.length + ' 个字符。';
    } else {
      box.hidden = false;
      $('mmMeta').innerHTML = '<span class="pill ' + (r.status ? 'pill-bad' : 'pill-warn') + '">' +
        (r.status ? 'HTTP ' + r.status : '未连上') + '</span>' +
        (r.ms ? '<span>' + r.ms + ' ms</span>' : '') +
        (r.requestUrl ? '<span class="mono">' + esc(r.requestUrl) + '</span>' : '');
      $('mmText').textContent = r.error || '请求失败。';
      $('mmText').style.color = 'var(--bad)';
      banner.hidden = false;
      banner.className = 'banner bad';
      banner.textContent = r.error || '请求失败。';
    }
  }

  function renderAll() {
    renderPresets();
    renderStatus();
    renderResult();
    renderModels();
    renderMM();
    renderSaved();
  }

  /* ---------------- 表单 ---------------- */

  function syncForm() {
    $('baseUrl').value = state.baseUrl;
    $('apiKey').value = state.apiKey;
    $('apiKey').type = state.showKey ? 'text' : 'password';
    $('btnEye').textContent = state.showKey ? '隐藏' : '显示';
    $('protocol').value = state.protocol;
    $('model').value = state.model;
  }

  function applyPreset(id) {
    var p = PRESETS.filter(function (x) { return x.id === id; })[0];
    if (!p) return;
    state.provider = p.id;
    state.protocol = p.proto;
    if (p.base) {
      state.baseUrl = p.base;
      state.model = '';
      state.models = [];
      state.test = null;
      state.dirty = true;
      syncForm();
      renderAll();
      toast('已填入 ' + p.name + ' 的接口地址');
    } else {
      state.baseUrl = '';
      syncForm();
      renderAll();
      $('baseUrl').focus();
    }
  }

  function pickModel(id) {
    state.model = id;
    state.dirty = true;
    $('model').value = id;
    renderModels();
    renderStatus();
    toast('默认模型：' + id);
  }

  /* ---------------- 多模态：选文件与调用 ---------------- */

  function setCap(cap) {
    state.mm.cap = cap;
    state.mm.result = null;
    renderMM();
  }

  function readMedia(file, kind) {
    if (!file) return;
    var isImage = kind === 'image';
    var limit = isImage ? 8 * 1024 * 1024 : 25 * 1024 * 1024;

    if (file.size > limit) {
      toast('文件太大（' + humanSize(file.size) + '），上限 ' + (isImage ? '8MB' : '25MB'), true);
      return;
    }
    if (isImage && !/^image\//.test(file.type)) {
      toast('这不是图片文件', true);
      return;
    }
    if (!isImage && !/^(audio|video)\//.test(file.type) && !/\.(mp3|wav|m4a|aac|ogg|webm|flac|amr)$/i.test(file.name)) {
      toast('这不是音频文件', true);
      return;
    }

    var reader = new FileReader();
    reader.onload = function () {
      var dataUrl = String(reader.result || '');
      var comma = dataUrl.indexOf(',');
      if (comma < 0) { toast('文件读取失败', true); return; }
      var meta = {
        name: file.name,
        mime: file.type || (isImage ? 'image/png' : 'audio/mpeg'),
        size: file.size,
        data: dataUrl.slice(comma + 1)
      };
      if (isImage) state.mm.image = meta; else state.mm.audio = meta;
      state.mm.result = null;
      renderMM();
      toast(isImage ? '图片已就绪' : '音频已就绪');
    };
    reader.onerror = function () { toast('文件读取失败', true); };
    reader.readAsDataURL(file);
  }

  function runVision() {
    var m = state.mm;
    if (m.busy) return;
    var endpoint = mmBase();
    if (!endpoint.baseUrl) { toast('还没填接口地址', true); return; }
    if (!endpoint.apiKey) { toast('还没填 API Key', true); return; }
    if (!m.models.vision.trim()) { toast('先填视觉模型，例如 gpt-4o', true); $('mmVisionModel').focus(); return; }
    if (!m.image) { toast('先选一张图片', true); return; }

    m.busy = true;
    m.result = null;
    renderMM();

    post('/api/vision', {
      baseUrl: endpoint.baseUrl,
      apiKey: endpoint.apiKey,
      protocol: endpoint.protocol,
      model: m.models.vision.trim(),
      prompt: m.prompt,
      mime: m.image.mime,
      data: m.image.data
    }).then(function (res) {
      m.busy = false;
      m.result = res;
      renderMM();
      toast(res.ok ? '图片理解完成' : '调用失败', !res.ok);
    }).catch(function (err) {
      m.busy = false;
      m.result = { ok: false, status: 0, ms: 0, requestUrl: '', text: '',
        error: '本地服务异常：' + err.message + '。确认 server.py 还在运行。' };
      renderMM();
      toast('本地服务异常', true);
    });
  }

  function runAudio() {
    var m = state.mm;
    if (m.busy) return;
    var endpoint = mmBase();
    if (!endpoint.baseUrl) { toast('还没填接口地址', true); return; }
    if (!endpoint.apiKey) { toast('还没填 API Key', true); return; }
    if (!m.models.audio.trim()) { toast('先填转写模型，例如 whisper-1', true); $('mmAudioModel').focus(); return; }
    if (!m.audio) { toast('先选一段音频', true); return; }

    m.busy = true;
    m.result = null;
    renderMM();

    post('/api/transcribe', {
      baseUrl: endpoint.baseUrl,
      apiKey: endpoint.apiKey,
      model: m.models.audio.trim(),
      language: m.lang.trim(),
      filename: m.audio.name,
      mime: m.audio.mime,
      data: m.audio.data
    }).then(function (res) {
      m.busy = false;
      m.result = res;
      renderMM();
      toast(res.ok ? '转写完成' : '转写失败', !res.ok);
    }).catch(function (err) {
      m.busy = false;
      m.result = { ok: false, status: 0, ms: 0, requestUrl: '', text: '',
        error: '本地服务异常：' + err.message + '。确认 server.py 还在运行。' };
      renderMM();
      toast('本地服务异常', true);
    });
  }

  /* ---------------- 调后端 ---------------- */

  function post(url, body) {
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    }).then(function (r) {
      return r.json().then(function (j) {
        if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
        return j;
      });
    });
  }

  function runTest() {
    if (state.testing) return;
    if (!state.baseUrl.trim()) { toast('先填接口地址', true); $('baseUrl').focus(); return; }
    if (!state.apiKey.trim()) { toast('先填 API Key', true); $('apiKey').focus(); return; }

    state.testing = true;
    state.test = null;
    state.models = [];
    renderStatus();
    renderResult();
    renderModels();

    post('/api/test', {
      baseUrl: state.baseUrl.trim(),
      apiKey: state.apiKey.trim(),
      protocol: state.protocol
    }).then(function (res) {
      state.testing = false;
      state.test = res;
      state.models = res.models || [];
      if (res.ok && res.status === 200 && !state.model && state.models.length) {
        state.model = pickDefault(state.models);
        $('model').value = state.model;
      }
      renderAll();
      toast(res.ok ? ('连接成功 · ' + res.modelCount + ' 个模型') :
        (res.status ? '连接失败 · HTTP ' + res.status : '连接失败'), !res.ok);
    }).catch(function (err) {
      state.testing = false;
      state.test = { ok: false, status: 0, ms: 0, requestUrl: '', models: [], modelCount: 0,
        error: '本地服务没响应：' + err.message + '。确认 server.py 还在运行。', snippet: '' };
      renderAll();
      toast('本地服务异常', true);
    });
  }

  function pickDefault(ids) {
    var bad = /(embed|whisper|tts|dall-e|image|audio|rerank|moderation|video)/i;
    var cands = ids.filter(function (i) { return !bad.test(i); });
    var pref = cands.filter(function (i) {
      return /(chat|instruct|deepseek|qwen|glm|claude|gpt-4|moonshot)/i.test(i);
    });
    pref.sort(function (a, b) { return a.length - b.length; });
    return pref[0] || cands[0] || ids[0] || '';
  }

  function saveConfig() {
    if (!state.baseUrl.trim()) { toast('先填接口地址', true); return; }
    if (!state.apiKey.trim()) { toast('先填 API Key', true); return; }

    post('/api/save', {
      baseUrl: state.baseUrl.trim(),
      apiKey: state.apiKey.trim(),
      protocol: state.protocol,
      model: state.model,
      models: state.models,
      multimodal: {
        separate: state.mm.separate,
        baseUrl: state.mm.baseUrl.trim(),
        apiKey: state.mm.apiKey.trim(),
        protocol: state.mm.protocol,
        visionModel: state.mm.models.vision.trim(),
        audioModel: state.mm.models.audio.trim(),
        language: state.mm.lang.trim()
      },
      lastTest: state.test ? {
        ok: !!state.test.ok,
        status: state.test.status,
        ms: state.test.ms,
        at: new Date().toLocaleString('zh-CN')
      } : null
    }).then(function (res) {
      state.saved = res;
      state.dirty = false;
      renderSaved();
      renderStatus();
      toast('已写入 ' + res.path);
      $('savedCard').scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (!state.test) toast('已保存，但还没测试过连通性', true);
    }).catch(function (err) {
      toast('保存失败：' + err.message, true);
    });
  }

  function applyConfig(c) {
    state.baseUrl = c.baseUrl || '';
    state.apiKey = c.apiKey || '';
    state.protocol = c.protocol || 'openai';
    state.model = c.model || '';
    state.models = c.models || [];
    state.test = null;
    state.dirty = false;

    var mm = c.multimodal || {};
    state.mm.separate = !!mm.separate;
    state.mm.baseUrl = mm.baseUrl || '';
    state.mm.apiKey = mm.apiKey || '';
    state.mm.protocol = mm.protocol || 'openai';
    state.mm.models.vision = mm.visionModel || '';
    state.mm.models.audio = mm.audioModel || '';
    state.mm.lang = mm.language || '';
    state.mm.result = null;

    syncForm();
    renderAll();
  }

  function loadSaved() {
    fetch('/api/config').then(function (r) { return r.json(); }).then(function (res) {
      if (!res.exists || !res.config) { toast('D 盘还没有保存过配置', true); return; }
      applyConfig(res.config);
      toast('已读回 ' + res.path);
    }).catch(function (err) {
      toast('读取失败：' + err.message, true);
    });
  }

  function clearSaved() {
    if (!confirm('删除 D:\\BYOK 下已保存的配置？文件里的 API Key 也会一并删掉。')) return;
    post('/api/clear', {}).then(function (res) {
      state.saved = null;
      renderSaved();
      toast(res.removed.length ? '已删除配置文件' : '本来就没有配置文件');
    }).catch(function (err) {
      toast('删除失败：' + err.message, true);
    });
  }

  function copyUrl() {
    var t = state.test;
    if (!t || !t.requestUrl) { toast('还没测试过，没有可复制的链接', true); return; }
    var text = t.requestUrl;
    var done = function () { toast('已复制请求链接'); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { toast('复制失败，请手动选中', true); });
    } else {
      var ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); done(); } catch (e) { toast('复制失败', true); }
      document.body.removeChild(ta);
    }
  }

  /* ---------------- 事件 ---------------- */

  function bind() {
    document.addEventListener('click', function (e) {
      var t = e.target;
      if (!t || !t.closest) return;

      var chip = t.closest('[data-preset]');
      if (chip) { applyPreset(chip.dataset.preset); return; }

      var item = t.closest('.model');
      if (item) { pickModel(item.dataset.model); return; }

      var mmChip = t.closest('[data-mm-model]');
      if (mmChip) {
        var cap = state.mm.cap;
        state.mm.models[cap] = mmChip.dataset.mmModel;
        renderMM();
        toast((cap === 'vision' ? '视觉模型：' : '转写模型：') + mmChip.dataset.mmModel);
        return;
      }

      if (t.id === 'btnCopy') { copyUrl(); return; }
    });

    $('baseUrl').addEventListener('input', function (e) {
      state.baseUrl = e.target.value;
      state.provider = '';
      state.dirty = true;
      renderPresets();
      renderStatus();
    });

    $('apiKey').addEventListener('input', function (e) {
      state.apiKey = e.target.value;
      state.dirty = true;
      renderStatus();
    });

    $('model').addEventListener('input', function (e) {
      state.model = e.target.value;
      state.dirty = true;
      renderModels();
      renderStatus();
    });

    $('protocol').addEventListener('change', function (e) {
      state.protocol = e.target.value;
      state.dirty = true;
    });

    $('modelSearch').addEventListener('input', function (e) {
      state.filter = e.target.value;
      renderModels();
    });

    $('btnEye').addEventListener('click', function () {
      state.showKey = !state.showKey;
      $('apiKey').type = state.showKey ? 'text' : 'password';
      $('btnEye').textContent = state.showKey ? '隐藏' : '显示';
    });

    $('btnTest').addEventListener('click', runTest);
    $('btnSave').addEventListener('click', saveConfig);
    $('btnLoad').addEventListener('click', loadSaved);
    $('btnClear').addEventListener('click', clearSaved);

    ['baseUrl', 'apiKey'].forEach(function (id) {
      $(id).addEventListener('keydown', function (e) {
        if (e.key === 'Enter') runTest();
      });
    });

    document.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); saveConfig(); }
    });

    /* ---- 多模态 ---- */

    Array.prototype.forEach.call(document.querySelectorAll('.seg-btn'), function (b) {
      b.addEventListener('click', function () { setCap(b.dataset.cap); });
    });

    $('mmSeparate').addEventListener('change', function (e) {
      state.mm.separate = e.target.checked;
      renderMM();
    });

    $('mmBase').addEventListener('input', function (e) { state.mm.baseUrl = e.target.value; });
    $('mmKey').addEventListener('input', function (e) { state.mm.apiKey = e.target.value; });
    $('mmLang').addEventListener('input', function (e) { state.mm.lang = e.target.value; });
    $('mmPrompt').addEventListener('input', function (e) { state.mm.prompt = e.target.value; });
    $('mmProtocol').addEventListener('change', function (e) { state.mm.protocol = e.target.value; });
    $('mmVisionModel').addEventListener('input', function (e) { state.mm.models.vision = e.target.value; });
    $('mmAudioModel').addEventListener('input', function (e) { state.mm.models.audio = e.target.value; });

    $('mmFileImage').addEventListener('change', function (e) {
      readMedia(e.target.files && e.target.files[0], 'image');
      e.target.value = '';
    });
    $('mmFileAudio').addEventListener('change', function (e) {
      readMedia(e.target.files && e.target.files[0], 'audio');
      e.target.value = '';
    });

    wireDrop('mmDropImage', 'mmFileImage', 'image');
    wireDrop('mmDropAudio', 'mmFileAudio', 'audio');

    $('mmImageClear').addEventListener('click', function (e) {
      e.stopPropagation();
      state.mm.image = null;
      state.mm.result = null;
      renderMM();
    });
    $('mmAudioClear').addEventListener('click', function (e) {
      e.stopPropagation();
      state.mm.audio = null;
      state.mm.result = null;
      renderMM();
    });

    $('mmRunVision').addEventListener('click', runVision);
    $('mmRunAudio').addEventListener('click', runAudio);
  }

  function wireDrop(zoneId, inputId, kind) {
    var zone = $(zoneId);
    var input = $(inputId);
    if (!zone || !input) return;

    zone.addEventListener('click', function (e) {
      if (e.target === input) return;            // 避免 input.click() 冒泡后无限递归
      if (e.target.closest('.mini')) return;
      input.click();
    });

    ['dragenter', 'dragover'].forEach(function (ev) {
      zone.addEventListener(ev, function (e) {
        e.preventDefault();
        e.stopPropagation();
        zone.classList.add('over');
      });
    });
    ['dragleave', 'dragend'].forEach(function (ev) {
      zone.addEventListener(ev, function (e) {
        e.preventDefault();
        zone.classList.remove('over');
      });
    });
    zone.addEventListener('drop', function (e) {
      e.preventDefault();
      e.stopPropagation();
      zone.classList.remove('over');
      var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      readMedia(f, kind);
    });
  }

  /* ---------------- 启动 ---------------- */

  bind();
  renderAll();


  // 打开页面时，如果 D 盘已有配置就自动带出
  fetch('/api/config').then(function (r) { return r.json(); }).then(function (res) {
    if (!res.exists || !res.config) return;
    applyConfig(res.config);
    toast('已自动带出上次保存的配置');
  }).catch(function () { /* 首次打开，忽略 */ });

})();
