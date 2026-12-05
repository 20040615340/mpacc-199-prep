/* ============================================================
   pet.js — 漂浮宠物 · 成长系统
   ------------------------------------------------------------
   能力：
     1. 页面右下角漂浮，可自由拖动，位置会记住
     2. 三种基础形象：兔子 / 狮子 / 狼（矢量绘制）
     3. 上传照片 → 提取毛色 + 识别耳型 → 生成同款宠物
     4. 按学习行为积累经验，逐级长大
     5. 情绪表达：开心 / 兴奋 / 饿了 / 困了 / 失落 / 得意
     6. 每天签到领 1 积分，花 1 积分喂食 → 心情愉悦度；
        宠物成年后，积分可以直接换好心情（不再长身体）

   对外接口：window.Pet
     Pet.exp(n, why)   —— 学习行为加经验（供主程序调用）
     Pet.sign()        —— 今日签到（已签到返回 false）
     Pet.feed()        —— 花 1 积分喂一次（成年后为「加餐」）
     Pet.coins()       —— { coins, joy, signToday, feedLeft }
     Pet.state()       —— 读当前宠物状态
     Pet.open()/close()
     Pet.say(text)
     Pet.reset()
   ============================================================ */
(function () {
  'use strict';

  var KEY = 'opc199_pet_v1';

  /* ================= 形象定义 ================= */

  var KINDS = {
    rabbit: { label: '兔子', defName: '团子', main: '#FFFCF6', accent: '#FFB6BD', line: '#463651' },
    lion:   { label: '狮子', defName: '阿鬃', main: '#FFD79B', accent: '#FFF3DC', line: '#463651', mane: '#EE8A3E' },
    wolf:   { label: '狼',   defName: '灰尾', main: '#A7B7CE', accent: '#E4EDF9', line: '#463651' }
  };

  var LEVELS = [
    { lv: 1, min: 0,   scale: 0.82, name: '幼崽' },
    { lv: 2, min: 60,  scale: 0.89, name: '少年' },
    { lv: 3, min: 180, scale: 0.96, name: '青年' },
    { lv: 4, min: 400, scale: 1.04, name: '成年' },
    { lv: 5, min: 800, scale: 1.12, name: '完全体' }
  ];

  var MOOD_TEXT = {
    happy: '开心', excited: '兴奋', hungry: '饿了',
    sleepy: '困了', sad: '有点失落', proud: '很得意'
  };

  var MOOD_SAY = {
    happy: [
      '今天也一起加油吧',
      '错了也没关系，看看解析就好',
      '要不要来一套模考热热身？'
    ],
    excited: [
      '答对啦，好厉害！',
      '再来一题！',
      '我把这些都记住啦'
    ],
    hungry: [
      '好久没学习了，我有点饿…',
      '喂我一道题吧，随便哪道',
      '肚子在叫了，你听见没'
    ],
    sleepy: [
      '这个点还不睡吗…',
      '呼…我先眯一会儿',
      '熬夜伤脑子，明天再看吧'
    ],
    sad: [
      '你已经两天没来了',
      '我一直在这里等你',
      '是不是把我忘了'
    ],
    proud: [
      '连续好几天了，真棒',
      '我们越来越强了',
      '照这个速度，稳了'
    ]
  };

  /* ================= 小工具 ================= */

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function dayStr(d) {
    d = d || new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function daysAgo(n) {
    var d = new Date();
    d.setDate(d.getDate() - n);
    return dayStr(d);
  }

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function shade(hex, amt) {
    var h = String(hex || '#CCCCCC').replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var n = parseInt(h, 16);
    if (isNaN(n)) n = 0xCCCCCC;
    var r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    function f(c) {
      var v = amt > 0 ? c + (255 - c) * amt : c * (1 + amt);
      v = Math.max(0, Math.min(255, Math.round(v)));
      return ('0' + v.toString(16)).slice(-2);
    }
    return '#' + f(r) + f(g) + f(b);
  }

  function luminance(hex) {
    var h = String(hex || '#FFFFFF').replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var n = parseInt(h, 16);
    if (isNaN(n)) return 1;
    var r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  }

  /* ================= 状态 ================= */

  function blank() {
    return {
      v: 1,
      kind: 'rabbit',
      name: '',
      color: null,        // 自定义主毛色（null = 用形象默认色）
      accent: null,
      mane: false,        // 自定义时是否保留鬃毛
      pattern: 'none',    // none | patch | stripe | spot
      photo: null,        // 照片宠物（dataURL）
      mode: 'vector',     // vector | photo
      exp: 0,
      born: Date.now(),
      lastFed: null,      // 最后一次「每日首次学习」
      lastStudy: null,
      streak: 0,
      coins: 0,           // 签到攒下的积分：1 积分 = 一份口粮
      joy: 55,            // 心情愉悦度 0–100
      joyDay: null,       // 愉悦度上一次结算的日期
      lastSign: null,     // 最后一次签到日
      lastFeed: null,     // 最后一次喂食日
      feedDay: null,      // 当天喂食计数归属日
      feedCount: 0,       // 当天喂了几次
      tipDay: null,       // 当天提醒过签到
      todayDate: null,
      todayExp: 0,
      totalQ: 0,
      pos: null,
      hidden: false,
      greeted: false
    };
  }

  var cache = null;

  function load() {
    if (cache) return cache;
    var st = blank();
    try {
      var raw = localStorage.getItem(KEY);
      if (raw) {
        var o = JSON.parse(raw);
        Object.keys(st).forEach(function (k) {
          if (o[k] !== undefined) st[k] = o[k];
        });
      }
    } catch (e) { /* 数据坏了就从零开始，不阻塞页面 */ }
    if (!KINDS[st.kind]) st.kind = 'rabbit';
    if (!st.name) st.name = (KINDS[st.kind] || KINDS.rabbit).defName;
    if (st.joy == null) st.joy = 55;
    st.joy = clamp(Number(st.joy) || 0, 0, 100);
    cache = st;
    // 跨天了就把愉悦度按天回落，不需要用户在线
    if (settle(st)) save(st);
    return st;
  }

  function save(st) {
    cache = st;
    try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) { /* 存不下就算了 */ }
  }

  /* ================= 成长 ================= */

  function levelOf(exp) {
    var cur = LEVELS[0];
    for (var i = 0; i < LEVELS.length; i++) {
      if (exp >= LEVELS[i].min) cur = LEVELS[i];
    }
    return cur;
  }

  function nextLevelOf(exp) {
    for (var i = 0; i < LEVELS.length; i++) {
      if (exp < LEVELS[i].min) return LEVELS[i];
    }
    return null;
  }

  function expProgress(exp) {
    var cur = levelOf(exp), nxt = nextLevelOf(exp);
    if (!nxt) return 1;
    return clamp((exp - cur.min) / (nxt.min - cur.min), 0, 1);
  }

  // 每日首次学习仍算一次「加餐」，连续天数改由签到负责
  function feedCheck(st) {
    var t = dayStr();
    if (st.lastFed === t) return 0;
    st.lastFed = t;
    return 12;
  }

  /* ================= 口粮 · 积分 · 愉悦度 =================
     签到 = 领一份口粮（+1 积分）；喂食 = 花掉这份口粮换心情。
     愉悦度每天自己往下掉一点，所以「每天都来看看」才有意义。
     未成年时喂食会顺带长一点身体；成年之后只换心情。 */

  var JOY_MAX = 100;
  var JOY_DECAY = 6;     // 每天自然回落
  var FEED_MAX = 3;      // 一天最多喂几次，免得一口气灌满
  var ADULT_LV = 4;      // 从这一级开始算「成年」

  function dayDiff(a, b) {
    if (!a || !b) return 0;
    var pa = String(a).split('-'), pb = String(b).split('-');
    if (pa.length < 3 || pb.length < 3) return 0;
    var da = new Date(+pa[0], +pa[1] - 1, +pa[2]);
    var db = new Date(+pb[0], +pb[1] - 1, +pb[2]);
    return Math.round((db - da) / 86400000);
  }

  // 跨天回落：一天 -6，一次最多掉 36，不会一夜之间从天上摔到地下
  function settle(st) {
    var t = dayStr();
    if (!st.joyDay) { st.joyDay = t; return false; }
    var gap = dayDiff(st.joyDay, t);
    if (gap <= 0) return false;
    st.joy = clamp((st.joy == null ? 55 : st.joy) - Math.min(gap * JOY_DECAY, 36), 0, JOY_MAX);
    st.joyDay = t;
    return true;
  }

  function isAdult(st) { return levelOf(st.exp).lv >= ADULT_LV; }

  function joyText(j) {
    if (j >= 85) return '超级开心';
    if (j >= 70) return '很开心';
    if (j >= 50) return '还不错';
    if (j >= 32) return '有点闷';
    return '很低落';
  }

  function feedLeft(st) {
    var t = dayStr();
    var used = st.feedDay === t ? (st.feedCount || 0) : 0;
    return Math.max(0, FEED_MAX - used);
  }

  function signIn() {
    var st = load();
    var t = dayStr();
    if (st.lastSign === t) return false;

    if (!st.lastSign) {
      // 老用户：连续天数以前是按「每日首次学习」算的，别让它清零
      var keep = (st.lastFed === t || st.lastFed === daysAgo(1)) ? (st.streak || 0) : 0;
      st.streak = Math.max(1, keep);
    } else if (dayDiff(st.lastSign, t) === 1) {
      st.streak = (st.streak || 0) + 1;
    } else {
      st.streak = 1;
    }

    st.lastSign = t;
    st.coins = (st.coins || 0) + 1;
    settle(st);
    save(st);
    paint();
    if (openFlag) renderPanel();

    say('签到成功，攒下 1 积分。要我吃一口吗？', 4600);
    flashMood('happy', 2800);
    return true;
  }

  function feedPet() {
    var st = load();
    var t = dayStr();
    var adult = isAdult(st);

    if (st.feedDay !== t) { st.feedDay = t; st.feedCount = 0; }
    if ((st.coins || 0) < 1) {
      toast('积分不够了，先签到领 1 积分');
      say('粮票不够啦，明天签到再领一份', 4200);
      return false;
    }
    if (st.feedCount >= FEED_MAX) {
      toast('一天最多喂 ' + FEED_MAX + ' 次，明天再来');
      say('我已经很饱了，明天再吃吧', 4200);
      return false;
    }

    var before = levelOf(st.exp);
    st.coins -= 1;
    st.feedCount += 1;
    st.lastFeed = t;
    st.joyDay = t;
    st.joy = clamp((st.joy == null ? 55 : st.joy) + (adult ? 16 : 10), 0, JOY_MAX);
    // 未成年靠吃长身体，成年之后只换心情
    if (!adult) st.exp += 8;

    var after = levelOf(st.exp);
    save(st);
    place();
    paint();
    if (openFlag) renderPanel();

    if (after.lv > before.lv) {
      say('吃饱了，我长到' + after.name + '啦！', 5200);
      flashMood('excited', 5200);
    } else if (adult) {
      say('好吃！心情 +16，现在我' + joyText(st.joy), 4600);
      flashMood('excited', 2800);
    } else {
      say('谢谢投喂，心情 +10，还长了一点身体', 4400);
      flashMood('happy', 2800);
    }
    return true;
  }

  /* ================= 情绪 ================= */

  var flash = null;      // { mood, until }

  function baseMood(st) {
    var now = Date.now();
    var hour = new Date().getHours();
    var joy = st.joy == null ? 55 : st.joy;
    var gap = st.lastStudy ? now - st.lastStudy : 0;

    if (hour >= 0 && hour < 5) return 'sleepy';
    // 愉悦度是主情绪：喂饱了得意，饿着就蔫
    if (joy < 20) return 'sad';
    if (joy < 38) return 'hungry';
    if (st.lastStudy && gap > 48 * 3600e3) return 'sad';
    if (st.lastStudy && gap > 22 * 3600e3) return 'hungry';
    if (joy >= 72 || st.streak >= 3) return 'proud';
    return 'happy';
  }

  function currentMood() {
    if (flash && Date.now() < flash.until) return flash.mood;
    flash = null;
    return baseMood(load());
  }

  function flashMood(m, ms) {
    flash = { mood: m, until: Date.now() + (ms || 4000) };
    paint();
  }

  /* ================= 矢量绘制 =================
     风格：厚描边 + 纯色平涂（kawaii 贴纸插画）。
     关键：整体是【一条连续剪影】——耳朵、头、身体、脚一笔画完，
     内部浅色块蒙版裁进去、不描边，最后只描这一条外轮廓。
     绝不拿几个圆叠着拼，否则交叠处会露出内轮廓线，像拼插积木。 */

  var INK = '#463651';
  var uidSeq = 0;

  function f1(n) { return Math.round(n * 10) / 10; }

  // 120 网格缩到 44px 时，3.2 只剩 1.17 屏幕像素，小尺寸必须补粗
  function strokeW(size) {
    if (size <= 50) return 5.4;
    if (size <= 70) return 4.4;
    if (size <= 92) return 3.8;
    return 3.05;
  }

  /* ---- 连续剪影：点列 → 平滑闭合贝塞尔 ----
     pts 每项 [x, y] 或 [x, y, 1]。第三位 1 表示尖角（该点两侧走直线），
     用来做狼的三角耳。其余用 Catmull-Rom 换算三次贝塞尔，得到柔顺的有机轮廓。 */
  function smoothClosed(pts) {
    var n = pts.length, d = 'M' + f1(pts[0][0]) + ' ' + f1(pts[0][1]);
    var i, A, B, P0, P2, c1x, c1y, c2x, c2y;
    for (i = 0; i < n; i++) {
      A = pts[i];
      B = pts[(i + 1) % n];
      if (A[2] || B[2]) {
        d += 'L' + f1(B[0]) + ' ' + f1(B[1]);
        continue;
      }
      P0 = pts[(i - 1 + n) % n];
      P2 = pts[(i + 2) % n];
      c1x = A[0] + (B[0] - P0[0]) / 6;
      c1y = A[1] + (B[1] - P0[1]) / 6;
      c2x = B[0] - (P2[0] - A[0]) / 6;
      c2y = B[1] - (P2[1] - A[1]) / 6;
      d += 'C' + f1(c1x) + ' ' + f1(c1y) + ' ' + f1(c2x) + ' ' + f1(c2y) +
        ' ' + f1(B[0]) + ' ' + f1(B[1]);
    }
    return d + 'Z';
  }

  /* ---- 三套剪影骨架（顺时针，从右耳根外侧出发） ----
     头几乎直接压在身上、不做收窄的「腰」——Q 版这么做会像葫芦。
     底部只收一道平缓的臀弧，后脚另行单独绘制（压在身体前面）。
     耳根处只允许浅鞍点（落差 ≤6），扎下去就成了被剪过的耳朵。 */
  var SIL = {};

  // 兔：长耳、头 54 宽、身体略宽于头
  SIL.rabbit = [
    [60, 28.5],
    [65.5, 25], [67, 14], [68, 6], [70, 1.6], [73.2, 1.6], [75.4, 6], [76.5, 14], [76.5, 25],
    [81.5, 28], [86, 36], [87, 48], [84, 58], [83, 62],
    [86, 72], [90, 84], [91, 94], [88, 100],
    [60, 103],
    [32, 100], [29, 94], [30, 84], [34, 72],
    [37, 62], [33, 58], [33, 48], [34, 36],
    [38.5, 28],
    [43.5, 25], [43.5, 14], [44.6, 6], [46.8, 1.6], [50, 1.6], [53, 6], [54.5, 14], [54.5, 25]
  ];

  // 狮：整圈包住脸的大波浪鬃毛（6 瓣），身体从鬃毛下摆内收，像披风盖住肩
  function maneArc() {
    var out = [], i, a, k, N = 72, deg;
    for (i = 0; i <= N; i++) {
      deg = 150 + (390 - 150) * i / N;
      a = deg * Math.PI / 180;
      k = 1 + 0.032 * Math.cos((deg - 150) / 30 * Math.PI * 2);
      var earb = 6.4 * (Math.exp(-Math.pow((deg - 240) / 11, 2)) +
                        Math.exp(-Math.pow((deg - 300) / 11, 2)));
      out.push([60 + Math.cos(a) * (36 * k + earb), 44 + Math.sin(a) * (33 * k + earb)]);
    }
    return out;
  }
  SIL.lion = maneArc().concat([
    [91, 60], [85, 68],
    [87, 82], [88, 94], [85, 100],
    [60, 103],
    [35, 100], [32, 94], [33, 82],
    [35, 68], [29, 60]
  ]);

  // 狼：窄脸、尖立耳外倾、瘦身
  SIL.wolf = [
    [60, 24],
    [72, 27], [82, 33], [88, 41], [88, 50], [82, 58], [78, 62],
    [82, 72], [85, 84], [86, 94], [83, 100],
    [60, 103],
    [37, 100], [34, 94], [35, 84], [38, 72],
    [42, 62], [38, 58], [32, 50], [32, 41], [38, 33], [48, 27]
  ];

  /* ---- 剪影内部色块：全部无描边，靠 clip 收边 ---- */
  function innerDeco(skel, main, accent, mane) {
    var s = '';
    // 吻部用 accent 提亮成近白，三只通用
    var muzzle = shade(accent, 0.45);

    if (skel === 'rabbit') {
      s += '<ellipse cx="71.8" cy="13" rx="3.6" ry="11.2" fill="' + accent +
        '" opacity=".95"/>';
      s += '<ellipse cx="48.2" cy="13" rx="3.6" ry="11.2" fill="' + accent +
        '" opacity=".95"/>';
      s += '<ellipse cx="60" cy="52.4" rx="12" ry="8.4" fill="' + muzzle + '" opacity=".95"/>';
    }

    if (skel === 'lion') {
      // 身体先铺一层（顶边是向下弯的弧，被 clip 收成「鬃毛下露出的一截身子」）
      s += '<ellipse cx="60" cy="44" rx="27" ry="24" fill="' + shade(mane, 0.06) + '"/>';
      s += '<path d="M40 54 Q60 66 80 54 L84 106 L36 106 Z" fill="' + main + '"/>';
      s += '<path d="M52 46 L68 46 L72 64 L48 64 Z" fill="' + main + '"/>';
      // 脸压在最上面，才盖得住鬃毛下缘那条接缝
      s += '<ellipse cx="60" cy="41.6" rx="20.5" ry="20.8" fill="' + main + '"/>';
      s += '<ellipse cx="60" cy="50.4" rx="13.6" ry="9.8" fill="' + muzzle + '" opacity=".95"/>';
    }

    if (skel === 'wolf') {
      var wmuz = shade(accent, 0.16);
      s += '<ellipse cx="60" cy="53" rx="10.8" ry="11.6" fill="' + wmuz + '" opacity=".95"/>';
      s += '<path d="M54 62 L60 77 L66 62 Q60 68 54 62 Z" fill="' + wmuz + '" opacity=".38"/>';
    }
    return s;
  }

  /* 狼耳：独立画在剪影之上。
     先用同色底板把耳根处的头部轮廓盖掉一段，再描耳朵外露的轮廓；描边两端落在头线上，
     于是耳的线直接接住头的线，不会被横线切成「戴帽子」。 */
  function wolfEars(main, accent, ink, sw) {
    // 耳根两点精确落在头部轮廓上（采样得 x=67 → y=25.2，x=86 → y=37.2）
    var d = 'M67 25.2 C68 16 73 6.5 82 3.8 C85.2 3 86 14 86 24 C86 30 86 34.4 86 37.2';
    var g = '<path d="' + d + ' L86 42 L67 42 Z" fill="' + main + '"/>' +
      '<path d="' + d + '" fill="none" stroke="' + ink + '" stroke-width="' + sw +
      '" stroke-linejoin="round" stroke-linecap="round"/>' +
      '<path d="M73.8 26 C75.6 18.6 79.2 12.2 81 11.8 C82.8 11.6 83.4 18 83.6 24' +
      ' C83.7 25.2 83.7 25.8 83.7 26.2 C80.2 27.4 76.4 27.4 73.8 26 Z" fill="' + accent + '" opacity=".95"/>';
    return g + '<g transform="translate(120,0) scale(-1,1)">' + g + '</g>';
  }

  // 尾巴：画在剪影之前，被身体压住一半，只露外侧
  function tailSvg(skel, main, accent, mane, ink, sw) {
    if (skel === 'rabbit') {
      return '<circle cx="88" cy="86" r="6.2" fill="' + accent + '" stroke="' + ink +
        '" stroke-width="' + sw + '"/>';
    }
    if (skel === 'lion') {
      return '<path d="M82.5 90 q17 4.4 16.4 -11.4" fill="none" stroke="' + ink +
          '" stroke-width="' + (sw + 5.4) + '" stroke-linecap="round"/>' +
        '<path d="M82.5 90 q17 4.4 16.4 -11.4" fill="none" stroke="' + mane +
          '" stroke-width="' + (sw + 1.8) + '" stroke-linecap="round"/>' +
        '<circle cx="98.4" cy="76.6" r="5.2" fill="' + mane + '" stroke="' + ink +
          '" stroke-width="' + sw + '"/>';
    }
    return '<path d="M81 89.5 q17.6 4 19 -9 q1.2 -8.4 -6 -9.2 q-8.2 -1 -10.6 6.2 q-2.2 6.8 -2.4 12 Z" fill="' +
      main + '" stroke="' + ink + '" stroke-width="' + sw + '" stroke-linejoin="round"/>';
  }

  // 后脚：两只单独的圆掌，压在身体前面（画在剪影之后），必须画在剪影之后才不被臀弧吞掉
  function feet(main, ink, sw) {
    var s = '', i, cx, rot, xs = [40.5, 79.5];
    for (i = 0; i < 2; i++) {
      cx = xs[i];
      rot = i ? 9 : -9;
      s += '<ellipse cx="' + cx + '" cy="99" rx="12.6" ry="8.6" fill="' + main +
        '" stroke="' + ink + '" stroke-width="' + sw + '" transform="rotate(' + rot + ' ' + cx + ' 99)"/>';
      s += '<path d="M' + f1(cx - 3.6) + ' 103.4 v3.4 M' + f1(cx + 3.6) + ' 103.4 v3.4" stroke="' + ink +
        '" stroke-width="1.4" stroke-linecap="round" opacity=".36"/>';
    }
    return s;
  }

  // 前爪：横向的小圆掌 + 两道爪缝，比竖胶囊更像「扒在身前」
  function paws(ink, main, sw, y, x1, x2, k, vert) {
    var s = '', i, j, cx, xs = [x1, x2], u = k || 1;
    var rx = (vert ? 5.4 : 5.2) * u, ry = (vert ? 8.2 : 4) * u;
    for (i = 0; i < 2; i++) {
      cx = xs[i];
      s += '<ellipse cx="' + cx + '" cy="' + y + '" rx="' + f1(rx) + '" ry="' + f1(ry) +
        '" fill="' + main + '" stroke="' + ink + '" stroke-width="' + sw + '"/>';
      for (j = -1; j <= 1; j++) {
        s += '<path d="M' + f1(cx + j * rx * 0.42) + ' ' + f1(y + ry * 0.72) + ' v-' + f1(ry * 0.62) +
          '" stroke="' + ink + '" stroke-width="1.3" stroke-linecap="round" opacity=".38"/>';
      }
    }
    return s;
  }

  // 柔边落地投影：两层同色椭圆叠，边缘自己化开
  function groundShadow(cx, cy, rx, ry) {
    return '<ellipse cx="' + cx + '" cy="' + cy + '" rx="' + rx + '" ry="' + ry +
        '" fill="' + INK + '" opacity=".065"/>' +
      '<ellipse cx="' + cx + '" cy="' + cy + '" rx="' + f1(rx * 0.72) + '" ry="' + f1(ry * 0.66) +
        '" fill="' + INK + '" opacity=".13"/>';
  }

  // 四角星：得意的眼睛里点一颗
  function star(cx, cy, r, col) {
    var k = r * 0.3;
    return '<path d="M' + f1(cx) + ' ' + f1(cy - r) +
      ' Q' + f1(cx) + ' ' + f1(cy - k) + ' ' + f1(cx + r) + ' ' + f1(cy) +
      ' Q' + f1(cx) + ' ' + f1(cy + k) + ' ' + f1(cx) + ' ' + f1(cy + r) +
      ' Q' + f1(cx) + ' ' + f1(cy + k) + ' ' + f1(cx - r) + ' ' + f1(cy) +
      ' Q' + f1(cx) + ' ' + f1(cy - k) + ' ' + f1(cx) + ' ' + f1(cy - r) +
      ' Z" fill="' + (col || '#FFFFFF') + '"/>';
  }

  // 腮红：三条小斜线，不是色块
  function blush(cx, cy, w) {
    var s = '', i, dx = w * 0.3, len = w * 0.28;
    for (i = -1; i <= 1; i++) {
      s += '<path d="M' + f1(cx + i * dx) + ' ' + f1(cy) + ' l' + f1(-len * 0.55) + ' ' + f1(len) +
        '" stroke="#FFA9B2" stroke-width="' + f1(w * 0.19) + '" stroke-linecap="round"/>';
    }
    return s;
  }

  // 眼睛：深色底 + 下部暖反光 + 一大一小两个白高光
  function eye(cx, cy, mood, k) {
    var u = k || 1, w = 6.4 * u, h = 7.6 * u, s = '';
    if (mood === 'sleepy') {
      return '<path d="M' + f1(cx - w) + ' ' + f1(cy + 2.2) + ' q' + f1(w) + ' ' + f1(-h * 0.95) + ' ' +
        f1(w * 2) + ' 0" fill="none" stroke="' + INK + '" stroke-width="2.7" stroke-linecap="round"/>';
    }
    if (mood === 'excited') { w *= 1.1; h *= 1.08; }
    if (mood === 'sad') { h *= 0.88; }
    s += '<ellipse cx="' + f1(cx) + '" cy="' + f1(cy) + '" rx="' + f1(w) + '" ry="' + f1(h) + '" fill="#3B2C43"/>';
    s += '<ellipse cx="' + f1(cx) + '" cy="' + f1(cy + h * 0.42) + '" rx="' + f1(w * 0.6) + '" ry="' +
      f1(h * 0.46) + '" fill="#6B4457"/>';
    s += '<ellipse cx="' + f1(cx - w * 0.3) + '" cy="' + f1(cy - h * 0.34) + '" rx="' + f1(w * 0.44) +
      '" ry="' + f1(h * 0.4) + '" fill="#FFFFFF"/>';
    s += '<circle cx="' + f1(cx + w * 0.36) + '" cy="' + f1(cy + h * 0.34) + '" r="' + f1(w * 0.17) +
      '" fill="#FFFFFF" opacity=".92"/>';
    if (mood === 'proud') s += star(cx + w * 0.44, cy - h * 0.24, w * 0.38);
    return s;
  }

  function mouth(mood, cx, cy) {
    if (mood === 'excited') {
      return '<path d="M' + f1(cx - 5.4) + ' ' + f1(cy - 0.6) + ' q5.4 6.6 10.8 0" fill="#8E3F4E" stroke="' +
        INK + '" stroke-width="2.2" stroke-linejoin="round"/>' +
        '<ellipse cx="' + f1(cx) + '" cy="' + f1(cy + 3.3) + '" rx="2.9" ry="1.6" fill="#F49AA6"/>';
    }
    if (mood === 'hungry') {
      return '<ellipse cx="' + f1(cx) + '" cy="' + f1(cy + 1.4) + '" rx="2.9" ry="3.3" fill="#8E3F4E" stroke="' +
        INK + '" stroke-width="2.1"/>';
    }
    if (mood === 'sad') {
      return '<path d="M' + f1(cx - 4.8) + ' ' + f1(cy + 2.8) + ' q4.8 -3.8 9.6 0" fill="none" stroke="' +
        INK + '" stroke-width="2.4" stroke-linecap="round"/>';
    }
    if (mood === 'sleepy') {
      return '<ellipse cx="' + f1(cx) + '" cy="' + f1(cy + 1) + '" rx="2.6" ry="2.1" fill="' + INK + '" opacity=".68"/>';
    }
    return '<path d="M' + f1(cx - 4.8) + ' ' + f1(cy) + ' q2.4 2.9 4.8 .3 q2.4 2.6 4.8 -.3" fill="none" stroke="' +
      INK + '" stroke-width="2.4" stroke-linecap="round"/>';
  }

  // 脖子上的蝴蝶结
  function bow(cx, cy, col, ink, sw) {
    return '<path d="M' + f1(cx - 1) + ' ' + f1(cy) + ' l-3.7 -2.7 q-1.2 2.7 0 5.4 z" fill="' + col +
        '" stroke="' + ink + '" stroke-width="' + sw + '" stroke-linejoin="round"/>' +
      '<path d="M' + f1(cx + 1) + ' ' + f1(cy) + ' l3.7 -2.7 q1.2 2.7 0 5.4 z" fill="' + col +
        '" stroke="' + ink + '" stroke-width="' + sw + '" stroke-linejoin="round"/>' +
      '<circle cx="' + f1(cx) + '" cy="' + f1(cy) + '" r="1.6" fill="' + col + '" stroke="' + ink +
        '" stroke-width="' + sw + '"/>';
  }

  // 花纹：叠一层浅色，面积压小，别糊住脸
  function patternLayer(pattern, accent, cx, cy, r) {
    if (!pattern || pattern === 'none') return '';
    if (pattern === 'patch') {
      var px = f1(cx - r * 0.44), py = f1(cy - r * 0.2);
      return '<ellipse cx="' + px + '" cy="' + py + '" rx="' + f1(r * 0.33) + '" ry="' + f1(r * 0.4) +
        '" fill="' + accent + '" opacity=".92" transform="rotate(-18 ' + px + ' ' + py + ')"/>';
    }
    if (pattern === 'stripe') {
      var s = '', i;
      for (i = -1; i <= 1; i++) {
        s += '<path d="M' + f1(cx + i * r * 0.4) + ' ' + f1(cy - r * 0.68) + ' v' + f1(r * 0.3) +
          '" stroke="' + accent + '" stroke-width="' + f1(r * 0.13) + '" stroke-linecap="round" opacity=".9"/>';
      }
      return s;
    }
    if (pattern === 'spot') {
      return '<circle cx="' + f1(cx - r * 0.46) + '" cy="' + f1(cy - r * 0.26) + '" r="' + f1(r * 0.13) +
          '" fill="' + accent + '" opacity=".9"/>' +
        '<circle cx="' + f1(cx + r * 0.4) + '" cy="' + f1(cy - r * 0.42) + '" r="' + f1(r * 0.095) +
          '" fill="' + accent + '" opacity=".9"/>';
    }
    return '';
  }

  function drawSVG(st, mood, size) {
    var skel = KINDS[st.kind] ? st.kind : 'rabbit';
    var base = KINDS[skel];
    var main = st.color || base.main;
    var accent = st.accent || base.accent;
    // 主体太深时改用更深的同色描边，否则描边会糊在身体里
    var ink = luminance(main) < 0.46 ? shade(main, -0.6) : INK;
    var SW = strokeW(size);
    var SW2 = Math.round(SW * 0.84 * 10) / 10;
    var uid = 'p' + (++uidSeq);
    var mane = st.color ? shade(st.color, -0.18) : (base.mane || shade(main, -0.18));

    // 太小只画上半身，全身缩到 44px 会糊
    var bust = size < 70;
    var VB = bust ? '26 2 68 68' : '0 0 120 120';

    if (st.mode === 'photo' && st.photo) {
      return '<svg viewBox="0 0 120 120" width="' + size + '" height="' + size + '" class="pet-svg" aria-hidden="true">' +
        '<defs><clipPath id="' + uid + 'k"><circle cx="60" cy="60" r="45"/></clipPath></defs>' +
        '<ellipse cx="60" cy="108" rx="24" ry="5" fill="' + INK + '" opacity=".08"/>' +
        '<circle cx="60" cy="60" r="48" fill="#FFFFFF" stroke="' + INK + '" stroke-width="3.2"/>' +
        '<image href="' + esc(st.photo) + '" x="15" y="15" width="90" height="90" preserveAspectRatio="xMidYMid slice" clip-path="url(#' + uid + 'k)"/>' +
        '<circle cx="60" cy="60" r="45" fill="none" stroke="' + INK + '" stroke-width="3.2"/>' +
        '</svg>';
    }

    // 一条剪影走完整个身体
    var path = smoothClosed(SIL[skel] || SIL.rabbit);
    var silFill = (skel === 'lion') ? mane : main;

    var b = '';

    if (!bust) b += groundShadow(60, 108, 30, 5);
    if (!bust) b += tailSvg(skel, main, accent, mane, ink, SW2);

    // 剪影底色
    b += '<path d="' + path + '" fill="' + silFill + '"/>';
    // 内部浅色/深色块：全在蒙版里，没有描边，所以不会出现内轮廓线
    b += '<g clip-path="url(#' + uid + 'c)">' + innerDeco(skel, main, accent, mane) +
      patternLayer(st.pattern, accent, 60, 43, 19) + '</g>';
    // 只描这一条外轮廓
    b += '<path d="' + path + '" fill="none" stroke="' + ink + '" stroke-width="' + SW +
      '" stroke-linejoin="round" stroke-linecap="round"/>';

    // 耳朵：压在剪影之上，耳根处的头轮廓由同色底板接管
    if (skel === 'wolf') b += wolfEars(main, accent, ink, SW);

    // 后脚单独画在轮廓之上，脚形才清楚（放在剪影里会连成波浪裙边）
    if (!bust) b += feet(main, ink, SW);

    // 狮子耳朵由鬃毛剪影自带（顶部两个鼓包），不再单独画圆

    // 呆毛（狮子有鬃毛、狼是硬朗立耳，都不画）
    // 呆毛：三只都不画，头顶保持干净

    // 抱在身前的胡萝卜：粗头在左带叶，尖朝右
    if (!bust && skel === 'rabbit') {
      b += '<g transform="translate(3 -8) rotate(-5 60 90)">' +
        '<path d="M42.6 76 Q56 71.8 72 77.4 Q76 80.8 74 85 Q71.6 89.4 65 90.4' +
          ' Q52 92.6 43 85 Q40.2 80.2 42.6 76 Z" fill="#F2913D" stroke="' +
          ink + '" stroke-width="' + SW2 + '" stroke-linejoin="round"/>' +
        '<path d="M50.6 77.2 q7.6 -2 13 -0.6 M54.6 82 l1 4.6 M63.6 82.2 l0.8 4" stroke="#D9742A"' +
          ' stroke-width="1.9" stroke-linecap="round" fill="none"/>' +
        '<path d="M42.6 77.6 Q32.8 74.6 30.4 67 Q39.8 66.4 44.2 74.2 Z" fill="#7FB84E" stroke="' + ink +
          '" stroke-width="' + SW2 + '" stroke-linejoin="round"/>' +
        '<path d="M43 79 Q36.8 70.8 39.8 63.4 Q46.6 68 46.2 77.2 Z" fill="#8CC65C" stroke="' + ink +
          '" stroke-width="' + SW2 + '" stroke-linejoin="round"/>' +
        '</g>';
    }

    // 前爪：兔子抱胡萝卜时才有；狮/狼没有可抱的东西，多画两只爪会读成肚脐
    if (!bust) {
      b += skel === 'rabbit'
        ? paws(ink, main, SW2, 79.4, 47.5, 72.5, 1)
        : paws(ink, main, SW2, 88, 49.5, 70.5, 1.05, 1);
    }

    // 五官：狼脸窄，眼睛收小、眼距压紧，腮红也往中间挪
    var wolf = skel === 'wolf';
    var gx = wolf ? 7.6 : 9.8, gy = wolf ? 44 : 44.6, gk = wolf ? 0.92 : 1;
    b += eye(60 - gx, gy, mood, gk) + eye(60 + gx, gy, mood, gk);
    b += blush(wolf ? 44 : 39.6, 52, wolf ? 7 : 8.2) + blush(wolf ? 76 : 80.4, 52, wolf ? 7 : 8.2);
    var ny = wolf ? 50.6 : 52.8;
    var noseCol = skel === 'rabbit' ? '#E0868F' : (skel === 'lion' ? '#8A5433' : '#4A3B52');
    b += '<path d="M57 ' + f1(ny - 2.4) + ' Q60 ' + f1(ny - 3.4) + ' 63 ' + f1(ny - 2.4) +
      ' Q61.4 ' + f1(ny + 1.2) + ' 60 ' + f1(ny + 2.8) +
      ' Q58.6 ' + f1(ny + 1.2) + ' 57 ' + f1(ny - 2.4) + ' Z" fill="' + noseCol + '"/>';
    b += mouth(mood, 60, wolf ? 54.6 : 56.6);

    // 脖子上一个蝴蝶结（兔子抱着胡萝卜，不戴）
    if (skel === 'lion') {
      var bowCol = skel === 'lion' ? mane : (luminance(accent) > 0.9 ? shade(accent, -0.22) : accent);
      b += bow(60, 70, bowCol, ink, SW2);
    }

    // 得意 / 兴奋：脑袋边冒两颗星
    if (mood === 'proud' || mood === 'excited') {
      b += star(92, 20, 4.2, '#FFD27A');
      b += star(27, 30, 3.2, '#FFD27A');
    }

    // 困了冒 zZ
    if (mood === 'sleepy') {
      b += '<text x="89" y="22" font-size="15" font-weight="700" fill="' + ink + '" opacity=".45">z</text>' +
           '<text x="99" y="10" font-size="11" font-weight="700" fill="' + ink + '" opacity=".3">z</text>';
    }

    return '<svg viewBox="' + VB + '" width="' + size + '" height="' + size + '" class="pet-svg"' +
      (bust ? ' style="overflow:hidden"' : '') + ' aria-hidden="true">' +
      '<defs><clipPath id="' + uid + 'c"><path d="' + path + '"/></clipPath></defs>' +
      b + '</svg>';
  }

  /* ================= DOM ================= */

  var root = null, bubbleEl = null, panelEl = null, imgInput = null;
  var pos = { x: 0, y: 0 };
  var drag = null, bubbleTimer = null, openFlag = false;
  var quietMode = false;
  var holdTimer = null, longPressed = false;

  function viewport() {
    return { w: window.innerWidth, h: window.innerHeight };
  }

  function petSize() {
    var st = load();
    var lv = levelOf(st.exp);
    // 全身形象比原来只有头的时候要占地方，基准尺寸上调一档
    var base = window.innerWidth <= 540 ? 86 : 104;
    return Math.round(base * lv.scale);
  }

  function bottomSafe() {
    // 手机上底部有 7 项导航，别让宠物压在上面
    return window.innerWidth <= 860 ? 96 : 24;
  }

  function clampPos() {
    var s = petSize();
    var v = viewport();
    pos.x = clamp(pos.x, 8, Math.max(8, v.w - s - 8));
    pos.y = clamp(pos.y, 8, Math.max(8, v.h - s - bottomSafe()));
  }

  function defaultPos() {
    var s = petSize();
    var v = viewport();
    return { x: v.w - s - (v.w <= 540 ? 12 : 28), y: v.h - s - bottomSafe() - 12 };
  }

  function place() {
    var s = petSize();
    root.style.width = s + 'px';
    root.style.height = s + 'px';
    clampPos();
    root.style.transform = 'translate3d(' + pos.x + 'px,' + pos.y + 'px,0)';
  }

  function build() {
    if (root) return;

    root = document.createElement('div');
    root.id = 'petRoot';
    root.setAttribute('role', 'button');
    root.setAttribute('aria-label', '宠物，拍一下聊天，长按换形象，可以拖动');
    document.body.appendChild(root);

    bubbleEl = document.createElement('div');
    bubbleEl.id = 'petBubble';
    bubbleEl.style.display = 'none';
    document.body.appendChild(bubbleEl);

    imgInput = document.createElement('input');
    imgInput.type = 'file';
    imgInput.id = 'petFile';
    imgInput.accept = 'image/*';
    imgInput.style.display = 'none';
    imgInput.addEventListener('change', function () {
      var f = imgInput.files && imgInput.files[0];
      imgInput.value = '';
      if (f) handleUpload(f);
    });
    document.body.appendChild(imgInput);

    var st = load();
    pos = st.pos && typeof st.pos.x === 'number' ? { x: st.pos.x, y: st.pos.y } : defaultPos();
    place();
    paint();

    root.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('resize', function () {
      place();
      if (openFlag) positionPanel();
      if (chatEl) positionChat();
      placeBubble();
    });

    // 心情与时段会变，每分钟对齐一次
    setInterval(function () { if (!openFlag) paint(); }, 60000);

    // 空闲时偶尔说句话
    setInterval(function () {
      if (openFlag || chatEl || quietMode || document.hidden) return;
      if (Math.random() > 0.34) return;
      var pool = MOOD_SAY[currentMood()] || MOOD_SAY.happy;
      say(pool[Math.floor(Math.random() * pool.length)]);
    }, 48000);
  }

  function paint() {
    if (!root) return;
    var st = load();

    // 收起状态：缩成一个小圆点，随时点得回来
    if (st.hidden) {
      var d = 24;
      root.style.width = d + 'px';
      root.style.height = d + 'px';
      root.innerHTML = '<div class="pet-dot" aria-label="宠物已收起，点我打开"></div>';
      root.style.opacity = '.62';
      root.style.pointerEvents = 'auto';
      root.setAttribute('data-sign', '0');
      pos.x = clamp(pos.x, 8, Math.max(8, window.innerWidth - d - 8));
      pos.y = clamp(pos.y, 8, Math.max(8, window.innerHeight - d - bottomSafe()));
      root.style.transform = 'translate3d(' + pos.x + 'px,' + pos.y + 'px,0)';
      return;
    }

    var mood = currentMood();
    var s = petSize();
    root.style.width = s + 'px';
    root.style.height = s + 'px';
    root.innerHTML = drawSVG(st, mood, s);
    root.setAttribute('data-mood', mood);
    root.setAttribute('data-sign', st.lastSign === dayStr() ? '0' : '1');
    root.style.opacity = quietMode ? '.45' : '1';
    root.style.pointerEvents = 'auto';
  }

  /* ================= 拖动 ================= */

  function onDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    drag = { sx: e.clientX, sy: e.clientY, ox: pos.x, oy: pos.y, moved: false, id: e.pointerId };
    root.classList.add('dragging');
    hideBubble();
    // 长按 → 形象设置；短拍 → 聊天
    longPressed = false;
    if (holdTimer) clearTimeout(holdTimer);
    holdTimer = setTimeout(function () {
      if (drag && !drag.moved) { longPressed = true; if (chatEl) closeChat(); open(); }
    }, 620);
    try { root.setPointerCapture(e.pointerId); } catch (err) { /* 老浏览器没有也行 */ }
    e.preventDefault();
  }

  function onMove(e) {
    if (!drag || e.pointerId !== drag.id) return;
    var dx = e.clientX - drag.sx;
    var dy = e.clientY - drag.sy;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 7) {
      drag.moved = true;
      if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
    }
    if (!drag.moved) return;
    pos.x = drag.ox + dx;
    pos.y = drag.oy + dy;
    clampPos();
    root.style.transform = 'translate3d(' + pos.x + 'px,' + pos.y + 'px,0)';
    e.preventDefault();
  }

  function onUp(e) {
    if (!drag || (e && e.pointerId !== drag.id)) return;
    var moved = drag.moved;
    drag = null;
    if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
    root.classList.remove('dragging');
    if (moved) {
      var st = load();
      st.pos = { x: Math.round(pos.x), y: Math.round(pos.y) };
      save(st);
    } else if (!longPressed) {
      // 拍一下 → 聊天
      openChat();
    }
    longPressed = false;
  }

  /* ================= 气泡 ================= */

  function hideBubble() {
    if (bubbleEl) bubbleEl.style.display = 'none';
    if (bubbleTimer) { clearTimeout(bubbleTimer); bubbleTimer = null; }
  }

  function say(text, ms, sticky) {
    if (!bubbleEl || !text) return;
    bubbleEl.textContent = text;
    bubbleEl.style.display = 'block';
    placeBubble();

    if (bubbleTimer) clearTimeout(bubbleTimer);
    if (!sticky) {
      bubbleTimer = setTimeout(function () {
        if (bubbleEl) bubbleEl.style.display = 'none';
      }, ms || 4200);
    }
  }

  // 位置或宠物体型变了就重新贴一次，别让气泡飘在错的地方
  function placeBubble() {
    if (!bubbleEl || bubbleEl.style.display === 'none') return;
    var s = petSize();
    var bw = bubbleEl.offsetWidth;
    var bh = bubbleEl.offsetHeight;
    var cx = pos.x + s / 2;
    var left = clamp(cx - bw / 2, 10, Math.max(10, window.innerWidth - bw - 10));
    var top = pos.y - bh - 10;
    var below = false;
    if (top < 10) { top = pos.y + s + 10; below = true; }
    bubbleEl.style.left = left + 'px';
    bubbleEl.style.top = top + 'px';
    bubbleEl.setAttribute('data-below', below ? '1' : '0');
    // 气泡被挤到边上时，让尖角始终对着宠物
    bubbleEl.style.setProperty('--ba', clamp(cx - left, 16, Math.max(16, bw - 16)) + 'px');
  }

  /* ================= 经验 / 成长事件 ================= */

  var lastLevel = null;

  function exp(n, why) {
    n = Math.round(Number(n) || 0);
    if (!n) return;
    var st = load();
    var before = levelOf(st.exp);

    var t = dayStr();
    if (st.todayDate !== t) { st.todayDate = t; st.todayExp = 0; }
    st.todayExp += n;
    st.totalQ += 1;

    var fed = feedCheck(st);
    st.exp += n + fed;
    st.lastStudy = Date.now();

    var after = levelOf(st.exp);
    save(st);

    // 先长身体再说话，视觉上更连贯
    place();
    paint();

    if (after.lv > before.lv) {
      say('我长大了一点！现在是' + after.name + '啦', 5200);
      flashMood('excited', 5200);
    } else if (fed > 0) {
      say('今天第一次学习，我吃饱了～', 4200);
      flashMood('happy', 4200);
    } else if (n >= 20) {
      say(why || '这一轮练得不错，我跟着变强了', 4200);
      flashMood('excited', 4200);
    } else {
      flashMood('excited', 2200);
    }
    if (openFlag) renderPanel();
  }

  /* ================= 面板 ================= */

  function close() {
    openFlag = false;
    document.removeEventListener('pointerdown', outside);
    if (panelEl) { panelEl.remove(); panelEl = null; }
  }

  function open() {
    if (openFlag) { close(); return; }
    openFlag = true;
    hideBubble();
    panelEl = document.createElement('div');
    panelEl.id = 'petPanel';
    document.body.appendChild(panelEl);
    renderPanel();
    positionPanel();
    setTimeout(function () {
      document.addEventListener('pointerdown', outside);
    }, 0);
  }

  function outside(e) {
    if (!panelEl) return;
    if (panelEl.contains(e.target) || (root && root.contains(e.target))) return;
    close();
  }

  function positionPanel() {
    if (!panelEl) return;
    var pw = panelEl.offsetWidth || 338;
    var ph = panelEl.offsetHeight || 400;
    var s = petSize();
    var v = viewport();

    var left = pos.x + s / 2 - pw / 2;
    left = clamp(left, 10, Math.max(10, v.w - pw - 10));

    var top = pos.y - ph - 12;
    if (top < 10) top = pos.y + s + 12;
    if (top + ph > v.h - 10) top = clamp(v.h - ph - 10, 10, Math.max(10, v.h - ph - 10));

    panelEl.style.left = left + 'px';
    panelEl.style.top = top + 'px';
  }

  function renderPanel() {
    if (!panelEl) return;
    var st = load();
    var lv = levelOf(st.exp);
    var nxt = nextLevelOf(st.exp);
    var pct = Math.round(expProgress(st.exp) * 100);
    var mood = currentMood();
    var t = dayStr();

    var kinds = ['rabbit', 'lion', 'wolf'];
    var kindBtns = kinds.map(function (k) {
      var on = (st.kind === k && !st.color && st.mode === 'vector') ? ' on' : '';
      var demo = { kind: k, color: null, accent: null, mane: false, pattern: 'none', mode: 'vector' };
      return '<button class="pp-kind' + on + '" data-kind="' + k + '" title="' + KINDS[k].label + '">' +
        drawSVG(demo, 'happy', 44) + '<span>' + KINDS[k].label + '</span></button>';
    }).join('');

    var mineOn = (st.color || st.mode === 'photo') ? ' on' : '';
    var mineDemo = st.mode === 'photo' ? st : { kind: st.kind, color: st.color, accent: st.accent, mane: st.mane, pattern: st.pattern, mode: 'vector' };
    var mineBtn = '<button class="pp-kind' + mineOn + '" data-kind="__mine" title="我的">' +
      drawSVG(mineDemo, 'happy', 44) + '<span>我的</span></button>';

    var expText = nxt
      ? (nxt.min - st.exp) + ' 点经验到' + nxt.name
      : '已经是最终形态';

    /* 签到 / 喂食 / 愉悦度 */
    var joy = st.joy == null ? 55 : st.joy;
    var coins = st.coins || 0;
    var adult = isAdult(st);
    var signed = st.lastSign === t;
    var left = feedLeft(st);

    var feedNote;
    if (!signed) feedNote = '每天签到领 1 积分口粮，喂一口，心情会变好';
    else if (coins < 1) feedNote = '积分花光了，明天签到再领一份';
    else if (left < 1) feedNote = '今天已经吃得很饱了，明天再来';
    else if (adult) feedNote = '成年了，积分专门换好心情（今天还能喂 ' + left + ' 次）';
    else feedNote = '还差 ' + (nxt ? nxt.min - st.exp : 0) + ' 点到成年，喂食会顺便长一点身体（今天还能喂 ' + left + ' 次）';

    var dailyBlock =
      '<div class="pp-daily">' +
        '<div class="pp-joy-head">' +
          '<span class="pp-joy-k">心情愉悦度 · ' + joyText(joy) + '</span>' +
          '<span class="pp-joy-v"><b>' + joy + '</b>/100</span>' +
        '</div>' +
        '<div class="pp-joy"><i style="width:' + joy + '%"></i></div>' +
        '<div class="pp-acts">' +
          '<button class="pp-act sign' + (signed ? ' done' : '') + '" id="ppSign">' +
            (signed ? '今日已签到' : '每日签到 +1') +
          '</button>' +
          '<button class="pp-act feed' + (coins < 1 || left < 1 ? ' off' : '') + '" id="ppFeed">' +
            (adult ? '加餐' : '喂食') + ' · 1 积分' +
          '</button>' +
        '</div>' +
        '<div class="pp-note">' + feedNote + '</div>' +
      '</div>';

    var skelRow = st.color
      ? '<div class="pp-skel" id="ppSkel"><span>外形接近</span>' +
          ['rabbit', 'lion', 'wolf'].map(function (k) {
            return '<button data-s="' + k + '" class="' + (st.kind === k ? 'on' : '') + '">' + KINDS[k].label + '</button>';
          }).join('') +
        '</div>'
      : '';

    var modeRow = st.photo
      ? '<div class="pp-mode" id="ppMode">' +
          '<button data-m="vector" class="' + (st.mode === 'photo' ? '' : 'on') + '">卡通形象</button>' +
          '<button data-m="photo" class="' + (st.mode === 'photo' ? 'on' : '') + '">照片原图</button>' +
        '</div>'
      : '';

    panelEl.innerHTML =
      '<div class="pp-head">' +
        '<div class="pp-ava">' + drawSVG(st, mood, 62) + '</div>' +
        '<div class="pp-info">' +
          '<div class="pp-name-row">' +
            '<input class="pp-name" id="ppName" maxlength="8" value="' + esc(st.name) + '" aria-label="宠物名字">' +
            '<span class="pp-lv">Lv.' + lv.lv + ' ' + lv.name + '</span>' +
          '</div>' +
          '<div class="pp-bar"><i style="width:' + pct + '%"></i></div>' +
          '<div class="pp-meta">' + expText + '</div>' +
        '</div>' +
      '</div>' +

      '<div class="pp-stats">' +
        '<div><b>' + st.exp + '</b><span>总经验</span></div>' +
        '<div><b class="coin">' + coins + '</b><span>积分</span></div>' +
        '<div><b class="joy">' + joy + '</b><span>愉悦度</span></div>' +
        '<div><b class="ok">' + (st.streak || 0) + '</b><span>连续签到</span></div>' +
      '</div>' +

      dailyBlock +

      '<div class="pp-label">换个形象</div>' +
      '<div class="pp-kinds">' + kindBtns + mineBtn + '</div>' +

      '<button class="pp-upload" id="ppUpload">' +
        '<svg class="pp-cam" viewBox="0 0 24 24" aria-hidden="true">' +
          '<path d="M4 8.4h2.7l1.5-2.1h7.6l1.5 2.1H20a1.7 1.7 0 0 1 1.7 1.7v7.2A1.7 1.7 0 0 1 20 19H4a1.7 1.7 0 0 1-1.7-1.7v-7.2A1.7 1.7 0 0 1 4 8.4Z"/>' +
          '<circle cx="12" cy="13.3" r="3.3"/>' +
        '</svg>上传照片，生成同款宠物' +
      '</button>' +
      '<div class="pp-hint" id="ppHint">上传你喜欢的宠物照片，我会照着它的毛色和耳朵样子做一个。</div>' +
      skelRow +
      modeRow +

      '<div class="pp-foot">' +
        '<span class="pp-mood">心情：' + (MOOD_TEXT[mood] || '开心') + '</span>' +
        '<button class="pp-link" id="ppHide">' + (st.hidden ? '显示宠物' : '缩成小球') + '</button>' +
      '</div>';

    // 名字
    // 签到 / 喂食
    var signBtn = panelEl.querySelector('#ppSign');
    if (signBtn) signBtn.addEventListener('click', function () {
      if (!signIn()) toast('今天已经签过了，明天再来');
    });
    var feedBtn = panelEl.querySelector('#ppFeed');
    if (feedBtn) feedBtn.addEventListener('click', function () { feedPet(); });

    var nameInput = panelEl.querySelector('#ppName');
    nameInput.addEventListener('change', function () {
      var s = load();
      s.name = (nameInput.value || '').trim().slice(0, 8) || KINDS[s.kind].defName;
      save(s);
      renderPanel();
    });
    nameInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') nameInput.blur();
      e.stopPropagation();
    });

    // 形象切换
    panelEl.querySelectorAll('.pp-kind').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var k = btn.dataset.kind;
        var s = load();
        if (k === '__mine') {
          if (!s.color && !s.photo) {
            hint('还没有自定义形象，先上传一张照片吧');
            return;
          }
          if (!s.color) s.mode = 'photo';
        } else {
          s.kind = k;
          s.color = null;
          s.accent = null;
          s.mane = false;
          s.pattern = 'none';
          s.mode = 'vector';
          s.photo = null;
          if (!s.name || Object.keys(KINDS).some(function (x) { return KINDS[x].defName === s.name; })) {
            s.name = KINDS[k].defName;
          }
        }
        s.hidden = false;
        save(s);
        paint(); place(); renderPanel();
        say('我变成' + (k === '__mine' ? '你喜欢的样子' : KINDS[k].label) + '啦', 3000);
      });
    });

    // 上传
    panelEl.querySelector('#ppUpload').addEventListener('click', function () {
      imgInput.click();
    });

    // 微调骨架：只换外形，保留照片提取的毛色
    if (skelRow) {
      panelEl.querySelectorAll('#ppSkel button').forEach(function (b) {
        b.addEventListener('click', function () {
          var s = load();
          s.kind = b.dataset.s;
          save(s);
          paint();
          renderPanel();
        });
      });
    }

    // 卡通形象 / 照片原图
    if (modeRow) {      panelEl.querySelectorAll('#ppMode button').forEach(function (b) {
        b.addEventListener('click', function () {
          var s = load();
          s.mode = b.dataset.m;
          save(s);
          paint();
          renderPanel();
        });
      });
    }

    // 收起 / 显示
    panelEl.querySelector('#ppHide').addEventListener('click', function () {
      var s = load();
      s.hidden = !s.hidden;
      save(s);
      paint();
      if (s.hidden) { close(); toast('宠物缩成小球了，点一下就能叫回来'); }
      else renderPanel();
    });

    positionPanel();
  }

  function hint(msg) {
    var el = panelEl && panelEl.querySelector('#ppHint');
    if (el) { el.textContent = msg; el.classList.add('warn'); }
  }

  function toast(msg) {
    var t = document.createElement('div');
    t.className = 'pet-toast';
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(function () { t.classList.add('out'); }, 2400);
    setTimeout(function () { t.remove(); }, 2900);
  }

  /* ================= 上传照片 → 同款宠物 ================= */

  function compress(img, max) {
    var w = img.width, h = img.height;
    var sc = Math.min(1, max / Math.max(w, h));
    var cv = document.createElement('canvas');
    cv.width = Math.round(w * sc);
    cv.height = Math.round(h * sc);
    cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
    return cv.toDataURL('image/jpeg', 0.84);
  }

  // 主色提取：先取四角当背景色，再统计非背景像素的量化众数
  function dominantColors(img) {
    var W = 48, H = Math.max(8, Math.round(48 * img.height / img.width) || 48);
    var cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    var ctx = cv.getContext('2d');
    ctx.drawImage(img, 0, 0, W, H);
    var d;
    try { d = ctx.getImageData(0, 0, W, H).data; } catch (e) { return { main: null, second: null }; }

    function px(x, y) {
      var i = (y * W + x) * 4;
      return [d[i], d[i + 1], d[i + 2]];
    }
    function dist(a, b) {
      return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
    }

    var corners = [px(1, 1), px(W - 2, 1), px(1, H - 2), px(W - 2, H - 2)];
    var bg = [0, 0, 0];
    corners.forEach(function (c) { bg[0] += c[0] / 4; bg[1] += c[1] / 4; bg[2] += c[2] / 4; });

    var map = {}, keys = [];
    for (var i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 128) continue;
      var p = [d[i], d[i + 1], d[i + 2]];
      if (dist(p, bg) < 46) continue;                   // 背景
      var lum = 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];
      if (lum > 245 || lum < 12) continue;              // 纯白纯黑不要
      var k = ((p[0] >> 4) << 8) | ((p[1] >> 4) << 4) | (p[2] >> 4);
      if (!map[k]) { map[k] = { n: 0, r: 0, g: 0, b: 0 }; keys.push(k); }
      var m = map[k];
      m.n++; m.r += p[0]; m.g += p[1]; m.b += p[2];
    }

    var arr = keys.map(function (k) {
      var m = map[k];
      return { n: m.n, c: [Math.round(m.r / m.n), Math.round(m.g / m.n), Math.round(m.b / m.n)] };
    }).sort(function (a, b) { return b.n - a.n; });

    function hex(c) {
      return '#' + [c[0], c[1], c[2]].map(function (v) {
        return ('0' + clamp(v, 0, 255).toString(16)).slice(-2);
      }).join('').toUpperCase();
    }

    if (!arr.length) return { main: null, second: null };
    var main = arr[0].c;
    var second = null;
    for (var j = 1; j < arr.length; j++) {
      if (dist(arr[j].c, main) > 62) { second = arr[j].c; break; }
    }
    return { main: hex(main), second: second ? hex(second) : null };
  }

  var VISION_PROMPT =
    '你是一个宠物照片特征识别器。只输出一行 JSON，不要解释、不要代码块标记。\n' +
    '字段：\n' +
    'species：猫 / 狗 / 兔 / 仓鼠 / 鸟 / 狐 / 其他\n' +
    'ears：长 / 尖 / 圆 / 小\n' +
    'mane：true 或 false（颈部是否有一圈明显长毛）\n' +
    'pattern：纯色 / 斑块 / 条纹 / 斑点\n' +
    'mainColor：主体毛色的 #RRGGBB\n' +
    '示例：{"species":"猫","ears":"尖","mane":false,"pattern":"条纹","mainColor":"#8A7A6A"}';

  function parseJSON(text) {
    if (!text) return null;
    var s = String(text).replace(/```json/gi, '').replace(/```/g, '');
    var a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a < 0 || b < a) return null;
    try { return JSON.parse(s.slice(a, b + 1)); } catch (e) { return null; }
  }

  function visionDetect(dataUrl, cb) {
    var B = window.BYOK;
    if (!B || typeof B.vision !== 'function') { cb(null); return; }
    try {
      if (typeof B.ready === 'function' && !B.ready()) { cb(null); return; }
    } catch (e) { /* ready 抛错就当作不可用 */ }
    var p;
    try { p = B.vision(dataUrl, VISION_PROMPT); } catch (e) { cb(null); return; }
    if (!p || typeof p.then !== 'function') { cb(null); return; }
    p.then(function (r) {
      if (!r || !r.ok) { cb(null); return; }
      cb(parseJSON(r.text));
    }).catch(function () { cb(null); });
  }

  function skeletonFrom(vision, colors) {
    var ears = vision && vision.ears ? String(vision.ears) : '';
    if (ears.indexOf('长') >= 0) return 'rabbit';
    if (ears.indexOf('尖') >= 0) return 'wolf';
    if (ears.indexOf('圆') >= 0 || ears.indexOf('小') >= 0) return 'lion';

    // 没有识别结果时退回看体型比例：竖长 → 兔，横宽 → 狮
    return 'lion';
  }

  function patternFrom(vision) {
    var p = vision && vision.pattern ? String(vision.pattern) : '';
    if (p.indexOf('斑块') >= 0) return 'patch';
    if (p.indexOf('条纹') >= 0) return 'stripe';
    if (p.indexOf('斑点') >= 0) return 'spot';
    return 'none';
  }

  function handleUpload(file) {
    if (!/^image\//.test(file.type)) { hint('这个文件不是图片'); return; }
    hint('正在读取照片…');

    var fr = new FileReader();
    fr.onerror = function () { hint('照片读不出来，换一张试试'); };
    fr.onload = function () {
      var img = new Image();
      img.onerror = function () { hint('照片读不出来，换一张试试'); };
      img.onload = function () {
        var small = compress(img, 240);
        var colors = dominantColors(img);

        hint('正在识别它的样子…');
        visionDetect(small, function (vision) {
          var s = load();
          s.mode = 'vector';
          s.kind = skeletonFrom(vision, colors);
          s.color = (vision && /^#[0-9a-f]{6}$/i.test(vision.mainColor || '')) ? vision.mainColor : (colors.main || '#C9B49A');
          s.accent = colors.second ? shade(colors.second, 0.45) : shade(s.color, 0.62);
          s.mane = !!(vision && vision.mane) || s.kind === 'lion';
          s.pattern = patternFrom(vision);
          s.photo = small;
          save(s);

          place();
          paint();
          renderPanel();

          var sp = vision && vision.species ? vision.species : '它';
          hint(vision
            ? '认出来了：' + sp + '，' + (vision.ears || '') + '耳朵，毛色已按照片取色。不满意可以换一个形象。'
            : '没能调用模型，已按照片主色配了一只，骨架可手选。');
          say('我照着那张照片变成这样啦', 4000);
          flashMood('excited', 4000);
        });
      };
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  }

  /* ================= 对话 =================
     拍一下就聊。走的是页面里已经配好的模型接口（BYOK.chat），
     所以回答质量取决于你选的模型，不需要另外开账号。 */

  var CHAT_KEY = 'opc199_pet_chat_v1';
  var chatEl = null, chatLog = [], chatBusy = false;

  function loadChat() {
    try {
      var raw = localStorage.getItem(CHAT_KEY);
      chatLog = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(chatLog)) chatLog = [];
    } catch (e) { chatLog = []; }
    return chatLog;
  }

  function saveChat() {
    try { localStorage.setItem(CHAT_KEY, JSON.stringify(chatLog.slice(-24))); } catch (e) { /* 忽略 */ }
  }

  function persona() {
    var st = load(), lv = levelOf(st.exp);
    return [
      '你是「' + (st.name || '团子') + '」，一只住在 199 管理类联考备考页面上的小动物，现在是 Lv.' + lv.lv + '（' + lv.name + '）。',
      '你陪用户备考 199 管综：数学、逻辑、写作。也能陪聊两句、帮着缓一缓压力。',
      '说话要求：',
      '1. 像聊天，一次不超过 120 字，不要分点长篇罗列。',
      '2. 数学/逻辑题先给关键思路再给结论；题干信息不够就直说「这题我得看原题」。',
      '3. 不要用 Markdown 标题、表格、代码块、链接。',
      '4. 不编造真题和答案，不确定就说不确定。',
      '5. 不要卖萌过头，别每句都加语气词。'
    ].join('\n');
  }

  function needConfig() {
    return !(window.BYOK && typeof BYOK.chat === 'function' && BYOK.ready());
  }

  function openChat() {
    if (chatEl) { closeChat(); return; }
    hideBubble();
    if (openFlag) close();
    loadChat();
    chatEl = document.createElement('div');
    chatEl.id = 'petChat';
    document.body.appendChild(chatEl);
    paintChat();
    positionChat();
    setTimeout(function () { document.addEventListener('pointerdown', chatOutside); }, 0);
    var inp = chatEl.querySelector('#pcInput');
    if (inp && !chatBusy) inp.focus();
    flashMood('excited', 1400);
  }

  function closeChat() {
    document.removeEventListener('pointerdown', chatOutside);
    if (chatEl) { chatEl.remove(); chatEl = null; }
  }

  function chatOutside(e) {
    if (!chatEl) return;
    if (chatEl.contains(e.target) || (root && root.contains(e.target))) return;
    closeChat();
  }

  function positionChat() {
    if (!chatEl) return;
    var cw = chatEl.offsetWidth || 340;
    var ch = chatEl.offsetHeight || 320;
    var s = petSize();
    var v = viewport();

    var left = pos.x + s / 2 - cw / 2;
    left = clamp(left, 10, Math.max(10, v.w - cw - 10));

    var top = pos.y - ch - 12;
    if (top < 10) top = pos.y + s + 12;
    if (top + ch > v.h - 10) top = clamp(v.h - ch - 10, 10, Math.max(10, v.h - ch - 10));

    chatEl.style.left = left + 'px';
    chatEl.style.top = top + 'px';
  }

  function paintChat() {
    if (!chatEl) return;
    var st = load(), lv = levelOf(st.exp);
    // 重绘会把输入框也重建，先把用户正在打的字捞出来
    var prevInput = chatEl.querySelector('#pcInput');
    var keepText = prevInput ? prevInput.value : '';
    var keepFocus = prevInput && document.activeElement === prevInput;

    var body = loadChat().map(function (m) {
      var cls = m.r === 'me' ? 'pc-me' : (m.r === 'err' ? 'pc-err' : 'pc-pet');
      return '<div class="pc-msg ' + cls + '">' + esc(m.t) + '</div>';
    }).join('');

    if (!chatLog.length) {
      var needSign = st.lastSign !== dayStr();
      body = '<div class="pc-sys">拍我一下就能说话。<br>数学、逻辑、写作都能问，也能聊聊今天学得怎么样。<br>想换形象，长按我，或者点右上角的齿轮。</div>' +
        '<div class="pc-chiprow">' +
          (needSign ? '<button class="pc-chip pc-sign" id="pcSign">今天还没签到</button>' : '') +
          '<button class="pc-chip" data-q="今天该练点什么？">今天练什么</button>' +
          '<button class="pc-chip" data-q="数学怎么提分？">数学怎么提分</button>' +
          '<button class="pc-chip" data-q="我有点学不动了">学不动了</button>' +
        '</div>';
    }

    if (chatBusy) body += '<div class="pc-msg pc-pet pc-typing"><i></i><i></i><i></i></div>';

    var cfgRow = (needConfig() && !chatBusy)
      ? '<div class="pc-chiprow"><button class="pc-chip pc-cfg" id="pcCfg">去「模型配置」接一个模型</button></div>'
      : '';

    var last = chatLog[chatLog.length - 1];

    chatEl.innerHTML =
      '<div class="pc-head">' +
        '<div class="pc-ava">' + drawSVG(st, currentMood(), 34) + '</div>' +
        '<div class="pc-tt">' + esc(st.name || '团子') + '<span>Lv.' + lv.lv + ' · ' + MOOD_TEXT[currentMood()] + '</span></div>' +
        '<button class="pc-icon" id="pcSet" title="形象设置">⚙</button>' +
        '<button class="pc-icon" id="pcX" title="关闭">✕</button>' +
      '</div>' +
      '<div class="pc-body" id="pcBody">' + body + cfgRow + (last ? '' : '') + '</div>' +
      '<div class="pc-foot">' +
        '<input id="pcInput" maxlength="300" placeholder="跟' + esc(st.name || '团子') + '说点什么…" autocomplete="off">' +
        '<button class="pc-send" id="pcSend"' + (chatBusy ? ' disabled' : '') + '>发送</button>' +
      '</div>';

    var inp = chatEl.querySelector('#pcInput');
    if (keepText) inp.value = keepText;
    if (keepFocus) inp.focus();
    inp.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); sendChat(inp.value); inp.value = ''; }
    });
    chatEl.querySelector('#pcSend').addEventListener('click', function () {
      sendChat(inp.value);
      inp.value = '';
      inp.focus();
    });
    chatEl.querySelector('#pcX').addEventListener('click', closeChat);
    chatEl.querySelector('#pcSet').addEventListener('click', function () {
      closeChat();
      open();
    });
    chatEl.querySelectorAll('.pc-chip[data-q]').forEach(function (b) {
      b.addEventListener('click', function () { sendChat(b.dataset.q); });
    });
    var cfg = chatEl.querySelector('#pcCfg');
    if (cfg) cfg.addEventListener('click', function () {
      closeChat();
      if (typeof window.render === 'function') window.render('byok');
      else toast('到左侧「模型配置」里接一个模型');
    });
    var signChip = chatEl.querySelector('#pcSign');
    if (signChip) signChip.addEventListener('click', function () {
      closeChat();
      open();
    });

    var sc = chatEl.querySelector('#pcBody');
    sc.scrollTop = sc.scrollHeight;
    positionChat();
  }

  function sendChat(text) {
    text = (text || '').trim();
    if (!text || chatBusy) return;
    if (text.length > 300) text = text.slice(0, 300);
    chatLog.push({ r: 'me', t: text });
    saveChat();
    reply();
  }

  function reply() {
    chatBusy = true;
    paintChat();
    flashMood('excited', 6000);

    var done = function (res) {
      chatBusy = false;
      if (res && res.ok && res.text) {
        chatLog.push({ r: 'pet', t: String(res.text).trim().slice(0, 600) });
        saveChat();
        paintChat();
        flashMood('happy', 2200);
      } else {
        chatLog.push({ r: 'err', t: (res && res.error) || '没连上模型。' });
        saveChat();
        paintChat();
        flashMood('sad', 3200);
      }
    };

    if (!window.BYOK || typeof BYOK.chat !== 'function') {
      done({ ok: false, error: '这个页面里没有找到模型接口。' });
      return;
    }
    if (!BYOK.ready()) {
      done({ ok: false, error: '还没接模型：要先在「模型配置」里填接口地址和 API Key，再选一个模型。' });
      return;
    }

    var msgs = [{ role: 'system', content: persona() }];
    chatLog.slice(-10).forEach(function (m) {
      if (m.r === 'err') return;
      msgs.push({ role: m.r === 'me' ? 'user' : 'assistant', content: m.t });
    });

    BYOK.chat(msgs, { maxTokens: 600 }).then(done, function (e) {
      done({ ok: false, error: '请求出错了：' + ((e && e.message) || e) });
    });
  }

  /* ================= 样式 ================= */

  var CSS = [
    '#petRoot{position:fixed;left:0;top:0;z-index:55;display:flex;align-items:center;justify-content:center;',
    'touch-action:none;cursor:grab;user-select:none;-webkit-user-select:none;-webkit-tap-highlight-color:transparent;',
    'filter:drop-shadow(0 8px 14px rgba(48,40,30,.16));transition:opacity .25s ease;will-change:transform}',
    '#petRoot:hover .pet-svg{transform:scale(1.04)}',
    '#petRoot.dragging{cursor:grabbing}',
    '#petRoot.dragging .pet-svg{transform:scale(.96)}',
    '.pet-svg{display:block;overflow:visible;transition:transform .18s ease;animation:petBreath 3.6s ease-in-out infinite}',
    '.pet-dot{width:100%;height:100%;border-radius:50%;background:#FFFDF8;border:2px solid #C9D4EA;',
    'box-shadow:0 4px 12px rgba(48,40,30,.18);position:relative}',
    '.pet-dot::after{content:"";position:absolute;inset:0;margin:auto;width:8px;height:8px;border-radius:50%;',
    'background:#2C5FB8;opacity:.5}',
    '#petRoot:hover .pet-dot{border-color:#2C5FB8}',
    '#petRoot[data-mood="sleepy"] .pet-svg{animation-duration:5.4s}',
    '#petRoot[data-mood="excited"] .pet-svg{animation:petHop .7s ease-in-out infinite}',
    // 今天还没签到：头顶一颗小红点，一天只出现一次存在感
    '#petRoot[data-sign="1"]::after{content:"";position:absolute;top:5%;right:5%;width:9px;height:9px;border-radius:50%;',
    'background:#E2574C;box-shadow:0 0 0 3px #FFFDF8,0 2px 6px rgba(226,87,76,.45);pointer-events:none;',
    'animation:petSignPulse 2.4s ease-in-out infinite}',
    '@keyframes petSignPulse{0%,100%{transform:scale(1);opacity:1}50%{transform:scale(1.16);opacity:.85}}',
    '@keyframes petBreath{0%,100%{transform:translateY(0) scale(1)}50%{transform:translateY(-2.5px) scale(1.02)}}',
    '@keyframes petHop{0%,100%{transform:translateY(0)}45%{transform:translateY(-7px)}}',
    '@media (prefers-reduced-motion: reduce){.pet-svg{animation:none!important}}',

    '#petBubble{position:fixed;z-index:56;max-width:210px;padding:9px 13px;border-radius:14px;',
    'background:#FFFDF8;border:1px solid #E7DFD0;color:#3B3542;font-size:13px;line-height:1.55;',
    'box-shadow:0 10px 26px rgba(60,48,32,.14);pointer-events:none;',
    'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}',
    '#petBubble::after{content:"";position:absolute;left:var(--ba,50%);margin-left:-6px;width:12px;height:12px;',
    'background:#FFFDF8;border-right:1px solid #E7DFD0;border-bottom:1px solid #E7DFD0;',
    'bottom:-7px;transform:rotate(45deg)}',
    '#petBubble[data-below="1"]::after{bottom:auto;top:-7px;transform:rotate(-135deg)}',

    '#petPanel{position:fixed;z-index:190;box-sizing:border-box;width:338px;max-width:calc(100vw - 20px);padding:15px;border-radius:20px;',
    'max-height:calc(100vh - 20px);overflow-y:auto;overscroll-behavior:contain;',
    'background:#FFFFFF;border:1px solid #EDE6D8;box-shadow:0 20px 50px rgba(60,48,32,.18);',
    'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;',
    'color:#3B3542;animation:ppIn .18s ease-out}',
    '@keyframes ppIn{from{opacity:0;transform:translateY(6px) scale(.98)}to{opacity:1;transform:none}}',
    '.pp-head{display:flex;gap:12px;align-items:center}',
    '.pp-ava{width:62px;height:62px;flex:0 0 62px;border-radius:16px;background:#F7F5F0;display:flex;align-items:center;justify-content:center}',
    '.pp-info{flex:1;min-width:0}',
    '.pp-name-row{display:flex;align-items:center;gap:7px;margin-bottom:5px}',
    '.pp-name{width:78px;font-size:15px;font-weight:800;color:#2C3350;border:0;border-bottom:1px dashed transparent;',
    'background:transparent;padding:1px 0;font-family:inherit;outline:none}',
    '.pp-name:hover,.pp-name:focus{border-bottom-color:#C9D4EA}',
    '.pp-lv{font-size:11px;font-weight:700;color:#2C5FB8;background:#EAF0FA;padding:2px 7px;border-radius:20px;white-space:nowrap}',
    '.pp-bar{height:7px;border-radius:99px;background:#EEEAE1;overflow:hidden}',
    '.pp-bar i{display:block;height:100%;border-radius:99px;background:linear-gradient(90deg,#3E74CE,#78A3E4);transition:width .5s ease}',
    '.pp-meta{font-size:11px;color:#8C8578;margin-top:5px}',
    '.pp-stats{display:grid;grid-template-columns:repeat(4,1fr);gap:7px;margin:13px 0 12px}',
    '.pp-stats>div{background:#FAF8F3;border-radius:11px;padding:7px 2px;text-align:center}',
    '.pp-stats b{display:block;font-size:14.5px;color:#2C3350;font-variant-numeric:tabular-nums}',
    '.pp-stats b.ok{color:#2F8A57}',
    '.pp-stats b.coin{color:#B8791A}',
    '.pp-stats b.joy{color:#C0566C}',
    '.pp-stats span{font-size:10px;color:#8C8578}',

    // 签到 / 喂食 / 愉悦度
    '.pp-daily{margin:0 0 13px;padding:11px 12px 10px;border-radius:14px;',
    'background:linear-gradient(180deg,#FFFBF2,#FBF7EE);border:1px solid #F3EBDB}',
    '.pp-joy-head{display:flex;align-items:baseline;justify-content:space-between;margin-bottom:6px}',
    '.pp-joy-k{font-size:11.5px;color:#6E6878;font-weight:600}',
    '.pp-joy-v{font-size:10.5px;color:#A79B85;font-variant-numeric:tabular-nums}',
    '.pp-joy-v b{font-size:14px;color:#C0566C;font-weight:800;margin-right:1px}',
    '.pp-joy{height:7px;border-radius:99px;background:#EFE7D8;overflow:hidden}',
    '.pp-joy i{display:block;height:100%;border-radius:99px;background:linear-gradient(90deg,#F0B65C,#E1806A);',
    'transition:width .45s ease}',
    '.pp-acts{display:flex;gap:7px;margin-top:10px}',
    '.pp-act{flex:1;height:34px;border-radius:11px;font-size:12px;font-weight:700;cursor:pointer;',
    'font-family:inherit;transition:.16s;border:1px solid transparent;white-space:nowrap}',
    '.pp-act.sign{background:#EAF0FA;color:#2C5FB8;border-color:#D7E2F5}',
    '.pp-act.sign:hover{background:#DFE9F9}',
    '.pp-act.sign.done{background:#F2EFE8;color:#9A9385;border-color:#EDE6D8;font-weight:600}',
    '.pp-act.feed{background:#B8791A;color:#FFF9EC;border-color:#AD7018;box-shadow:0 3px 8px rgba(184,121,26,.22)}',
    '.pp-act.feed:hover{background:#A86C14}',
    '.pp-act.feed.off{background:#F2EFE8;color:#A9A197;border-color:#EDE6D8;box-shadow:none}',
    '.pp-note{font-size:11px;color:#9A9385;line-height:1.55;margin-top:7px}',
    '.pp-label{font-size:11px;color:#8C8578;margin-bottom:7px}',
    '.pp-kinds{display:grid;grid-template-columns:repeat(4,1fr);gap:7px}',
    '.pp-kind{display:flex;flex-direction:column;align-items:center;gap:1px;padding:5px 2px 4px;border-radius:13px;',
    'border:1.5px solid #EEEAE1;background:#FCFBF8;cursor:pointer;transition:.16s;font-family:inherit}',
    '.pp-kind span{font-size:10.5px;color:#6E6878}',
    '.pp-kind:hover{border-color:#C9D4EA;background:#F6F9FE}',
    '.pp-kind.on{border-color:#2C5FB8;background:#EEF3FB;box-shadow:0 0 0 3px rgba(44,95,184,.09)}',
    '.pp-upload{margin-top:12px;width:100%;height:42px;border-radius:13px;border:1.5px dashed #CFC6B4;background:#FCFBF8;',
    'color:#4A5468;font-size:13px;font-weight:700;cursor:pointer;font-family:inherit;transition:.16s;',
    'display:flex;align-items:center;justify-content:center;gap:6px}',
    '.pp-cam{width:17px;height:17px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round;flex:0 0 17px}',
    '.pp-upload:hover{border-color:#2C5FB8;color:#2C5FB8;background:#F6F9FE}',
    '.pp-hint{font-size:11px;color:#9A9385;line-height:1.55;margin-top:7px}',
    '.pp-hint.warn{color:#A9682A}',
    '.pp-skel{display:flex;align-items:center;gap:5px;margin-top:8px;font-size:11px;color:#8C8578}',
    '.pp-skel button{height:24px;padding:0 9px;border-radius:8px;border:1px solid #EEEAE1;background:#FCFBF8;',
    'font-size:11px;color:#6E6878;cursor:pointer;font-family:inherit;transition:.16s}',
    '.pp-skel button.on{border-color:#2C5FB8;background:#EEF3FB;color:#2C5FB8;font-weight:700}',
    '.pp-mode{display:flex;gap:6px;margin-top:8px}',
    '.pp-mode button{flex:1;height:30px;border-radius:10px;border:1px solid #EEEAE1;background:#FCFBF8;',
    'font-size:11.5px;color:#6E6878;cursor:pointer;font-family:inherit;transition:.16s}',
    '.pp-mode button.on{border-color:#2C5FB8;background:#EEF3FB;color:#2C5FB8;font-weight:700}',
    '.pp-foot{display:flex;justify-content:space-between;align-items:center;margin-top:12px;padding-top:10px;border-top:1px solid #F1EDE4}',
    '.pp-mood{font-size:11.5px;color:#6E6878}',
    '.pp-link{background:none;border:0;color:#8C8578;font-size:11.5px;cursor:pointer;font-family:inherit;text-decoration:underline;padding:2px}',
    '.pp-link:hover{color:#2C5FB8}',
    '.pet-toast{position:fixed;left:50%;transform:translateX(-50%);bottom:96px;z-index:215;background:#2C3350;color:#fff;',
    'font-size:12.5px;padding:10px 16px;border-radius:12px;box-shadow:0 10px 28px rgba(20,20,40,.24);',
    'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;transition:.4s;max-width:78vw;text-align:center}',
    '.pet-toast.out{opacity:0;transform:translateX(-50%) translateY(8px)}',

    // 对话卡
    '#petChat{position:fixed;z-index:195;box-sizing:border-box;width:340px;max-width:calc(100vw - 20px);border-radius:20px;',
    'background:#FFFDF8;border:1px solid #EDE6D8;box-shadow:0 22px 54px rgba(60,48,32,.2);',
    'display:flex;flex-direction:column;overflow:hidden;animation:ppIn .18s ease-out;',
    'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#3B3542}',
    '.pc-head{display:flex;align-items:center;gap:9px;padding:10px 12px;border-bottom:1px solid #F1EDE4;flex:0 0 auto}',
    '.pc-ava{width:34px;height:34px;flex:0 0 34px;border-radius:11px;background:#F7F5F0;overflow:hidden;',
    'display:flex;align-items:center;justify-content:center}',
    '.pc-tt{flex:1;min-width:0;font-size:13px;font-weight:800;color:#2C3350;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.pc-tt span{font-weight:600;font-size:10.5px;color:#8C8578;margin-left:5px}',
    '.pc-icon{width:26px;height:26px;flex:0 0 26px;border-radius:9px;border:0;background:transparent;color:#9A9385;',
    'font-size:13px;cursor:pointer;line-height:1;font-family:inherit;transition:.15s}',
    '.pc-icon:hover{background:#F3EFE6;color:#2C5FB8}',
    '.pc-body{padding:11px 12px;overflow-y:auto;overscroll-behavior:contain;max-height:46vh;min-height:88px;',
    'display:flex;flex-direction:column;gap:8px}',
    '.pc-msg{max-width:86%;font-size:12.5px;line-height:1.62;padding:8px 11px;border-radius:13px;',
    'white-space:pre-wrap;word-break:break-word}',
    '.pc-pet{align-self:flex-start;background:#F4F1E9;color:#3B3542;border-bottom-left-radius:5px}',
    '.pc-me{align-self:flex-end;background:#2C5FB8;color:#fff;border-bottom-right-radius:5px}',
    '.pc-err{align-self:flex-start;background:#FDF1EC;color:#A5543A;border:1px solid #F2D9CF;font-size:12px}',
    '.pc-sys{align-self:center;font-size:11px;color:#9A9385;text-align:center;line-height:1.7;padding:2px 0}',
    '.pc-chiprow{display:flex;flex-wrap:wrap;gap:6px;justify-content:center;padding:2px 0}',
    '.pc-chip{height:27px;padding:0 11px;border-radius:99px;border:1px solid #E7E1D3;background:#FCFBF8;',
    'font-size:11.5px;color:#5C6478;cursor:pointer;font-family:inherit;transition:.15s}',
    '.pc-chip:hover{border-color:#2C5FB8;color:#2C5FB8;background:#F6F9FE}',
    '.pc-chip.pc-sign{background:#FDF4E3;border-color:#EFD9B0;color:#A8691A;font-weight:700}',
    '.pc-chip.pc-sign:hover{background:#FBEDD4;border-color:#DFC185;color:#8E5712}',
    '.pc-typing{display:flex;gap:3px;align-items:center;padding:11px 12px}',
    '.pc-typing i{width:5px;height:5px;border-radius:50%;background:#B9B2A2;animation:pcDot 1.1s infinite}',
    '.pc-typing i:nth-child(2){animation-delay:.15s}',
    '.pc-typing i:nth-child(3){animation-delay:.3s}',
    '@keyframes pcDot{0%,60%,100%{opacity:.35;transform:translateY(0)}30%{opacity:1;transform:translateY(-3px)}}',
    '.pc-foot{display:flex;gap:7px;padding:9px 11px 11px;border-top:1px solid #F1EDE4;flex:0 0 auto}',
    '.pc-foot input{flex:1;min-width:0;height:36px;border-radius:11px;border:1px solid #E7E1D3;background:#FCFBF8;',
    'padding:0 11px;font-size:12.5px;font-family:inherit;color:#3B3542;outline:none;transition:.15s}',
    '.pc-foot input:focus{border-color:#2C5FB8;background:#FFFFFF}',
    '.pc-send{width:56px;flex:0 0 56px;height:36px;border-radius:11px;border:0;background:#2C5FB8;color:#fff;',
    'font-size:12.5px;font-weight:700;cursor:pointer;font-family:inherit;transition:.15s}',
    '.pc-send:hover{background:#24509E}',
    '.pc-send:disabled{background:#C6D0E2;cursor:default}',

    '@media (max-width:540px){#petPanel{width:calc(100vw - 20px);max-width:340px}}'
  ].join('');

  function injectCSS() {
    if (document.getElementById('petStyle')) return;
    var s = document.createElement('style');
    s.id = 'petStyle';
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  /* ================= 初始化 ================= */

  function init() {
    injectCSS();
    build();

    // 页面重新可见时刷新形象（跨天情绪会变）
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) { paint(); place(); }
    });

    // 第一次见面讲清楚它能干什么
    setTimeout(function () {
      var st = load();
      if (st.hidden) return;
      if (!st.greeted) {
        st.greeted = true;
        save(st);
        say('我是你的学习搭子。拍我一下就能聊天，长按我换形象', 7600);
        return;
      }
      var m = currentMood();
      var pool = MOOD_SAY[m] || MOOD_SAY.happy;
      say(pool[Math.floor(Math.random() * pool.length)], 4600);
    }, 1600);

    // 今天还没签到：一天只轻轻提一句，别追着念
    setTimeout(function () {
      var st = load();
      var t = dayStr();
      if (st.hidden || st.lastSign === t || st.tipDay === t) return;
      if (openFlag || chatEl || quietMode || document.hidden) return;
      st.tipDay = t;
      save(st);
      say('今天还没签到，长按我领 1 积分口粮', 6200);
      flashMood('hungry', 4000);
    }, 11000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  /* ================= 对外接口 ================= */

  window.Pet = {
    exp: exp,
    say: say,
    open: open,
    close: close,
    paint: paint,
    // 模考作答时把宠物退到背景，别抢注意力
    quiet: function (on) { quietMode = !!on; paint(); },
    reload: function () {
      cache = null;
      var s = load();
      if (s.pos && typeof s.pos.x === 'number') pos = { x: s.pos.x, y: s.pos.y };
      paint();
      place();
    },
    state: function () { return JSON.parse(JSON.stringify(load())); },
    // 签到 / 喂食 / 数值
    sign: signIn,
    feed: feedPet,
    coins: function () {
      var st = load();
      return {
        coins: st.coins || 0,
        joy: st.joy,
        signToday: st.lastSign === dayStr(),
        feedLeft: feedLeft(st),
        adult: isAdult(st)
      };
    },
    // 拍一拍 → 聊天
    chat: function () { openChat(); },
    ask: function (text) { if (!chatEl) openChat(); sendChat(text); },
    // 内部用：拿指定状态渲染一张 SVG（调试 / 预览用，不影响已保存的宠物）
    _draw: function (st, mood, size) {
      return drawSVG(st || load(), mood || currentMood(), size || 120);
    },
    level: function () {
      var st = load();
      return { lv: levelOf(st.exp).lv, name: levelOf(st.exp).name, exp: st.exp };
    },
    show: function () {
      var s = load();
      var was = s.hidden;
      s.hidden = false;
      save(s);
      paint();
      if (was) say('我回来啦', 3000);
    },
    reset: function () {
      try { localStorage.removeItem(KEY); } catch (e) { /* 忽略 */ }
      try { localStorage.removeItem(CHAT_KEY); } catch (e) { /* 忽略 */ }
      chatLog = [];
      closeChat();
      cache = null;
      var st = load();
      pos = defaultPos();
      save(st);
      place();
      paint();
      close();
    }
  };
})();
