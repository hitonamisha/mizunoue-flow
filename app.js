/* 水上ビル 人流ダッシュボード
 * データ（JSON）は Google Apps Script が毎朝 BigQuery で集計したもの。
 * 形式は gas/Code.gs の buildData() を参照（slot30 / catDay / catHr / roamHr / roamNode / covisit / moves）
 */
'use strict';

// 色は西→東の並びを意識した、水の色・黄土・墨の組み合わせ（2026-12-15 トンマナ変更）
const COLORS = { 'ひとなる図書館': '#8FB3C0', 'D棟': '#1F4E5F', 'C棟': '#4F8597', 'B棟': '#B0873A', 'A棟': '#161616', '大手ビル西': '#A8A29A' };
const EXTRA = ['#8C6D5A', '#5C5852', '#7E8C5A', '#3B6E80'];
const CATS = [
  { k: 'pass', name: '素通り', desc: '1分未満', color: '#A9C3CD' },
  { k: 'slow', name: 'ゆっくり', desc: '1〜5分', color: '#5E8FA0' },
  { k: 'stay', name: '滞在', desc: '5〜16分（多くのスマホは15分ほどまでに識別子を変えるため、「5分以上いた人」の意味）', color: '#1F4E5F' },
  { k: 'device', name: '機器', desc: '16分以上（識別子を変えない端末・店の機器など。人数に入れない）', color: '#D9B36A' },
  { k: 'car', name: '瞬間通過', desc: 'A・B・D棟で、その日その拠点で1回だけ検知された端末（車のほか、自転車や徒歩で通り過ぎた人の端末も含む）', color: '#D8D4CC' },
];
const WD = '日月火水木金土';
const TABS = ['日別トレンド', '日報', '時系列', '滞在の内訳', 'ヒートマップ', '回遊', 'ノード間移動', '測定品質', '拠点マップ', '地図', '店のイベント', '人の波', '棟から棟へ', 'よくある質問'];

let D, NDAY, HOL, EV, NODES, DAY, BASE, AREAS, REF, MAIN, ROT;
// 検知数（補正後）＝識別子の数 − 滞在時間の合計（分）÷ R。R＝識別子が変わる平均の間隔（分）
const estN = (ids, durSec, r) => ids - durSec / 60 / r;
const S = { from: 0, to: 0, sel: new Set(), tab: 0, smooth: true, win: 3, unit: 'max', hmNode: 'all', hmMetric: 'count', dayMode: 'people', dt: 'all', showOther: false, skip1: true, dayChart: 'line', rep: null, bm: 'vis', flow: true, mapView: null, agg: 'avg' };
const $ = id => document.getElementById(id);
const tip = $('tip');

// ---------------------------------------------------------------- 日付
const T0 = () => Date.UTC(+D.start.slice(0, 4), +D.start.slice(5, 7) - 1, +D.start.slice(8, 10));
const dayStr = i => new Date(T0() + i * 864e5).toISOString().slice(0, 10);
const dayIdx = s => Math.round((Date.parse(s + 'T00:00:00Z') - T0()) / 864e5);
const dow = i => new Date(T0() + i * 864e5).getUTCDay();
const md = i => { const d = new Date(T0() + i * 864e5); return (d.getUTCMonth() + 1) + '/' + d.getUTCDate(); };
const mdw = i => md(i) + '(' + WD[dow(i)] + ')';
const isOff = i => dow(i) === 0 || dow(i) === 6 || HOL.has(dayStr(i));
const evName = i => EV[dayStr(i)] || '';
const inDt = i => S.dt === 'all' || (S.dt === 'off') === isOff(i);
const fmt = n => Math.round(n).toLocaleString();
const pct = (a, b) => b ? Math.round(a / b * 1000) / 10 : 0;

// ---------------------------------------------------------------- 起動
async function boot() {
  try {
    const r = await fetch(window.DATA_URL, { cache: 'no-store' });
    if (!r.ok) throw new Error('データを取得できませんでした（' + r.status + '）');
    D = await r.json();
    if (D.error) throw new Error(D.error);
    // 数え直す前のデータ（区分名が古い）でも画面が壊れないように読み替える
    for (const t of [D.catDay, D.catHr]) for (const k in t || {}) for (const [o, n] of [['stop', 'slow'], ['long', 'stay'], ['staff', 'device']]) if (t[k][o] && !t[k][n]) t[k][n] = t[k][o];
    relabel();
  } catch (e) {
    $('updated').textContent = '';
    $('pane').innerHTML = ''; $('pane').appendChild(el('div', 'err')).textContent = e.message;
    return;
  }
  NDAY = D.days;
  HOL = new Set(D.holidays || []);
  EV = D.events || {};
  // 並びは西から東：大手ビル → A〜D棟 → ひとなる図書館 → そのほか
  const ORDER = ['大手ビル', 'A棟', 'B棟', 'C棟', 'D棟', 'ひとなる図書館'];
  const rank = k => { const i = ORDER.findIndex(o => k.startsWith(o)); return i < 0 ? 99 : i; };
  NODES = D.nodes.slice().sort((a, b) => rank(a) - rank(b) || a.localeCompare(b, 'ja'));
  REF = new Set(D.ref || ['大手ビル西']);   // 参考の拠点：全体の合計に入れない
  MAIN = NODES.filter(k => !REF.has(k));
  ROT = D.rot || { est: 13, lo: 11, hi: 15 };
  AREAS = {}; Object.entries(D.areas || {}).forEach(([a, ks]) => { const k2 = ks.filter(k => NODES.includes(k) && !REF.has(k)); if (k2.length) AREAS[a] = k2; });
  NODES.forEach((k, i) => { if (!COLORS[k]) COLORS[k] = EXTRA[i % EXTRA.length]; });
  MAIN.forEach(k => S.sel.add(k));
  for (const k of NODES) while (D.slot30[k].length < NDAY * 48) D.slot30[k].push(null);
  prepDay();
  const m = location.hash.match(/^#tab(\d+)$/); if (m && +m[1] < TABS.length) S.tab = +m[1];
  S.to = Math.max(0, NDAY - 2);              // 既定は昨日まで
  S.from = Math.max(0, S.to - 6);
  $('updated').textContent = '最終更新: ' + D.generated.replace('T', ' ').slice(0, 16) + '（毎朝6時、8〜20時は毎時更新）／ データ: ' + md(0) + '〜' + md(NDAY - 1);
  const msg = sessionStorage.getItem('refreshMsg');
  if (msg) { sessionStorage.removeItem('refreshMsg'); $('refreshMsg').textContent = msg; }
  $('refresh').hidden = false;
  $('refresh').onclick = refreshNow;
  $('from').onchange = e => { S.from = clamp(dayIdx(e.target.value), 0, S.to); render(); };
  $('to').onchange = e => { S.to = clamp(dayIdx(e.target.value), S.from, NDAY - 1); render(); };
  let rt; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(render, 150); });
  render();
}
// 「今すぐ更新」：今日の分をその場で集計し直してもらう（1分ほどかかる）。前の集計から15分以内なら集計はしない（GAS側で判定）
async function refreshNow() {
  const b = $('refresh'), m = $('refreshMsg');
  b.disabled = true; b.textContent = '集計中…（1分ほど）'; m.textContent = '';
  try {
    const r = await fetch(window.DATA_URL + '?refresh=1', { cache: 'no-store' });
    if (!r.ok) throw new Error();
    const o = await r.json(), st = (o.refresh || {}).status;
    if (o.error || !st || st === 'error') throw new Error();
    if (st === 'busy') { m.textContent = 'ほかの集計が終わっていません。少ししてからもう一度押してください'; }
    else if (o.generated !== D.generated) {
      sessionStorage.setItem('refreshMsg', st === 'done' ? '今日の分を集計し直しました' : '新しいデータを読み込みました');
      location.reload(); return;
    } else { m.textContent = '少し前に集計したばかりです。次に集計できるのは ' + o.refresh.next + ' ごろからです'; }
  } catch (e) {
    m.textContent = '更新できませんでした。時間をおいてもう一度押してください';
  }
  b.disabled = false; b.textContent = '今すぐ更新';
}
// 画面で見せる名前（BigQuery・GAS の loc_id はそのまま）。D棟は萱町通りに面していて、商店街より通りを行き交う人や車を拾う（2026-11-30）
const LABEL = { 'D棟': 'D棟（萱町通り）' };
function relabel() {
  const m = k => LABEL[k] || k;
  const keys = o => { if (!o) return o; const r = {}; for (const k in o) r[m(k)] = o[k]; return r; };
  D.nodes = D.nodes.map(m);
  for (const f of ['slot30', 'catDay', 'catHr', 'nodeDur', 'locs', 'lastObs', 'ops']) D[f] = keys(D[f]);
  if (D.ref) D.ref = D.ref.map(m);
  for (const a in D.areas || {}) D.areas[a] = D.areas[a].map(m);
  for (const r of D.roamNode || []) r[1] = m(r[1]);
  for (const r of (D.covisit || []).concat(D.moves || [])) { r[1] = m(r[1]); r[2] = m(r[2]); }
  for (const ym in D.monthly || {}) D.monthly[ym].node = keys(D.monthly[ym].node);
  for (const k in LABEL) if (COLORS[k]) COLORS[LABEL[k]] = COLORS[k];
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, isNaN(v) ? a : v));

// 日ごとのデータ到着（30分枠）・日中・夜の値と、普段の値（機器チェック用）
function prepDay() {
  DAY = {}; BASE = {};
  for (const k of NODES) {
    const u = D.slot30[k], a = [];
    for (let d = 0; d < NDAY; d++) {
      let cov = 0, day = 0, all = 0, night = 0, nn = 0;
      for (let s = 0; s < 48; s++) {
        const v = u[d * 48 + s]; if (v == null) continue;
        cov++; all += v; if (s >= 20 && s < 32) day += v; if (s < 10) { night += v; nn++; }
      }
      a.push({ cov, day, all, night: nn ? night / nn : null });
    }
    DAY[k] = a;
    const ok = d => a[d].cov >= 44 && !evName(d) && d < NDAY - 1;
    const idx = [...Array(NDAY).keys()].filter(ok);
    BASE[k] = {
      off: median(idx.filter(isOff).map(d => a[d].day)),
      on: median(idx.filter(d => !isOff(d)).map(d => a[d].day)),
      night: median(idx.map(d => a[d].night)),
    };
  }
}
function median(arr) { const b = arr.filter(x => x != null).sort((x, y) => x - y); return b.length ? b[Math.floor(b.length / 2)] : null; }
function flags(k, d) {
  const r = DAY[k][d], f = [];
  if (r.cov === 0) return ['none'];
  if (r.cov < 38) f.push('gap');
  const b = isOff(d) ? BASE[k].off : BASE[k].on;
  if (b && r.cov >= 38) { if (r.day < b * 0.5) f.push('low'); if (r.day > b * 1.8) f.push('high'); }
  const n = BASE[k].night;
  if (n != null && r.night != null && r.night > Math.max(n * 2, n + 5)) f.push('night');
  return f;
}

// ---------------------------------------------------------------- 共通UI
function btn(label, on, fn) { const b = document.createElement('button'); b.className = 'b' + (on ? ' on' : ''); b.textContent = label; b.onclick = fn; return b; }
function el(tag, cls, html) { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
function head(p, title, controls) { const h = el('div', 'head'); h.appendChild(el('b', null, title)); const c = el('span', 'row'); (controls || []).forEach(x => c.appendChild(x)); h.appendChild(c); p.appendChild(h); }
function lbl(t) { return el('span', 'lbl', t); }
function dtButtons() { return [['all', '全部'], ['on', '平日'], ['off', '土日祝']].map(([k, l]) => btn(l, S.dt === k, () => { S.dt = k; render(); })); }
// エリア：拠点の選択がどれかのエリアとぴったり同じならそのエリア、そうでなければ全体
function curArea() {
  for (const [a, ks] of Object.entries(AREAS)) if (ks.length === S.sel.size && ks.every(k => S.sel.has(k))) return a;
  return 'all';
}
const isMainSel = () => S.sel.size === MAIN.length && MAIN.every(k => S.sel.has(k));
function areaLabel() { const a = curArea(); return a === 'all' ? (isMainSel() ? '全拠点' + (REF.size ? '（' + [...REF].join('・') + 'は参考のため除く）' : '') : '全拠点（拠点を個別に選んだときも全体で計算）') : a; }
// 回遊の行（[日, 到着時, 来た人, 2か所以上, 3か所以上, 通り抜け, 寄り道回遊]）。エリアを選んでいればエリア内で数えたもの
function roamRows() {
  const a = curArea();
  if (a === 'all' || !D.roamHrArea || !D.roamHrArea.length) return D.roamHr;
  return D.roamHrArea.filter(r => r[1] === a).map(r => [r[0]].concat(r.slice(2)));
}
function selNodes() { return NODES.filter(k => S.sel.has(k)); }
function rangeDays() { const a = []; for (let d = S.from; d <= S.to; d++) a.push(d); return a; }

function renderControls() {
  const q = $('quick'); q.innerHTML = '';
  const last = NDAY - 2;
  for (const [l, n] of [['昨日', 1], ['7日', 7], ['30日', 30], ['全期間', NDAY - 1]]) {
    q.appendChild(btn(l, S.to === last && S.to - S.from + 1 === n, () => { S.to = last; S.from = Math.max(0, last - n + 1); render(); }));
  }
  q.appendChild(btn('今日（' + D.generated.slice(11, 16) + 'まで）', S.from === NDAY - 1 && S.to === NDAY - 1, () => { S.from = S.to = NDAY - 1; render(); }));
  const ag = $('agg'); ag.innerHTML = '';
  ag.appendChild(btn('1日平均', S.agg === 'avg', () => { S.agg = 'avg'; render(); }));
  ag.appendChild(btn('延べ（期間の合計）', S.agg === 'sum', () => { S.agg = 'sum'; render(); }));
  for (const id of ['from', 'to']) { $(id).min = dayStr(0); $(id).max = dayStr(NDAY - 1); }
  $('from').value = dayStr(S.from); $('to').value = dayStr(S.to);
  const ar = $('areas'); ar.innerHTML = '';
  const ca = curArea();
  ar.appendChild(btn('すべて', isMainSel(), () => { S.sel = new Set(MAIN); render(); }));
  for (const [a, ks] of Object.entries(AREAS)) ar.appendChild(btn(a + '（' + ks.map(k => k.replace(/（.*）$/, '')).join('・').replace(/棟・(?=[A-Z]棟)/g, '・') + '）', ca === a, () => { S.sel = new Set(ks); render(); }));
  ar.appendChild(el('span', 'sep', '／'));
  // 拠点ごと：押すとその拠点だけを選ぶ（いくつか組み合わせるときはビルの帯で足し引きする）
  for (const k of westEast(NODES)) ar.appendChild(btn(k.replace(/（.*）$/, '') + (REF.has(k) ? '（参考）' : ''), S.sel.size === 1 && S.sel.has(k), () => { S.sel = new Set([k]); render(); }));
  const t = $('tabs'); t.innerHTML = '';
  TABS.forEach((l, i) => { const b = el('button', 'tab' + (S.tab === i ? ' on' : ''), l); b.onclick = () => { S.tab = i; history.replaceState(null, '', '#tab' + i); render(); }; t.appendChild(b); });
}

// 期間の来た人（全体・重複を除く）。est＝推定（識別子の入れ替わりを補正）
function visSum(from, to) {
  let v = 0, rs = 0, dur = 0, hasDur = true;
  for (const r of roamRows()) if (r[0] >= from && r[0] <= to) { v += r[2]; rs += r[6]; if (r[7] == null) hasDur = false; else dur += r[7]; }
  return { v, rs, dur, hasDur, est: hasDur ? estN(v, dur, ROT.est) : v };
}
// 拠点ごとの検知数（補正後）。nodeDur が無い古いデータでは識別子の数
function nodeEst(k, from, to) {
  let v = 0, dur = 0;
  for (let d = from; d <= to; d++) { const c = D.catDay[k]; v += c.pass[d] + c.slow[d] + c.stay[d]; dur += D.nodeDur && D.nodeDur[k] ? (D.nodeDur[k][d] || 0) : 0; }
  return Math.max(0, estN(v, dur, ROT.est));
}
// 比べる相手：1日なら同じ曜日の過去4回（祝日・イベントの日を除く）、何日かなら直前の同じ日数
function compareBase(fn) {
  const len = S.to - S.from + 1;
  if (S.from === NDAY - 1) return null;   // 今日は途中経過なので比べない
  if (len === 1) {
    const v = []; for (let w = 1; w <= 8 && v.length < 4; w++) { const x = S.from - 7 * w; if (x < 0) break; if (evName(x) || HOL.has(dayStr(x))) continue; v.push(fn(x, x)); }
    return v.length ? { val: v.reduce((a, b) => a + b, 0) / v.length, label: 'いつもの' + WD[dow(S.from)] + '曜日' } : null;
  }
  if (S.from - len < 0) return null;
  return { val: fn(S.from - len, S.from - 1) / len, label: '前の' + len + '日間' };
}
const rangeLabel = () => S.from === S.to ? (md(S.from) .replace('/', '月') + '日（' + WD[dow(S.from)] + '）') + (S.from === NDAY - 1 ? 'の' + D.generated.slice(11, 16) + 'まで' : '') : md(S.from) + '〜' + md(S.to);

function renderLead() {
  const days = rangeDays(), n = S.agg === 'sum' ? 1 : days.length, x = visSum(S.from, S.to);
  // 全体・エリアは重複を除いた数。拠点を個別に選んだときは、その拠点ごとの推定の合計（2つ以上なら重複を含む）
  const custom = curArea() === 'all' && !isMainSel(), picked = selNodes();
  const sumN = (a, b) => picked.reduce((t, k) => t + nodeEst(k, a, b), 0);
  const val = custom ? sumN(S.from, S.to) / n : x.est / n;
  const avg = S.agg !== 'sum' && days.length > 1;
  const base = S.agg === 'sum' ? null : compareBase(custom ? sumN : (a, b) => visSum(a, b).est);
  let cmp = '';
  if (base && base.val > 0) { const p = (val / base.val - 1) * 100; cmp = `<br>${base.label}より<span class="${p >= 0 ? 'lead-up' : ''}">${Math.abs(p).toFixed(0)}%${p >= 0 ? '多い' : '少ない'}</span>。`; }
  const nodes = selNodes().filter(k => !REF.has(k));
  const top = nodes.slice().sort((a, b) => nodeEst(b, S.from, S.to) - nodeEst(a, S.from, S.to))[0];
  const hr = new Array(24).fill(0); for (const k of nodes) for (const d of days) for (let h = 0; h < 24; h++) { const c = D.catHr[k], i = d * 24 + h; hr[h] += c.pass[i] + c.slow[i] + c.stay[i]; }
  const ph = hr.indexOf(Math.max(...hr));
  const ev = days.map(evName).filter(Boolean);
  const area = !custom ? (curArea() === 'all' ? '水上ビル' : curArea()) : picked.length <= 2 ? picked.map(k => k.replace(/（.*）$/, '')).join('と') : '選んだ' + picked.length + 'か所';
  const unit = x.hasDur || custom ? '（補正後）' : '';
  $('lead').innerHTML = `<h2 class="lead-h">${rangeLabel()}、${area}の検知数は${S.agg === 'sum' ? '延べ' : avg ? '1日平均' : ''}<br>約<span class="lead-n">${fmt(val)}</span>${unit}。${cmp}` +
    (ev.length ? `<br><span class="lead-up">${[...new Set(ev)].join('・')}</span>の日を含む。` : '') + `</h2>` +
    `<dl class="lead-f"><dt>検知数がいちばん多い拠点</dt><dd>${top || '-'}</dd><dt>いちばん混む時間</dt><dd>${hr[ph] ? ph + '時台' : '-'}</dd>` +
    (custom && picked.length > 1 ? `<dt>注意</dt><dd>拠点ごとの合計（重複を含む）</dd>` : '') +
    (!custom && x.hasDur ? `<dt>補正後の幅</dt><dd>${fmt(estN(x.v, x.dur, ROT.lo) / n)}〜${fmt(estN(x.v, x.dur, ROT.hi) / n)}</dd><dt>補正前の検知数</dt><dd>${fmt(x.v / n)}</dd>` : '') +
    `<dt>数えた範囲</dt><dd>${custom ? picked.join('・') : areaLabel()}</dd></dl>`;
}

// ビルの帯：西（駅）→東（公園）の実際の並び。押すと拠点の選択を入れたり外したりする（前の色ラベルと同じ働き）
function renderStrip() {
  const box = $('strip'); box.innerHTML = '';
  const ks = NODES.slice().sort((a, b) => D.locs && D.locs[a] && D.locs[b] ? D.locs[a][1] - D.locs[b][1] : 0);
  const n = S.agg === 'sum' ? 1 : S.to - S.from + 1;
  const vals = Object.fromEntries(ks.map(k => [k, nodeEst(k, S.from, S.to) / n]));
  const mx = Math.max(1, ...ks.filter(k => !REF.has(k)).map(k => vals[k]));
  const base = S.agg === 'sum' ? null : Object.fromEntries(ks.map(k => [k, compareBase((a, b) => nodeEst(k, a, b))]));
  const W = ['#DCE6EA', '#A9C3CD', '#6F98A8', '#3B6E80', '#1F4E5F'];
  const shade = t => W[Math.min(W.length - 1, Math.floor(t * W.length))];
  box.appendChild(el('div', 'strip-ends', '<span>← 豊橋駅（西）</span><span>（東）豊橋公園 →</span>'));
  const row = el('div', 'strip-row');
  for (const k of ks) {
    const on = S.sel.has(k), ref = REF.has(k), t = vals[k] / mx;
    const b = el('button', 'strip-b' + (on ? '' : ' off') + (ref ? ' ref' : ''));
    const p = base && base[k] && base[k].val > 0 ? (vals[k] / base[k].val - 1) * 100 : null;
    b.innerHTML = `<i style="background:${ref ? '#E9E6E0' : shade(t)}"></i><b>${k}${ref ? '<small>（参考）</small>' : ''}</b><span class="strip-v">${fmt(vals[k])}</span>` +
      (p == null ? '' : `<span class="strip-p${p >= 0 ? ' up' : ''}">${p >= 0 ? '+' : '−'}${Math.abs(p).toFixed(0)}%</span>`);
    b.title = (on ? '押すと外す' : '押すと選ぶ') + '（' + k + '）';
    b.onclick = () => { S.sel.has(k) ? S.sel.delete(k) : S.sel.add(k); render(); };
    row.appendChild(b);
  }
  box.appendChild(row);
  box.appendChild(el('div', 'strip-note', '色が濃いほど検知数が多い ／ 数字＝検知数（補正後' + (S.agg === 'sum' ? '・延べ' : n > 1 ? '・1日平均' : '') + '） ／ ％＝' + (base && Object.values(base).find(Boolean) ? Object.values(base).find(Boolean).label + 'との差' : '比べる相手なし') + ' ／ 押すと拠点を選ぶ・外す'));
}

function renderKpis() {
  const days = rangeDays(), nodes = selNodes();
  const { v, rs, dur, hasDur } = visSum(S.from, S.to);
  let pass = 0, stay = 0;
  for (const k of nodes) for (const d of days) { pass += D.catDay[k].pass[d]; stay += D.catDay[k].slow[d] + D.catDay[k].stay[d]; }
  let cov = 0; for (const k of nodes) for (const d of days) cov += DAY[k][d].cov;
  const n = S.agg === 'sum' ? 1 : days.length, est = estN(v, dur, ROT.est);
  const cards = [
    ...(hasDur && est > 0 ? [['平均滞在（補正後）', (dur / 60 / est).toFixed(1) + '分', '1台あたり・識別子が約' + ROT.est + '分で変わる分を補正']] : []),
    ['立ち寄り率', pct(stay, pass + stay) + '%', '選んだ拠点で1分以上とどまった端末の割合'],
    ['寄り道回遊率', pct(rs, v) + '%', areaLabel() + 'の中で2か所以上・どこかで1分以上'],
    ['データ到着率', nodes.length ? Math.round(cov / (nodes.length * days.length * 48) * 100) + '%' : '-', '30分枠のうちデータが届いた割合（稼働率とは別。「測定品質」タブ）'],
  ];
  $('kpis').innerHTML = cards.map(([t, val, s]) => `<div class="kpi"><div class="t">${t}</div><div class="v">${val}</div><div class="s">${s}</div></div>`).join('');
}

// ---------------------------------------------------------------- グラフ部品（canvas）
function setupCanvas(box, H) {
  const cv = document.createElement('canvas'); box.appendChild(cv);
  const dpr = window.devicePixelRatio || 1, W = Math.max(300, box.clientWidth);
  cv.width = W * dpr; cv.height = H * dpr; cv.style.height = H + 'px';
  const g = cv.getContext('2d'); g.scale(dpr, dpr); g.font = '11px sans-serif';
  return { cv, g, W };
}
function niceStep(x) { const p = Math.pow(10, Math.floor(Math.log10(x || 1))); for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= x) return m * p; return 10 * p; }
function yAxis(g, L, R, T, ph, W, ymax, yfmt) {
  const step = niceStep(ymax / 4); ymax = Math.ceil(ymax / step) * step || 1;
  const Y = v => T + ph - v / ymax * ph;
  g.strokeStyle = '#E4E0D9'; g.fillStyle = '#77736C'; g.textAlign = 'right';
  for (let v = 0; v <= ymax + 1e-9; v += step) { g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(W - R, Y(v)); g.stroke(); g.fillText(yfmt(v), L - 6, Y(v) + 4); }
  return Y;
}
function legend(box, items, bar) { const lg = el('div', 'legend', items.map(s => `<span><i style="background:${s.color};${bar ? 'height:10px' : ''}"></i>${s.name}</span>`).join('')); box.prepend(lg); }
function showTip(e, html) { tip.innerHTML = html; tip.style.display = 'block'; tip.style.left = Math.min(e.clientX + 14, innerWidth - 260) + 'px'; tip.style.top = (e.clientY + 14) + 'px'; }
function hideTip() { tip.style.display = 'none'; }

function lineChart(box, { n, series, label, hoverLabel, yfmt, bands }) {
  const H = 340, { cv, g, W } = setupCanvas(box, H);
  const L = 52, R = 12, T = 10, B = 58, pw = W - L - R, ph = H - T - B;
  let ymax = 0; for (const s of series) for (const v of s.vals) if (v != null && v > ymax) ymax = v;
  const X = i => L + (n <= 1 ? pw / 2 : i / (n - 1) * pw);
  for (const b of bands || []) { g.fillStyle = b.color; const x0 = n <= 1 ? L : X(b.a), x1 = n <= 1 ? L + pw : X(b.b); g.fillRect(x0, T, Math.max(1, x1 - x0), ph); }
  const Y = yAxis(g, L, R, T, ph, W, ymax || 1, yfmt);
  const nt = Math.max(1, Math.min(n, Math.floor(pw / 70)));
  g.fillStyle = '#77736C';
  for (let t = 0; t < nt; t++) { const i = nt === 1 ? 0 : Math.round(t * (n - 1) / (nt - 1)); g.save(); g.translate(X(i), T + ph + 8); g.rotate(-Math.PI / 5); g.textAlign = 'right'; g.fillText(label(i), 0, 4); g.restore(); }
  for (const s of series) {
    g.strokeStyle = s.color; g.lineWidth = 1.6; g.beginPath(); let pen = false;
    s.vals.forEach((v, i) => { if (v == null) { pen = false; return; } pen ? g.lineTo(X(i), Y(v)) : g.moveTo(X(i), Y(v)); pen = true; });
    g.stroke();
    if (n <= 40) { g.fillStyle = s.color; s.vals.forEach((v, i) => { if (v != null) { g.beginPath(); g.arc(X(i), Y(v), 2.5, 0, 7); g.fill(); } }); }
  }
  legend(box, series);
  cv.onmousemove = e => {
    const r = cv.getBoundingClientRect(); const i = n <= 1 ? 0 : Math.round((e.clientX - r.left - L) / pw * (n - 1));
    if (i < 0 || i >= n) return hideTip();
    showTip(e, '<b>' + (hoverLabel || label)(i) + '</b><br>' + series.map(s => `<span style="color:${s.color}">●</span> ${s.name}: ${s.vals[i] == null ? 'データなし' : yfmt(s.vals[i])}`).join('<br>'));
  };
  cv.onmouseleave = hideTip;
}

function stackBars(box, { cats, stacks, yfmt, tipFn, H, line, bands }) {
  H = H || 320; const { cv, g, W } = setupCanvas(box, H);
  const L = 52, R = 12, T = 10, B = 40, pw = W - L - R, ph = H - T - B, n = cats.length;
  let ymax = 0; for (let i = 0; i < n; i++) { const s = stacks.reduce((a, st) => a + (st.vals[i] || 0), 0); if (s > ymax) ymax = s; }
  if (line) for (const v of line.vals) if (v != null && v > ymax) ymax = v;
  const bw = pw / Math.max(1, n);
  for (const b of bands || []) { g.fillStyle = b.color; g.fillRect(L + (b.a + 0.5) * bw, T, (b.b - b.a) * bw, ph); }
  const Y = yAxis(g, L, R, T, ph, W, ymax || 1, yfmt);
  const every = Math.ceil(n / Math.max(1, Math.floor(pw / 46)));
  for (let i = 0; i < n; i++) {
    let acc = 0;
    for (const st of stacks) { const v = st.vals[i] || 0; g.fillStyle = st.color; g.fillRect(L + i * bw + bw * 0.15, Y(acc + v), Math.max(1, bw * 0.7), Y(acc) - Y(acc + v)); acc += v; }
    if (i % every === 0) { g.fillStyle = '#77736C'; g.textAlign = 'center'; g.fillText(cats[i], L + i * bw + bw / 2, T + ph + 16); }
  }
  if (line) {
    g.strokeStyle = line.color; g.lineWidth = 2; g.beginPath(); let pen = false;
    line.vals.forEach((v, i) => { const x = L + i * bw + bw / 2; if (v == null) { pen = false; return; } pen ? g.lineTo(x, Y(v)) : g.moveTo(x, Y(v)); pen = true; });
    g.stroke(); g.fillStyle = line.color;
    line.vals.forEach((v, i) => { if (v != null) { g.beginPath(); g.arc(L + i * bw + bw / 2, Y(v), 3, 0, 7); g.fill(); } });
  }
  legend(box, line ? stacks.concat([line]) : stacks, true);
  cv.onmousemove = e => { const r = cv.getBoundingClientRect(); const i = Math.floor((e.clientX - r.left - L) / bw); if (i < 0 || i >= n) return hideTip(); showTip(e, tipFn(i)); };
  cv.onmouseleave = hideTip;
}
function dayBands(a, b, per) {
  const out = [];
  for (let d = a; d <= b; d++) {
    const i0 = (d - a) * per - (per === 1 ? 0.5 : 0), i1 = (d - a + 1) * per - (per === 1 ? 0.5 : 1);
    if (evName(d)) out.push({ a: i0, b: i1, color: 'rgba(226,68,47,.10)' });
    else if (isOff(d)) out.push({ a: i0, b: i1, color: 'rgba(31,78,95,.06)' });
  }
  return out;
}
const BAND_NOTE = '薄いグレー＝土日祝、薄い朱＝朝市・まつり・イベントの日。';

// ---------------------------------------------------------------- 時系列
function tabSeries(p) {
  const c = [btn('なめらか', S.smooth, () => { S.smooth = true; render(); }), btn('実数', !S.smooth, () => { S.smooth = false; render(); }), lbl(' 単位:')];
  for (const [k, l] of [['count', '台数'], ['avg', '平均=100'], ['max', '最大=100']]) c.push(btn(l, S.unit === k, () => { S.unit = k; render(); }));
  if (S.smooth) { c.push(lbl(' ならす幅:')); for (const w of [1, 3, 6]) c.push(btn(w + '時間', S.win === w, () => { S.win = w; render(); })); }
  head(p, '時間帯別ユニーク端末数（30分ごと）', c);
  p.appendChild(el('p', 'note', (S.smooth ? `前後${S.win}時間の平均でならした値（データのない枠は0として計算）。` : '30分ごとの実数。データのない枠は線が途切れる。') +
    { count: '', avg: '各拠点の期間平均を100とした比率（150＝普段の1.5倍）。', max: '各拠点の期間中の最大を100とした比率（混む時間の形を比べる用。どこが多いかは「台数」で見る）。' }[S.unit] +
    ' 瞬間通過・機器を含む端末の生の数。' + BAND_NOTE));
  const a = S.from * 48, b = (S.to + 1) * 48, n = b - a, series = [];
  for (const k of selNodes()) {
    let v = D.slot30[k].slice(a, b);
    if (S.smooth) {
      const half = S.win * 2, pre = [0]; for (const x of v) pre.push(pre[pre.length - 1] + (x || 0));
      v = v.map((_, i) => { const lo = Math.max(0, i - half), hi = Math.min(n, i + half + 1); return (pre[hi] - pre[lo]) / (hi - lo); });
    }
    if (S.unit !== 'count') {
      const vs = v.filter(x => x != null); const ref = S.unit === 'max' ? Math.max(...vs) : vs.reduce((x, y) => x + y, 0) / (vs.length || 1);
      v = v.map(x => x == null ? null : ref ? x / ref * 100 : 0);
    }
    series.push({ name: k, color: COLORS[k], vals: v });
  }
  const box = el('div'); p.appendChild(box);
  lineChart(box, { n, series, yfmt: v => fmt(v), bands: dayBands(S.from, S.to, 48),
    label: i => { const d = S.from + Math.floor(i / 48), s = i % 48; return mdw(d) + ' ' + String(s >> 1).padStart(2, '0') + ':' + (s % 2 ? '30' : '00'); },
    hoverLabel: i => { const d = S.from + Math.floor(i / 48), s = i % 48; return mdw(d) + ' ' + String(s >> 1).padStart(2, '0') + ':' + (s % 2 ? '30' : '00') + (evName(d) ? ' ' + evName(d) : ''); } });
}

// ---------------------------------------------------------------- 滞在の内訳
function tabStay(p) {
  const cats = CATS.filter(c => S.showOther || ['pass', 'slow', 'stay'].includes(c.k));
  head(p, '素通り・ゆっくり・滞在', [btn('検知数だけ', !S.showOther, () => { S.showOther = false; render(); }), btn('瞬間通過・機器も', S.showOther, () => { S.showOther = true; render(); })]);
  const days = rangeDays(), nodes = selNodes(), hourly = days.length <= 3;
  p.appendChild(el('p', 'note', 'その日・その拠点で最初に見えてから最後に見えるまでの長さで分類。' + (hourly ? '3日以内なので1時間ごと（その時間にいた端末数）。' : '日ごと（その日に見えた端末数）。') + '選んだ拠点の合計（拠点をまたいだ人は拠点ごとに数える）。'));
  const box = el('div'); p.appendChild(box);
  if (hourly) {
    const n = days.length * 24, labels = [], stacks = cats.map(c => ({ name: c.name, color: c.color, vals: new Array(n).fill(0) }));
    for (let i = 0; i < n; i++) { const d = S.from + Math.floor(i / 24), h = i % 24; labels.push(h === 0 ? md(d) : h + '時'); cats.forEach((c, j) => { for (const k of nodes) stacks[j].vals[i] += D.catHr[k][c.k][d * 24 + h]; }); }
    stackBars(box, { cats: labels, stacks, yfmt: fmt, tipFn: i => { const d = S.from + Math.floor(i / 24); return `<b>${mdw(d)} ${i % 24}時</b><br>` + stacks.map(s => `<span style="color:${s.color}">■</span> ${s.name}: ${fmt(s.vals[i])}`).join('<br>'); } });
  } else {
    const stacks = cats.map(c => ({ name: c.name, color: c.color, vals: days.map(d => nodes.reduce((a, k) => a + D.catDay[k][c.k][d], 0)) }));
    stackBars(box, { cats: days.map(md), stacks, yfmt: fmt, tipFn: i => { const d = days[i]; const tot = stacks.filter(s => ['素通り', 'ゆっくり', '滞在'].includes(s.name)).reduce((a, s) => a + s.vals[i], 0); const st = stacks.filter(s => ['ゆっくり', '滞在'].includes(s.name)).reduce((a, s) => a + s.vals[i], 0); return `<b>${mdw(d)}${evName(d) ? ' ' + evName(d) : ''}</b><br>` + stacks.map(s => `<span style="color:${s.color}">■</span> ${s.name}: ${fmt(s.vals[i])}`).join('<br>') + `<br>立ち寄り率 ${pct(st, tot)}%`; } });
  }
  // 拠点ごとの内訳
  const sec = el('div', 'sec'); p.appendChild(sec);
  head(sec, '拠点ごとの内訳（期間の合計）');
  const hasND = !!D.nodeDur;
  sec.appendChild(el('p', 'note', '横棒は、検知数（素通り＋ゆっくり＋滞在。補正前）を100%とした内訳。右は立ち寄り率（1分以上とどまった割合）。' + (hasND ? '補正後の検知数と平均滞在は、識別子が約' + ROT.est + '分で変わって同じ人を数え直す分を補正したもの（幅は' + ROT.lo + '〜' + ROT.hi + '分で計算）。' : '')));
  let h = '<table class="list"><tr><th>拠点</th><th class="r">検知数（補正前）</th>' + (hasND ? '<th class="r">検知数（補正後）</th><th class="r">平均滞在</th>' : '') + '<th style="width:34%">内訳</th><th class="r">立ち寄り率</th><th class="r">瞬間通過</th><th class="r">機器</th></tr>';
  for (const k of nodes) {
    const t = {}; for (const c of CATS) t[c.k] = days.reduce((a, d) => a + D.catDay[k][c.k][d], 0);
    const tot = t.pass + t.slow + t.stay;
    const seg = ['pass', 'slow', 'stay'].map(c => `<div style="width:${tot ? t[c] / tot * 100 : 0}%;background:${CATS.find(x => x.k === c).color}" title="${CATS.find(x => x.k === c).name} ${pct(t[c], tot)}%"></div>`).join('');
    const nd = hasND ? days.reduce((a, d) => a + (D.nodeDur[k][d] || 0), 0) : 0, ne = estN(tot, nd, ROT.est);
    const estTd = hasND ? `<td class="r" title="幅 ${fmt(estN(tot, nd, ROT.lo))}〜${fmt(estN(tot, nd, ROT.hi))}">${fmt(ne)}</td><td class="r">${ne > 0 ? (nd / 60 / ne).toFixed(1) + '分' : '-'}</td>` : '';
    h += `<tr><td><span style="color:${COLORS[k]}">●</span> ${k}${REF.has(k) ? '（参考）' : ''}</td><td class="r">${fmt(tot)}</td>${estTd}<td><div class="bar">${seg}</div></td><td class="r"><b>${pct(t.slow + t.stay, tot)}%</b></td><td class="r">${fmt(t.car)}</td><td class="r">${fmt(t.device)}</td></tr>`;
  }
  sec.insertAdjacentHTML('beforeend', h + '</table>');
}

// ---------------------------------------------------------------- ヒートマップ
function tabHeat(p) {
  const c = [btn('台数', S.hmMetric === 'count', () => { S.hmMetric = 'count'; render(); }), btn('立ち寄り率', S.hmMetric === 'stay', () => { S.hmMetric = 'stay'; render(); }), lbl(' 拠点:'), btn('選択中の合計', S.hmNode === 'all', () => { S.hmNode = 'all'; render(); })];
  for (const k of selNodes()) c.push(btn(k, S.hmNode === k, () => { S.hmNode = k; render(); }));
  head(p, '曜日×時間', c);
  const nodes = S.hmNode === 'all' || !S.sel.has(S.hmNode) ? selNodes() : [S.hmNode];
  const acc = [...Array(8)].map(() => Array(24).fill(0)), acc2 = [...Array(8)].map(() => Array(24).fill(0)), cnt = [...Array(8)].map(() => Array(24).fill(0));
  for (let d = S.from; d <= S.to; d++) {
    const r = HOL.has(dayStr(d)) ? 7 : (dow(d) + 6) % 7;
    for (let h = 0; h < 24; h++) {
      if (S.hmMetric === 'count') {
        let v = 0, any = false; for (const k of nodes) for (const s of [h * 2, h * 2 + 1]) { const x = D.slot30[k][d * 48 + s]; if (x != null) { v += x; any = true; } }
        if (any) { acc[r][h] += v; cnt[r][h]++; }
      } else {
        for (const k of nodes) { const i = d * 24 + h; acc[r][h] += D.catHr[k].slow[i] + D.catHr[k].stay[i]; acc2[r][h] += D.catHr[k].pass[i] + D.catHr[k].slow[i] + D.catHr[k].stay[i]; }
        cnt[r][h] = 1;
      }
    }
  }
  const val = acc.map((row, r) => row.map((v, h) => S.hmMetric === 'count' ? (cnt[r][h] ? v / cnt[r][h] : null) : (acc2[r][h] >= 20 ? v / acc2[r][h] * 100 : null)));
  const all = val.flat().filter(v => v != null), mx = Math.max(...all, 1), mn = S.hmMetric === 'stay' ? Math.min(...all) : 0;
  p.appendChild(el('p', 'note', S.hmMetric === 'count' ? '1時間あたりの延べ端末数の平均（瞬間通過・機器を含む）。色が濃いほど多い。祝日は「祝」の行にまとめた。' : 'その時間にいた人のうち、その拠点で1分以上いた人の割合。濃いほど「止まる」時間帯。人が少ない枠は空白。'));
  let h = '<div class="scroll"><table class="grid"><tr><th></th>' + [...Array(24).keys()].map(x => `<th>${x}</th>`).join('') + '</tr>';
  ['月', '火', '水', '木', '金', '土', '日', '祝'].forEach((l, r) => {
    h += `<tr><th>${l}</th>` + val[r].map((v, hh) => v == null ? '<td style="background:#ECE9E3;min-width:34px"></td>' :
      `<td title="${l} ${hh}時: ${S.hmMetric === 'count' ? fmt(v) + '台' : v.toFixed(1) + '%'}" style="min-width:34px;background:rgba(31,78,95,${(0.06 + 0.94 * (v - mn) / ((mx - mn) || 1)).toFixed(2)})"></td>`).join('') + '</tr>';
  });
  p.insertAdjacentHTML('beforeend', h + '</table></div>');
}

// ---------------------------------------------------------------- 日別トレンド
function tabDaily(p) { tabDailyChart(p); monthlyTable(p); }
// 月別（たくわえの全期間。公開データの90日より前も含む）。延べ／1日平均を上の切り替えに合わせる
function monthlyTable(p) {
  const MO = D.monthly; if (!MO || !Object.keys(MO).length) return;
  const a = curArea(), nodes = selNodes(), sum = S.agg === 'sum';
  const yms = Object.keys(MO).sort(), cur = D.generated.slice(0, 7);
  const sec = el('div', 'sec'); p.appendChild(sec);
  head(sec, '月別　' + (sum ? '延べ' : '1日平均') + '（' + areaLabel().replace(/（.*）/, '') + '）', [btn('1日平均', !sum, () => { S.agg = 'avg'; render(); }), btn('延べ', sum, () => { S.agg = 'sum'; render(); })]);
  sec.appendChild(el('p', 'note', '9月1日からの全期間（上の期間の選択には連動しません）。延べ＝その日の検知数（重複を除く）を日数分足した数で、毎日来る端末は日数分数えます。データが欠けた時間の分は補っていないので、そのぶん少なめです。立ち寄り率とデータの届いた割合は、選んだ拠点で計算。' + (D.monthly && Object.values(D.monthly).some(m => m.dur) ? '補正後＝補正前の検知数から、識別子が約' + ROT.est + '分で変わって同じ人を数え直した分を引いた数。' : '')));
  const hasMD = yms.some(ym => (MO[ym].dur || 0) > 0);
  let h = '<div class="scroll"><table class="list"><tr><th>月</th><th class="r">日数</th>' + (hasMD ? '<th class="r">検知数（補正後' + (sum ? '・延べ' : '・1日平均') + '）</th><th class="r">補正前</th>' : '<th class="r">検知数' + (sum ? '（延べ）' : '（1日平均）') + '</th>') + '<th class="r">立ち寄り率</th><th class="r">データの届いた割合</th></tr>';
  let tv = 0, td = 0, tt = 0, ts = 0, tc = 0, tdur = 0;
  for (const ym of yms) {
    const m = MO[ym], v = a === 'all' ? m.vis : (m.area[a] || 0), du = a === 'all' ? (m.dur || 0) : ((m.areaDur || {})[a] || 0);
    tdur += du;
    const estCell = (vv, dd, nd) => hasMD ? `<td class="r"><b>${dd > 0 ? fmt((sum ? estN(vv, dd, ROT.est) : estN(vv, dd, ROT.est) / nd)) : '-'}</b></td><td class="r">${fmt(sum ? vv : vv / nd)}</td>` : `<td class="r"><b>${fmt(sum ? vv : vv / nd)}</b></td>`;
    let t = 0, st = 0, cv = 0; for (const k of nodes) { const n = m.node[k]; if (n) { t += n[0]; st += n[1]; cv += n[2]; } }
    tv += v; td += m.days; tt += t; ts += st; tc += cv;
    h += `<tr><td>${+ym.slice(0, 4)}年${+ym.slice(5)}月${ym === cur ? '（途中）' : ''}</td><td class="r">${m.days}</td>${estCell(v, du, m.days)}<td class="r">${pct(st, t)}%</td><td class="r">${nodes.length ? Math.round(cv / (nodes.length * m.days * 48) * 100) : '-'}%</td></tr>`;
  }
  const estTot = hasMD ? `<td class="r"><b>${fmt(sum ? estN(tv, tdur, ROT.est) : estN(tv, tdur, ROT.est) / td)}</b></td><td class="r">${fmt(sum ? tv : tv / td)}</td>` : `<td class="r"><b>${fmt(sum ? tv : tv / td)}</b></td>`;
  h += `<tr class="total"><td>9月からの累計</td><td class="r">${td}</td>${estTot}<td class="r">${pct(ts, tt)}%</td><td class="r">${nodes.length ? Math.round(tc / (nodes.length * td * 48) * 100) : '-'}%</td></tr>`;
  sec.insertAdjacentHTML('beforeend', h + '</table></div>');
}
function tabDailyChart(p) {
  head(p, '日ごとの推移', [btn('折れ線', S.dayChart === 'line', () => { S.dayChart = 'line'; render(); }), btn('積み上げ', S.dayChart === 'stack', () => { S.dayChart = 'stack'; S.dayMode = 'people'; render(); }), lbl(' '), btn('10〜16時', S.dayMode === 'day', () => { S.dayMode = 'day'; render(); }), btn('一日中', S.dayMode === 'all', () => { S.dayMode = 'all'; render(); }), btn('夜0〜5時', S.dayMode === 'night', () => { S.dayMode = 'night'; render(); }), btn('検知数（分類後）', S.dayMode === 'people', () => { S.dayMode = 'people'; render(); })]);
  p.appendChild(el('p', 'note', (S.dayMode === 'people' ? 'その日その拠点の検知数（素通り＋ゆっくり＋滞在。瞬間通過・機器を除く）。' : S.dayMode === 'night' ? '夜0〜5時の30分あたりの平均端末数。置きっぱなしの機器や夜の人通りを見る用。' : '30分ごとのユニーク数を足したもの（同じ人が長くいると重ねて数える）。増減や段差を見る用。') + BAND_NOTE));
  const days = rangeDays(), n = days.length;
  const series = selNodes().map(k => ({ name: k, color: COLORS[k], vals: days.map(d => { const r = DAY[k][d]; if (S.dayMode === 'people') { const c = D.catDay[k]; const t = c.pass[d] + c.slow[d] + c.stay[d]; return t || null; } return r.cov === 0 ? null : S.dayMode === 'night' ? r.night : r[S.dayMode]; }) }));
  const box = el('div'); p.appendChild(box);
  const yf = v => S.dayMode === 'night' ? (Math.round(v * 10) / 10).toString() : fmt(v);
  if (S.dayChart === 'line') {
    lineChart(box, { n, series, label: i => mdw(days[i]), hoverLabel: i => mdw(days[i]) + (evName(days[i]) ? ' ' + evName(days[i]) : ''), yfmt: yf, bands: dayBands(S.from, S.to, 1) });
    return;
  }
  // 積み上げ：「来た人（分類後）」のときは、重複を除いた本当の人数を線で重ねる
  let line = null;
  if (S.dayMode === 'people') {
    const byDay = {}; for (const r of roamRows()) byDay[r[0]] = (byDay[r[0]] || 0) + r[2];
    line = { name: '検知数（重複を除く・' + areaLabel().replace(/（.*）/, '') + '）', color: '#161616', vals: days.map(d => byDay[d] || null) };
  }
  p.insertBefore(el('p', 'note', line ? '棒＝拠点ごとの検知数を積んだもの（2か所以上で検知された端末は重ねて数える）。黒い線＝同じ端末を1回だけ数えた検知数。棒と線の差が、回遊による重なり。' : '棒の高さは拠点ごとの値を足したもので、重複を含む（重複を除いた数を見るなら「検知数（分類後）」を選ぶ）。積み上げは一番下以外の増減が読みにくいので、拠点ごとの変化は「折れ線」で見る。'), box);
  stackBars(box, { cats: days.map(md), stacks: series.map(s => ({ name: s.name, color: s.color, vals: s.vals })), yfmt: yf, line, bands: dayBands(S.from, S.to, 1).map(b => ({ a: b.a, b: b.b, color: b.color })),
    tipFn: i => { const d = days[i]; const tot = series.reduce((a, s) => a + (s.vals[i] || 0), 0); return `<b>${mdw(d)}${evName(d) ? ' ' + evName(d) : ''}</b><br>` + series.slice().reverse().map(s => `<span style="color:${s.color}">■</span> ${s.name}: ${s.vals[i] == null ? 'データなし' : yf(s.vals[i])}`).join('<br>') + `<br>棒の合計: ${yf(tot)}` + (line && line.vals[i] != null ? `<br><b>検知数（重複を除く）: ${fmt(line.vals[i])}</b>` : ''); } });
}

// ---------------------------------------------------------------- 回遊
function tabRoam(p) {
  head(p, '何時に検知された端末が回遊するか（到着時間別）', dtButtons());
  p.appendChild(el('p', 'note', 'その日最初に見えた時間ごとに、2か所以上で見えた人の割合。<b>通り抜け</b>＝どこにも1分以上いなかった人、<b>寄り道回遊</b>＝どこかで1分以上いた人。瞬間通過・機器は除く。上の「エリア」で商店街（A・B・C棟）などを選ぶと、そのエリアの中だけで数え直す（今：<b>' + areaLabel() + '</b>）。'));
  const hr = [...Array(24)].map(() => [0, 0, 0, 0, 0, 0]);
  const RR = roamRows();
  for (const r of RR) if (r[0] >= S.from && r[0] <= S.to && inDt(r[0])) for (let j = 2; j < 7; j++) hr[r[1]][j - 2] += r[j];
  const box = el('div'); p.appendChild(box);
  const rs = hr.map(x => pct(x[4], x[0])), wt = hr.map(x => pct(x[3], x[0]));
  stackBars(box, { cats: [...Array(24).keys()].map(String), stacks: [{ name: '寄り道回遊', color: '#B0873A', vals: rs }, { name: '通り抜け', color: '#D8D4CC', vals: wt }], yfmt: v => v + '%',
    tipFn: i => `<b>${i}時に最初に検知</b><br>検知数 ${fmt(hr[i][0])}<br><span style="color:#B0873A">■</span> 寄り道回遊 ${rs[i]}%<br><span style="color:#D8D4CC">■</span> 通り抜け ${wt[i]}%<br>3か所以上 ${pct(hr[i][2], hr[i][0])}%` });
  const ok = [...Array(24).keys()].filter(i => hr[i][0] >= 200);
  if (ok.length) {
    const hi = ok.reduce((a, b) => rs[b] > rs[a] ? b : a), wh = ok.reduce((a, b) => wt[b] > wt[a] ? b : a);
    p.appendChild(el('p', 'note', `📌 寄り道回遊が一番多いのは <b>${hi}時着（${rs[hi]}%）</b>、通り抜けが一番多いのは <b>${wh}時着（${wt[wh]}%）</b>。遅い時間に来た人は閉店まで時間が短いので、回遊は自然と下がる。`));
  }

  // 日ごと
  let sec = el('div', 'sec'); p.appendChild(sec);
  head(sec, '日ごとの回遊率');
  sec.appendChild(el('p', 'note', '瞬間通過・機器を除いた検知数（' + areaLabel() + '）のうちの割合。' + BAND_NOTE));
  const days = rangeDays(), byDay = {};
  for (const r of RR) { if (!byDay[r[0]]) byDay[r[0]] = [0, 0, 0, 0, 0]; for (let j = 2; j < 7; j++) byDay[r[0]][j - 2] += r[j]; }
  const g = f => days.map(d => { const x = byDay[d]; return x && x[0] >= 500 ? f(x) : null; });
  const b2 = el('div'); sec.appendChild(b2);
  lineChart(b2, { n: days.length, series: [{ name: '2か所以上', color: '#1F4E5F', vals: g(x => x[1] / x[0] * 100) }, { name: '寄り道回遊', color: '#B0873A', vals: g(x => x[4] / x[0] * 100) }, { name: '3か所以上', color: '#6F98A8', vals: g(x => x[2] / x[0] * 100) }],
    label: i => mdw(days[i]), hoverLabel: i => mdw(days[i]) + (evName(days[i]) ? ' ' + evName(days[i]) : '') + (byDay[days[i]] ? '　検知数 ' + fmt(byDay[days[i]][0]) : ''), yfmt: v => (Math.round(v * 10) / 10) + '%', bands: dayBands(S.from, S.to, 1) });

  // 拠点ごと
  sec = el('div', 'sec'); p.appendChild(sec);
  head(sec, '拠点ごとの回遊', dtButtons());
  sec.appendChild(el('p', 'note', 'その拠点で見えた人を100%として、<b>ここで1分以上いた</b>割合と、<b>ほかの拠点にも行った</b>割合（黄土＝寄り道回遊、グレー＝通り抜け）。'));
  const agg = {}; for (const k of NODES) agg[k] = [0, 0, 0, 0, 0, 0];
  for (const r of D.roamNode) if (r[0] >= S.from && r[0] <= S.to && inDt(r[0]) && agg[r[1]]) for (let j = 2; j < 8; j++) agg[r[1]][j - 2] += r[j];
  let h = '<table class="list"><tr><th>拠点</th><th class="r">検知数</th><th style="width:28%">ここで1分以上いた</th><th style="width:36%">ほかの拠点にも行った</th><th class="r">平均の拠点数</th></tr>';
  for (const k of selNodes()) {
    const [v, here, r, w, rsn, locs] = agg[k]; if (!v) continue;
    h += `<tr><td><span style="color:${COLORS[k]}">●</span> ${k}</td><td class="r">${fmt(v)}</td>
      <td><div class="barcell"><div class="bar"><div style="width:${pct(here, v)}%;background:#1F4E5F"></div></div><span class="r" style="width:44px">${pct(here, v)}%</span></div></td>
      <td><div class="barcell"><div class="bar" title="寄り道回遊 ${pct(rsn, v)}%／通り抜け ${pct(w, v)}%"><div style="width:${pct(rsn, v)}%;background:#B0873A"></div><div style="width:${pct(w, v)}%;background:#D8D4CC"></div></div><span class="r" style="width:150px">${pct(r, v)}%（寄り道 ${pct(rsn, v)}%）</span></div></td>
      <td class="r">${(locs / v).toFixed(2)}</td></tr>`;
  }
  sec.insertAdjacentHTML('beforeend', h + '</table>');

  // 組み合わせ
  sec = el('div', 'sec'); p.appendChild(sec);
  head(sec, 'どの拠点同士が一緒に回られているか');
  sec.appendChild(el('p', 'note', '同じ日に両方の拠点で見えた人数（期間の合計、瞬間通過・機器除く）。カッコ内は、どちらかで1分以上いた人。隣同士が多いのは自然なので、離れた拠点同士の数に注目。'));
  const cv = {}, key = (a, b) => a < b ? a + '|' + b : b + '|' + a;
  for (const r of D.covisit) if (r[0] >= S.from && r[0] <= S.to && inDt(r[0])) { const kk = key(r[1], r[2]); if (!cv[kk]) cv[kk] = [0, 0]; cv[kk][0] += r[3]; cv[kk][1] += r[4]; }
  const nodes = selNodes(), mx = Math.max(1, ...Object.values(cv).map(x => x[0]));
  h = '<div class="scroll"><table class="grid" style="font-size:12px"><tr><th></th>' + nodes.map(n => `<th>${n}</th>`).join('') + '</tr>';
  for (const a of nodes) {
    h += `<tr><th style="text-align:right">${a}</th>`;
    for (const b of nodes) {
      if (a === b) { h += '<td style="background:#ECE9E3;min-width:96px">—</td>'; continue; }
      const x = cv[key(a, b)] || [0, 0], al = (0.05 + 0.9 * Math.sqrt(x[0] / mx));
      h += `<td style="min-width:96px;height:32px;background:rgba(176,135,58,${al.toFixed(2)});color:${al > 0.5 ? '#fff' : '#161616'}" title="${a}×${b}: ${fmt(x[0])}（うち寄り道あり ${fmt(x[1])}）">${fmt(x[0])}<br><span style="font-size:10px;opacity:.8">(${fmt(x[1])})</span></td>`;
    }
    h += '</tr>';
  }
  sec.insertAdjacentHTML('beforeend', h + '</table></div>');
}

// ---------------------------------------------------------------- ノード間移動
function tabMoves(p) {
  head(p, 'ノード間移動', [...dtButtons(), lbl(' '), btn('1分未満を除く', S.skip1, () => { S.skip1 = !S.skip1; render(); })]);
  p.appendChild(el('p', 'note', '同じ端末が60分以内に別の拠点で見えたら「移動」（瞬間通過・機器除く）。<b>1分未満の移動</b>は、隣り合う拠点が同じ人を同時に拾っただけのことが多いので、初期状態では除いている。行＝出発、列＝到着。'));
  const nodes = selNodes(), M = {};
  for (const r of D.moves) {
    if (r[0] < S.from || r[0] > S.to || !inDt(r[0])) continue;
    const k = r[1] + '→' + r[2]; if (!M[k]) M[k] = { from: r[1], to: r[2], n: 0, n1: 0, medw: 0 };
    M[k].n += r[3]; M[k].n1 += r[4]; M[k].medw += r[5] * r[3];
  }
  const val = x => x ? (S.skip1 ? x.n - x.n1 : x.n) : 0;
  const mx = Math.max(1, ...Object.values(M).filter(x => S.sel.has(x.from) && S.sel.has(x.to)).map(val));
  let h = '<div class="scroll"><table class="grid" style="font-size:12px"><tr><th>出発＼到着</th>' + nodes.map(n => `<th>${n}</th>`).join('') + '</tr>';
  for (const a of nodes) {
    h += `<tr><th style="text-align:right">${a}</th>`;
    for (const b of nodes) {
      if (a === b) { h += '<td style="background:#ECE9E3;min-width:90px">—</td>'; continue; }
      const x = M[a + '→' + b], v = val(x), al = 0.05 + 0.9 * Math.sqrt(v / mx);
      h += `<td style="min-width:90px;height:30px;background:rgba(31,78,95,${al.toFixed(2)});color:${al > 0.5 ? '#fff' : '#161616'}" title="${a}→${b}: ${fmt(v)}件">${fmt(v)}</td>`;
    }
    h += '</tr>';
  }
  p.insertAdjacentHTML('beforeend', h + '</table></div>');

  const sec = el('div', 'sec'); p.appendChild(sec);
  head(sec, '多い流れ');
  sec.appendChild(el('p', 'note', '「逆向き」との比が大きく片寄る組み合わせは、時計のずれや拾い方の違いを疑う（人の流れなら、ふつうは行きと帰りがある程度そろう）。かかった時間は日ごとの中央値の平均（目安）。'));
  const list = Object.values(M).filter(x => S.sel.has(x.from) && S.sel.has(x.to)).sort((a, b) => val(b) - val(a)).slice(0, 12);
  let t = '<table class="list"><tr><th>流れ</th><th class="r">件数</th><th class="r">逆向き</th><th class="r">1分未満</th><th class="r">かかった時間</th></tr>';
  for (const x of list) {
    const rev = val(M[x.to + '→' + x.from]);
    t += `<tr><td><span style="color:${COLORS[x.from]}">●</span> ${x.from} → <span style="color:${COLORS[x.to]}">●</span> ${x.to}</td><td class="r"><b>${fmt(val(x))}</b></td><td class="r">${fmt(rev)}</td><td class="r">${pct(x.n1, x.n)}%</td><td class="r">${x.n ? Math.round(x.medw / x.n / 60 * 10) / 10 + '分' : '-'}</td></tr>`;
  }
  sec.insertAdjacentHTML('beforeend', t + '</table>');
}

// ---------------------------------------------------------------- 測定品質（AMBER-20261221-0003、2026-12-21）
// 「人が少ない」と「データが届いていない」を混ぜないための欄。検知ゼロや未着だけで停止・欠損とは言わない。
// BEGIN quality-core（画面の部品を使わない。node でテストできる）
// q = { day0: 期間の最初の日 'YYYY-MM-DD', slots: 期間の30分枠（null＝届いていない）, future: 今日のまだ来ていない枠の数,
//       today: 期間に今日を含むか, generated: 集計した時刻, lastObs: 最終観測（GAS が出したもの。無ければ null）,
//       ops: 稼働の記録（今は無い。子機・NODEの記録ができたら入れる）。形は
//         { up: 枠ごとに true＝動いていたと確認・false＝止まっていたと確認・null＝記録なし,
//           cloudLast: クラウドが最後に受け取った時刻, late: 60分以上遅れて届いた件数,
//           childRows: 子機が記録した件数, gotRows: 重複を除いて回収した件数, complete: 回収が終わったと確認できたか } }
function qualityOf(q) {
  const NR = '記録なし';
  const pad = n => String(n).padStart(2, '0');
  const hm = s => pad(Math.floor(s / 2) % 24) + ':' + (s % 2 ? '30' : '00');
  const dayOf = i => new Date(Date.parse(q.day0 + 'T00:00:00Z') + Math.floor(i / 48) * 864e5);
  const slotLabel = i => { const d = dayOf(i), s = i % 48; return (d.getUTCMonth() + 1) + '/' + d.getUTCDate() + ' ' + hm(s) + '〜' + (s === 47 ? '24:00' : hm(s + 1)); };
  const ops = q.ops || null, up = ops && Array.isArray(ops.up) ? ops.up : null;
  const plan = Math.max(0, q.slots.length - (q.future || 0));   // 予定の枠（今日のまだ来ていない枠は除く）
  let got = 0, last = -1, unknown = 0, zero = 0, loss = 0, upN = 0, upKnown = 0;
  for (let i = 0; i < plan; i++) {
    const u = up ? up[i] : null;
    if (u === true) upN++;
    if (u === true || u === false) upKnown++;
    if (q.slots[i] != null) { got++; last = i; continue; }
    if (u === true) zero++; else if (u === false) loss++; else unknown++;
  }
  const r = {};
  const lo = q.lastObs && q.lastObs.slice(0, 10) >= q.day0 ? q.lastObs : null;
  r.lastObs = q.today && lo ? lo.slice(5, 16).replace('-', '/') : last >= 0 ? slotLabel(last) + 'の枠' : '期間内になし';
  r.cloud = ops && ops.cloudLast ? ops.cloudLast.slice(5, 16).replace('-', '/') : NR;
  r.generated = q.generated ? q.generated.replace('T', ' ').slice(5, 16).replace('-', '/') : NR;
  if (q.today) { r.status = '暫定'; r.statusWhy = '今日の分は集計の途中'; }
  else if (ops && ops.complete === true) { r.status = '確定'; r.statusWhy = '回収が終わったことを確認'; }
  else { r.status = '暫定'; r.statusWhy = ops ? '回収が終わったことを確認できていない' : '回収が終わったことを確かめる記録がない'; }
  r.arrive = plan ? got + ' / ' + plan + '枠' : '予定の枠なし';
  r.missing = plan - got;
  r.missingWhy = !r.missing ? 'なし'
    : up ? [unknown && '理由不明 ' + unknown + '枠', zero && '動いていて検知ゼロ ' + zero + '枠', loss && '止まっていた（確認済み）' + loss + '枠'].filter(Boolean).join('、')
    : '理由を区別する記録なし';
  r.late = ops && ops.late != null ? (ops.late ? ops.late.toLocaleString() + '件が60分以上遅れて届いた' : 'なし') : NR;
  r.loss = up ? (loss ? Math.floor(loss / 2) + '時間' + (loss % 2 ? '30分' : '') + '（記録で確認）' : 'なし（記録で確認）') : NR;
  r.uptime = !up ? '算出不可（子機の稼働記録がない）' : !plan ? '算出不可（予定の観測時間が0）'
    : upKnown < plan ? '算出不可（稼働記録が欠けている）' : Math.round(upN / plan * 1000) / 10 + '%';
  r.recovery = !ops || ops.childRows == null || ops.gotRows == null ? '算出不可（子機の記録件数がない）'
    : !ops.childRows ? '算出不可（子機の記録件数が0）' : Math.round(ops.gotRows / ops.childRows * 1000) / 10 + '%';
  return r;
}
// END quality-core

// 期間・拠点ごとの入力を作る。D.lastObs（GAS）と D.ops（稼働の記録）は無ければ「記録なし」
function qualityInput(k) {
  const today = S.to === NDAY - 1, g = D.generated.slice(11, 16);
  const nowSlot = Math.min(48, Math.floor((+g.slice(0, 2) * 60 + +g.slice(3, 5)) / 30) + 1);
  let ops = null;
  const o = D.ops && D.ops[k];
  if (o) {   // 日ごとの記録を期間でまとめる。1日でも記録の無い日があれば、その項目は「記録なし」
    const days = rangeDays().map(d => o[d]);
    if (days.every(Boolean)) {
      const sum = f => days.some(x => x[f] == null) ? null : days.reduce((a, x) => a + x[f], 0);
      ops = { up: days.every(x => Array.isArray(x.up)) ? [].concat(...days.map(x => x.up)) : null, late: sum('late'), childRows: sum('childRows'), gotRows: sum('gotRows'),
              complete: days.every(x => x.complete === true), cloudLast: days.map(x => x.cloudLast).filter(Boolean).sort().pop() || null };
    }
  }
  return { day0: dayStr(S.from), slots: D.slot30[k].slice(S.from * 48, (S.to + 1) * 48), future: today ? 48 - nowSlot : 0, today,
           generated: D.generated, lastObs: (D.lastObs || {})[k] || null, ops };
}

function renderQuality(p) {
  head(p, '測定品質　' + rangeLabel());
  p.appendChild(el('p', 'note', 'データの届き方を、人の数とは分けて見る欄です。30分枠にデータが無くても、人がいなかったのか、通信が遅れているのか、センサーが止まっていたのかは、記録が無いと区別できません。そのため、未着だけで「止まっていた」「欠けている」とは判断しません。'));
  const box = el('div', 'qgrid'); p.appendChild(box);
  for (const k of selNodes()) {
    const r = qualityOf(qualityInput(k));
    const rows = [['最終観測', r.lastObs], ['クラウド最終受信', r.cloud], ['集計更新', r.generated], ['データが届いた30分枠', r.arrive],
      ['届いていない枠', r.missing ? r.missing + '枠（' + r.missingWhy + '）' : 'なし'], ['遅れて届いた分', r.late], ['確認できた欠損', r.loss], ['稼働率', r.uptime], ['回収率', r.recovery]];
    box.insertAdjacentHTML('beforeend', `<div class="qc"><div class="qh"><b>${esc(k)}${REF.has(k) ? '<small>（参考）</small>' : ''}</b><span class="qs${r.status === '確定' ? ' fix' : ''}" title="${esc(r.statusWhy)}">${r.status}</span></div>` +
      `<p class="qw">${esc(r.statusWhy)}</p><dl>` + rows.map(([a, b]) => `<dt>${a}</dt><dd>${esc(b)}</dd>`).join('') + '</dl></div>');
  }
  p.appendChild(el('p', 'note', '<b>最終観測</b>＝センサーが最後に端末を検知した時刻（GASの記録が無いときは30分枠の単位）。<b>クラウド最終受信</b>＝クラウドがデータを最後に受け取った時刻。<b>集計更新</b>＝このページの数を計算した時刻。<b>暫定</b>＝今日の分や回収の途中で、あとから増えることがある。<b>確定</b>＝回収が終わったことを記録で確認できたときだけ。<b>稼働率</b>＝動いていたと確認できた時間÷予定の観測時間。<b>回収率</b>＝重複を除いて回収できた件数÷同じ期間・同じ拠点で子機が記録した件数。必要な記録が無いときは「記録なし」「算出不可」と出します。'));
  const s = el('div', 'sec'); p.appendChild(s); return s;
}

// ---------------------------------------------------------------- 機器チェック
function tabCheck(p) {
  p = renderQuality(p);
  head(p, '拠点ごとのデータの届き方');
  p.appendChild(el('p', 'note', '色＝その日のデータ到着率（30分枠のうちデータが届いた割合）。記号：▼ 10〜16時が普段の半分未満／▲ 普段の1.8倍超／☾ 夜0〜5時が普段の2倍超。普段＝同じ拠点の平日・休日別の中央値（イベント日を除く）。マウスを乗せると数字が出る。今日の分は途中なので低く出る。' +
    '<span class="lg"><span style="background:#1F4E5F"></span>95%以上<span style="background:#6F98A8"></span>80%〜<span style="background:#D9B36A"></span>60%〜<span style="background:#E2442F"></span>60%未満<span style="background:#D8D4CC"></span>データなし</span>'));
  let h = '<div class="scroll"><table class="grid"><tr><th></th>';
  for (let d = S.from; d <= S.to; d++) { const dd = new Date(T0() + d * 864e5).getUTCDate(); h += `<th style="${isOff(d) ? 'color:#1F4E5F;' : ''}${evName(d) ? 'background:#F6DED8' : ''}">${dd === 1 || d === S.from ? md(d) : dd}</th>`; }
  h += '</tr>';
  for (const k of selNodes()) {
    h += `<tr><th style="text-align:right">${k}</th>`;
    for (let d = S.from; d <= S.to; d++) {
      const r = DAY[k][d], cv = r.cov / 48, f = flags(k, d);
      const bg = r.cov === 0 ? '#D8D4CC' : cv >= 0.95 ? '#1F4E5F' : cv >= 0.8 ? '#6F98A8' : cv >= 0.6 ? '#D9B36A' : '#E2442F';
      const sym = (f.includes('low') ? '▼' : '') + (f.includes('high') ? '▲' : '') + (f.includes('night') ? '☾' : '');
      const b = isOff(d) ? BASE[k].off : BASE[k].on;
      h += `<td style="background:${bg};color:${cv >= 0.95 ? '#fff' : '#161616'}" title="${k} ${mdw(d)}${evName(d) ? ' ' + evName(d) : ''}&#10;データ到着率 ${Math.round(cv * 100)}%&#10;10〜16時 ${fmt(r.day)}（普段 ${b == null ? '-' : fmt(b)}）&#10;夜0〜5時 ${r.night == null ? '-' : r.night.toFixed(1)}/30分（普段 ${BASE[k].night == null ? '-' : BASE[k].night.toFixed(1)}）">${sym}</td>`;
    }
    h += '</tr>';
  }
  p.insertAdjacentHTML('beforeend', h + '</table></div>');
}


// ---------------------------------------------------------------- 日報
const WMO = c => c == null ? '' : c === 0 ? '快晴' : c <= 2 ? '晴れ' : c === 3 ? 'くもり' : c <= 48 ? '霧' : c <= 57 ? '霧雨' : c <= 67 ? '雨' : c <= 77 ? '雪' : c <= 82 ? 'にわか雨' : c <= 86 ? 'にわか雪' : '雷雨';
const WICON = c => c == null ? '' : c <= 1 ? '☀️' : c <= 3 ? '⛅' : c <= 48 ? '🌫' : c <= 67 ? '☔' : c <= 77 ? '❄️' : c <= 82 ? '🌦' : c <= 86 ? '❄️' : '⛈';
const esc = t => String(t == null ? '' : t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const sgn = x => (x >= 0 ? '+' : '−') + Math.abs(Math.round(x)) + '%';

// 比べる相手：平日は同じ曜日、土日祝は土日祝。イベント日・データが欠けた日・今日は除いて直近4日
function repBase(d, ok) {
  const off = isOff(d), out = [];
  for (let j = d - 1; j >= 0 && out.length < 4; j--) {
    if (evName(j) || !ok(j)) continue;
    if (off ? isOff(j) : (!isOff(j) && dow(j) === dow(d))) out.push(j);
  }
  return out;
}
// 朝の予報文から周辺施設の行を抜く。「まちなか図書館：…」「em-campus（FOOD）：…」のように施設名で始まる行だけ。
// 見つからない日は、施設名を含む行をそのまま（予報の書き方は日によって違うため）
function venueLines(msg) {
  const KW = /まちなか図書館|em-?campus|エムキャンパス/i;
  const ls = msg.split('\n').map(x => x.replace(/\*\*/g, '').replace(/^[\s・\-•]+/, '').trim()).filter(Boolean);
  const head = ls.filter(x => { const m = x.match(KW); return m && m.index <= 3 && x.length < 200; });
  const out = head.length ? head : ls.filter(x => KW.test(x) && x.length < 120);
  return [...new Set(out)].slice(0, 6);
}
function tabReport(p) {
  const last = NDAY - 1;
  if (S.rep == null || S.repTo !== S.to || S.rep > last) { S.rep = Math.min(S.to, last); S.repTo = S.to; }  // 期間を変えたら最後の日に合わせる
  const d = S.rep, nodes = selNodes(), C = D.ctx || {};
  const c = [btn('◀ 前の日', false, () => { S.rep = Math.max(0, d - 1); render(); }), btn('次の日 ▶', false, () => { S.rep = Math.min(last, d + 1); render(); })];
  const cp = btn('文章をコピー', false, () => { navigator.clipboard.writeText(text.join('\n')).then(() => { cp.textContent = 'コピーしました'; }); });
  c.push(cp);
  head(p, '日報　' + mdw(d) + (d === last ? '（今日・' + D.generated.slice(11, 16) + 'まで）' : ''), c);

  const R = roamRows(), sum = (j, col) => R.reduce((a, r) => a + (r[0] === j ? r[col] : 0), 0);
  // 全体の比較：どの拠点も0枠ではなく、全体で85%以上届いた日。拠点ごとの比較：その拠点が38枠以上届いた日
  const full = j => nodes.every(k => DAY[k][j].cov > 0) && nodes.reduce((a, k) => a + DAY[k][j].cov, 0) >= nodes.length * 48 * 0.85;
  const base = repBase(d, j => full(j) && j < last);
  const avgOf = (b, f) => b.length ? b.reduce((a, j) => a + f(j), 0) / b.length : null;
  const avg = f => avgOf(base, f);
  const vis = sum(d, 2), roam = sum(d, 3), walk = sum(d, 5), stopR = sum(d, 6), bv = avg(j => sum(j, 2));
  const tot = (k, j) => D.catDay[k].pass[j] + D.catDay[k].slow[j] + D.catDay[k].stay[j];
  const stay = (k, j) => D.catDay[k].slow[j] + D.catDay[k].stay[j];
  const allT = nodes.reduce((a, k) => a + tot(k, d), 0), allS = nodes.reduce((a, k) => a + stay(k, d), 0);
  let pk = -1, pv = -1; for (let h = 0; h < 24; h++) { const v = R.reduce((a, r) => a + (r[0] === d && r[1] === h ? r[2] : 0), 0); if (v > pv) { pv = v; pk = h; } }
  const tag = [isOff(d) ? (HOL.has(dayStr(d)) ? '祝日' : '休日') : '平日', !isOff(d) && d > 0 && HOL.has(dayStr(d - 1)) ? '祝日明け' : '', evName(d)].filter(Boolean).join('・');
  const cmpWord = isOff(d) ? '最近の土日祝' : '同じ曜日';
  const text = [], html = [];
  const line = (h, t) => { html.push(h); text.push(t == null ? h.replace(/<[^>]+>/g, '') : t); };

  text.push('【水上ビル 人流日報】' + mdw(d) + '（' + tag + '）' + (curArea() !== 'all' ? '　' + areaLabel() : ''));
  // 天気
  const w = (C.weather || {})[d];
  const wTxt = w ? `${WICON(w[5])} ${WMO(w[5])}　最高 ${w[0]}℃／最低 ${w[1]}℃` + (w[2] > 0 ? `　雨 ${w[2]}mm（${w[3]}時間）` : '　雨なし') + (w[4] != null ? `　風 最大${w[4]}m/s` : '') : '天気データなし';
  // 人流
  const diff = bv ? (vis / bv - 1) * 100 : null;
  html.push('<div class="rep-lead"><div class="rep-num">' + fmt(vis) + '</div><div>' +
    (diff == null ? '比べる日がありません' : `${cmpWord}の平均（${fmt(bv)}）より <b class="${diff >= 0 ? 'up' : 'down'}">${sgn(diff)}</b>`) +
    `<div class="note" style="margin:2px 0 0">${tag}　${wTxt}</div></div></div>`);
  text.push('天気：' + wTxt.replace(/^\S+ /, ''));
  text.push('検知数：' + fmt(vis) + (diff == null ? '' : `（${cmpWord}の平均${fmt(bv)}より${sgn(diff)}）`));

  const ul = [];
  const li = (h, t) => { ul.push('<li>' + h + '</li>'); text.push('・' + (t || h.replace(/<[^>]+>/g, ''))); };
  li(`検知数がいちばん多かった時間：<b>${pk}時</b>（${fmt(pv)}）`);
  li(`立ち寄り率：<b>${pct(allS, allT)}%</b>（1分以上とどまった割合）`);
  li(`回遊：<b>${fmt(roam)}（${pct(roam, vis)}%）</b>　うち通り抜け ${fmt(walk)}・寄り道回遊 ${fmt(stopR)}`);
  // 拠点ごとの増減（平均との差が大きい順に）
  const rows = nodes.map(k => { const b = avgOf(repBase(d, j => DAY[k][j].cov >= 38 && j < last), j => tot(k, j)); return { k, v: tot(k, d), b, r: b ? (tot(k, d) / b - 1) * 100 : null, cov: DAY[k][d].cov }; });
  const big = rows.filter(x => x.r != null && Math.abs(x.r) >= 25 && x.cov >= 38).sort((a, b) => Math.abs(b.r) - Math.abs(a.r));
  if (big.length) li('目立った拠点：' + big.slice(0, 3).map(x => `${x.k} <b class="${x.r >= 0 ? 'up' : 'down'}">${sgn(x.r)}</b>`).join('、'));
  const gaps = rows.filter(x => x.cov < 38);
  if (gaps.length) li('⚠️ データの欠け：' + gaps.map(x => `${x.k}（48枠中${x.cov}枠）`).join('、') + ' → この拠点の数字は少なめに出ています');
  html.push('<ul class="rep-ul">' + ul.join('') + '</ul>');

  // イベント・店・メンテ
  const sec = (title, items) => { if (!items.length) return; html.push(`<div class="rep-sec"><b>${title}</b><ul class="rep-ul">${items.map(x => '<li>' + x + '</li>').join('')}</ul></div>`); text.push(title); items.forEach(x => text.push('・' + x.replace(/<[^>]+>/g, ''))); };
  const evs = ((C.events || {})[d] || []).map(e => esc(e.t) + (e.loc ? '（' + esc(e.loc) + '）' : '') + (e.h ? ' ' + esc(e.h) : '') + (e.note ? '　<span class="note">' + esc(e.note) + '</span>' : ''));
  if (evName(d) && !evs.some(x => x.includes(evName(d)))) evs.unshift(esc(evName(d)));
  sec('📅 イベント', evs);
  const sh = (C.shop || {})[d] || [];
  const shTxt = e => `<b>${esc(e.shop)}</b>${e.scope === '水上ビル外' && e.venue ? '＠' + esc(e.venue) : ''}：${esc(e.title)}${e.time ? ' ' + esc(e.time) : ''}` +
    (e.sum ? `<br><span class="note">${esc(e.sum)}</span>` : '') + (/^https:\/\//i.test(e.url || '') ? ` <a href="${esc(e.url)}" target="_blank" rel="noopener" class="note">Instagram</a>` : '');
  sec('🏢 水上ビルのお店のイベント', sh.filter(e => e.scope === '水上ビル内' && e.kind !== '臨時休業').map(shTxt));
  sec('🚚 お出かけ先のお店', sh.filter(e => e.scope === '水上ビル外').map(e => shTxt(e) + (e.open ? '（お店は' + esc(e.open) + '）' : '')));
  // 周辺施設（まちなか図書館・em-campus）：朝のひと気予報の文中から、その段落を抜き出す
  const pr0 = ((C.pred || {})[d] || [])[0] || '';
  sec('🏛 周辺施設（まちなか図書館・em-campus）', venueLines(pr0).map(esc));
  sec('🔒 お休み・短縮', sh.filter(e => e.open === '休業' || e.open === '短縮').map(e => `<b>${esc(e.shop)}</b>：${esc(e.open)}${e.title ? '（' + esc(e.title) + '）' : ''}`));
  sec('🔧 機器のメンテ', ((C.maint || {})[d] || []).map(esc));

  // 拠点の表
  let t = '<div class="rep-sec"><b>拠点ごと</b><table class="list"><tr><th>拠点</th><th class="r">検知数</th><th class="r">' + cmpWord + 'の平均</th><th class="r">差</th><th class="r">立ち寄り率</th><th class="r">データ</th></tr>';
  for (const x of rows) t += `<tr><td><span class="dot" style="background:${COLORS[x.k]}"></span>${x.k}</td><td class="r">${fmt(x.v)}</td><td class="r">${x.b == null ? '-' : fmt(x.b)}</td><td class="r ${x.r == null ? '' : x.r >= 0 ? 'up' : 'down'}">${x.r == null ? '-' : sgn(x.r)}</td><td class="r">${pct(stay(x.k, d), x.v)}%</td><td class="r">${x.cov < 38 ? '⚠️ ' : ''}${Math.round(x.cov / 48 * 100)}%</td></tr>`;
  html.push(t + '</table><p class="note">拠点ごとの「検知数」は素通り＋ゆっくり＋滞在（瞬間通過・機器を除く）。拠点をまたぐ重複は除いていないので、合計は上の検知数より多くなります。全体で比べた日：' + (base.length ? base.map(mdw).join('、') : 'なし') + '（拠点ごとの平均は、その拠点のデータがそろった日で計算）</p></div>');

  // 朝の予報
  const pr = (C.pred || {})[d];
  if (pr && (pr[0] || pr[1])) html.push('<details class="rep-sec"><summary><b>☀️ この日の朝のひと気予報</b>（ひと気予報Botの投稿）</summary>' +
    (pr[0] ? '<pre class="rep-pre">' + esc(pr[0]) + '</pre>' : '') + (pr[1] ? '<b class="note">開店案内・お店イベント</b><pre class="rep-pre">' + esc(pr[1]) + '</pre>' : '') + '</details>');
  if (!D.ctx) html.push('<p class="note">天気・イベント・お店の情報は、次の集計から載ります。</p>');

  p.insertAdjacentHTML('beforeend', '<div class="rep">' + html.join('') + '</div>');
}



// ---------------------------------------------------------------- 拠点マップ（緯度経度のバブル。期間・拠点・平日/土日の選択に連動）
let LEAF = null;
function loadLeaflet() {
  if (LEAF) return LEAF;
  LEAF = new Promise((ok, ng) => {
    const c = document.createElement('link'); c.rel = 'stylesheet'; c.href = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css'; c.integrity = 'sha512-h9FcoyWjHcOcmEVkxOfTLnmZFWIH0iZhZT1H2TbOq55xssQGEJHEaIm+PgoUaZbRvQTNTluNOEfb1ZRy6D3BOw=='; c.crossOrigin = 'anonymous'; c.referrerPolicy = 'no-referrer'; document.head.appendChild(c);
    const j = document.createElement('script'); j.src = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js'; j.integrity = 'sha512-puJW3E/qXDqYp9IfhAI54BJEaWIfloJ7JWs7OeD5i6ruC9JZL1gERT1wjtwXFlh7CjE7ZJ+/vcRZRkIYIb6p4g=='; j.crossOrigin = 'anonymous'; j.referrerPolicy = 'no-referrer'; j.onload = ok; j.onerror = ng; document.head.appendChild(j);
  });
  return LEAF;
}
function tabBubble(p) {
  const M = [['vis', '検知数'], ['stay', '立ち寄り'], ['rate', '立ち寄り率']];
  head(p, '拠点マップ', [...dtButtons(), lbl(' 大きさ:'), ...M.map(([k, l]) => btn(l, S.bm === k, () => { S.bm = k; render(); })), lbl(' '), btn('移動の線', S.flow, () => { S.flow = !S.flow; render(); })]);
  const L0 = D.locs || {}, nodes = selNodes().filter(k => L0[k]);
  const miss = selNodes().filter(k => !L0[k]);
  p.appendChild(el('p', 'note', (S.agg === 'sum' ? '円の大きさ＝選んだ期間の延べ検知数' : '円の大きさ＝選んだ期間の1日平均') + '（立ち寄り率のときは率）。線＝ノード間移動（1分未満を除く・両方向の合計）で、太いほど多い。円や線にマウスを乗せると数字が出ます。' +
    (miss.length ? '<br>位置が登録されていない拠点：' + miss.join('、') + '（BigQuery の device_locations に緯度経度を足すと出ます）' : '')));
  if (!Object.keys(L0).length) { p.appendChild(el('div', 'empty', '拠点の位置データがまだありません（次の集計から入ります）')); return; }
  const box = el('div', 'bubblemap'); p.appendChild(box);
  const days = rangeDays().filter(inDt), nd = Math.max(1, days.length);
  const val = {};
  for (const k of nodes) {
    let t = 0, st = 0; for (const d of days) { const c = D.catDay[k]; t += c.pass[d] + c.slow[d] + c.stay[d]; st += c.slow[d] + c.stay[d]; }
    const dv = S.agg === 'sum' ? 1 : nd;
    val[k] = { vis: t / dv, stay: st / dv, rate: t ? st / t * 100 : 0 };
  }
  const mx = Math.max(1e-9, ...nodes.map(k => val[k][S.bm]));
  loadLeaflet().then(() => {
    if (!box.isConnected) return;
    const L = window.L;
    const map = L.map(box, { scrollWheelZoom: false });
    // CARTOの無料タイルは鍵が要るようになった（2026-09）ので OpenStreetMap を薄くして使う
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, className: 'bm-tiles', attribution: '© OpenStreetMap contributors' }).addTo(map);
    if (S.mapView) map.setView(S.mapView[0], S.mapView[1]); else map.fitBounds(nodes.map(k => L0[k]), { padding: [60, 60], maxZoom: 18 });
    map.on('moveend', () => { S.mapView = [map.getCenter(), map.getZoom()]; });
    if (S.flow) {
      const F = {};
      for (const r of D.moves) {
        if (r[0] < S.from || r[0] > S.to || !inDt(r[0]) || !L0[r[1]] || !L0[r[2]] || !S.sel.has(r[1]) || !S.sel.has(r[2])) continue;
        const key = [r[1], r[2]].sort().join('|'); F[key] = F[key] || { a: 0, b: 0 };
        F[key][r[1] < r[2] ? 'a' : 'b'] += r[3] - r[4];
      }
      const fm = Math.max(1, ...Object.values(F).map(x => x.a + x.b));
      Object.entries(F).sort((x, y) => (x[1].a + x[1].b) - (y[1].a + y[1].b)).forEach(([key, x]) => {
        const [a, b] = key.split('|'), n = x.a + x.b; if (!n) return;
        L.polyline([L0[a], L0[b]], { color: '#3B6E80', weight: 1 + 11 * n / fm, opacity: 0.25 + 0.45 * n / fm })
          .bindTooltip(`${a}→${b}：${fmt(x.a / nd)}件/日<br>${b}→${a}：${fmt(x.b / nd)}件/日`, { sticky: true }).addTo(map);
      });
    }
    for (const k of nodes) {
      const v = val[k], r = 8 + 42 * Math.sqrt(v[S.bm] / mx);
      L.circleMarker(L0[k], { radius: r, color: '#fff', weight: 2, fillColor: COLORS[k], fillOpacity: 0.72 })
        .bindTooltip(`<b>${k}</b><br>検知数 ${fmt(v.vis)}${S.agg === 'sum' ? '（延べ）' : '/日'}<br>立ち寄り ${fmt(v.stay)}${S.agg === 'sum' ? '' : '/日'}（${v.rate.toFixed(1)}%）`, { direction: 'top' })
        .addTo(map);
      L.marker(L0[k], { icon: L.divIcon({ className: 'bm-label', html: `<span>${k}<br><b>${S.bm === 'rate' ? v.rate.toFixed(1) + '%' : fmt(v[S.bm])}</b></span>`, iconSize: [0, 0] }), interactive: false }).addTo(map);
    }
  }).catch(() => { box.innerHTML = '<div class="err">地図の部品を読み込めませんでした</div>'; });
}

// ---------------------------------------------------------------- 店のイベント（店のInstagramから拾ったイベントを、店の場所に吹き出しで出す。2026-12-14 試作）
// データは GAS の shopMap_()：shops＝店名→[棟, 区画, 業種, 緯度, 経度]、ev＝今日の7日前〜14日先にかかるイベント
const SE_BLD = ['D棟', 'C棟', 'B棟', 'A棟'];
const SE_C = { 'D棟': 137.385885, 'C棟': 137.386880, 'B棟': 137.387628, 'A棟': 137.389253 };   // 棟の中心＝BLEの拠点の経度
const SE_BOX = { lat: [34.7612, 34.7625], lng: [137.3835, 137.3905] };                        // 水上ビルの周り（大きくずれた座標は地図に出さない）
const seAdd = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const seDow = s => new Date(s + 'T00:00:00Z').getUTCDay();
const seLabel = s => (+s.slice(5, 7)) + '/' + (+s.slice(8, 10)) + '(' + WD[seDow(s)] + ')';
function tabShopEv(p) {
  const M = (D.ctx || {}).shopMap;
  if (!M) { head(p, '店のイベント', []); p.appendChild(el('div', 'empty', '店のイベントは次の集計から載ります')); return; }
  const today = D.generated.slice(0, 10), lo = seAdd(today, -7), hi = seAdd(today, 14);
  if (!S.seDay || S.seDay < lo || S.seDay > hi) S.seDay = today;
  if (!S.seView) S.seView = 'plan';
  const day = S.seDay, go = d => { S.seDay = d < lo ? lo : d > hi ? hi : d; S.seSel = null; render(); };
  const sat = seAdd(today, (6 - seDow(today) + 7) % 7), sun = seAdd(today, (7 - seDow(today)) % 7);
  head(p, '店のイベント　' + seLabel(day) + (day === today ? '（今日）' : ''), [
    btn('◀', false, () => go(seAdd(day, -1))), btn('▶', false, () => go(seAdd(day, 1))),
    btn('今日', day === today, () => go(today)), btn('明日', day === seAdd(today, 1), () => go(seAdd(today, 1))),
    btn('土曜', day === sat, () => go(sat)), btn('日曜', day === sun, () => go(sun)),
    lbl(' 表示:'), btn('見取り図', S.seView === 'plan', () => { S.seView = 'plan'; render(); }), btn('地図', S.seView === 'map', () => { S.seView = 'map'; render(); })]);

  const shop = n => { const s = M.shops[n]; return s && { b: s[0], k: s[1], cat: s[2], lat: s[3], lng: s[4] }; };
  const inBox = s => s && SE_BLD.includes(s.b) && s.lat > SE_BOX.lat[0] && s.lat < SE_BOX.lat[1] && s.lng > SE_BOX.lng[0] && s.lng < SE_BOX.lng[1];
  const isOffE = e => e.kind === '臨時休業' || e.open === '休業', isShort = e => e.open === '短縮';
  const time = e => e.t1 ? e.t1 + '〜' + (e.t2 || '') : '';
  const evs = M.ev.filter(e => e.d <= day && day <= e.e);
  const inside = evs.filter(e => !e.out && inBox(shop(e.shop))), outside = evs.filter(e => !inside.includes(e));
  const by = {}; inside.forEach(e => (by[e.shop] = by[e.shop] || []).push(e));
  const names = Object.keys(by).sort((a, b) => shop(a).lng - shop(b).lng);
  const off = names.filter(n => by[n].some(isOffE)), short = names.filter(n => !off.includes(n) && by[n].some(isShort));
  if (S.seSel && !by[S.seSel]) S.seSel = null;

  p.appendChild(el('div', 'se-figs', [['se-r', inside.filter(e => !isOffE(e)).length, 'ビルの中のイベント'], ['', off.length, 'お休みの店'], ['', short.length, '時短の店'], ['', outside.length, 'ビルの外・ほかの場所']]
    .map(([c, n, t]) => `<div class="${c}"><b>${n}</b><span>${t}</span></div>`).join('')));
  p.appendChild(el('p', 'note', '店のInstagramから拾ったイベントを、店の場所に吹き出しで出しています（' + seLabel(lo) + '〜' + seLabel(hi) + 'の分）。吹き出しを押すと下の一覧の詳しい内容に移ります。' +
    (S.seView === 'plan' ? '見取り図の店の位置は、棟ごとにGoogleマップの座標の東西の順で並べたおおよその位置です。' : '店の点はGoogleマップの座標の位置です。') +
    '同じ店の似た投稿は1件にまとめ、電話番号・メールは伏せています。<b>まだ公開前の試作です。</b>'));
  const pick = n => { S.seSel = S.seSel === n ? null : n; render(); const c = document.getElementById('se-card-' + names.indexOf(n)); if (S.seSel && c) c.scrollIntoView({ block: 'nearest' }); };
  const callout = n => { const ev = by[n], first = ev.find(e => !isOffE(e)) || ev[0];
    return { head: off.includes(n) ? 'お休み' : short.includes(n) ? '時短' : (time(first) || first.kind || ''), title: first.title || '', more: ev.length > 1 ? '　ほか' + (ev.length - 1) + '件' : '' }; };

  if (S.seView === 'plan') {
    // 見取り図：西（豊橋駅・D棟）→ 東（A棟・豊橋公園）。店は棟の区間の中に経度の順で並べる（Googleの座標は棟をまたいでずれるため）
    const W = 1200, H = 430, MID = 215, BH = 70, cx = SE_BLD.map(b => SE_C[b]);
    const L0 = cx[0] - (cx[1] - cx[0]) / 2, R0 = cx[3] + (cx[3] - cx[2]) / 2, X = g => 100 + (g - L0) / (R0 - L0) * (W - 130);
    const seg = {}; SE_BLD.forEach((b, i) => { seg[b] = [X(i ? (cx[i - 1] + cx[i]) / 2 : L0) + 6, X(i < 3 ? (cx[i] + cx[i + 1]) / 2 : R0) - 6]; });
    const pts = Object.keys(M.shops).filter(n => inBox(shop(n))), pos = {};
    SE_BLD.forEach(b => { const l = pts.filter(n => shop(n).b === b).sort((x, y) => shop(x).lng - shop(y).lng || shop(x).k.localeCompare(shop(y).k));
      l.forEach((n, i) => { pos[n] = [seg[b][0] + 14 + (i + .5) / l.length * (seg[b][1] - seg[b][0] - 28), MID + (i % 2 ? 14 : -14)]; }); });
    let h = '';
    SE_BLD.forEach(b => { const [a, z] = seg[b];
      h += `<rect x="${a}" y="${MID - BH / 2}" width="${z - a}" height="${BH}" rx="0" fill="#D8D4CC" stroke="#D8D4CC"/><text x="${a + 10}" y="${MID - BH / 2 + 22}" font-size="18" font-weight="700" fill="#A8A29A">${b}</text>`; });
    h += `<rect x="8" y="${MID - BH / 2}" width="78" height="${BH}" rx="0" fill="none" stroke="#77736C" stroke-dasharray="4 3"/><text x="47" y="${MID + 6}" text-anchor="middle" font-size="15" font-weight="700" fill="#161616">豊橋駅</text>`;
    pts.forEach(n => { const has = !!by[n], c = off.includes(n) ? '#A8A29A' : has ? '#E2442F' : '#77736C';
      h += `<circle cx="${pos[n][0]}" cy="${pos[n][1]}" r="${has ? 6 : 3}" fill="${c}" opacity="${has ? 1 : .45}"><title>${esc(n)}</title></circle>`; });
    // 吹き出し：上下2段ずつのレーンに、重ならないよう左から置く
    const CW = 200, CH = 58, lanes = [[30, -1e9], [MID + BH / 2 + 104, -1e9], [104, -1e9], [MID + BH / 2 + 30, -1e9]];
    names.forEach(n => {
      const x = pos[n][0], y = pos[n][1]; let bx = Math.max(8, Math.min(W - CW - 8, x - CW / 2));
      let ln = lanes.find(l => bx >= l[1] + 8); if (!ln) { ln = lanes.reduce((a, b) => a[1] < b[1] ? a : b); bx = Math.min(W - CW - 8, ln[1] + 8); }
      ln[1] = bx + CW;
      const ly = ln[0] < MID ? ln[0] + CH : ln[0], co = callout(n), col = off.includes(n) ? '#A8A29A' : '#E2442F', on = S.seSel === n;
      const t = co.title.length > 14 ? co.title.slice(0, 13) + '…' : co.title;
      // 1行目（店名＋見出し）が枠に収まるように、文字幅をざっくり見積もって見出しを詰める
      const wd = (str, z) => [...str].reduce((a, c) => a + (c.charCodeAt(0) < 256 ? z * .58 : z), 0);
      const nm = n.length > 11 ? n.slice(0, 10) + '…' : n; let hd = ' ' + co.head;
      while (hd.length > 1 && wd(nm, 15) + wd(hd, 12) > CW - 22) hd = hd.slice(0, -2) + '…';
      h += `<g class="se-co" data-i="${names.indexOf(n)}" tabindex="0" role="button" style="cursor:pointer"><title>${esc(n + '：' + co.title)}</title>` +
        `<line x1="${x}" y1="${y}" x2="${Math.max(bx + 14, Math.min(bx + CW - 14, x))}" y2="${ly}" stroke="${col}" stroke-width="2"/>` +
        `<rect x="${bx}" y="${ln[0]}" width="${CW}" height="${CH}" rx="0" fill="${on ? col : '#fff'}" stroke="${col}" stroke-width="2"/>` +
        `<text x="${bx + 12}" y="${ln[0] + 23}" font-size="15" font-weight="700" fill="${on ? '#fff' : '#161616'}">${esc(nm)}<tspan font-size="12" fill="${on ? '#fff' : col}">${esc(hd)}</tspan></text>` +
        `<text x="${bx + 12}" y="${ln[0] + 44}" font-size="13" fill="${on ? '#fff' : '#77736C'}">${esc(t + co.more)}</text></g>`;
    });
    const sc = el('div', 'scroll se-plan', `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="水上ビルの見取り図と、イベントのある店の吹き出し">${h}</svg>`);
    p.appendChild(sc);
    p.appendChild(el('div', 'se-mapnote', '<span>← 西（豊橋駅・D棟）</span><span>東（A棟・豊橋公園）→</span>'));
    sc.querySelectorAll('g.se-co').forEach(g => { const n = names[+g.dataset.i]; g.onclick = () => pick(n); g.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(n); } }; });
  } else {
    const box = el('div', 'bubblemap'); p.appendChild(box);
    loadLeaflet().then(() => {
      if (!box.isConnected) return;
      const L = window.L, map = L.map(box, { scrollWheelZoom: false });
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, className: 'bm-tiles', attribution: '© OpenStreetMap contributors' }).addTo(map);
      if (S.seMapView) map.setView(S.seMapView[0], S.seMapView[1]); else map.fitBounds([[34.7615, 137.3830], [34.7625, 137.3915]], { padding: [110, 30] });
      map.on('moveend', () => { S.seMapView = [map.getCenter(), map.getZoom()]; });
      Object.keys(M.shops).filter(n => inBox(shop(n)) && !by[n]).forEach(n => L.circleMarker([shop(n).lat, shop(n).lng], { radius: 3, weight: 0, fillOpacity: .5, fillColor: '#77736C' }).bindTooltip(esc(n)).addTo(map));
      names.forEach((n, i) => {
        const s = shop(n), co = callout(n), isO = off.includes(n), t = co.title.length > 16 ? co.title.slice(0, 15) + '…' : co.title;
        const mk = L.circleMarker([s.lat, s.lng], { radius: 7, color: '#fff', weight: 2, fillColor: isO ? '#A8A29A' : '#E2442F', fillOpacity: 1 }).addTo(map);
        mk.bindTooltip(`<b>${esc(n)}</b><i>${esc(co.head)}</i><br>${esc(t + co.more)}`, { permanent: true, interactive: true,
          direction: i % 2 ? 'bottom' : 'top', offset: [0, i % 2 ? 8 : -8], className: 'se-tt' + (isO ? ' off' : '') + (S.seSel === n ? ' on' : '') });
        mk.on('click', () => pick(n)); mk.getTooltip().on('click', () => pick(n));
      });
    }).catch(() => { box.innerHTML = '<div class="err">地図の部品を読み込めませんでした</div>'; });
  }

  const evHtml = e => {
    const tags = (isOffE(e) ? '<span class="se-tag off">お休み</span>' : '') + (isShort(e) ? '<span class="se-tag short">時短</span>' : '') + (e.kind ? `<span class="se-tag">${esc(e.kind)}</span>` : '');
    const meta = [time(e), e.d === e.e ? '' : seLabel(e.d) + '〜' + seLabel(e.e), e.venue].filter(Boolean).map(esc).join('　');
    const links = e.urls.filter(u => /^https:\/\/www\.instagram\.com\//.test(u)).map((u, i) => `<a href="${esc(u)}" target="_blank" rel="noopener">投稿${e.urls.length > 1 ? i + 1 : ''}</a>`).join('　');
    return `<div class="se-ev"><div>${tags}<b>${esc(e.title)}</b></div>${meta ? `<div class="note">${meta}</div>` : ''}${e.sum ? `<p>${esc(e.sum)}</p>` : ''}${links ? `<div class="note">${links}</div>` : ''}</div>`;
  };
  const sec = (title, html) => { const s = el('div', 'rep-sec'); s.appendChild(el('b', null, title)); s.appendChild(el('div', 'se-grid', html)); p.appendChild(s); };
  sec('ビルの中のイベント', names.length ? names.slice().reverse().map(n => { const s = shop(n);
    return `<div class="se-card${S.seSel === n ? ' on' : ''}" id="se-card-${names.indexOf(n)}"><div class="note">${esc(s.b + '・' + s.k + '・' + s.cat)}</div><h4>${esc(n)}</h4>${by[n].map(evHtml).join('')}</div>`; }).join('')
    : '<p class="note">この日のイベントは見つかりませんでした。</p>');
  sec('ビルの外への出店・地図に位置がない店', outside.length ? outside.map(e =>
    `<div class="se-card"><div class="note">${e.out ? 'ビルの外へ出店' : '地図に位置がない店'}</div><h4>${esc(e.shop)}</h4>${evHtml(e)}</div>`).join('') : '<p class="note">この日はありません。</p>');
}

// ---------------------------------------------------------------- 地図（Visitor Flow Intelligence を埋め込む）
// 開いたときだけ読み込み、画面の再描画では作り直さない（地図が毎回読み直しにならないように）
const MAP_URL = 'https://takashi440.github.io/mizunoue-data-center/';
let MAP_FRAME = null;
function tabMap(p) {
  head(p, '地図で見る人の流れ（Visitor Flow Intelligence）', [el('a', 'b', '全画面で開く ↗')]);
  const a = p.querySelector('.head a'); a.href = MAP_URL; a.target = '_blank'; a.rel = 'noopener'; a.style.textDecoration = 'none';
  p.appendChild(el('p', 'note', '拠点の円の大きさ＝検知数、線＝拠点の間の流れ。時間ごとの再生や音の機能もあります（音はページ内のボタンで鳴らしたときだけ）。このタブの上の期間・エリアの選択は地図には反映されません。'));
  // 地図は #pane の外に1つだけ置き、表示・非表示を切り替える（DOMから外すと読み込み直しになるため）
  if (!MAP_FRAME) {
    MAP_FRAME = document.createElement('iframe');
    MAP_FRAME.src = MAP_URL; MAP_FRAME.className = 'mapframe'; MAP_FRAME.title = 'Visitor Flow Intelligence';
    MAP_FRAME.allow = 'autoplay; fullscreen';
    $('pane').after(MAP_FRAME);
  }
}

// ---------------------------------------------------------------- よくある質問（中身は固定の文章。原稿は .company の mizunoue-flow-faq.md）
const FAQ = [
  ['何を数えているか', [
    ['数字は人数ですか？', '<p>人数ではなく、Bluetoothの電波を出している端末（主にスマートフォン）の台数です。スマホを持っていない人や、Bluetoothを切っている人は数えられません。反対に、イヤホンや腕時計など電波を出す物を身につけている人は、1人が2台以上として数えられることがあります。人数の「目安」として、日や時間帯、拠点を比べるのに向いた数字です。</p>'],
    ['実際の人数に直せますか？', '<p>今は直していません。同じ時間に手で人数を数えて比べる調査をすれば、「台数×○倍＝人数」の換算の目安を出せます。</p>'],
    ['図書館の数字は、館内の利用者の数ですか？', '<p>いいえ。ひとなる図書館のセンサーは、前の通りを歩く人だけを数えています。館内の利用者数とは別の数字です。</p>'],
    ['夜中や早朝にも数字があるのはなぜですか？', '<p>上の階の住まいや店に置いたままの端末も電波を出しているためです。人が少ない時間帯ほど、こうした端末の割合が大きくなります。「検知数（補正後）」では、こうした端末を数えすぎた分も補正しています。</p>'],
  ]],
  ['「検知数」の数え方', [
    ['「検知数（補正後）」と「補正前の検知数」は何が違いますか？', '<p>多くのスマホは、追跡されないように電波の識別子（名札のようなもの）を15分ほどまでに変えます。そのため長くいる人は、途中で別の人として何回も数えられます。</p><ul><li><b>補正前の検知数</b>：見えた識別子をそのまま数えた数です。長くいる人がいるほど多めに出ます。</li><li><b>検知数（補正後）</b>：この数えすぎを差し引いた数です。</li></ul><p>直近のデータでは、識別子の数は推定の約1.3倍でした。</p>'],
    ['推定はどう計算していますか？', '<p>「補正前の検知数 −（見えていた時間の合計 ÷ 13分）」です。</p><p>例：40分いた人の識別子は、13分ごとに変わって4つほどに分かれます。40 ÷ 13 ≒ 3 を引くと、約1人に戻ります。13分は、識別子が変わる間隔の平均として使っている値です（iPhoneは約15分、Androidは7〜15分）。</p>'],
    ['推定に「幅」があるのはなぜですか？', '<p>識別子が変わる間隔は、端末の機種によって違うためです。Androidが多ければ11分、iPhoneが多ければ15分として計算し直した数を「幅」として出しています。来ている人の機種の割合は分からないので、仮定を変えて計算した目安の幅です（実測と照らし合わせた幅ではありません）。</p>'],
    ['イベントで長く滞在する人が多い日は、数字が大きくなりすぎませんか？', '<p>補正前の検知数は大きくなります（15分ごとに同じ人を数え直すため）。検知数（補正後）は、滞在が長い分を差し引くので、数えすぎを抑えられます。イベントの日を比べるときは、推定の数を見てください。</p>'],
    ['「平均滞在（補正後）」はどう出していますか？', '<p>見えていた時間の合計を、検知数（補正後）で割っています。1つの識別子は15分までしか続きませんが、この計算なら15分を超える滞在も平均には反映されます。</p>'],
    ['「1日平均」と「延べ」の違いは？ 1か月に来た実際の人数は出ますか？', '<ul><li><b>1日平均</b>：その日の検知数（同じ日の重複は除く）を、日数で平均した数です。</li><li><b>延べ</b>：毎日の人数を足した数です。毎日来る人は、来た日数分だけ数えられます。</li></ul><p>識別子が短い間隔で変わるため、何日もまたいで同じ人を見分けることはできません。1か月に来た実際の人数は出せません。</p>'],
  ]],
  ['区分', [
    ['素通り・ゆっくり・滞在・機器・瞬間通過の違いは？', '<p>その日、その拠点で最初に見えてから最後に見えるまでの長さで分けています。</p><table class="list faqt"><tr><th>区分</th><th>長さ</th><th>備考</th></tr><tr><td>素通り</td><td>1分未満</td><td></td></tr><tr><td>ゆっくり</td><td>1〜5分</td><td></td></tr><tr><td>滞在</td><td>5〜16分</td><td>「5分以上いた人」の意味。15分を超えて長くいた人も、識別子が変わるたびにこの区分に入る</td></tr><tr><td>機器</td><td>どこかの拠点で16分以上</td><td>人数に入れない</td></tr><tr><td>瞬間通過</td><td>A・B・D棟で、その日その拠点で1回だけ</td><td>検知数とは分ける（下の注）</td></tr></table><p>A・B・D棟で、その日、その拠点で1回だけ検知された端末を「瞬間通過」としています。車のほか、自転車や徒歩で通り過ぎた人の端末も含まれます。車の台数や移動速度は測定していません。C棟・ひとなる図書館・大手ビル西では、1回だけの検知も「素通り」に含むため、拠点間で素通りの割合を単純に比較できません。</p><p>センサーは20秒ごと（12秒聞いて8秒休む）に記録し、1回の12秒の中では同じ端末を1回しか記録しません。範囲内にいた時間が短い端末は、歩いていても1回だけの検知になることがあります。そのため検知数（素通り＋ゆっくり＋滞在）は少なめに出ています。</p>'],
    ['「機器」を人数から外すのはなぜですか？', '<p>多くのスマホは15分ほどまでに識別子を変えます（Bluetoothの仕様とAndroidの決まり）。16分以上を機器として外すのは、2026年11月の7日間・約8万件の現地データをもとに決めた運用上の基準で、すべてのスマホがそうだと言い切れるものではありません。16分以上同じ識別子で見えるものは、店の機器や識別子を変えない端末と考えて、人数から外しています。</p>'],
  ]],
  ['拠点・回遊', [
    ['大手ビル西が合計に入っていないのはなぜですか？', '<p>商店街の外にあり、比べるための参考として置いている拠点だからです。拠点ごとの数字には出しますが、全体の検知数、回遊、推定には入れていません。画面では「大手ビル西（参考）」と表示し、最初は選ばれていない状態にしています。</p>'],
    ['回遊・通り抜け・寄り道回遊とは？', '<ul><li><b>回遊</b>：その日、選んだエリアの2か所以上の拠点で、同じ識別子が検知された端末です（推定。実際の人数とは違います）。</li><li><b>通り抜け</b>：回遊のうち、どの拠点にも1分以上いなかった人です。</li><li><b>寄り道回遊</b>：回遊のうち、どこかの拠点で1分以上いた人です。</li></ul><p>拠点から拠点へ歩いて数分の移動は追えますが、15分以上あいた移動は別の人として扱われることがあります。</p>'],
    ['エリアを選ぶと数字が変わるのはなぜですか？', '<p>選んだエリアの拠点だけで、検知数と回遊を数え直すためです。たとえば商店街を選ぶと、A・B・C棟のどこかで見えた人だけを数えます。</p>'],
    ['D棟が商店街に入っていないのはなぜですか？', '<p>D棟のセンサーは、萱町通り（大きな通り）との角に面しています。商店街の中よりも、通りを行き交う人や車を多く拾うため、商店街の人出はA・B・C棟で見ています。朝市の日もA・B・C棟は普段の月曜の1.6〜1.9倍になりましたが、D棟はほとんど変わりませんでした。D棟は「その他」のエリアに入れていて、全体の検知数には含めています。画面では「D棟（萱町通り）」と表示しています。</p>'],
  ]],
  ['データの扱い', [
    ['個人が特定されることはありませんか？', '<p>センサーが受け取るのは、端末が周りに向けて出している識別子だけです。名前や電話番号、どのアプリを使っているかは受け取れません。識別子もそのままの形では保存せず、別の文字列に置き換えて保存しています。さらに、多くの端末では識別子が15分ほどまでに変わり、変わる前と後を結びつける追跡はしていません。このページには、端末を見分ける情報は含まれていません。</p>'],
    ['データはいつ更新されますか？', '<p>毎朝6時ごろに、前日までの分を集計します。8時から20時までは1時間ごとに、当日の分を足しています。当日の数字は途中経過です。</p><p>すぐに新しい数字を見たいときは、画面の上の「今すぐ更新」を押してください。1分ほどで今日の分を集計し直します。前の集計から15分たっていないときは、集計せずにそのときの数字を出します。</p>'],
    ['この数字を資料や外部の発表に使ってもいいですか？', '<p>このページは関係者向けで、リンクも公開していません。数字や画面を外部の資料に使うときは、事前に組合と中川さんの了承を取ってください。</p>'],
  ]],
];
function tabFaq(p) {
  head(p, 'よくある質問', []);
  p.appendChild(el('p', 'note', '質問をクリックすると答えが開きます。数え方の要点は、ページ下の「このページの数え方」にもまとめています。'));
  let n = 0;
  for (const [g, qs] of FAQ) {
    const s = el('div', 'faq-g'); s.appendChild(el('h3', '', g));
    for (const [q, a] of qs) {
      const d = document.createElement('details'); d.className = 'faq';
      const sm = document.createElement('summary'); sm.textContent = 'Q' + (++n) + '. ' + q;
      const body = el('div', 'faq-a'); body.innerHTML = a;   // 固定の文章だけ（データは入れない）
      d.append(sm, body); s.appendChild(d);
    }
    p.appendChild(s);
  }
}

// ---------------------------------------------------------------- 描画
// ---------------------------------------------------------------- 人の波・棟から棟へ（2026-12-15）
const SVGNS = 'http://www.w3.org/2000/svg';
function svgEl(w, h) { const v = document.createElementNS(SVGNS, 'svg'); v.setAttribute('viewBox', `0 0 ${w} ${h}`); v.setAttribute('width', '100%'); v.style.display = 'block'; return v; }
function sv(p, tag, a, txt) { const e = document.createElementNS(SVGNS, tag); for (const k in a) e.setAttribute(k, a[k]); if (txt != null) e.textContent = txt; p.appendChild(e); return e; }
const westEast = ks => ks.slice().sort((a, b) => D.locs && D.locs[a] && D.locs[b] ? D.locs[a][1] - D.locs[b][1] : 0);
const WAVE = ['#A9C3CD', '#8FB3C0', '#6F98A8', '#4F8597', '#3B6E80', '#1F4E5F'];

// 1時間ごとの人の波を、選んだ拠点ごとに西→東の順で積む
function tabWaves(p) {
  const MAXD = 31, to = S.to, from = Math.max(S.from, S.to - MAXD + 1), days = to - from + 1, n = days * 24;
  head(p, '人の波', []);
  p.appendChild(el('p', 'note', '1時間ごとの検知数（素通り＋ゆっくり＋滞在。補正前）を、拠点ごとに<b>西（駅）→東（公園）の順</b>で上から積んだもの。各段の高さはその拠点の期間中の最大を基準にしているので、<b>形（いつ混むか）</b>を比べる用。朱の点＝期間中いちばん混んだ時間。薄い帯＝土日祝、薄い朱＝朝市・まつり・イベントの日。' + (S.to - S.from + 1 > MAXD ? `期間が長いので、最後の${MAXD}日分を表示。` : '')));
  const ks = westEast(selNodes()), box = el('div', 'scroll'); p.appendChild(box);
  const W = Math.max(720, box.clientWidth || 1180), rowH = 58, top = 24, H = top + ks.length * rowH + 4, v = svgEl(W, H);
  const X = i => i / Math.max(1, n - 1) * W;
  for (let j = 0; j < days; j++) {
    const d = from + j, xa = X(j * 24), xb = X(Math.min(n - 1, j * 24 + 24));
    if (evName(d)) sv(v, 'rect', { x: xa, y: top, width: xb - xa, height: H - top, fill: 'rgba(226,68,47,.10)' });
    else if (isOff(d)) sv(v, 'rect', { x: xa, y: top, width: xb - xa, height: H - top, fill: '#E9E6E0' });
    sv(v, 'line', { x1: xa, x2: xa, y1: top - 6, y2: H, stroke: '#D8D4CC' });
    if (days <= 14 || j % Math.ceil(days / 14) === 0) sv(v, 'text', { x: xa + 4, y: 14, 'font-size': 11, fill: '#77736C' }, mdw(d) + (evName(d) ? ' ' + evName(d) : ''));
  }
  ks.forEach((k, r) => {
    const base = top + (r + 1) * rowH, c = D.catHr[k], a = [];
    for (let i = 0; i < n; i++) { const x = from * 24 + i; a.push((c.pass[x] || 0) + (c.slow[x] || 0) + (c.stay[x] || 0)); }
    const mx = Math.max(1, ...a), ref = REF.has(k);
    let d = `M0 ${base}`; a.forEach((y, i) => d += ` L${X(i).toFixed(1)} ${(base - y / mx * (rowH - 10)).toFixed(1)}`); d += ` L${W} ${base} Z`;
    const g = sv(v, 'g', {});
    sv(g, 'path', { d, fill: ref ? '#BDB8AF' : WAVE[Math.round(r / Math.max(1, ks.length - 1) * (WAVE.length - 1))] });
    sv(g, 'line', { x1: 0, x2: W, y1: base, y2: base, stroke: '#161616', 'stroke-width': .6 });
    const pi = a.indexOf(mx); sv(g, 'circle', { cx: X(pi), cy: base - (rowH - 10), r: 2.8, fill: '#E2442F' });
    const dd = from + Math.floor(pi / 24);
    sv(g, 'text', { x: 4, y: base - rowH + 16, 'font-size': 12, 'font-weight': 700, fill: '#161616', stroke: '#F4F2EE', 'stroke-width': 3, 'paint-order': 'stroke' }, k + (ref ? '（参考）' : '') + '　ピーク ' + mdw(dd) + ' ' + (pi % 24) + '時台・' + fmt(mx));
    // マウスを乗せると、その時間の数
    const hit = sv(g, 'rect', { x: 0, y: base - rowH, width: W, height: rowH, fill: 'transparent' });
    hit.addEventListener('mousemove', e => { const rc = v.getBoundingClientRect(), i = Math.max(0, Math.min(n - 1, Math.round((e.clientX - rc.left) / rc.width * (n - 1)))); showTip(e, `<b>${k}</b><br>${mdw(from + Math.floor(i / 24))} ${i % 24}時台<br>${fmt(a[i])}`); });
    hit.addEventListener('mouseleave', hideTip);
  });
  box.appendChild(v);
}

// 棟から棟への移動を、東西に並べた拠点の上下の弧で
function tabArcs(p) {
  head(p, '棟から棟へ', [...dtButtons(), lbl(' '), btn('1分未満を除く', S.skip1, () => { S.skip1 = !S.skip1; render(); })]);
  p.appendChild(el('p', 'note', '期間中に、ある拠点から別の拠点への移動（同じ端末が60分以内に別の拠点で見えたもの。瞬間通過・機器を除く）。拠点は<b>西（駅）→東（公園）</b>の実際の位置に並べ、<b>上の弧＝東向き、下の弧＝西向き</b>。線の太さが件数。数の表は「ノード間移動」タブ。'));
  const ks = westEast(selNodes()), M = {};
  for (const r of D.moves) {
    if (r[0] < S.from || r[0] > S.to || !inDt(r[0]) || !S.sel.has(r[1]) || !S.sel.has(r[2])) continue;
    const k = r[1] + '→' + r[2]; M[k] = (M[k] || 0) + (S.skip1 ? r[3] - r[4] : r[3]);
  }
  const list = Object.entries(M).filter(x => x[1] > 0).sort((a, b) => b[1] - a[1]), mx = list.length ? list[0][1] : 1;
  const wrap = el('div', 'arcs'); p.appendChild(wrap);
  const side = el('div', 'arcs-side'); wrap.appendChild(side);
  const box = el('div', ''); wrap.appendChild(box);
  side.innerHTML = '<table class="list"><tr><th>移動</th><th class="r">件</th></tr>' + list.slice(0, 12).map(([k, n]) => `<tr><td>${k.replace(/（[^）]*）/g, '').replace('→', ' → ')}</td><td class="r">${fmt(n)}</td></tr>`).join('') + '</table>';
  if (ks.length < 2) { box.innerHTML = '<div class="empty">拠点を2つ以上選んでください</div>'; return; }
  const W = 940, H = 320, mid = 160, x0 = 50, x1 = W - 50, v = svgEl(W, H);
  const lng = ks.map(k => D.locs[k][1]), lo = Math.min(...lng), hi = Math.max(...lng);
  const X = k => x0 + (D.locs[k][1] - lo) / ((hi - lo) || 1) * (x1 - x0);
  sv(v, 'text', { x: 0, y: 14, 'font-size': 11, fill: '#77736C' }, '東向き（駅 → 公園の方へ）');
  sv(v, 'text', { x: 0, y: H - 4, 'font-size': 11, fill: '#77736C' }, '西向き（駅の方へ）');
  sv(v, 'line', { x1: 0, x2: W, y1: mid, y2: mid, stroke: '#161616' });
  list.slice().reverse().forEach(([k, n]) => {
    const [a, b] = k.split('→'), xa = X(a), xb = X(b), east = xb > xa, h = Math.min(140, Math.abs(xb - xa) * .6);
    const path = sv(v, 'path', { d: `M${xa} ${mid} Q${(xa + xb) / 2} ${east ? mid - h * 1.3 : mid + h * 1.3} ${xb} ${mid}`, fill: 'none', stroke: east ? '#1F4E5F' : '#6F98A8', 'stroke-width': Math.max(.8, n / mx * 16), 'stroke-linecap': 'round', opacity: .85 });
    path.addEventListener('mousemove', e => showTip(e, `<b>${a} → ${b}</b><br>${fmt(n)}件`)); path.addEventListener('mouseleave', hideTip);
  });
  ks.forEach(k => { sv(v, 'circle', { cx: X(k), cy: mid, r: 5, fill: '#161616' }); sv(v, 'text', { x: X(k), y: mid - 10, 'text-anchor': 'middle', 'font-size': 12, 'font-weight': 700, fill: '#161616', stroke: '#F4F2EE', 'stroke-width': 4, 'paint-order': 'stroke' }, k.replace(/（.*）$/, '')); });
  box.appendChild(v);
}

function render() {
  renderControls(); renderLead(); renderStrip(); renderKpis();
  const p = $('pane'); p.innerHTML = ''; hideTip();
  if (MAP_FRAME) MAP_FRAME.style.display = TABS[S.tab] === '地図' ? '' : 'none';
  if (TABS[S.tab] === 'よくある質問') return tabFaq(p);
  if (TABS[S.tab] === '店のイベント') return tabShopEv(p);
  if (!selNodes().length) { p.innerHTML = '<div class="empty">拠点を1つ以上選んでください</div>'; return; }
  [tabDaily, tabReport, tabSeries, tabStay, tabHeat, tabRoam, tabMoves, tabCheck, tabBubble, tabMap, tabShopEv, tabWaves, tabArcs, tabFaq][S.tab](p);
}
boot();
