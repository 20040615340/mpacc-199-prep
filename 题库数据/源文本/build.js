// 把 题库数据/源文本/<year>.json（从真题原文抽取的前言 + 问句）编译成 题库数据/logic_stem.js
// 用法：node 题库数据/源文本/build.js
const fs = require('fs');
const path = require('path');

const srcDir = __dirname;
const outFile = path.join(srcDir, '..', 'logic_stem.js');

const files = fs.readdirSync(srcDir).filter(f => /^\d{4}\.json$/.test(f)).sort();
const groups = {};
const items = {};
const report = [];

files.forEach(f => {
  const data = JSON.parse(fs.readFileSync(path.join(srcDir, f), 'utf8'));
  const year = data.year || parseInt(f, 10);
  let gcount = 0;
  const seen = new Set();

  data.items.forEach(it => {
    const id = `${year}-l${it.n}`;
    if (seen.has(id)) throw new Error(`重复题号 ${id}`);
    seen.add(id);

    const pre = (it.pre || '').trim();
    const ask = (it.ask || '').trim();
    if (!ask) throw new Error(`${id} 缺少问句`);
    if (!pre && !it.grp) throw new Error(`${id} 既无前言也无题组`);

    items[id] = { pre, ask, grp: it.grp || null };

    if (it.grp) {
      if (!groups[it.grp]) {
        if (!it.grpIntro) throw new Error(`${id} 引用了未定义题组 ${it.grp}`);
        groups[it.grp] = {
          label: it.grpLabel || '',
          intro: it.grpIntro.replace(/\s+$/, ''),
          members: []
        };
        gcount++;
      }
      groups[it.grp].members.push(id);
    }
  });
  report.push(`${year}: ${data.items.length} 题, ${gcount} 个共用材料题组`);
});

Object.keys(groups).forEach(gid => {
  if (groups[gid].members.length < 2) throw new Error(`题组 ${gid} 少于两问`);
});

const header = `// ============================================================
// 逻辑题原文前言（由源文本抽取，逐字照抄，不改写）
// 生成脚本：题库数据/源文本/build.js ；源数据：题库数据/源文本/<年份>.json
// 覆盖 ${files.length} 个年份 / ${Object.keys(items).length} 道题 / ${Object.keys(groups).length} 个共用材料题组
// ============================================================
window.LOGIC_STEM = `;

const body = JSON.stringify({ groups, items }, null, 1);

fs.writeFileSync(outFile, header + body + ';\n', 'utf8');
console.log(report.join('\n'));
console.log(`\n合计 ${Object.keys(items).length} 题 / ${Object.keys(groups).length} 组 → ${outFile}`);
