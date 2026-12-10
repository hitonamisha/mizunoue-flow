/* 水上ビル 人の流れ（概要）― 市など外部の方に見せる軽い版
 * データは本体（index.html / app.js）と同じGASのJSON。集計は増やさない。
 * 人数は本体と同じ「推定台数」＝識別子の数 − 見えていた時間の合計 ÷ 13分（大手ビル西は参考のため除く）
 */
'use strict';
const $ = id => document.getElementById(id);
const tip = $('tip');
const WD = '日月火水木金土';
const C_MAIN = '#2563eb', C_ON = '#64748b', C_OFF = '#2563eb';
const LABEL = { 'D棟': 'D棟（萱町通り）' };
const COLORS = { 'A棟': '#2563eb', 'B棟': '#059669', 'C棟': '#dc2626', 'D棟（萱町通り）': '#d97706', 'ひとなる図書館': '#7c3aed' };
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
function render() { hideTip(); kpis(); trend(); hours(); events(); map(); }
function days() { const a = []; for (let d = FROM; d <= TO; d++) a.push(d); return a; }
const normal = d => !evName(d) && est(d) != null;

// ---------------------------------------------------------------- 数字カード
function kpis() {
  const ds = days().filter(d => est(d) != null);
  const on = ds.filter(d => normal(d) && !isOff(d)).map(d => est(d)), off = ds.filter(d => normal(d) && isOff(d)).map(d => est(d));
  const locs = MAIN.length, m0 = Object.keys(D.monthly || {}).sort()[0], since = m0 ? (+m0.slice(0, 4)) + '年' + (+m0.slice(5)) + '月' : md(0);
  const cards = [
    ['昨日の来た人', est(TO) != null ? fmt(est(TO)) + '人' : '-', mdw(TO) + (evName(TO) ? '・' + evName(TO) : '')],
    ['1日平均（直近4週間）', fmt(mean(ds.map(d => est(d)))) + '人', '商店街とその周辺の合計'],
    ['平日の1日平均', fmt(mean(on) || 0) + '人', '土日祝は ' + fmt(mean(off) || 0) + '人（どちらもイベントの日を除く）'],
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
  g.strokeStyle = '#eef0f3'; g.fillStyle = '#6b7280'; g.textAlign = 'right';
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
    showTip(e, '<b>' + hover(i) + '</b><br>' + series.map(s => `<span style="color:${s.color}">●</span> ${s.name}: ${s.vals[i] == null ? 'データなし' : fmt(s.vals[i]) + '人'}`).join('<br>'));
  };
  cv.onmouseleave = hideTip;
}

// ---------------------------------------------------------------- 日ごとの推移
function trend() {
  const p = $('trend'); p.innerHTML = '';
  p.appendChild(el('h2', null, '日ごとの来た人（直近4週間）'));
  p.appendChild(el('p', 'note', '1日に商店街とその周辺に来た人の推定。薄い青＝土日祝、薄いオレンジ＝朝市・まつりなどイベントの日。'));
  const ds = days(), box = el('div'); p.appendChild(box);
  const bands = ds.map((d, i) => evName(d) ? { i, color: 'rgba(234,88,12,.14)' } : isOff(d) ? { i, color: 'rgba(37,99,235,.07)' } : null).filter(Boolean);
  line(box, { n: ds.length, series: [{ name: '来た人', color: C_MAIN, vals: ds.map(d => est(d)) }], label: i => md(ds[i]), hover: i => mdw(ds[i]) + (evName(ds[i]) ? ' ' + evName(ds[i]) : ''), bands });
}

// ---------------------------------------------------------------- 時間帯の山
function hourly(ds) { return Array.from({ length: 24 }, (_, h) => { const v = ds.map(d => est(d, h, h + 1)).filter(x => x != null); return v.length ? mean(v) : null; }); }
function hours() {
  const p = $('hours'); p.innerHTML = '';
  p.appendChild(el('h2', null, '時間帯ごとの人の多さ'));
  p.appendChild(el('p', 'note', '1時間あたりの来た人の平均（直近4週間・イベントの日を除く）。'));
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
  p.appendChild(el('p', 'note', '10〜16時の来た人を、前後6週間の普段の同じ種類の日（平日か土日祝か・イベントの日を除く）の中央値と比べたもの。'));
  const rows = [];
  for (let d = 0; d < NDAY - 1; d++) {
    if (!evName(d) || est(d, 10, 16) == null) continue;
    const base = median([...Array(NDAY - 1).keys()].filter(x => Math.abs(x - d) <= 42 && normal(x) && isOff(x) === isOff(d)).map(x => est(x, 10, 16)));
    if (base) rows.push({ d, v: est(d, 10, 16), base });
  }
  if (!rows.length) { p.appendChild(el('div', 'empty', 'この期間にイベントの日はありません')); return; }
  let h = '<table class="list"><tr><th>日</th><th>内容</th><th class="r">10〜16時</th><th class="r">普段</th><th class="r">倍率</th></tr>';
  for (const r of rows.slice(-6).reverse()) h += `<tr><td>${mdw(r.d)}</td><td>${evName(r.d)}</td><td class="r">${fmt(r.v)}人</td><td class="r">${fmt(r.base)}人</td><td class="r ratio">${(r.v / r.base).toFixed(1)}倍</td></tr>`;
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
  p.appendChild(el('p', 'note', '円の大きさ＝その地点で見えた来た人の1日平均（直近4週間）。地点ごとに数えているので、2か所を通った人は両方に入ります。'));
  const L0 = D.locs || {}, nodes = MAIN.filter(k => L0[k]);
  if (!nodes.length) { p.appendChild(el('div', 'empty', '地点の位置データがありません')); return; }
  const box = el('div', 'litemap'); p.appendChild(box);
  const ds = days(), val = {};
  for (const k of nodes) { const c = D.catDay[k]; let t = 0; for (const d of ds) t += c.pass[d] + c.slow[d] + c.stay[d]; val[k] = t / ds.length; }
  const mx = Math.max(1, ...Object.values(val));
  loadLeaflet().then(() => {
    if (!box.isConnected) return;
    const L = window.L, m = L.map(box, { scrollWheelZoom: false });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, className: 'bm-tiles', attribution: '© OpenStreetMap contributors' }).addTo(m);
    m.fitBounds(nodes.map(k => L0[k]), { padding: [50, 50], maxZoom: 18 });
    for (const k of nodes) {
      const name = LABEL[k] || k, r = 8 + 34 * Math.sqrt(val[k] / mx);
      L.circleMarker(L0[k], { radius: r, color: '#fff', weight: 2, fillColor: COLORS[name] || '#475569', fillOpacity: 0.72 }).bindTooltip(`<b>${name}</b><br>${fmt(val[k])}人/日`, { direction: 'top' }).addTo(m);
      L.marker(L0[k], { icon: L.divIcon({ className: 'bm-label', html: `<span>${name}<br><b>${fmt(val[k])}</b></span>`, iconSize: [0, 0] }), interactive: false }).addTo(m);
    }
  }).catch(() => { box.innerHTML = '<div class="err">地図を読み込めませんでした</div>'; });
}
boot();
