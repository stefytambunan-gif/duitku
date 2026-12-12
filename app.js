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

// Konversi link Google Drive agar selalu bisa dirender langsung di tag <img>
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
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        resolve({ data: dataUrl, type: 'image/jpeg' });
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
    err
