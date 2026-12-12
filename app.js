/* Duitku — aplikasi pencatat keuangan (PWA)
   Terhubung ke Google Sheets & Drive lewat Google Apps Script (lihat Code.gs). */
(() => {
'use strict';

/* ============================== util ============================== */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* penyimpanan penuh */ } },
  del(k) { try { localStorage.removeItem(k); } catch (e) { /* abaikan */ } }
};
const K = { conn: 'duitku.conn', cache: 'duitku.cache', queue: 'duitku.queue', hide: 'duitku.hide' };
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const pd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d, 12); };
const addDays = (s, n) => { const d = pd(s); d.setDate(d.getDate() + n); return ymd(d); };
const diffDays = (a, b) => Math.round((pd(b) - pd(a)) / 864e5);
const fmtD = (s, o) => pd(s).toLocaleDateString('id-ID', o);
const today = () => ymd(new Date());
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
const MASK = 'Rp\u00A0••••••';
const rpv = (n) => (n < 0 ? '-' : '') + 'Rp\u00A0' + Math.abs(Math.round(n)).toLocaleString('id-ID');
const rp = (n) => (S.hide ? MASK : rpv(n));
const rpShort = (n) => {
  if (S.hide) return '••';
  const a = Math.abs(n), s = n < 0 ? '-' : '';
  if (a >= 1e9) return s + (a / 1e9).toFixed(1).replace('.', ',').replace(',0', '') + 'M';
  if (a >= 1e6) return s + (a / 1e6).toFixed(1).replace('.', ',').replace(',0', '') + 'jt';
  if (a >= 1e3) return s + Math.round(a / 1e3) + 'rb';
  return s + Math.round(a);
};
const sum = (a, f) => a.reduce((t, x) => t + f(x), 0);

const PALETTE = ['#5B6CFF', '#8B5CF6', '#12C5B2', '#38BDF8', '#F472B6', '#FBBF24', '#34D399', '#FB7185', '#A78BFA', '#60A5FA', '#2DD4BF', '#F59E0B'];
const ICONS = [[/relig/, '🙏'], [/oblig|kredit|cicil/, '💳'], [/hous|kos|sewa/, '🏠'], [/transp|bensin/, '🚌'], [/meal|makan/, '🍜'],
  [/sav|tabung/, '🐷'], [/shop|belanja/, '🛍️'], [/cash/, '💵'], [/coffee|fun|kopi/, '☕'], [/family|keluarga/, '👪'],
  [/wedding|nikah/, '💍'], [/income|gaji|masuk/, '💰'], [/etc/, '📦']];
const catIcon = (c) => { const l = String(c).toLowerCase(); for (const [re, e] of ICONS) if (re.test(l)) return e; return '🏷️'; };

// Kategori yang mengaktifkan upload foto purchase: Meal, Coffee, dan Shopping/Cash
const PHOTO_CAT_RE = /(meal|makan|coffee|kopi|shop|belanja|cash)/i;
const supportsPhoto = (cat) => PHOTO_CAT_RE.test(String(cat || '').trim());

// Konversi link Google Drive agar langsung tampil di tag <img>
function driveImgSrc(url) {
  if (!url) return '';
  if (String(url).startsWith('data:')) return url;
  const m = String(url).match(/(?:[?&]id=|\/d\/)([a-zA-Z0-9_-]{20,})/);
  return m ? `https://drive.google.com/thumbnail?id=${m[1]}&sz=w1000` : url;
}

/* ============================== kompresi gambar ============================== */
function compressImage(file, maxDim = 1080, quality = 0.76) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Gagal membaca file foto.'));
    reader.onload = (e) => {
      const img = new Image();
      img.onerror = () => reject(new Error('Format gambar tidak didukung.'));
      img.onload = () => {
        let w = img.width, h = img.height;
        if (w > maxDim || h > maxDim) {
          if (w > h) { h = Math.round((h * maxDim) / w); w = maxDim; }
          else { w = Math.round((w * maxDim) / h); h = maxDim; }
        }
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        resolve({ data: canvas.toDataURL('image/jpeg', quality), type: 'image/jpeg' });
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  });
}

/* ============================== state ============================== */
const S = {
  tx: [], sheets: [], cats: [], cfg: { incomeLabel: 'INCOME', savingLabels: ['SAVING', 'TABUNGAN'], periodStartDay: 13 },
  loaded: false, syncing: false, lastSync: 0, offline: false, hide: !!LS.get(K.hide, false), detailId: null,
  tab: 'home', period: 'month', custom: null, trend: 'daily', galCat: '',
  f: { q: '', cat: '', from: '', to: '' }, hLimit: 50,
  allCats: []
};
const A = { type: 'expense', cat: '', editing: null, saving: false, photo: null, existingDoc: '', removePhoto: false };
let charts = {};

/* ============================== API ============================== */
function mkErr(msg, kind, code) { const e = new Error(msg); e.kind = kind; e.code = code; return e; }

async function api(action, payload = {}, connOverride) {
  const c = connOverride || LS.get(K.conn);
  if (!c) throw mkErr('Belum terhubung.', 'auth', 'AUTH');
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), 35000);
  try {
    const res = await fetch(c.url, { method: 'POST', body: JSON.stringify({ ...payload, action, key: c.key }), signal: ctrl.signal, redirect: 'follow' });
    const txt = await res.text();
    let j;
    try { j = JSON.parse(txt); } catch (e) {
      throw mkErr('Jawaban server tidak dikenali. Pastikan alamat Web App benar dan aksesnya "Siapa saja".', 'server', 'BADRESP');
    }
    if (!j.ok) throw mkErr(j.error || 'Terjadi kesalahan.', 'server', j.code);
    return j;
  } catch (e) {
    if (e.kind) throw e;
    const err = new Error('Tidak bisa terhubung. Periksa koneksi internet.');
    err.network = true;
    throw err;
  } finally { clearTimeout(to); }
}

/* ============================== domain ============================== */
const incomeLabel = () => S.cfg.incomeLabel.toLowerCase();
function kind(t) {
  const c = (t.c || '').trim().toLowerCase();
  if (c === incomeLabel()) return 'in';
  if (S.cfg.savingLabels.some((x) => x.toLowerCase() === c)) return 'sv';
  return 'ex';
}
const queue = () => LS.get(K.queue, []);
function pendingTx() {
  return queue().map((q) => ({ id: 'q|' + q.reqId, s: '(antrean)', r: 0, p: 1, d: q.payload.date, n: q.payload.note || '',
    c: q.payload.type === 'income' ? S.cfg.incomeLabel : q.payload.category, a: q.payload.amount,
    doc: q.payload.photo ? q.payload.photo.data : '' }));
}
function allTx() {
  return S.tx.concat(pendingTx()).sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : (b.r - a.r)));
}
function totals(list) {
  let i = 0, e = 0, s = 0;
  for (const t of list) { const k = kind(t); if (k === 'in') i += t.a; else if (k === 'sv') s += t.a; else e += t.a; }
  return { i, e, s, bal: i - e - s };
}
const inRange = (list, r) => list.filter((t) => t.d >= r.from && t.d <= r.to);

function shiftMonth(s, n) { const d = pd(s); const day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + n); d.setDate(day); return ymd(d); }

function getRange() {
  const t = today(), P = S.cfg.periodStartDay || 1;
  if (S.period === 'day') return { from: t, to: t, sub: fmtD(t, { weekday: 'long', day: 'numeric', month: 'long' }) };
  if (S.period === 'week') {
    const from = addDays(t, -((pd(t).getDay() + 6) % 7)), to = addDays(from, 6);
    return { from, to, sub: `${fmtD(from, { day: 'numeric', month: 'short' })} – ${fmtD(to, { day: 'numeric', month: 'short' })}` };
  }
  if (S.period === 'custom' && S.custom) {
    return { ...S.custom, sub: `${fmtD(S.custom.from, { day: 'numeric', month: 'short', year: 'numeric' })} – ${fmtD(S.custom.to, { day: 'numeric', month: 'short', year: 'numeric' })}` };
  }
  const [y, m, d] = t.split('-').map(Number);
  let sy = y, sm = m;
  if (d < P) { sm--; if (sm === 0) { sm = 12; sy--; } }
  const from = `${sy}-${pad(sm)}-${pad(P)}`;
  const next = shiftMonth(from, 1);
  const to = addDays(next, -1);
  return { from, to, sub: `${fmtD(from, { day: 'numeric', month: 'short' })} – ${fmtD(to, { day: 'numeric', month: 'short' })}` };
}
function prevRange(r) {
  if (S.period === 'month') { const from = shiftMonth(r.from, -1); return { from, to: addDays(r.from, -1) }; }
  const len = diffDays(r.from, r.to) + 1;
  return { from: addDays(r.from, -len), to: addDays(r.from, -1) };
}
function elapsedDays(r) { const end = r.to < today() ? r.to : today(); return Math.max(1, diffDays(r.from, end) + 1); }

function groupExpenseByCat(list) {
  const m = new Map();
  for (const t of list) { if (kind(t) !== 'ex') continue; const c = t.c.trim() || 'Lainnya'; m.set(c, (m.get(c) || 0) + t.a); }
  return [...m.entries()].map(([c, v]) => ({ c, v })).filter((x) => x.v > 0).sort((a, b) => b.v - a.v);
}
function catColor(c) { const i = S.allCats.indexOf(c); return PALETTE[(i < 0 ? 0 : i) % PALETTE.length]; }
function computeCats() {
  const set = new Set(S.cats.map((c) => c.trim()).filter(Boolean));
  S.tx.forEach((t) => { if (kind(t) !== 'in' && t.c.trim()) set.add(t.c.trim()); });
  S.allCats = [...set].sort((a, b) => a.localeCompare(b));
}
function periodKey(d) {
  const P = S.cfg.periodStartDay || 1; let [y, m, dd] = d.split('-').map(Number);
  if (dd < P) { m--; if (m === 0) { m = 12; y--; } }
  return `${y}-${pad(m)}`;
}
function monthlySeries(n) {
  const nowKey = periodKey(today());
  let [y, m] = nowKey.split('-').map(Number);
  const keys = [];
  for (let i = 0; i < n; i++) { keys.unshift(`${y}-${pad(m)}`); m--; if (m === 0) { m = 12; y--; } }
  const map = {}; keys.forEach((k) => { map[k] = { i: 0, e: 0 }; });
  for (const t of S.tx) { const k = periodKey(t.d); if (!map[k]) continue; const kd = kind(t); if (kd === 'in') map[k].i += t.a; else if (kd === 'ex') map[k].e += t.a; }
  return keys.map((k) => ({ k, label: fmtD(k + '-15', { month: 'short' }), ...map[k] }));
}

function insights(list, r) {
  const ex = list.filter((t) => kind(t) === 'ex');
  const tot = totals(list);
  const cats = groupExpenseByCat(list);
  const el = elapsedDays(r);
  const avg = tot.e / el;
  const len = diffDays(r.from, r.to) + 1;
  const pr = prevRange(r);
  const prEnd = (() => { const e = addDays(pr.from, el - 1); return e < pr.to ? e : pr.to; })();
  const prevTot = totals(inRange(S.tx, { from: pr.from, to: prEnd }));
  const delta = prevTot.e > 0 ? (tot.e - prevTot.e) / prevTot.e : null;
  const big = ex.slice().sort((a, b) => b.a - a.a)[0];
  return { tot, cats, avg, el, len, delta, prevE: prevTot.e, big, proj: r.to > today() ? avg * len : null, count: ex.length };
}

/* ---------- sisa budget ---------- */
const sheetSum = (name) => { const sh = S.sheets.find((s) => s.name === name); return (sh && sh.sum) || []; };
const budgetOf = (name, cat) => { const k = String(cat || '').trim().toLowerCase(); return sheetSum(name).find((x) => x.c.toLowerCase() === k) || null; };
const isSavingName = (c) => S.cfg.savingLabels.some((x) => x.toLowerCase() === String(c).trim().toLowerCase());
const curSheetName = () => { const sh = periodSheetFor(today()); return sh ? sh.name : null; };
function budgetTone(b) {
  if (b.left < 0) return 'bad';
  const ratio = b.plan > 0 ? b.used / b.plan : (b.used > 0 ? 1 : 0);
  return ratio >= 0.9 ? 'warn' : 'ok';
}

/* ============================== chart svg ============================== */
function donutSVG(items, total) {
  const R = 42, C = 2 * Math.PI * R; let off = 0, seg = '';
  items.forEach((it) => {
    const len = (it.v / total) * C, gap = items.length > 1 ? Math.min(2.2, len * 0.3) : 0;
    seg += `<circle cx="60" cy="60" r="${R}" fill="none" stroke="${it.color}" stroke-width="15" stroke-dasharray="${Math.max(len - gap, 0.01)} ${C}" stroke-dashoffset="${-off}" transform="rotate(-90 60 60)"/>`;
    off += len;
  });
  return `<svg viewBox="0 0 120 120" class="donut" role="img" aria-label="Pengeluaran per kategori"><circle cx="60" cy="60" r="${R}" fill="none" stroke="rgba(92,100,200,.08)" stroke-width="15"/>${seg}
  <text x="60" y="58" text-anchor="middle" style="font-size:13px;font-weight:800;fill:#161A3C">${esc(rpShort(total))}</text>
  <text x="60" y="71" text-anchor="middle" style="font-size:7.5px">pengeluaran</text></svg>`;
}

function barsSVG(id, labels, series, opts = {}) {
  const W = 320, H = opts.h || 140, L = 34, B = 18, T = 8, n = labels.length;
  const max = Math.max(1, ...series.flatMap((s) => s.vals)) * 1.08;
  const pw = W - L - 4, ph = H - B - T, gw = pw / n, ns = series.length;
  const bw = Math.min(26, (gw * 0.72) / ns), step = Math.max(1, Math.ceil(n / 8));
  charts[id] = { labels, series, fmt: opts.fmt };
  let g = `<defs>${series.map((s, k) => `<linearGradient id="${id}g${k}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${s.c1}"/><stop offset="1" stop-color="${s.c2}"/></linearGradient>`).join('')}</defs>`;
  [0, 0.5, 1].forEach((f) => {
    const y = T + ph - ph * f * (1 / 1.08);
    g += `<line x1="${L}" x2="${W}" y1="${y}" y2="${y}" stroke="rgba(92,100,200,.12)" stroke-dasharray="3 4"/><text x="${L - 5}" y="${y + 3}" text-anchor="end">${rpShort(max / 1.08 * f)}</text>`;
  });
  for (let i = 0; i < n; i++) {
    const cx = L + gw * i + gw / 2;
    series.forEach((s, k) => {
      const h = Math.max(s.vals[i] > 0 ? 2 : 0, (s.vals[i] / max) * ph);
      const x = cx - (bw * ns) / 2 + bw * k + (k ? 1.5 : 0);
      g += `<rect class="b" data-chart="${id}" data-i="${i}" x="${x}" y="${T + ph - h}" width="${bw - (ns > 1 ? 1.5 : 0)}" height="${h}" rx="4" fill="url(#${id}g${k})" style="animation-delay:${i * 18}ms"/>`;
    });
    if (i % step === 0) g += `<text x="${cx}" y="${H - 4}" text-anchor="middle">${esc(labels[i])}</text>`;
  }
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img">${g}</svg><div class="readout" id="ro-${id}"><small>Ketuk batang untuk melihat angka</small></div>`;
}

/* ============================== views ============================== */
const EYE_SVG = '<svg class="ic-on" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>' +
  '<svg class="ic-off" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3l18 18"/><path d="M10.6 5.1A10.4 10.4 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.5 6.6A16.6 16.6 0 0 0 2 12s3.6 7 10 7a10 10 0 0 0 4.1-.9"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
const eyeLabel = () => (S.hide ? 'Tampilkan nominal' : 'Sembunyikan nominal');
const eyeBtn = (extra) => `<button type="button" class="eye ${extra || ''} ${S.hide ? 'off' : ''}" aria-pressed="${S.hide}" aria-label="${eyeLabel()}">${EYE_SVG}</button>`;
function updateEye() {
  $$('.eye').forEach((b) => { b.classList.toggle('off', S.hide); b.setAttribute('aria-pressed', String(S.hide)); b.setAttribute('aria-label', eyeLabel()); });
}
function toggleHide() {
  S.hide = !S.hide; LS.set(K.hide, S.hide); updateEye(); render();
  if ($('#sh-add').classList.contains('open')) { renderFormCats(); updateHint(); }
  if ($('#sh-detail').classList.contains('open') && S.detailId) openDetail(S.detailId);
}

const PERIODS = [['day', 'Hari ini'], ['week', 'Minggu ini'], ['month', 'Bulan ini'], ['custom', 'Kustom']];
function periodChips() {
  return `<div class="chips" role="tablist">${PERIODS.map(([k, l]) => `<button class="chip ${S.period === k ? 'on' : ''}" data-act="period" data-v="${k}">${l}</button>`).join('')}</div>
  <p class="range-note">${esc(getRange().sub)}</p>`;
}
function emptyArt() {
  return `<svg viewBox="0 0 120 120" aria-hidden="true"><defs><linearGradient id="eg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4F6BFF"/><stop offset="1" stop-color="#B36BF4"/></linearGradient></defs>
  <rect x="14" y="32" width="92" height="62" rx="16" fill="url(#eg)" opacity=".14"/><rect x="22" y="40" width="76" height="52" rx="13" fill="none" stroke="url(#eg)" stroke-width="3"/>
  <rect x="68" y="58" width="30" height="18" rx="9" fill="url(#eg)"/><circle cx="78" cy="67" r="3" fill="#fff"/><path d="M34 26l10-10 10 10" stroke="#12C5B2" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}
function itemHTML(t, withDate) {
  const k = kind(t), name = t.c.trim() || 'Lainnya';
  const icon = k === 'in' ? '💰' : catIcon(name);
  const sub = [name, withDate ? fmtD(t.d, { day: 'numeric', month: 'short' }) : '', t.doc ? '📸' : '', t.p ? '⏳ menunggu terkirim' : (t.ro ? 'dari sel sheet' : '')].filter(Boolean).join(' · ');
  return `<button class="item" data-act="open" data-id="${esc(t.id)}"><span class="ico ${k}">${icon}</span>
  <span class="item__m"><span class="item__t">${esc(t.n || name)}</span><span class="item__s">${esc(sub)}</span></span>
  <span class="amt ${k} num">${k === 'in' ? '+' : ''}${rp(t.a)}</span></button>`;
}

function skeleton() {
  return `<div class="sk" style="height:46px;width:70%;margin-bottom:14px"></div><div class="sk" style="height:168px;border-radius:28px;margin-bottom:14px"></div>
  <div class="mini"><div class="sk" style="height:84px"></div><div class="sk" style="height:84px"></div></div><div class="sk" style="height:220px"></div>`;
}

function budgetCard() {
  const name = curSheetName();
  const rows = name ? sheetSum(name).filter((x) => x.left !== null) : [];
  if (!rows.length) return '';
  const spend = rows.filter((x) => !isSavingName(x.c));
  const totalLeft = spend.reduce((t, x) => t + x.left, 0);
  const over = rows.filter((x) => x.left < 0).length;
  const label = { ok: 'Aman', warn: 'Hampir habis', bad: 'Lewat budget' };
  return `<div class="card"><h3>Sisa budget per kategori <span class="small muted">${esc(name)}</span></h3>
  <div class="bud-total"><div><small>Total sisa untuk dipakai</small><b class="num ${totalLeft < 0 ? 'tone-up' : ''}">${rp(totalLeft)}</b></div>
  <span class="pill ${over ? 'bad' : 'ok'}">${over ? over + ' kategori lewat' : 'Semua aman'}</span></div>
  <div class="bud-list">${rows.map((b) => {
    const tone = budgetTone(b), pct = b.plan > 0 ? Math.min(100, Math.max(2, (b.used / b.plan) * 100)) : (b.used > 0 ? 100 : 0);
    const sv = isSavingName(b.c);
    return `<div class="bud"><div class="bud__top"><span>${catIcon(b.c)} ${esc(b.c)}</span><b class="num t-${tone}">${b.left < 0 ? 'Lewat ' + rp(-b.left) : rp(b.left)}</b></div>
    <div class="bar__track"><div class="bar__fill f-${tone}" style="width:${pct}%"></div></div>
    <div class="bud__sub"><span class="num">${sv ? 'Terkumpul' : 'Terpakai'} ${rp(b.used)}${b.plan !== null ? ' dari ' + rp(b.plan) : ''}</span><span class="t-${tone}">${sv ? (b.left <= 0 ? 'Tercapai' : 'sisa target') : label[tone]}</span></div></div>`;
  }).join('')}</div></div>`;
}

function renderHome() {
  const el = $('#v-home');
  if (!S.loaded) { el.innerHTML = skeleton(); return; }
  const all = allTx(), r = getRange(), list = inRange(all, r), ins = insights(list, r), t = ins.tot, q = queue();
  let h = periodChips();
  if (q.length) h += `<div class="banner">⏳ ${q.length} transaksi menunggu dikirim<button data-act="flush">Kirim sekarang</button></div>`;
  h += `<div class="hero"><div class="hero__row"><p class="hero__lbl">Saldo bersih</p>${eyeBtn('eye--hero')}</div><p class="hero__val num ${t.bal < 0 ? 'neg' : ''}">${rp(t.bal)}</p>
  <div class="stats"><div class="stat"><small>Pemasukan</small><b class="num">${rp(t.i)}</b></div><div class="stat"><small>Pengeluaran</small><b class="num">${rp(t.e)}</b></div><div class="stat"><small>Tabungan</small><b class="num">${rp(t.s)}</b></div></div></div>`;
  h += budgetCard();
  if (!all.length) {
    h += `<div class="card empty">${emptyArt()}<h3>Belum ada transaksi</h3><p>Catat transaksi pertamamu, hasilnya langsung masuk ke spreadsheet.</p><button class="btn-primary" data-act="add">Tambah transaksi</button></div>`;
    el.innerHTML = h; return;
  }
  const top = ins.cats[0];
  let dtxt = '<span class="tone-flat">belum ada pembanding</span>';
  if (ins.delta !== null) {
    const p = Math.round(Math.abs(ins.delta) * 100);
    dtxt = ins.delta > 0.005 ? `<span class="tone-up">▲ ${p}% vs periode lalu</span>` : ins.delta < -0.005 ? `<span class="tone-down">▼ ${p}% vs periode lalu</span>` : '<span class="tone-flat">sama seperti periode lalu</span>';
  }
  h += `<div class="mini"><div class="card"><small>Terbesar</small><b>${top ? esc(top.c) : '—'}</b><span>${top ? rp(top.v) : 'belum ada pengeluaran'}</span></div>
  <div class="card"><small>Rata-rata / hari</small><b class="num">${rp(ins.avg)}</b>${dtxt}</div></div>`;
  if (ins.cats.length) {
    const tot = sum(ins.cats, (x) => x.v);
    h += `<div class="card"><h3>Pengeluaran per kategori <a data-act="tab" data-v="analysis">Detail</a></h3><div class="bars">${ins.cats.slice(0, 4).map((c) =>
      `<div><div class="bar__top"><span>${catIcon(c.c)} ${esc(c.c)}</span><span class="num">${rp(c.v)}</span></div><div class="bar__track"><div class="bar__fill" style="width:${Math.max(3, (c.v / tot) * 100)}%;background:${catColor(c.c)}"></div></div></div>`).join('')}</div></div>`;
  }
  const recent = all.slice(0, 5);
  h += `<div class="card"><h3>Transaksi terbaru <a data-act="tab" data-v="history">Semua</a></h3><div class="list">${recent.map((x) => itemHTML(x, true)).join('')}</div></div>`;
  el.innerHTML = h;
}

function renderHistory() {
  const el = $('#v-history');
  if (!S.loaded) { el.innerHTML = skeleton(); return; }
  const cats = [...new Set(allTx().map((t) => t.c.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  el.innerHTML = `<div class="search"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
  <input id="h-q" type="search" placeholder="Cari catatan, kategori, nominal" value="${esc(S.f.q)}" autocomplete="off"></div>
  <div class="filters"><select id="h-cat" aria-label="Kategori"><option value="">Semua kategori</option>${cats.map((c) => `<option ${S.f.cat === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
  <input id="h-from" type="date" aria-label="Dari tanggal" value="${esc(S.f.from)}"><input id="h-to" type="date" aria-label="Sampai tanggal" value="${esc(S.f.to)}"></div>
  <div id="h-list"></div>`;
  renderHistoryList();
}
function renderHistoryList() {
  const box = $('#h-list'); if (!box) return;
  const f = S.f, q = f.q.trim().toLowerCase();
  const list = allTx().filter((t) => {
    if (f.cat && t.c.trim() !== f.cat) return false;
    if (f.from && t.d < f.from) return false;
    if (f.to && t.d > f.to) return false;
    if (q) { const hay = `${t.n} ${t.c} ${t.a} ${rp(t.a)}`.toLowerCase(); if (!hay.includes(q)) return false; }
    return true;
  });
  if (!list.length) {
    box.innerHTML = `<div class="empty">${emptyArt()}<h3>${allTx().length ? 'Tidak ada hasil' : 'Belum ada transaksi'}</h3><p>${allTx().length ? 'Coba ubah kata kunci atau filter.' : 'Transaksi yang kamu catat akan muncul di sini.'}</p></div>`;
    return;
  }
  const shown = list.slice(0, S.hLimit);
  let h = `<p class="count">${list.length} transaksi</p><div class="list">`, last = '';
  for (const t of shown) {
    if (t.d !== last) {
      last = t.d;
      const dayT = totals(list.filter((x) => x.d === t.d)).e;
      h += `<div class="dayh"><span>${esc(fmtD(t.d, { weekday: 'long', day: 'numeric', month: 'long' }))}</span><span class="num">${dayT ? '−' + rp(dayT) : ''}</span></div>`;
    }
    h += itemHTML(t, false);
  }
  h += '</div>';
  if (list.length > shown.length) h += `<button class="btn-line" style="width:100%;margin-top:12px" data-act="more">Tampilkan lebih banyak</button>`;
  box.innerHTML = h;
}

/* ============================== galeri purchase ============================== */
function renderGallery() {
  const el = $('#v-gallery');
  if (!S.loaded) { el.innerHTML = skeleton(); return; }
  const photos = allTx().filter((t) => Boolean(t.doc));
  if (!photos.length) {
    el.innerHTML = `<div class="card empty">${emptyArt()}<h3>Belum ada foto purchase</h3><p>Saat mencatat pengeluaran Meal, Coffee, atau Shopping/Cash, tambahkan foto purchase agar langsung muncul di galeri ini.</p><button class="btn-primary" data-act="add">Tambah transaksi</button></div>`;
    return;
  }

  const groupMap = new Map();
  for (const t of photos) {
    const key = t.c.trim() || 'Lainnya';
    if (!groupMap.has(key)) groupMap.set(key, []);
    groupMap.get(key).push(t);
  }
  const categories = [...groupMap.keys()].sort((a, b) => groupMap.get(b).length - groupMap.get(a).length);
  if (S.galCat && !groupMap.has(S.galCat)) S.galCat = '';

  let h = `<div class="gal-head"><h2>Galeri Purchase</h2><span class="small muted">${photos.length} foto</span></div>`;
  h += `<div class="chips" role="tablist">
    <button class="chip ${S.galCat === '' ? 'on' : ''}" data-act="galcat" data-v="">Semua (${photos.length})</button>
    ${categories.map((c) => `<button class="chip ${S.galCat === c ? 'on' : ''}" data-act="galcat" data-v="${esc(c)}">${catIcon(c)} ${esc(c)} (${groupMap.get(c).length})</button>`).join('')}
  </div>`;

  const visibleCats = S.galCat ? [S.galCat] : categories;
  for (const cat of visibleCats) {
    const items = groupMap.get(cat) || [];
    const totalCat = sum(items, (x) => x.a);
    h += `<div class="gal-group">
      <div class="gal-group__title">
        <h3>${catIcon(cat)} ${esc(cat)}</h3>
        <span class="gal-group__meta num">${items.length} foto · ${rp(totalCat)}</span>
      </div>
      <div class="gal-grid">
        ${items.map((t) => `
          <button type="button" class="gal-card" data-act="open" data-id="${esc(t.id)}">
            <div class="gal-card__img">
              <img src="${esc(driveImgSrc(t.doc))}" alt="${esc(t.n || cat)}" loading="lazy">
              <span class="gal-card__date">${esc(fmtD(t.d, { day: 'numeric', month: 'short' }))}</span>
            </div>
            <div class="gal-card__body">
              <span class="gal-card__title">${esc(t.n || cat)}</span>
              <span class="gal-card__amt num">${rp(t.a)}</span>
            </div>
          </button>`).join('')}
      </div>
    </div>`;
  }
  el.innerHTML = h;
}

function renderAnalysis() {
  const el = $('#v-analysis');
  if (!S.loaded) { el.innerHTML = skeleton(); return; }
  charts = {};
  const all = allTx(), r = getRange(), list = inRange(all, r), ins = insights(list, r);
  let h = periodChips();
  if (!all.length) { el.innerHTML = h + `<div class="card empty">${emptyArt()}<h3>Belum ada data</h3><p>Grafik dan insight muncul setelah ada transaksi.</p></div>`; return; }
  if (ins.cats.length) {
    const total = sum(ins.cats, (x) => x.v);
    const top = ins.cats.slice(0, 6), rest = sum(ins.cats.slice(6), (x) => x.v);
    const items = top.map((c) => ({ v: c.v, color: catColor(c.c), label: c.c }));
    if (rest > 0) items.push({ v: rest, color: '#C9CDE6', label: 'Lainnya' });
    h += `<div class="card"><h3>Pengeluaran per kategori</h3><div class="donut-wrap">${donutSVG(items, total)}<div class="legend">${items.map((i) =>
      `<div class="lg"><i style="background:${i.color}"></i><span>${esc(i.label)}</span><b>${Math.round((i.v / total) * 100)}%</b></div>`).join('')}</div></div></div>`;
  } else h += `<div class="card"><h3>Pengeluaran per kategori</h3><p class="muted">Belum ada pengeluaran di periode ini.</p></div>`;
  const days = diffDays(r.from, r.to) + 1;
  let mode = S.trend; if (mode === 'daily' && days > 62) mode = 'monthly';
  let trend;
  if (mode === 'daily') {
    const end = r.to < today() ? r.to : today(), labels = [], vals = [];
    for (let d = r.from; d <= end; d = addDays(d, 1)) { labels.push(String(Number(d.slice(8)))); vals.push(totals(all.filter((t) => t.d === d)).e); }
    trend = barsSVG('trend', labels, [{ vals, c1: '#8B5CF6', c2: '#4F6BFF' }], { fmt: (i) => fmtD(addDays(r.from, i), { weekday: 'short', day: 'numeric', month: 'short' }) });
  } else {
    const ms = monthlySeries(12);
    trend = barsSVG('trend', ms.map((m) => m.label), [{ vals: ms.map((m) => m.e), c1: '#8B5CF6', c2: '#4F6BFF' }], { fmt: (i) => 'Periode ' + ms[i].label });
  }
  h += `<div class="card"><div class="charthead"><h3>Tren pengeluaran</h3><div class="mseg"><button class="${mode === 'daily' ? 'on' : ''}" data-act="trend" data-v="daily">Harian</button><button class="${mode === 'monthly' ? 'on' : ''}" data-act="trend" data-v="monthly">Bulanan</button></div></div>${trend}</div>`;
  const ms6 = monthlySeries(6);
  h += `<div class="card"><div class="charthead"><h3>Pemasukan vs pengeluaran</h3></div>${barsSVG('cmp', ms6.map((m) => m.label),
    [{ vals: ms6.map((m) => m.i), c1: '#2DE0CB', c2: '#12C5B2' }, { vals: ms6.map((m) => m.e), c1: '#8B5CF6', c2: '#4F6BFF' }], { fmt: (i) => 'Periode ' + ms6[i].label })}
    <div class="legend" style="flex-direction:row;gap:16px;margin-top:6px"><div class="lg"><i style="background:#12C5B2"></i><span>Pemasukan</span></div><div class="lg"><i style="background:#6D5FF6"></i><span>Pengeluaran</span></div></div></div>`;
  const rows = [];
  if (ins.cats[0]) rows.push(['🏆', 'Kategori terbesar', esc(ins.cats[0].c), `${Math.round((ins.cats[0].v / ins.tot.e) * 100)}% dari pengeluaran · ${rp(ins.cats[0].v)}`]);
  rows.push(['📅', 'Rata-rata pengeluaran harian', rp(ins.avg), `${ins.count} transaksi dalam ${ins.el} hari`]);
  if (ins.delta !== null) {
    const p = Math.round(Math.abs(ins.delta) * 100), up = ins.delta > 0.005, dn = ins.delta < -0.005;
    rows.push([up ? '📈' : '📉', 'Dibanding periode lalu', `<span class="${up ? 'tone-up' : dn ? 'tone-down' : 'tone-flat'}">${up ? '▲ naik' : dn ? '▼ turun' : 'sama'} ${up || dn ? p + '%' : ''}</span>`, `Periode lalu pada hari yang sama: ${rp(ins.prevE)}`]);
  } else rows.push(['📈', 'Dibanding periode lalu', '—', 'Belum ada data periode lalu sebagai pembanding']);
  if (ins.proj) rows.push(['🔮', 'Proyeksi akhir periode', rp(ins.proj), 'Jika kecepatan belanja tetap seperti sekarang']);
  if (ins.big) rows.push(['💸', 'Pengeluaran tunggal terbesar', rp(ins.big.a), `${esc(ins.big.n || ins.big.c)} · ${fmtD(ins.big.d, { day: 'numeric', month: 'short' })}`]);
  if (ins.tot.i > 0) rows.push(['🐷', 'Rasio menabung', `${Math.round((ins.tot.s / ins.tot.i) * 100)}%`, `${rp(ins.tot.s)} dari pemasukan ${rp(ins.tot.i)}`]);
  h += `<div class="card"><h3>Insight</h3>${rows.map((x) => `<div class="ins"><span class="ico">${x[0]}</span><div><b>${x[1]}</b><span class="v num">${x[2]}</span><span>${x[3]}</span></div></div>`).join('')}</div>`;
  el.innerHTML = h;
}

function renderSettings() {
  const el = $('#v-settings'), c = LS.get(K.conn, {});
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent), standalone = window.navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  let host = ''; try { host = new URL(c.url).host; } catch (e) { /* kosong */ }
  let h = '';
  if (ios && !standalone) h += `<div class="banner">📲 Tambahkan ke Layar Utama: ketuk tombol Bagikan di Safari, lalu “Tambah ke Layar Utama”.</div>`;
  h += `<div class="card"><h3>Koneksi</h3>
  <div class="row-set"><span>Status</span><b>${S.offline ? '🔴 Offline' : S.loaded ? '🟢 Terhubung' : '⏳ Menghubungkan…'}</b></div>
  <div class="row-set"><span>Server</span><b>${esc(host || '—')}</b></div>
  <div class="row-set"><span>Sinkron terakhir</span><b>${S.lastSync ? new Date(S.lastSync).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : '—'}</b></div>
  <div class="row-set"><span>Total transaksi terbaca</span><b>${S.tx.length}</b></div>
  <div class="act"><button class="btn-ghost" data-act="refresh">Muat ulang data</button><button class="btn-ghost" data-act="test">Tes koneksi</button></div></div>
  <div class="card"><h3>Sheet bulanan terdeteksi</h3><div class="tags">${S.sheets.length ? S.sheets.slice().reverse().map((s) => `<span class="tag tag--mut">${esc(s.name)} · ${s.n}</span>`).join('') : '<span class="muted">Belum ada.</span>'}</div></div>
  <div class="card"><h3>Kategori</h3><div class="tags">${S.cats.length ? S.cats.map((c2) => `<span class="tag">${catIcon(c2)} ${esc(c2.trim())}</span>`).join('') : '<span class="muted">Belum terbaca.</span>'}</div>
  <p class="muted" style="font-size:12.5px;margin-top:10px">Kategori dibaca langsung dari ringkasan di sheet bulan berjalan. Foto purchase otomatis aktif untuk kategori Meal, Coffee, dan Shopping/Cash.</p></div>
  <div class="card"><h3>Perangkat ini</h3><p class="muted" style="font-size:13.5px;margin-bottom:12px">Memutuskan koneksi menghapus alamat dan kunci dari HP ini. Data di spreadsheet tidak berubah.</p>
  <button class="btn-line" style="width:100%;color:var(--coral)" data-act="disconnect">Putuskan koneksi</button></div>
  <p class="muted" style="text-align:center;font-size:12px;margin-top:6px">Stefy\'s Money Tracker · v1.4</p>`;
  el.innerHTML = h;
}

function render() {
  computeCats();
  const fn = { home: renderHome, history: renderHistory, analysis: renderAnalysis, gallery: renderGallery, settings: renderSettings }[S.tab];
  if (fn) fn();
}
function setTab(t) {
  S.tab = t;
  $$('.view').forEach((v) => { v.hidden = v.id !== 'v-' + t; });
  $$('.tab').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
  const btnSet = $('#btn-settings');
  if (btnSet) btnSet.classList.toggle('on', t === 'settings');
  window.scrollTo({ top: 0 });
  render();
}

/* ============================== sync status ============================== */
function setSync(state, txt) { const s = $('#sync'); s.className = 'sync ' + state; s.textContent = txt; }
function applyData(d) {
  S.tx = d.tx || []; S.sheets = d.sheets || []; S.cats = d.cats || [];
  if (d.cfg) S.cfg = d.cfg;
  S.loaded = true;
}
async function refresh(silent) {
  if (S.syncing) return;
  S.syncing = true; $('#btn-refresh').classList.add('spin'); setSync('busy', 'Menyinkronkan…');
  try {
    const d = await api('list');
    applyData(d); S.offline = false; S.lastSync = Date.now();
    LS.set(K.cache, { t: S.lastSync, data: d });
    setSync('ok', 'Tersinkron · ' + new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }));
    render();
    flushQueue();
  } catch (e) {
    if (e.code === 'AUTH') { toast('Kunci akses ditolak. Hubungkan ulang.', 'bad'); setTimeout(disconnect, 1400); return; }
    S.offline = !!e.network; S.loaded = S.loaded || false;
    setSync('bad', e.network ? 'Offline · memakai data tersimpan' : 'Gagal memuat');
    if (!silent) toast(e.message, 'bad', { label: 'Coba lagi', fn: () => refresh() });
    if (!S.loaded) { const c = LS.get(K.cache); if (c) { applyData(c.data); } else { S.loaded = true; } }
    render();
  } finally { S.syncing = false; $('#btn-refresh').classList.remove('spin'); }
}

/* ============================== toast / dialog / sheet ============================== */
let toastT;
function toast(msg, type, action) {
  const t = $('#toast'); clearTimeout(toastT);
  t.className = 'toast show ' + (type || '');
  t.innerHTML = `<span>${esc(msg)}</span>${action ? `<button id="toast-act">${esc(action.label)}</button>` : ''}`;
  if (action) $('#toast-act').onclick = () => { t.classList.remove('show'); action.fn(); };
  toastT = setTimeout(() => t.classList.remove('show'), type === 'bad' ? 5500 : 3200);
}
function openSheet(id) {
  const s = $('#' + id); s.classList.add('open'); s.setAttribute('aria-hidden', 'false'); document.body.style.overflow = 'hidden';
}
function closeSheet(id) {
  const s = $('#' + id); s.classList.remove('open'); s.setAttribute('aria-hidden', 'true');
  if (!$$('.sheet.open').length) document.body.style.overflow = '';
}
function confirmBox(title, msg, yes) {
  return new Promise((res) => {
    const d = $('#dlg'); $('#dlg-t').textContent = title; $('#dlg-m').textContent = msg; $('#dlg-yes').textContent = yes || 'Hapus';
    d.classList.add('open'); d.setAttribute('aria-hidden', 'false');
    const done = (v) => { d.classList.remove('open'); d.setAttribute('aria-hidden', 'true'); res(v); };
    $('#dlg-yes').onclick = () => done(true); $('#dlg-no').onclick = () => done(false); $('.dlg__bg').onclick = () => done(false);
  });
}

/* ============================== form tambah / ubah & foto ============================== */
const fmtAmt = (s) => { const d = String(s).replace(/\D/g, '').slice(0, 12); return d ? Number(d).toLocaleString('id-ID') : ''; };
const readAmt = () => Number($('#add-amount').value.replace(/\D/g, '')) || 0;

function usageOrder(names) {
  const since = addDays(today(), -90), cnt = {};
  S.tx.forEach((t) => { if (t.d >= since && kind(t) !== 'in') { const c = t.c.trim(); cnt[c] = (cnt[c] || 0) + 1; } });
  return names.map((n, i) => ({ n, i, c: cnt[n] || 0 })).sort((a, b) => b.c - a.c || a.i - b.i).map((x) => x.n);
}
function formCats() {
  const base = S.cats.length ? S.cats.map((c) => c.trim()).filter(Boolean) : S.allCats;
  return usageOrder([...new Set(base)].filter((c) => c.toLowerCase() !== incomeLabel()));
}
function targetSheetName() {
  if (A.editing) return A.editing.s;
  const m = $('#add-sheet').value; if (m) return m;
  const sh = periodSheetFor($('#add-date').value || today()); return sh ? sh.name : null;
}
function renderFormCats() {
  const sn = targetSheetName();
  $('#add-cats').innerHTML = formCats().map((c) => {
    const b = sn ? budgetOf(sn, c) : null;
    const small = b && b.left !== null ? `<small class="${b.left < 0 ? 'neg' : ''}">${b.left < 0 ? 'lewat ' + rpShort(-b.left) : 'sisa ' + rpShort(b.left)}</small>` : '';
    return `<button type="button" class="cat ${A.cat === c ? 'on' : ''}" data-act="cat" data-v="${esc(c)}"><i>${catIcon(c)}</i>${esc(c)}${small}</button>`;
  }).join('');
}
function renderPhotoBox() {
  const wrap = $('#photo-wrap');
  const show = A.type === 'expense' && supportsPhoto(A.cat);
  wrap.hidden = !show;
  if (!show) return;
  const src = A.photo ? A.photo.data : (!A.removePhoto && A.existingDoc ? driveImgSrc(A.existingDoc) : '');
  $('#photo-drop').hidden = !!src;
  $('#photo-prev-wrap').hidden = !src;
  $('#photo-clear').hidden = !src;
  if (src) $('#photo-prev').src = src;
}
function updateHint() {
  const h = $('#bud-hint');
  if (A.type === 'income' || !A.cat) { h.hidden = true; return; }
  const b = budgetOf(targetSheetName(), A.cat);
  if (!b || b.left === null) { h.hidden = true; return; }
  let left = b.left;
  if (A.editing && A.editing.c.trim().toLowerCase() === A.cat.toLowerCase()) left += A.editing.a;
  const amt = readAmt(), after = left - amt; h.hidden = false;
  if (isSavingName(A.cat)) { h.className = 'hint'; h.textContent = `Sisa target ${A.cat}: ${rp(left)}`; }
  else if (amt > 0 && after < 0) { h.className = 'hint bad'; h.textContent = `⚠ Melebihi sisa budget ${A.cat} sebesar ${rp(-after)} (sisa ${rp(left)})`; }
  else if (amt > 0) { h.className = 'hint ok'; h.textContent = `Sisa ${A.cat} setelah ini: ${rp(after)}`; }
  else { h.className = 'hint'; h.textContent = `Sisa budget ${A.cat}: ${rp(left)}`; }
}
function periodSheetFor(date) {
  const P = S.cfg.periodStartDay || 1; let [y, m, d] = date.split('-').map(Number);
  if (d < P) { m--; if (m === 0) { m = 12; y--; } }
  return S.sheets.find((s) => s.y === y && s.m === m) || null;
}
function renderDest() {
  const sel = $('#add-sheet'), cur = sel.value, date = $('#add-date').value || today();
  const auto = periodSheetFor(date);
  const opts = [`<option value="">${auto ? 'Otomatis · ' + esc(auto.name) : 'Otomatis · sheet belum ada'}</option>`]
    .concat(S.sheets.slice().reverse().map((s) => `<option value="${esc(s.name)}">${esc(s.name)}</option>`));
  sel.innerHTML = opts.join(''); sel.value = [...sel.options].some((o) => o.value === cur) ? cur : '';
  if (A.editing) { sel.value = A.editing.s; sel.disabled = true; } else sel.disabled = false;
  const warn = $('#dest-warn');
  if (!A.editing && !auto && !sel.value) { warn.hidden = false; warn.textContent = 'Sheet untuk periode ini belum dibuat. Pilih sheet tujuan secara manual.'; } else warn.hidden = true;
}
function setType(t) {
  A.type = t;
  $$('#add-type button').forEach((b) => b.classList.toggle('on', b.dataset.type === t));
  $('#cat-wrap').hidden = t === 'income';
  renderPhotoBox();
  if (typeof updateHint === 'function') updateHint();
}
function showErr(id, msg) { const e = $('#' + id); e.hidden = !msg; e.textContent = msg || ''; }

function openAdd(tx) {
  A.editing = tx || null; A.cat = ''; A.saving = false;
  A.photo = null; A.existingDoc = tx && tx.doc ? tx.doc : ''; A.removePhoto = false;
  $('#add-photo').value = '';
  $('#add-title').textContent = tx ? 'Ubah transaksi' : 'Tambah transaksi';
  $('#add-save .btn-txt').textContent = tx ? 'Simpan perubahan' : 'Simpan';
  showErr('err-amount'); showErr('err-cat');
  if (tx) {
    const k = kind(tx); setType(k === 'in' ? 'income' : 'expense'); A.cat = k === 'in' ? '' : tx.c.trim();
    $('#add-amount').value = fmtAmt(tx.a); $('#add-date').value = tx.d; $('#add-note').value = tx.n;
  } else {
    setType('expense'); $('#add-amount').value = ''; $('#add-date').value = today(); $('#add-note').value = '';
  }
  markQuick(); renderDest(); renderFormCats(); renderPhotoBox(); updateHint();
  openSheet('sh-add');
  $('#add-amount').focus({ preventScroll: true });
}
function markQuick() {
  const d = $('#add-date').value;
  $$('.quick button').forEach((b) => b.classList.toggle('on', d === addDays(today(), Number(b.dataset.qd))));
}

async function saveTx() {
  if (A.saving) return;
  const amount = readAmt(), date = $('#add-date').value, note = $('#add-note').value.trim();
  let ok = true;
  showErr('err-amount'); showErr('err-cat');
  if (!amount || amount <= 0) { showErr('err-amount', 'Isi nominal lebih dari 0.'); ok = false; }
  if (A.type === 'expense' && !A.cat) { showErr('err-cat', 'Pilih kategori dulu.'); ok = false; }
  if (!date) { toast('Tanggal wajib diisi.', 'bad'); ok = false; }
  const manual = $('#add-sheet').value;
  if (!A.editing && !manual && !periodSheetFor(date || today())) { toast('Pilih sheet tujuan dulu.', 'bad'); ok = false; }
  if (!ok) return;

  const canPhoto = A.type === 'expense' && supportsPhoto(A.cat);
  const payload = { date, type: A.type, amount, category: A.type === 'income' ? '' : A.cat, note };
  if (canPhoto && A.photo) payload.photo = A.photo;
  if (A.editing && (A.removePhoto || !canPhoto)) payload.removePhoto = true;

  A.saving = true; $('#add-save').disabled = true; $('#add-save .spin').hidden = false;
  try {
    let res;
    if (A.editing) {
      const o = A.editing;
      res = await api('update', { sheet: o.s, row: o.r, expect: { d: o.d, n: o.n, c: o.c, a: o.a }, new: payload });
      S.tx = S.tx.map((t) => (t.id === o.id ? res.tx : t));
      applySum(res);
      toast(`Perubahan tersimpan ✓ (${res.sheet}, baris ${res.row})` + budgetNote(res), budgetTone2(res));
    } else {
      const reqId = uid(); payload.reqId = reqId; if (manual) payload.sheet = manual;
      try {
        res = await api('add', payload);
      } catch (e) {
        if (e.network) {
          const q = queue(); q.push({ reqId, payload }); LS.set(K.queue, q);
          closeSheet('sh-add'); render();
          toast('Offline. Transaksi disimpan di antrean dan dikirim otomatis.', '');
          return;
        }
        throw e;
      }
      S.tx = S.tx.filter((t) => t.id !== res.tx.id).concat(res.tx);
      applySum(res);
      toast(`Tersimpan ✓ ke ${res.sheet}, baris ${res.row}` + budgetNote(res), budgetTone2(res));
    }
    LS.set(K.cache, { t: S.lastSync, data: { tx: S.tx, sheets: S.sheets, cats: S.cats, cfg: S.cfg } });
    refreshSheetCounts();
    closeSheet('sh-add'); render();
  } catch (e) {
    if (e.code === 'AUTH') { toast('Kunci akses ditolak.', 'bad'); }
    else toast(e.message, 'bad', e.code === 'STALE' ? { label: 'Muat ulang', fn: () => { closeSheet('sh-add'); refresh(); } } : null);
  } finally { A.saving = false; $('#add-save').disabled = false; $('#add-save .spin').hidden = true; }
}
function applySum(res) { if (res && res.sum) { const sh = S.sheets.find((s) => s.name === res.sheet); if (sh) sh.sum = res.sum; } }
function budgetNote(res) {
  if (!res.tx || kind(res.tx) !== 'ex' || isSavingName(res.tx.c)) return '';
  const b = budgetOf(res.sheet, res.tx.c); if (!b || b.left === null) return '';
  return b.left < 0 ? `\n⚠ ${res.tx.c.trim()} lewat budget ${rp(-b.left)}` : `\nSisa ${res.tx.c.trim()}: ${rp(b.left)}`;
}
function budgetTone2(res) { const b = res.tx && budgetOf(res.sheet, res.tx.c); return b && b.left !== null && b.left < 0 && kind(res.tx) === 'ex' ? 'bad' : 'ok'; }
function refreshSheetCounts() { S.sheets.forEach((s) => { s.n = S.tx.filter((t) => t.s === s.name && !t.ro).length; }); }

/* ============================== detail & hapus ============================== */
function openDetail(id) {
  const t = allTx().find((x) => x.id === id); if (!t) return;
  S.detailId = id;
  const k = kind(t), name = t.c.trim() || 'Lainnya';
  let acts = '';
  if (t.p) acts = `<div class="act" style="grid-template-columns:1fr"><button class="btn-danger" data-act="dropq" data-id="${esc(t.id)}">Hapus dari antrean</button></div>`;
  else if (t.ro) acts = `<p class="muted" style="font-size:13px;margin-top:12px">Ini dibaca dari sel “Monthly Income” di sheet, jadi diubah langsung di spreadsheet.</p>`;
  else acts = `<div class="act"><button class="btn-ghost" data-act="edit" data-id="${esc(t.id)}">Ubah</button><button class="btn-danger" data-act="del" data-id="${esc(t.id)}">Hapus</button></div>`;

  const photoHTML = t.doc ? `<a class="detail-photo" href="${esc(t.doc)}" target="_blank" rel="noopener">
    <img src="${esc(driveImgSrc(t.doc))}" alt="Foto purchase"><span>Buka foto penuh ↗</span></a>` : '';

  $('#detail-body').innerHTML = `<div class="sheet__head"><h2>${k === 'in' ? 'Pemasukan' : k === 'sv' ? 'Tabungan' : 'Pengeluaran'}</h2>
  <button class="icon-btn" data-close aria-label="Tutup"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
  <p class="detail__amt num ${k === 'in' ? 'amt in' : ''}">${k === 'in' ? '+' : ''}${rp(t.a)}</p>
  ${photoHTML}
  <div class="kv"><span>Kategori</span><span>${catIcon(name)} ${esc(name)}</span></div>
  <div class="kv"><span>Tanggal</span><span>${esc(fmtD(t.d, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))}</span></div>
  <div class="kv"><span>Catatan</span><span>${esc(t.n || '—')}</span></div>
  ${(() => { const b = !t.p && !t.ro && k !== 'in' ? budgetOf(t.s, t.c) : null; return b && b.left !== null ? `<div class="kv"><span>Sisa budget kategori</span><span class="${b.left < 0 ? 'tone-up' : 'tone-down'}">${b.left < 0 ? 'Lewat ' + rp(-b.left) : rp(b.left)}</span></div>` : ''; })()}
  <div class="kv"><span>Lokasi di sheet</span><span>${esc(t.s)}${t.r ? ' · baris ' + t.r : ''}</span></div>${acts}`;
  openSheet('sh-detail');
}
async function deleteTx(id) {
  const t = S.tx.find((x) => x.id === id); if (!t) return;
  const yes = await confirmBox('Hapus transaksi ini?', `${rpv(t.a)} · ${t.n || t.c}. Isi barisnya di ${t.s} akan dikosongkan; baris dan rumus lain tetap utuh.`);
  if (!yes) return;
  try {
    const delRes = await api('delete', { sheet: t.s, row: t.r, expect: { d: t.d, n: t.n, c: t.c, a: t.a } });
    S.tx = S.tx.filter((x) => x.id !== id); applySum(delRes); refreshSheetCounts();
    LS.set(K.cache, { t: S.lastSync, data: { tx: S.tx, sheets: S.sheets, cats: S.cats, cfg: S.cfg } });
    closeSheet('sh-detail'); render(); toast('Transaksi dihapus ✓', 'ok');
  } catch (e) { toast(e.message, 'bad', e.code === 'STALE' ? { label: 'Muat ulang', fn: () => { closeSheet('sh-detail'); refresh(); } } : null); }
}

/* ============================== antrean offline ============================== */
let flushing = false;
async function flushQueue() {
  if (flushing) return; flushing = true;
  try {
    let q = queue();
    while (q.length) {
      const item = q[0];
      try {
        const res = await api('add', { ...item.payload, reqId: item.reqId });
        S.tx = S.tx.filter((t) => t.id !== res.tx.id).concat(res.tx); applySum(res);
        q = queue().filter((x) => x.reqId !== item.reqId); LS.set(K.queue, q);
        toast('Transaksi dari antrean terkirim ✓', 'ok'); refreshSheetCounts(); render();
      } catch (e) {
        if (e.network) break;
        q = queue().filter((x) => x.reqId !== item.reqId); LS.set(K.queue, q);
        toast('Satu transaksi antrean ditolak: ' + e.message, 'bad'); render();
      }
    }
  } finally { flushing = false; }
}

/* ============================== koneksi ============================== */
function showConnect(msg) {
  $('#app').hidden = true; $('#connect').hidden = false;
  if (msg) { const e = $('#c-err'); e.hidden = false; e.textContent = msg; }
}
async function connect() {
  const url = $('#c-url').value.trim(), key = $('#c-key').value.trim(), err = $('#c-err'), btn = $('#c-go');
  err.hidden = true;
  if (!/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(url)) { err.hidden = false; err.textContent = 'Alamat harus berakhiran /exec dan diawali https://script.google.com/macros/s/'; return; }
  if (key.length < 20) { err.hidden = false; err.textContent = 'Kunci akses terlalu pendek. Salin utuh dari Apps Script.'; return; }
  btn.disabled = true; btn.textContent = 'Menghubungkan…';
  try {
    const r = await api('ping', {}, { url, key });
    LS.set(K.conn, { url, key });
    toast(`Terhubung ke “${r.name}” ✓`, 'ok'); startApp();
  } catch (e) { err.hidden = false; err.textContent = e.code === 'AUTH' ? 'Kunci akses salah.' : e.message; }
  finally { btn.disabled = false; btn.textContent = 'Hubungkan'; }
}
async function disconnect() {
  LS.del(K.conn); LS.del(K.cache); S.tx = []; S.loaded = false; showConnect();
}

/* ============================== events ============================== */
document.addEventListener('click', async (ev) => {
  if (ev.target.closest('.eye')) { toggleHide(); return; }
  const closeEl = ev.target.closest('[data-close]');
  if (closeEl) { const sh = closeEl.closest('.sheet'); if (sh) closeSheet(sh.id); return; }
  const tabEl = ev.target.closest('.tab'); if (tabEl) { setTab(tabEl.dataset.tab); return; }
  if (ev.target.closest('#fab')) { openAdd(); return; }
  const bar = ev.target.closest('rect.b');
  if (bar) {
    const c = charts[bar.dataset.chart], i = Number(bar.dataset.i); if (!c) return;
    $$(`rect.b[data-chart="${bar.dataset.chart}"]`).forEach((r) => r.classList.toggle('dim', r.dataset.i !== String(i)));
    const names = c.series.length > 1 ? ['Pemasukan', 'Pengeluaran'] : ['Pengeluaran'];
    $('#ro-' + bar.dataset.chart).innerHTML = `${esc(c.fmt ? c.fmt(i) : c.labels[i])}: ` + c.series.map((s, k) => `<span>${names[k]} <b>${rp(s.vals[i])}</b></span>`).join(' · ');
    return;
  }
  const el = ev.target.closest('[data-act]'); if (!el) return;
  const v = el.dataset.v, id = el.dataset.id;
  switch (el.dataset.act) {
    case 'tab': setTab(v); break;
    case 'add': openAdd(); break;
    case 'galcat': S.galCat = v; renderGallery(); break;
    case 'period':
      if (v === 'custom') {
        const r = getRange(); $('#cu-from').value = S.custom ? S.custom.from : r.from; $('#cu-to').value = S.custom ? S.custom.to : r.to;
        $('#cu-err').hidden = true; openSheet('sh-custom');
      } else { S.period = v; render(); }
      break;
    case 'trend': S.trend = v; render(); break;
    case 'open': openDetail(id); break;
    case 'edit': { const t = S.tx.find((x) => x.id === id); closeSheet('sh-detail'); if (t) openAdd(t); break; }
    case 'del': deleteTx(id); break;
    case 'dropq': LS.set(K.queue, queue().filter((q) => 'q|' + q.reqId !== id)); closeSheet('sh-detail'); render(); toast('Dihapus dari antrean', 'ok'); break;
    case 'flush': flushQueue(); break;
    case 'more': S.hLimit += 50; renderHistoryList(); break;
    case 'cat': A.cat = v; showErr('err-cat'); renderFormCats(); renderPhotoBox(); updateHint(); break;
    case 'refresh': refresh(); break;
    case 'test': try { const r = await api('ping'); toast(`Terhubung ke “${r.name}” · ${r.sheets} sheet bulanan`, 'ok'); } catch (e) { toast(e.message, 'bad'); } break;
    case 'disconnect': if (await confirmBox('Putuskan koneksi?', 'Alamat dan kunci akan dihapus dari HP ini. Data di spreadsheet tidak berubah.', 'Putuskan')) disconnect(); break;
    default: break;
  }
});
document.addEventListener('input', (ev) => {
  const t = ev.target;
  if (t.id === 'add-amount') { t.value = fmtAmt(t.value); showErr('err-amount'); updateHint(); }
  else if (t.id === 'h-q') { S.f.q = t.value; S.hLimit = 50; renderHistoryList(); }
});
document.addEventListener('change', async (ev) => {
  const t = ev.target;
  if (t.id === 'add-date') { markQuick(); renderDest(); renderFormCats(); updateHint(); }
  else if (t.id === 'add-sheet') { renderFormCats(); updateHint(); }
  else if (t.id === 'h-cat') { S.f.cat = t.value; S.hLimit = 50; renderHistoryList(); }
  else if (t.id === 'h-from') { S.f.from = t.value; renderHistoryList(); }
  else if (t.id === 'h-to') { S.f.to = t.value; renderHistoryList(); }
  else if (t.id === 'add-photo') {
    const file = t.files && t.files[0];
    if (!file) return;
    try {
      A.photo = await compressImage(file);
      A.removePhoto = false;
      renderPhotoBox();
    } catch (err) {
      toast(err.message || 'Gagal memproses foto.', 'bad');
    }
  }
});
$('#photo-clear').addEventListener('click', () => {
  A.photo = null;
  A.removePhoto = true;
  $('#add-photo').value = '';
  renderPhotoBox();
});
$('#add-type').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setType(b.dataset.type); });
$('.quick').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; $('#add-date').value = addDays(today(), Number(b.dataset.qd)); markQuick(); renderDest(); renderFormCats(); updateHint(); });
$('#add-save').addEventListener('click', saveTx);
$('#btn-refresh').addEventListener('click', () => refresh());
$('#c-go').addEventListener('click', connect);
$('#cu-go').addEventListener('click', () => {
  const from = $('#cu-from').value, to = $('#cu-to').value, e = $('#cu-err');
  if (!from || !to) { e.hidden = false; e.textContent = 'Isi kedua tanggal.'; return; }
  if (from > to) { e.hidden = false; e.textContent = 'Tanggal awal harus sebelum tanggal akhir.'; return; }
  S.period = 'custom'; S.custom = { from, to }; closeSheet('sh-custom'); render();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $$('.sheet.open').forEach((s) => closeSheet(s.id)); });
window.addEventListener('online', () => { refresh(true); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - S.lastSync > 60000 && LS.get(K.conn)) refresh(true); });

/* ============================== start ============================== */
function startApp() {
  $('#connect').hidden = true; $('#app').hidden = false;
  const cache = LS.get(K.cache);
  if (cache && cache.data) { applyData(cache.data); S.lastSync = cache.t || 0; }
  updateEye();
  setTab(S.tab);
  refresh(true);
}
if ('serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
if (LS.get(K.conn)) startApp(); else showConnect();
})();
