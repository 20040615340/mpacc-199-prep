// ============================================================
// 真题补丁：图形还原 + 一题多问合并
// ------------------------------------------------------------
// 原卷里以图片/表格呈现的信息，题库正文是纯文字，做题时会缺条件。
// 本文件按题号补齐：能精确还原的画成矢量（表格 / 方阵 / 卡片），
// 并把「一题两问」按共用材料合并，抽题时不拆开。
//
// 凡无法从文字确定形状的图，标 needOriginal，界面只提示、不画假图。
// ============================================================

(function () {
  'use strict';

  /* ---------------- 样式 ---------------- */

  var css = ''
    + '.q-group{background:#fdfaf0;border:1px solid #efe6cf;border-left:3px solid var(--accent);border-radius:8px;padding:12px 14px;margin:10px 0 12px;font-size:14px;line-height:1.75;white-space:pre-line;color:#3a3a3a}'
    + '.q-group-hd{display:flex;align-items:center;gap:8px;flex-wrap:wrap;row-gap:4px;font-size:11.5px;color:#9a7b2e;letter-spacing:.4px;margin-bottom:7px;white-space:normal}'
    + '.q-group-hd .g-chip{background:#f6e7bd;color:#8a6416;border-radius:4px;padding:1px 6px;font-weight:700;white-space:nowrap;flex:none}'
    + '.qfig{margin:12px 0 14px;padding:14px;background:#fff;border:1px solid var(--line);border-radius:8px;overflow-x:auto}'
    + '.qfig-cap{font-size:12px;color:var(--muted);text-align:center;margin-top:8px}'
    + '.qfig table{border-collapse:collapse;margin:0 auto;font-size:14px}'
    + '.qfig td,.qfig th{border:1px solid #d9d3c4;width:38px;height:38px;text-align:center;vertical-align:middle;padding:0;line-height:1.2}'
    + '.qfig th{background:#f7f4ec;font-weight:600;font-size:13px}'
    + '.qfig td.blank{background:#fcfbf7;color:#c9c3b4}'
    + '.qfig table.qfig-data td,.qfig table.qfig-data th{width:auto;min-width:64px;height:auto;padding:7px 11px;font-size:13px;line-height:1.4}'
    + '.qfig table.qfig-data th:first-child,.qfig table.qfig-data td:first-child{white-space:nowrap;text-align:left}'
    + '.qfig-cards{display:flex;gap:8px;justify-content:center;flex-wrap:wrap}'
    + '.qfig-card{width:52px;height:66px;border:1px solid #cfc8b8;border-radius:6px;display:flex;align-items:center;justify-content:center;font-size:19px;background:#fffdf7;box-shadow:0 1px 2px rgba(0,0,0,.05)}'
    + '.qfig-note{font-size:12.5px;color:#8a6416;background:#fdf6e3;border:1px dashed #e6d3a3;border-radius:6px;padding:8px 10px;line-height:1.6}'
    + '.q-opt-fig{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px}'
    + '.q-opt-fig .option{display:flex;flex-direction:column;align-items:center;gap:6px;height:auto;padding:10px}'
    + '.q-opt-fig .option .opt-letter{font-size:12px;color:var(--muted)}'
    + '.q-group-fold{margin:10px 0 12px}'
    + '.q-group-fold>summary{cursor:pointer;font-size:12px;color:#8a6416;background:#fdf6e3;border:1px dashed #e6d3a3;border-radius:6px;padding:6px 10px;list-style:none}'
    + '.q-group-fold>summary::-webkit-details-marker{display:none}'
    + '.q-group-fold>summary:before{content:"\\25B8  ";font-size:10px}'
    + '.q-group-fold[open]>summary:before{content:"\\25BE  ";font-size:10px}'
    + '.q-group-fold[open]>summary{border-radius:6px 6px 0 0;border-bottom:none}'
    + '.q-group-fold .q-group{margin-top:0;border-radius:0 0 8px 8px}'
    + '@media (max-width:768px){'
    + '.qfig{padding:10px}.qfig td,.qfig th{width:32px;height:32px;font-size:13px}'
    + '.qfig-card{width:44px;height:56px;font-size:16px}'
    + '.q-group{padding:10px 11px;font-size:13.5px}'
    + '}'
    // 窄屏数据表：压掉单元格内边距与最小宽度，让整表落在卡片内，不再需要横向拖动
    + '@media (max-width:520px){'
    + '.qfig table.qfig-data{width:100%}'
    + '.qfig table.qfig-data td,.qfig table.qfig-data th{min-width:0;padding:5px 4px;font-size:12px;line-height:1.35}'
    + '.qfig table.qfig-data th{font-size:11.5px}'
    + '.qfig table.qfig-data td:first-child,.qfig table.qfig-data th:first-child{white-space:normal;min-width:44px}'
    + '}';

  function injectCss() {
    if (document.getElementById('qfigStyle')) return;
    var s = document.createElement('style');
    s.id = 'qfigStyle';
    s.textContent = css;
    document.head.appendChild(s);
  }

  /* ---------------- 工具 ---------------- */

  // 把二维数组渲染成表格。空字符串渲染成空格子。
  // opts.head 给表头，opts.data 为 true 时按数据表排版（列宽自适应，不固定方格）
  function grid(rows, opts) {
    opts = opts || {};
    var head = opts.head || null;
    var cls = opts.data ? ' class="qfig-data"' : '';
    var html = '<table' + cls + '>';
    if (head) {
      html += '<tr>' + head.map(function (h) { return '<th>' + (h || '') + '</th>'; }).join('') + '</tr>';
    }
    rows.forEach(function (row) {
      html += '<tr>' + row.map(function (c) {
        if (c === '' || c == null) return '<td class="blank"></td>';
        return '<td>' + c + '</td>';
      }).join('') + '</tr>';
    });
    return html + '</table>';
  }

  function fig(inner, cap) {
    return '<div class="qfig">' + inner + (cap ? '<div class="qfig-cap">' + cap + '</div>' : '') + '</div>';
  }

  /* ---------------- 数据 ---------------- */

  // 题组：共用材料。q 覆盖用于把「接上题」的压缩题干还原成干净问句。
  var GROUPS = {
    '2019-g30': {
      id: '2019-g30', members: ['2019-l30', '2019-l31'],
      intro: '某单位拟派遣 3 名德才兼备的干部到西部山区进行精准扶贫。报名者踊跃，经过考察，最终确定了陈甲、傅乙、赵丙、邓丁、刘戊、张己 6 名候选人。根据工作需要，派遣还需要满足以下条件：\n(1) 若派遣陈甲，则派遣邓丁但不派遣张己。\n(2) 若傅乙、赵丙至少派遣 1 人，则不派遣刘戊。'
    },
    '2019-g49': {
      id: '2019-g49', members: ['2019-l49', '2019-l50'],
      intro: '某食堂采购 4 类（各种蔬菜名称的后一个字相同，即为一类）共 12 种蔬菜：芹菜、菠菜、韭菜、青椒、红椒、黄椒、黄瓜、冬瓜、丝瓜、扁豆、毛豆、豇豆，并根据若干条件将其分成 3 组，准备在早、中、晚三餐中分别使用。已知条件如下：\n(1) 同一类别的蔬菜不在一组。\n(2) 芹菜不能在黄椒那一组，冬瓜不能在扁豆那一组。\n(3) 毛豆必须与红椒或韭菜在同一组。\n(4) 黄椒必须与豇豆在同一组。'
    },
    '2019-g54': {
      id: '2019-g54', members: ['2019-l54', '2019-l55'],
      intro: '某园艺公司打算在如下形状的花圃中栽种玫瑰、兰花和菊花三个品种的花卉。拟栽种的玫瑰有紫、红、白 3 种颜色，兰花有红、白、黄 3 种颜色，菊花有白、黄、蓝 3 种颜色。栽种需满足如下要求：\n(1) 每个六边形格子中仅栽种一个品种、一种颜色的花。\n(2) 每个品种只栽种两种颜色的花。\n(3) 相邻格子中的花，其品种与颜色均不相同。'
    }
  };

  // 题号 → 组 id
  var MEMBER = {};
  Object.keys(GROUPS).forEach(function (k) {
    GROUPS[k].members.forEach(function (qid) { MEMBER[qid] = k; });
  });

  // 题干重写：合并题组后只保留问句，避免与共用材料重复
  var REWRITE = {
    '2019-l30': '以下哪项的派遣人选和上述条件不矛盾？',
    '2019-l31': '如果陈甲、刘戊至少派遣 1 人，则可以得出以下哪项？',
    '2019-l49': '根据以上信息，可以得出以下哪项？',
    '2019-l50': '如果韭菜、青椒与黄瓜在同一组，则可得出以下哪项？',
    '2019-l54': '若格子 5 中是红色的花，则以下哪项是不可能的？',
    '2019-l55': '若格子 5 中是红色的玫瑰，且格子 3 中是黄色的花，则可以得出以下哪项？'
  };

  // 配图
  var FIGS = {
    // 2019 第 36 题：6×6 方阵，已填部分汉字
    '2019-l36': fig(grid([
      ['', '乐', '', '御', '书', ''],
      ['', '', '', '乐', '', ''],
      ['射', '御', '书', '', '礼', ''],
      ['', '射', '', '', '数', '礼'],
      ['御', '', '数', '', '', '射'],
      ['', '', '', '', '', '书']
    ]), '图 6 · 6×6 方阵（已填入部分汉字）'),

    // 2019 第 40 题：6 张卡片，一面汉字一面数字
    '2019-l40': fig(
      '<div class="qfig-cards">'
      + ['虎', '6', '菊', '7', '鹰', '8'].map(function (c) {
        return '<div class="qfig-card">' + c + '</div>';
      }).join('')
      + '</div>', '图 7 · 展示面朝上的 6 张卡片'
    ),

    // 2024 第 45 题：5×5 方阵，五谷
    '2024-l45': fig(grid([
      ['稷', '麦', '', '', '黍'],
      ['麦', '豆', '', '', ''],
      ['', '', '', '①', ''],
      ['', '', '黍', '', '麦'],
      ['', '稷', '', '', '稻']
    ]), '5×5 方阵（① 为待填格）'),

    // 2025 第 49 题：5×5 方阵，五味，要求含两条对角线
    '2025-l49': fig(grid([
      ['①', '', '', '', '辣'],
      ['', '', '', '', '②'],
      ['', '', '苦', '', ''],
      ['', '', '', '', '甜'],
      ['酸', '', '', '', '']
    ]), '5×5 方阵（①② 为待填格）'),

    // 2021 第 52 题：五种除冰剂特征表
    '2021-l52': fig(grid([
      ['I', '快', '高', '高', '高'],
      ['II', '中等', '中', '低', '中'],
      ['III', '较慢', '低', '低', '中'],
      ['IV', '快', '中', '中', '低'],
      ['V', '较慢', '低', '低', '低']
    ], { head: ['类型', '融冰速度', '破坏道路设施', '污染土壤', '污染水体'], data: true }), '表 1 · 五种除冰剂的各项特征'),

    // 2025 第 44 题：三组检查描述及正确数量
    '2025-l44': fig(grid([
      ['描述一', '乙', '甲', '丁', '丁', '丙', '2'],
      ['描述二', '丙', '甲', '乙', '甲', '丁', '2'],
      ['描述三', '甲', '丙', '丁', '乙', '甲', '3']
    ], { head: ['', '①', '②', '③', '④', '⑤', '对应情况描述正确的数量'], data: true }), '三组描述与各自说对的项数'),

    // 2025 第 54 题：9 个考场的时间安排
    '2025-l54': fig(grid([
      ['上午 09:00~11:00', '已安排', '1 个考场', '1 个考场', '已安排', '1 个考场'],
      ['下午 14:00~16:00', '已安排', '无监考', '例会', '2 个考场', '已安排'],
      ['晚上 18:30~20:30', '1 个考场（2 人）', '1 个考场', '1 个考场', '1 个考场（2 人）', '已安排']
    ], { head: ['时间 / 星期', '星期一', '星期二', '星期三', '星期四', '星期五'], data: true }), '9 个考场的时间安排'),

    // 2014 第 29 题：6 位考生对 3 个景点的作答
    '2014-l29': fig(grid([
      ['第一位', '天坛', '天坛', '天安门'],
      ['第二位', '天安门', '天安门', '天坛'],
      ['第三位', '故宫', '故宫', '天坛'],
      ['第四位', '天坛', '天安门', '故宫'],
      ['第五位', '天安门', '故宫', '天安门'],
      ['第六位', '故宫', '天安门', '故宫']
    ], { head: ['考生', '第 1 题', '第 2 题', '第 3 题'], data: true }), '6 位考生的作答')
  };

  // 原卷图形在解析文本里已被抹掉（只剩编号或错乱结构），无法还原。
  // 不画相似的假图，只如实提示，避免误导判断。
  var NEED_ORIGINAL = {
    '2019-l33': '本题原卷的 A~E 五个选项是论证结构示意图（箭头连接），文字版无法还原箭头关系，需对照原卷作答。',
    '2019-l54': '本题原卷附花圃示意图（12 个六边形格子编号 1~12），图形无法从文字还原；题干保留全部栽种约束条件。',
    '2019-l55': '本题原卷附花圃示意图（12 个六边形格子编号 1~12），图形无法从文字还原；题干保留全部栽种约束条件。',
    '2021-l45': '本题原卷附 5×5 方阵与粗线分区示意图，图中已填词与分区边界在解析中丢失，无法还原，需对照原卷作答。',
    '2025-l41': '本题原卷给出三组图形符号（方块/星形等），符号本身在解析中丢失，无法还原，需对照原卷作答。'
  };

  /* ---------------- 合并进题库 ---------------- */

  // 给单道题挂上补丁（题库扁平化之后调用）
  function applyTo(q) {
    if (!q || !q.id) return q;
    if (REWRITE[q.id]) q.q = REWRITE[q.id];
    if (FIGS[q.id]) q.fig = FIGS[q.id];
    if (NEED_ORIGINAL[q.id]) q.needOriginal = NEED_ORIGINAL[q.id];
    var g = MEMBER[q.id];
    if (g) {
      var grp = GROUPS[g];
      q.group = grp;
      q.groupIdx = grp.members.indexOf(q.id) + 1;
      q.groupTotal = grp.members.length;
    }
    return q;
  }

  /* -------- 原文前言：用真题原卷文本替换压缩过的题干 -------- */

  // logic_stem.js 里是按年份抽取的原卷前言与问句（逐字照抄）。
  // 有前言的题：q.q = 前言 + 问句；属于共用材料块的题：材料进 q.group，问句单独呈现。
  // 原卷 PDF 里的公式/符号是 LaTeX，正文里直接显示会露出 $\blacksquare$ 这类源码，这里换成字符。
  var LATEX_SYM = {
    '\\blacksquare': '■', '\\square': '□', '\\blacktriangle': '▲', '\\triangle': '△',
    '\\bigstar': '★', '\\star': '★', '\\because': '∵', '\\therefore': '∴',
    '\\bullet': '●', '\\circ': '○', '\\times': '×', '\\div': '÷', '\\cdot': '·'
  };
  var SUB_DIGIT = { '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉' };

  function demath(s) {
    // 原卷里以图片形式存在的表格/图形：Markdown 图片语法直接渲染会露出 ![](...)，
    // 一律剥掉——能还原的图由 FIGS 画，不能还原的由 NEED_ORIGINAL 提示。
    return String(s || '')
      .replace(/!\[[\s\S]*?\]\([^)]*\)/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .replace(/\$([^$]+)\$/g, function (_, body) {
      var t = body.replace(/\\text\{([^}]*)\}/g, '$1')
        .replace(/\\([A-Za-z]+)/g, function (m, name) {
          return LATEX_SYM['\\' + name] || name;
        })
        .replace(/_(\d)/g, function (_, d) { return SUB_DIGIT[d] || d; })
        .replace(/\s+/g, ' ')
        .trim();
      return t;
    });
  }

  // 原卷里以 markdown 表格形式给出的数据表：能画成图的已由 FIGS 处理（这里剥掉，避免重复），
  // 画不出的转成 HTML 表格直接显示，总比露出一排竖线可读。
  var MD_TABLE = /(^[ \t]*\|.*\|[ \t]*\r?\n?)+/gm;

  function mdRows(block) {
    return block.split(/\r?\n/).filter(function (l) { return l.trim(); }).filter(function (l) {
      return !/^\s*\|[\s:|-]+\|\s*$/.test(l);          // 丢弃 |---|---| 分隔行
    }).map(function (l) {
      return l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(function (c) { return c.trim(); });
    });
  }

  function mdToHtml(text) {
    return String(text || '').replace(MD_TABLE, function (block) {
      var rows = mdRows(block);
      if (rows.length < 2) return block;
      var html = '<div class="qfig" style="margin:10px 0 0"><table class="qfig-data">';
      rows.forEach(function (cells) {
        html += '<tr>' + cells.map(function (c) { return '<td>' + (c || '') + '</td>'; }).join('') + '</tr>';
      });
      return html + '</table></div>';
    });
  }

  function dropMdTables(text) {
    return String(text || '').replace(MD_TABLE, '').replace(/\n{3,}/g, '\n\n');
  }

  function applyStems(list) {
    var S = window.LOGIC_STEM;
    if (!S) return 0;
    var byId = {};
    list.forEach(function (q) { byId[q.id] = q; });
    var applied = 0;

    Object.keys(S.groups || {}).forEach(function (gid) {
      var g = S.groups[gid];
      var members = (g.members || []).filter(function (id) { return byId[id]; });
      if (members.length < 2) return;
      var intro = demath(g.intro);
      var hasFig = members.some(function (id) { return !!FIGS[id]; });
      var grp = { id: gid, members: members, intro: hasFig ? dropMdTables(intro) : mdToHtml(intro), label: g.label || '', fromStem: true };
      GROUPS[gid] = grp;
      members.forEach(function (id, i) {
        MEMBER[id] = gid;
        var t = byId[id];
        t.group = grp;
        t.groupIdx = i + 1;
        t.groupTotal = members.length;
      });
    });

    Object.keys(S.items || {}).forEach(function (id) {
      var it = S.items[id], q = byId[id];
      if (!q || !it.ask) return;
      var pre = demath(it.pre || '').trim();
      pre = FIGS[id] ? dropMdTables(pre) : mdToHtml(pre);
      var ask = demath(it.ask).trim();
      q.pre = pre;
      q.ask = ask;
      q.q = it.grp ? ask : (pre ? pre + '\n' + ask : ask);
      applied++;
    });
    return applied;
  }

  /* -------- 自动合并「（接上题）」：从上一题题干里拆出共用材料 -------- */

  var SUB_RE = /^[（(]接上题[）)]\s*/;

  // 把「材料。问句？」拆成两段。材料太短或没有句号则不拆，避免把纯问句当材料。
  function splitIntro(text) {
    text = String(text || '');
    var i = text.lastIndexOf('？');
    if (i < 0) i = text.lastIndexOf('?');
    if (i < 0) return null;
    var cut = text.lastIndexOf('。', i);
    if (cut < 0) return null;
    var intro = text.slice(0, cut + 1).trim();
    var ask = text.slice(cut + 1).trim();
    if (intro.length < 12 || ask.length < 3) return null;
    return { intro: intro, ask: ask };
  }

  function enhance(list) {
    injectCss();
    list = list || [];
    var byId = {};
    list.forEach(function (q) { byId[q.id] = q; });
    list.forEach(applyTo);                    // 手写补丁优先

    list.forEach(function (q) {
      var m = SUB_RE.exec(q.q || '');
      if (!m) return;

      var n = parseInt(String(q.id).split('-l')[1], 10);
      if (!n || n <= 1) return;
      var prev = byId[String(q.id).replace(/-l\d+$/, '-l' + (n - 1))];
      if (!prev) return;

      // 上一题已经在某个组里（含自动组）：本题并入同一组
      if (prev.group) {
        var g = prev.group;
        if (g.members.indexOf(q.id) < 0) g.members.push(q.id);
        MEMBER[q.id] = g.id;                 // 第三问往后也要登记，否则抽题时会被当成独立题重复出现
        g.members.forEach(function (id, i) {
          var t = byId[id];
          if (t) { t.group = g; t.groupIdx = i + 1; t.groupTotal = g.members.length; }
        });
        q.q = q.q.replace(SUB_RE, '');
        return;
      }

      var sp = splitIntro(String(prev.q || '').replace(SUB_RE, ''));
      if (!sp) return;

      var gid = 'auto-' + prev.id;
      GROUPS[gid] = { id: gid, members: [prev.id, q.id], intro: sp.intro, auto: true };
      MEMBER[prev.id] = gid;
      MEMBER[q.id] = gid;
      prev.q = sp.ask;
      q.q = q.q.replace(SUB_RE, '');
      prev.group = GROUPS[gid]; prev.groupIdx = 1; prev.groupTotal = 2;
      q.group = GROUPS[gid]; q.groupIdx = 2; q.groupTotal = 2;
    });

    // 原文前言最后覆盖：原卷文本优先于上面所有压缩版题干与启发式合并
    applyStems(list);
    return list;
  }

  window.Q_ENHANCE = {
    groups: GROUPS,
    member: MEMBER,
    figs: FIGS,
    applyTo: applyTo,
    enhance: enhance,
    // 给渲染层用：抽题时把同组题打包成一个单元
    units: function (list) {
      var seen = {}, out = [];
      list.forEach(function (q) {
        var g = MEMBER[q.id];
        if (!g) { out.push([q]); return; }
        if (seen[g]) return;
        seen[g] = 1;
        var ids = GROUPS[g].members;
        var pack = ids.map(function (id) {
          return list.filter(function (x) { return x.id === id; })[0];
        }).filter(Boolean);
        if (pack.length) out.push(pack);
      });
      return out;
    }
  };
})();
