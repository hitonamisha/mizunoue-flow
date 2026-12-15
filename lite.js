/* 水上ビル 人の流れ（概要）― 市など外部の方に見せる軽い版
 * データは本体（index.html / app.js）と同じGASのJSON。集計は増やさない。
 * 人数は本体と同じ「推定台数」＝識別子の数 − 見えていた時間の合計 ÷ 13分（大手ビル西は参考のため除く）
 */
'use strict';
const $ = id => document.getElementById(id);
const tip = $('tip');
const WD = '日月火水木金土';
const C_MAIN = '#1F4E5F', C_ON = '#A8A29A', C_OFF = '#1F4E5F';   // ひとなみ舎のトーン（2026-12-15）
const LABEL = { 'D棟': 'D棟（萱町通り）' };
const COLORS = { 'ひとなる図書館': '#8FB3C0', 'D棟（萱町通り）': '#1F4E5F', 'C棟': '#4F8597', 'B棟': '#B0873A', 'A棟': '#161616' };
let D, NDAY, HOL, EV, ROT, MAIN, FROM, TO;

const T0 = () => Date.UTC(+D.start.slice(0, 4), +D.start.slice(5, 7) - 1, +D.start.slice(8, 10));
const dayStr = i => new Date(T0() + i * 864e5).toISOString().slice(0, 10);
const dow = i => new Date(T0() + i * 864e5).getUTCDay();
const md = i => { const d = new Date(T0() + i * 864e5); return (d.getUTCMonth() + 1) + '/' + d.getUTCDate(); };
const mdw = i => md(i) + '(' + WD[dow(i)] + ')';
const isOff = i => dow(i) === 0 || dow(i) === 6 || HOL.has(dayStr(i));
const evName = i => EV[dayStr(i)] || '';
const fmt = n => Math.round(n).toLocaleString();
const estN = (ids, durSec) => ids - durSec / 60 / ROT.est;
const median = a => { const b = a.filter(x => x != null).sort((x, y) => x - y); return b.length ? b[Math.floor(b.length / 2)] : null; };
const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };

// 日×時の [識別子の数, 見えていた時間(秒)]。roamHr＝[日, 時, 来た人, 2か所以上, 3か所以上, 通り抜け, 寄り道回遊, 時間]
let HR;
function prep() {
  HR = {};
  for (const r of D.roamHr) { const k = r[0]; (HR[k] = HR[k] || Array.from({ length: 24 }, () => [0, 0, false]))[r[1]] = [r[2], r[7] || 0, r[7] != null]; }
}
// その日のh0〜h1時（h1は含まない）の推定台数。データがない日は null
function est(d, h0 = 0, h1 = 24) {
  const a = HR[d]; if (!a) return null;
  let v = 0, du = 0, any = false;
  for (let h = h0; h < h1; h++) { v += a[h][0]; du += a[h][1]; if (a[h][0]) any = true; }
  return any ? Math.max(0, estN(v, du)) : null;
}

async function boot() {
  try {
    const r = await fetch(window.DATA_URL, { cache: 'no-store' });
    if (!r.ok) throw new Error('データを取得できませんでした（' + r.status + '）');
    D = await r.json(); if (D.error) throw new Error(D.error);
  } catch (e) { $('updated').textContent = ''; $('trend').innerHTML = '<div class="err">' + e.message + '</div>'; return; }
  NDAY = D.days; HOL = new Set(D.holidays || []); EV = D.events || {}; ROT = D.rot || { est: 13 };
  const ref = new Set(D.ref || ['大手ビル西']);
  MAIN = D.nodes.filter(k => !ref.has(k));
  TO = Math.max(0, NDAY - 2); FROM = Math.max(0, TO - 27);   // 昨日までの4週間
  prep();
  $('updated').textContent = '最終更新: ' + D.generated.replace('T', ' ').slice(0, 16) + '（毎日自動で更新）／ 表示: ' + md(FROM) + '〜' + md(TO);
  render();
  let rt; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(render, 150); });
}
function render() { hideTip(); lead(); strip(); kpis(); trend(); hours(); events(); waves(); arcs(); map(); }
function days() { const a = []; for (let d = FROM; d <= TO; d++) a.push(d); return a; }
const normal = d => !evName(d) && est(d) != null;

// ---------------------------------------------------------------- 数字カード
function kpis() {
  const ds = days().filter(d => est(d) != null);
  const on = ds.filter(d => normal(d) && !isOff(d)).map(d => est(d)), off = ds.filter(d => normal(d) && isOff(d)).map(d => est(d));
  const locs = MAIN.length, m0 = Object.keys(D.monthly || {}).sort()[0], since = m0 ? (+m0.slice(0, 4)) + '年' + (+m0.slice(5)) + '月' : md(0);
  const cards = [
    ['昨日の検知数', est(TO) != null ? fmt(est(TO)) : '-', mdw(TO) + (evName(TO) ? '・' + evName(TO) : '')],
    ['平日の1日平均', fmt(mean(on) || 0), '土日祝は ' + fmt(mean(off) || 0) + '（どちらもイベントの日を除く・補正後）'],
    ['計測している地点', locs + 'か所', since + 'から毎日自動で計測'],
  ];
  $('kpis').innerHTML = cards.map(([t, v, s]) => `<div class="kpi"><div class="t">${t}</div><div class="v">${v}</div><div class="s">${s}</div></div>`).join('');
}

// ---------------------------------------------------------------- グラフ（canvas）
function canvas(box, H) {
  const cv = document.createElement('canvas'); box.appendChild(cv);
  const dpr = window.devicePixelRatio || 1, W = Math.max(280, box.clientWidth);
  cv.width = W * dpr; cv.height = H * dpr; cv.style.height = H + 'px';
  const g = cv.getContext('2d'); g.scale(dpr, dpr); g.font = '11px sans-serif'; return { cv, g, W };
}
function niceStep(x) { const p = Math.pow(10, Math.floor(Math.log10(x || 1))); for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= x) return m * p; return 10 * p; }
function showTip(e, html) { tip.innerHTML = html; tip.style.display = 'block'; tip.style.left = Math.min(e.clientX + 14, innerWidth - 240) + 'px'; tip.style.top = (e.clientY + 14) + 'px'; }
function hideTip() { tip.style.display = 'none'; }
function line(box, { n, series, label, hover, bands, H = 260, every }) {
  const { cv, g, W } = canvas(box, H);
  const L = 48, R = 12, T = 10, B = 34, pw = W - L - R, ph = H - T - B;
  let ymax = 0; for (const s of series) for (const v of s.vals) if (v != null && v > ymax) ymax = v;
  const step = niceStep(ymax / 4); ymax = Math.ceil(ymax / step) * step || 1;
  const X = i => L + (n <= 1 ? pw / 2 : i / (n - 1) * pw), Y = v => T + ph - v / ymax * ph;
  for (const b of bands || []) { g.fillStyle = b.color; g.fillRect(X(b.i) - pw / (n - 1) / 2, T, pw / (n - 1), ph); }
  g.strokeStyle = '#E4E0D9'; g.fillStyle = '#77736C'; g.textAlign = 'right';
  for (let v = 0; v <= ymax + 1e-9; v += step) { g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(W - R, Y(v)); g.stroke(); g.fillText(fmt(v), L - 6, Y(v) + 4); }
  g.textAlign = 'center';
  const ev = every || Math.ceil(n / Math.max(1, Math.floor(pw / 52)));
  for (let i = 0; i < n; i += ev) g.fillText(label(i), X(i), T + ph + 18);
  for (const s of series) {
    g.strokeStyle = s.color; g.lineWidth = 2; g.beginPath(); let pen = false;
    s.vals.forEach((v, i) => { if (v == null) { pen = false; return; } pen ? g.lineTo(X(i), Y(v)) : g.moveTo(X(i), Y(v)); pen = true; }); g.stroke();
    g.fillStyle = s.color; s.vals.forEach((v, i) => { if (v != null) { g.beginPath(); g.arc(X(i), Y(v), 2.5, 0, 7); g.fill(); } });
  }
  if (series.length > 1) box.prepend(el('div', 'legend', series.map(s => `<span><i style="background:${s.color}"></i>${s.name}</span>`).join('')));
  cv.onmousemove = e => {
    const r = cv.getBoundingClientRect(), i = Math.round((e.clientX - r.left - L) / pw * (n - 1));
    if (i < 0 || i >= n) return hideTip();
    showTip(e, '<b>' + hover(i) + '</b><br>' + series.map(s => `<span style="color:${s.color}">●</span> ${s.name}: ${s.vals[i] == null ? 'データなし' : fmt(s.vals[i])}`).join('<br>'));
  };
  cv.onmouseleave = hideTip;
}

// ---------------------------------------------------------------- 日ごとの推移
function trend() {
  const p = $('trend'); p.innerHTML = '';
  p.appendChild(el('h2', null, '日ごとの検知数（直近4週間）'));
  p.appendChild(el('p', 'note', '1日の商店街とその周辺の検知数（補正後）。薄いグレー＝土日祝、薄い朱＝朝市・まつりなどイベントの日。'));
  const ds = days(), box = el('div'); p.appendChild(box);
  const bands = ds.map((d, i) => evName(d) ? { i, color: 'rgba(226,68,47,.12)' } : isOff(d) ? { i, color: 'rgba(22,22,22,.06)' } : null).filter(Boolean);
  line(box, { n: ds.length, series: [{ name: '検知数', color: C_MAIN, vals: ds.map(d => est(d)) }], label: i => md(ds[i]), hover: i => mdw(ds[i]) + (evName(ds[i]) ? ' ' + evName(ds[i]) : ''), bands });
}

// ---------------------------------------------------------------- 時間帯の山
function hourly(ds) { return Array.from({ length: 24 }, (_, h) => { const v = ds.map(d => est(d, h, h + 1)).filter(x => x != null); return v.length ? mean(v) : null; }); }
function hours() {
  const p = $('hours'); p.innerHTML = '';
  p.appendChild(el('h2', null, '時間帯ごとの検知数'));
  p.appendChild(el('p', 'note', '1時間あたりの検知数の平均（補正後・直近4週間・イベントの日を除く）。'));
  const ds = days().filter(normal), box = el('div'); p.appendChild(box);
  const H0 = 6, H1 = 23, sl = a => a.slice(H0, H1);
  line(box, { n: H1 - H0, H: 240, every: 3, series: [
    { name: '平日', color: C_ON, vals: sl(hourly(ds.filter(d => !isOff(d)))) },
    { name: '土日祝', color: C_OFF, vals: sl(hourly(ds.filter(isOff))) },
  ], label: i => (H0 + i) + '時', hover: i => (H0 + i) + '時台' });
}

// ---------------------------------------------------------------- イベントの日
function events() {
  const p = $('events'); p.innerHTML = '';
  p.appendChild(el('h2', null, 'イベントの日は普段の何倍か'));
  p.appendChild(el('p', 'note', '10〜16時の検知数を、前後6週間の普段の同じ種類の日（平日か土日祝か・イベントの日を除く）の中央値と比べたもの。'));
  const rows = [];
  for (let d = 0; d < NDAY - 1; d++) {
    if (!evName(d) || est(d, 10, 16) == null) continue;
    const base = median([...Array(NDAY - 1).keys()].filter(x => Math.abs(x - d) <= 42 && normal(x) && isOff(x) === isOff(d)).map(x => est(x, 10, 16)));
    if (base) rows.push({ d, v: est(d, 10, 16), base });
  }
  if (!rows.length) { p.appendChild(el('div', 'empty', 'この期間にイベントの日はありません')); return; }
  let h = '<table class="list"><tr><th>日</th><th>内容</th><th class="r">10〜16時</th><th class="r">普段</th><th class="r">倍率</th></tr>';
  for (const r of rows.slice(-6).reverse()) h += `<tr><td>${mdw(r.d)}</td><td>${evName(r.d)}</td><td class="r">${fmt(r.v)}</td><td class="r">${fmt(r.base)}</td><td class="r ratio">${(r.v / r.base).toFixed(1)}倍</td></tr>`;
  p.insertAdjacentHTML('beforeend', h + '</table>');
}

// ---------------------------------------------------------------- 地図
let LEAF = null;
function loadLeaflet() {
  if (LEAF) return LEAF;
  LEAF = new Promise((ok, ng) => {
    const c = document.createElement('link'); c.rel = 'stylesheet'; c.href = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css'; c.integrity = 'sha512-h9FcoyWjHcOcmEVkxOfTLnmZFWIH0iZhZT1H2TbOq55xssQGEJHEaIm+PgoUaZbRvQTNTluNOEfb1ZRy6D3BOw=='; c.crossOrigin = 'anonymous'; c.referrerPolicy = 'no-referrer'; document.head.appendChild(c);
    const j = document.createElement('script'); j.src = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js'; j.integrity = 'sha512-puJW3E/qXDqYp9IfhAI54BJEaWIfloJ7JWs7OeD5i6ruC9JZL1gERT1wjtwXFlh7CjE7ZJ+/vcRZRkIYIb6p4g=='; j.crossOrigin = 'anonymous'; j.referrerPolicy = 'no-referrer'; j.onload = ok; j.onerror = ng; document.head.appendChild(j);
  });
  return LEAF;
}
function map() {
  const p = $('map'); p.innerHTML = '';
  p.appendChild(el('h2', null, '計測している場所'));
  p.appendChild(el('p', 'note', '円の大きさ＝その地点の検知数（補正後）の1日平均（直近4週間）。地点ごとに数えているので、2か所で検知された端末は両方に入ります。'));
  const L0 = D.locs || {}, nodes = MAIN.filter(k => L0[k]);
  if (!nodes.length) { p.appendChild(el('div', 'empty', '地点の位置データがありません')); return; }
  const box = el('div', 'litemap'); p.appendChild(box);
  const ds = days(), val = {};
  for (const k of nodes) val[k] = nodeAvg(k, ds.filter(d => est(d) != null));
  const mx = Math.max(1, ...Object.values(val));
  loadLeaflet().then(() => {
    if (!box.isConnected) return;
    const L = window.L, m = L.map(box, { scrollWheelZoom: false });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, className: 'bm-tiles', attribution: '© OpenStreetMap contributors' }).addTo(m);
    m.fitBounds(nodes.map(k => L0[k]), { padding: [50, 50], maxZoom: 18 });
    for (const k of nodes) {
      const name = LABEL[k] || k, r = 8 + 34 * Math.sqrt(val[k] / mx);
      L.circleMarker(L0[k], { radius: r, color: '#F4F2EE', weight: 2, fillColor: COLORS[name] || '#3B6E80', fillOpacity: 0.78 }).bindTooltip(`<b>${name}</b><br>${fmt(val[k])}／日`, { direction: 'top' }).addTo(m);
      L.marker(L0[k], { icon: L.divIcon({ className: 'bm-label', html: `<span>${name}<br><b>${fmt(val[k])}</b></span>`, iconSize: [0, 0] }), interactive: false }).addTo(m);
    }
  }).catch(() => { box.innerHTML = '<div class="err">地図を読み込めませんでした</div>'; });
}
// ---------------------------------------------------------------- 1文の見出し・ビルの帯（2026-12-15）
const westEast = ks => ks.slice().sort((a, b) => D.locs && D.locs[a] && D.locs[b] ? D.locs[a][1] - D.locs[b][1] : 0);
function nodeAvg(k, ds) {   // その地点の来た人（推定）の1日平均
  let v = 0, du = 0; const c = D.catDay[k];
  for (const d of ds) { v += c.pass[d] + c.slow[d] + c.stay[d]; du += D.nodeDur && D.nodeDur[k] ? (D.nodeDur[k][d] || 0) : 0; }
  return ds.length ? Math.max(0, estN(v, du)) / ds.length : 0;
}
function lead() {
  const ds = days().filter(d => est(d) != null), all = mean(ds.map(d => est(d)));
  const on = mean(ds.filter(d => normal(d) && !isOff(d)).map(d => est(d))), off = mean(ds.filter(d => normal(d) && isOff(d)).map(d => est(d)));
  const hr = hourly(days().filter(normal)), ph = hr.indexOf(Math.max(...hr.filter(x => x != null)));
  const top = westEast(MAIN).sort((a, b) => nodeAvg(b, ds) - nodeAvg(a, ds))[0];
  const ratio = on && off ? off / on : null;
  $('lead').innerHTML = `<h2 class="lead-h">直近4週間、水上ビルの検知数は1日平均<br>約<span class="lead-n">${fmt(all)}</span>（補正後）。` +
    (ratio ? `<br>土日祝は平日の<span class="lead-up">${ratio.toFixed(1)}倍</span>。` : '') + `</h2>` +
    `<dl class="lead-f"><dt>期間</dt><dd>${md(FROM)}〜${md(TO)}</dd>` +
    `<dt>補正前の検知数</dt><dd>${fmt(mean(ds.map(d => (HR[d] || []).reduce((t, x) => t + x[0], 0))))}</dd>` +
    `<dt>いちばん多い地点</dt><dd>${LABEL[top] || top}</dd><dt>いちばん混む時間</dt><dd>${ph}時台</dd></dl>`;
}
function strip() {
  const box = $('strip'); box.innerHTML = '';
  const ks = westEast(MAIN), ds = days().filter(d => est(d) != null), vals = Object.fromEntries(ks.map(k => [k, nodeAvg(k, ds)])), mx = Math.max(1, ...Object.values(vals));
  const W = ['#DCE6EA', '#A9C3CD', '#6F98A8', '#3B6E80', '#1F4E5F'];
  box.appendChild(el('div', 'strip-ends', '<span>← 豊橋駅（西）</span><span>（東）豊橋公園・新アリーナ方面 →</span>'));
  const row = el('div', 'strip-row');
  for (const k of ks) {
    const b = el('div', 'strip-b');
    b.innerHTML = `<i style="background:${W[Math.min(4, Math.floor(vals[k] / mx * 5))]}"></i><b>${LABEL[k] || k}</b><span class="strip-v">${fmt(vals[k])}</span>`;
    row.appendChild(b);
  }
  // この先：センサーを増やせば、同じ帯が公園の方へ延びる
  row.appendChild(el('div', 'strip-b strip-next', '<i></i><b>この先</b><span class="strip-p">地点を増やすと<br>帯が公園の方へ延びる</span>'));
  box.appendChild(row);
  box.appendChild(el('div', 'strip-note', '西（駅側）から東へ、実際の位置の順。色が濃いほど検知数が多い ／ 数字＝その地点の検知数（補正後）の1日平均。地点ごとに数えているので、2か所で検知された端末は両方に入ります'));
}

// ---------------------------------------------------------------- 人の波・地点から地点へ（2026-12-15）
const SVGNS = 'http://www.w3.org/2000/svg';
function svgEl(w, h) { const v = document.createElementNS(SVGNS, 'svg'); v.setAttribute('viewBox', `0 0 ${w} ${h}`); v.setAttribute('width', '100%'); v.style.display = 'block'; return v; }
function sv(p, tag, a, txt) { const e = document.createElementNS(SVGNS, tag); for (const k in a) e.setAttribute(k, a[k]); if (txt != null) e.textContent = txt; p.appendChild(e); return e; }
function waves() {
  const p = $('waves'); p.innerHTML = '';
  p.appendChild(el('h2', null, '人の波（直近7日間・1時間ごと）'));
  p.appendChild(el('p', 'note', '地点ごとに、1時間ごとの検知数。上から西（駅側）→東の順。各段の高さはその地点の7日間の最大を基準にしているので、<b>いつ混むか（形）</b>を比べる用。朱の点＝いちばん混んだ時間。薄い帯＝土日祝。'));
  const ks = westEast(MAIN), from = TO - 6, n = 7 * 24, box = el('div'); p.appendChild(box);
  const W = Math.max(640, box.clientWidth || 960), rowH = 54, top = 22, H = top + ks.length * rowH + 4, v = svgEl(W, H), X = i => i / (n - 1) * W;
  for (let j = 0; j < 7; j++) {
    const d = from + j, xa = X(j * 24), xb = X(Math.min(n - 1, j * 24 + 24));
    if (evName(d)) sv(v, 'rect', { x: xa, y: top, width: xb - xa, height: H - top, fill: 'rgba(226,68,47,.10)' });
    else if (isOff(d)) sv(v, 'rect', { x: xa, y: top, width: xb - xa, height: H - top, fill: '#E9E6E0' });
    sv(v, 'line', { x1: xa, x2: xa, y1: top - 6, y2: H, stroke: '#D8D4CC' });
    sv(v, 'text', { x: xa + 4, y: 14, 'font-size': 11, fill: '#77736C' }, mdw(d) + (evName(d) ? ' ' + evName(d) : ''));
  }
  const WAVE = ['#A9C3CD', '#8FB3C0', '#6F98A8', '#4F8597', '#3B6E80', '#1F4E5F'];
  ks.forEach((k, r) => {
    const base = top + (r + 1) * rowH, c = D.catHr[k], a = [];
    for (let i = 0; i < n; i++) { const x = from * 24 + i; a.push((c.pass[x] || 0) + (c.slow[x] || 0) + (c.stay[x] || 0)); }
    const mx = Math.max(1, ...a); let d = `M0 ${base}`;
    a.forEach((y, i) => d += ` L${X(i).toFixed(1)} ${(base - y / mx * (rowH - 10)).toFixed(1)}`); d += ` L${W} ${base} Z`;
    sv(v, 'path', { d, fill: WAVE[Math.round(r / Math.max(1, ks.length - 1) * (WAVE.length - 1))] });
    sv(v, 'line', { x1: 0, x2: W, y1: base, y2: base, stroke: '#161616', 'stroke-width': .6 });
    const pi = a.indexOf(mx); sv(v, 'circle', { cx: X(pi), cy: base - (rowH - 10), r: 2.8, fill: '#E2442F' });
    sv(v, 'text', { x: 4, y: base - rowH + 16, 'font-size': 12, 'font-weight': 700, fill: '#161616', stroke: '#F4F2EE', 'stroke-width': 3, 'paint-order': 'stroke' }, (LABEL[k] || k) + '　いちばん混んだのは ' + mdw(from + Math.floor(pi / 24)) + ' ' + (pi % 24) + '時台');
  });
  box.appendChild(v);
}
function arcs() {
  const p = $('arcs'); p.innerHTML = '';
  p.appendChild(el('h2', null, '地点から地点への移動（直近4週間）'));
  p.appendChild(el('p', 'note', '同じスマートフォンが60分以内に別の地点で見えたものを「移動」として数えています（1分未満は、隣の地点が同時に拾っただけのことが多いので除く）。<b>上の弧＝東向き（公園の方へ）、下の弧＝西向き（駅の方へ）</b>、線の太さ＝件数。'));
  const ks = westEast(MAIN).filter(k => D.locs && D.locs[k]), M = {};
  for (const r of D.moves || []) { if (r[0] < FROM || r[0] > TO || !ks.includes(r[1]) || !ks.includes(r[2])) continue; const k = r[1] + '→' + r[2]; M[k] = (M[k] || 0) + r[3] - r[4]; }
  const list = Object.entries(M).filter(x => x[1] > 0).sort((a, b) => b[1] - a[1]), mx = list.length ? list[0][1] : 1;
  if (ks.length < 2 || !list.length) { p.appendChild(el('div', 'empty', '移動のデータがありません')); return; }
  const wrap = el('div', 'arcs'); p.appendChild(wrap);
  const side = el('div'); wrap.appendChild(side);
  const nm = k => (LABEL[k] || k).replace(/（.*）$/, '');
  side.innerHTML = '<table class="list"><tr><th>移動</th><th class="r">件（4週間）</th></tr>' + list.slice(0, 8).map(([k, n]) => { const [a, b] = k.split('→'); return `<tr><td>${nm(a)} → ${nm(b)}</td><td class="r">${fmt(n)}</td></tr>`; }).join('') + '</table>';
  const box = el('div'); wrap.appendChild(box);
  const W = 760, H = 300, mid = 150, x0 = 50, x1 = W - 50, v = svgEl(W, H);
  const lng = ks.map(k => D.locs[k][1]), lo = Math.min(...lng), hi = Math.max(...lng), X = k => x0 + (D.locs[k][1] - lo) / ((hi - lo) || 1) * (x1 - x0);
  sv(v, 'text', { x: 0, y: 14, 'font-size': 11, fill: '#77736C' }, '東向き（公園の方へ）');
  sv(v, 'text', { x: 0, y: H - 4, 'font-size': 11, fill: '#77736C' }, '西向き（駅の方へ）');
  sv(v, 'line', { x1: 0, x2: W, y1: mid, y2: mid, stroke: '#161616' });
  list.slice().reverse().forEach(([k, n]) => {
    const [a, b] = k.split('→'), xa = X(a), xb = X(b), east = xb > xa, h = Math.min(130, Math.abs(xb - xa) * .6);
    const path = sv(v, 'path', { d: `M${xa} ${mid} Q${(xa + xb) / 2} ${east ? mid - h * 1.3 : mid + h * 1.3} ${xb} ${mid}`, fill: 'none', stroke: east ? '#1F4E5F' : '#6F98A8', 'stroke-width': Math.max(.8, n / mx * 14), 'stroke-linecap': 'round', opacity: .85 });
    path.addEventListener('mousemove', e => showTip(e, `<b>${nm(a)} → ${nm(b)}</b><br>${fmt(n)}件（4週間）`)); path.addEventListener('mouseleave', hideTip);
  });
  ks.forEach(k => { sv(v, 'circle', { cx: X(k), cy: mid, r: 5, fill: '#161616' }); sv(v, 'text', { x: X(k), y: mid - 10, 'text-anchor': 'middle', 'font-size': 12, 'font-weight': 700, fill: '#161616', stroke: '#F4F2EE', 'stroke-width': 4, 'paint-order': 'stroke' }, nm(k)); });
  box.appendChild(v);
}

boot();
