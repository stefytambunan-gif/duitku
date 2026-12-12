/* Duitku — Frontend PWA (Beranda, Analisa & Galeri Album per Kategori) */
const LS_CFG = 'duitku_cfg_v1';
const LS_CACHE = 'duitku_cache_v1';

const state = {
  cfg: null,
  tx: [],
  sheets: [],
  cats: [],
  today: '',
  appCfg: { incomeLabel: 'INCOME', savingLabels: ['SAVING', 'TABUNGAN'], periodStartDay: 13 },
  view: 'home',
  filterMode: 'period', // 'period' | 'today' | 'all' | 'custom'
  selectedSheet: '',
  customFrom: '',
  customTo: '',
  search: '',
  catFilter: '',
  galleryAlbum: null, // null = tampilkan grid album kategori; string = nama kategori yang dibuka
  editing: null,
  photoData: null,
  removePhoto: false
};

const $ = (id) => document.getElementById(id);

function fmtRp(n) {
  const num = Math.round(Number(n) || 0);
  return (num < 0 ? '-Rp ' : 'Rp ') + Math.abs(num).toLocaleString('id-ID');
}

function fmtDateShort(ymd) {
  if (!ymd) return '';
  const [y, m, d] = ymd.split('-').map(Number);
  const mos = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  return `${d} ${mos[(m || 1) - 1] || ''}`;
}

function escHtml(s) {
  return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function showToast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(t._timer);
  t._timer = setTimeout(() => { t.hidden = true; }, 2600);
}

/* ==================== KONVERSI LINK GOOGLE DRIVE -> GAMBAR ==================== */
function extractDriveId(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  const m = s.match(/(?:\/d\/|[?&]id=)([a-zA-Z0-9_-]{20,})/);
  return m ? m[1] : '';
}

function driveThumbUrl(url, size = 600) {
  const id = extractDriveId(url);
  if (id) return `https://drive.google.com/thumbnail?id=${id}&sz=w${size}`;
  return String(url || '').trim();
}

function handleImgFallback(imgEl, rawUrl) {
  const id = extractDriveId(rawUrl);
  if (!id) return;
  const step = Number(imgEl.dataset.fallbackStep || 0);
  if (step === 0) {
    imgEl.dataset.fallbackStep = '1';
    imgEl.src = `https://lh3.googleusercontent.com/d/${id}=w600`;
  } else if (step === 1) {
    imgEl.dataset.fallbackStep = '2';
    imgEl.src = `https://drive.google.com/uc?export=view&id=${id}`;
  }
}

/* ==================== API CALLS ==================== */
async function apiCall(payload) {
  if (!state.cfg || !state.cfg.url || !state.cfg.key) throw new Error('Koneksi belum diatur.');
  const res = await fetch(state.cfg.url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ ...payload, key: state.cfg.key })
  });
  const data = await res.json();
  if (!data || !data.ok) throw new Error((data && data.error) || 'Gagal menghubungi server.');
  return data;
}

/* ==================== FILTER PERIODE & TANGGAL GLOBAL ==================== */
function periodRangeForSheet(sheetObj) {
  if (!sheetObj) return null;
  const startDay = Number(state.appCfg.periodStartDay || 13);
  const y = sheetObj.y, m = sheetObj.m;
  const from = `${y}-${String(m).padStart(2, '0')}-${String(startDay).padStart(2, '0')}`;
  let ny = y, nm = m + 1;
  if (nm > 12) { nm = 1; ny++; }
  const endDt = new Date(ny, nm - 1, startDay - 1);
  const to = `${endDt.getFullYear()}-${String(endDt.getMonth() + 1).padStart(2, '0')}-${String(endDt.getDate()).padStart(2, '0')}`;
  return { from, to };
}

function detectCurrentSheetName() {
  if (!state.sheets.length) return '';
  const today = state.today || new Date().toISOString().slice(0, 10);
  const [y, m, d] = today.split('-').map(Number);
  const startDay = Number(state.appCfg.periodStartDay || 13);
  let py = y, pm = m;
  if (d < startDay) { pm--; if (pm === 0) { pm = 12; py--; } }
  const hit = state.sheets.find((s) => s.y === py && s.m === pm);
  return hit ? hit.name : state.sheets[state.sheets.length - 1].name;
}

/* Fungsi inti: menyaring transaksi persis mengikuti pilihan filter tanggal di Beranda */
function getPeriodFilteredTx() {
  const mode = state.filterMode;
  if (mode === 'all') {
    return state.tx.slice();
  }
  if (mode === 'today') {
    const today = state.today || new Date().toISOString().slice(0, 10);
    return state.tx.filter((t) => t.d === today);
  }
  if (mode === 'custom') {
    const from = state.customFrom;
    const to = state.customTo;
    return state.tx.filter((t) => {
      if (from && t.d < from) return false;
      if (to && t.d > to) return false;
      return true;
    });
  }
  // mode === 'period'
  const shName = state.selectedSheet || detectCurrentSheetName();
  return state.tx.filter((t) => t.s === shName);
}

function getActiveRangeLabel() {
  const mode = state.filterMode;
  if (mode === 'all') return 'Semua periode';
  if (mode === 'today') return `Hari ini (${fmtDateShort(state.today)})`;
  if (mode === 'custom') {
    if (state.customFrom && state.customTo) return `${fmtDateShort(state.customFrom)} – ${fmtDateShort(state.customTo)}`;
    if (state.customFrom) return `Mulai ${fmtDateShort(state.customFrom)}`;
    if (state.customTo) return `Sampai ${fmtDateShort(state.customTo)}`;
    return 'Rentang custom';
  }
  const sh = state.sheets.find((s) => s.name === state.selectedSheet);
  const r = periodRangeForSheet(sh);
  return r ? `${fmtDateShort(r.from)} – ${fmtDateShort(r.to)}` : (state.selectedSheet || '');
}

function isIncome(tx) {
  return String(tx.c || '').trim().toUpperCase() === String(state.appCfg.incomeLabel || 'INCOME').toUpperCase();
}

function isSaving(tx) {
  const up = String(tx.c || '').trim().toUpperCase();
  return (state.appCfg.savingLabels || ['SAVING', 'TABUNGAN']).some((lbl) => up.includes(String(lbl).toUpperCase()));
}

/* ==================== RENDER SEMUA TAMPILAN ==================== */
function renderAll() {
  renderPeriodControls();
  renderHome();
  renderAnalysis();
  renderGallery();
}

function renderPeriodControls() {
  document.querySelectorAll('.pill').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === state.filterMode);
  });
  $('periodSelectRow').hidden = state.filterMode !== 'period';
  $('customRangeRow').hidden = state.filterMode !== 'custom';

  const sel = $('sheetSelect');
  sel.innerHTML = state.sheets.map((s) => `<option value="${escHtml(s.name)}" ${s.name === state.selectedSheet ? 'selected' : ''}>${escHtml(s.name)}</option>`).join('');
  $('periodRangeHint').textContent = getActiveRangeLabel();
}

function renderHome() {
  const list = getPeriodFilteredTx();
  let totalIn = 0, totalOut = 0, totalSav = 0;

  list.forEach((t) => {
    if (isIncome(t)) totalIn += t.a;
    else if (isSaving(t)) totalSav += t.a;
    else totalOut += t.a;
  });

  const sisa = totalIn - totalOut - totalSav;
  const pct = totalIn > 0 ? Math.max(0, Math.round((sisa / totalIn) * 100)) : 0;

  $('heroSisa').textContent = fmtRp(sisa);
  $('heroPct').textContent = `${pct}% tersisa`;
  $('heroIn').textContent = fmtRp(totalIn);
  $('heroOut').textContent = fmtRp(totalOut);
  $('heroSav').textContent = fmtRp(totalSav);

  // Budget per kategori (mengikuti sheet aktif bila mode period, atau akumulasi filter tanggal aktif)
  const shObj = state.filterMode === 'period' ? state.sheets.find((s) => s.name === state.selectedSheet) : null;
  const budgetList = $('budgetList');
  if (shObj && shObj.sum && shObj.sum.length) {
    const items = shObj.sum.filter((x) => String(x.c || '').trim().toUpperCase() !== state.appCfg.incomeLabel);
    $('budgetTotalHint').textContent = shObj.name;
    budgetList.innerHTML = items.map((b) => {
      const plan = Number(b.plan) || 0;
      const used = Number(b.used) || 0;
      const ratio = plan > 0 ? Math.min(100, Math.round((used / plan) * 100)) : 0;
      const cls = plan > 0 && used > plan ? 'over' : ratio >= 85 ? 'warn' : '';
      return `
        <div class="b-item">
          <div class="b-top">
            <span class="b-name">${escHtml(b.c)}</span>
            <span class="b-nums">${fmtRp(used)}${plan > 0 ? ' / ' + fmtRp(plan) : ''}</span>
          </div>
          <div class="b-bar"><div class="b-fill ${cls}" style="width:${plan > 0 ? ratio : 0}%"></div></div>
        </div>`;
    }).join('');
  } else {
    // Rekap kategori berdasarkan rentang tanggal aktif
    const map = {};
    list.filter((t) => !isIncome(t)).forEach((t) => {
      const k = t.c || 'Lainnya';
      map[k] = (map[k] || 0) + t.a;
    });
    const entries = Object.entries(map).sort((a, b) => b[1] - a[1]);
    $('budgetTotalHint').textContent = getActiveRangeLabel();
    budgetList.innerHTML = entries.length
      ? entries.map(([cat, amt]) => `
          <div class="b-item">
            <div class="b-top">
              <span class="b-name">${escHtml(cat)}</span>
              <span class="b-nums">${fmtRp(amt)}</span>
            </div>
          </div>`).join('')
      : '<div class="muted small">Belum ada pengeluaran pada rentang ini.</div>';
  }

  // Dropdown filter kategori
  const catSel = $('catFilter');
  const prevCat = state.catFilter;
  const uniqueCats = [...new Set(list.map((t) => t.c).filter(Boolean))];
  catSel.innerHTML = '<option value="">Semua kategori</option>' + uniqueCats.map((c) => `<option value="${escHtml(c)}" ${c === prevCat ? 'selected' : ''}>${escHtml(c)}</option>`).join('');

  // List transaksi
  const q = state.search.trim().toLowerCase();
  const filtered = list.filter((t) => {
    if (state.catFilter && t.c !== state.catFilter) return false;
    if (q && !String(t.n || '').toLowerCase().includes(q) && !String(t.c || '').toLowerCase().includes(q)) return false;
    return true;
  });

  $('txCountHint').textContent = `${filtered.length} transaksi`;
  const txList = $('txList');
  if (!filtered.length) {
    txList.innerHTML = '<div class="muted small" style="padding:14px 0;text-align:center;">Tidak ada transaksi pada filter ini.</div>';
    return;
  }

  txList.innerHTML = filtered.map((t) => {
    const inc = isIncome(t);
    const thumb = t.doc ? `<img src="${escHtml(driveThumbUrl(t.doc, 160))}" alt="" onerror="handleImgFallback(this, '${escHtml(t.doc)}')" />` : (inc ? '💰' : '🧾');
    return `
      <div class="tx-item" data-id="${escHtml(t.id)}">
        <div class="tx-left">
          <div class="tx-ico">${thumb}</div>
          <div class="tx-meta">
            <div class="tx-note">${escHtml(t.n || t.c || 'Transaksi')}</div>
            <div class="tx-sub">
              <span>${fmtDateShort(t.d)}</span>
              <span>•</span>
              <span>${escHtml(t.c)}</span>
              ${t.doc ? '<span>• 📷</span>' : ''}
            </div>
          </div>
        </div>
        <div class="tx-amt ${inc ? 'in' : 'out'}">${inc ? '+' : '-'}${fmtRp(t.a)}</div>
      </div>`;
  }).join('');

  txList.querySelectorAll('.tx-item').forEach((el) => {
    el.addEventListener('click', () => {
      const tx = state.tx.find((x) => x.id === el.dataset.id);
      if (tx && !tx.ro) openTxModal(tx);
    });
  });
}

function renderAnalysis() {
  const list = getPeriodFilteredTx();
  $('anaRangeLbl').textContent = getActiveRangeLabel();

  let totalIn = 0, totalOut = 0, totalSav = 0;
  const byCat = {};
  list.forEach((t) => {
    if (isIncome(t)) totalIn += t.a;
    else if (isSaving(t)) totalSav += t.a;
    else {
      totalOut += t.a;
      const k = t.c || 'Lainnya';
      byCat[k] = (byCat[k] || 0) + t.a;
    }
  });

  $('anaSummary').innerHTML = `
    <div class="ana-box"><span>Total Pemasukan</span><strong style="color:var(--in)">${fmtRp(totalIn)}</strong></div>
    <div class="ana-box"><span>Total Pengeluaran</span><strong style="color:var(--out)">${fmtRp(totalOut)}</strong></div>
    <div class="ana-box"><span>Total Tabungan</span><strong style="color:var(--sav)">${fmtRp(totalSav)}</strong></div>
    <div class="ana-box"><span>Selisih Bersih</span><strong>${fmtRp(totalIn - totalOut - totalSav)}</strong></div>
  `;

  const palette = ['#7B5CFF', '#FF6B6B', '#12A150', '#F59E0B', '#2563EB', '#EC4899', '#14B8A6'];
  const entries = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
  const donut = $('donutChart');
  const legend = $('donutLegend');

  if (!entries.length || totalOut <= 0) {
    donut.style.background = '#ECEAF4';
    legend.innerHTML = '<div class="muted small">Belum ada data pengeluaran.</div>';
  } else {
    let acc = 0;
    const stops = entries.map(([cat, val], idx) => {
      const pct = (val / totalOut) * 100;
      const start = acc;
      acc += pct;
      return `${palette[idx % palette.length]} ${start.toFixed(1)}% ${acc.toFixed(1)}%`;
    });
    donut.style.background = `conic-gradient(${stops.join(', ')})`;
    legend.innerHTML = entries.slice(0, 6).map(([cat, val], idx) => `
      <div class="leg-row">
        <div class="leg-left">
          <span class="leg-dot" style="background:${palette[idx % palette.length]}"></span>
          <span class="leg-name">${escHtml(cat)}</span>
        </div>
        <span>${Math.round((val / totalOut) * 100)}%</span>
      </div>`).join('');
  }

  // Tren 6 periode
  const last6 = state.sheets.slice(-6);
  const totals = last6.map((s) => {
    const out = state.tx.filter((t) => t.s === s.name && !isIncome(t) && !isSaving(t)).reduce((a, b) => a + b.a, 0);
    return { name: s.name.replace(/\[|\]|Budgeting/gi, '').trim(), out };
  });
  const maxOut = Math.max(1, ...totals.map((x) => x.out));
  $('trendBars').innerHTML = totals.map((x) => `
    <div class="t-col">
      <div class="t-bar-wrap"><div class="t-bar" style="height:${Math.round((x.out / maxOut) * 100)}%"></div></div>
      <span class="t-lbl">${escHtml(x.name)}</span>
    </div>`).join('');
}

/* ==================== GALERI PURCHASE (ALBUM PER KATEGORI + FILTER BERANDA) ==================== */
function renderGallery() {
  // 1. Ambil transaksi HANYA dari filter tanggal yang sedang aktif di Beranda, lalu ambil yang punya foto (doc)
  const periodTx = getPeriodFilteredTx();
  const photoTx = periodTx.filter((t) => t.doc && String(t.doc).trim() !== '');

  // Kelompokkan berdasarkan kategori
  const albumMap = {};
  photoTx.forEach((t) => {
    const cat = String(t.c || 'Lainnya').trim();
    if (!albumMap[cat]) albumMap[cat] = [];
    albumMap[cat].push(t);
  });

  // Jika user sedang membuka salah satu kategori tapi kategori itu kosong di filter tanggal baru, kembali ke daftar album
  if (state.galleryAlbum && !albumMap[state.galleryAlbum]) {
    state.galleryAlbum = null;
  }

  const albumsGrid = $('galAlbumsGrid');
  const photosGrid = $('galPhotosGrid');
  const backBtn = $('galBackBtn');

  if (!state.galleryAlbum) {
    // TAMPILAN LEVEL 1: GRID ALBUM PER KATEGORI (SEPERTI ALBUMS DI IOS)
    backBtn.hidden = true;
    $('galHeading').textContent = 'Album Purchase';
    $('galSub').textContent = getActiveRangeLabel();
    $('galTotalBadge').textContent = `${photoTx.length} foto`;

    albumsGrid.hidden = false;
    photosGrid.hidden = true;

    const albumNames = Object.keys(albumMap).sort((a, b) => albumMap[b].length - albumMap[a].length);
    if (!albumNames.length) {
      albumsGrid.innerHTML = `<div class="empty-box">Belum ada foto purchase pada filter <strong>${escHtml(getActiveRangeLabel())}</strong>.<br/>Tambahkan foto saat mencatat transaksi atau ubah filter tanggal di atas.</div>`;
      return;
    }

    albumsGrid.innerHTML = albumNames.map((cat) => {
      const items = albumMap[cat];
      const cover = items[0];
      const totalAmt = items.reduce((sum, x) => sum + (Number(x.a) || 0), 0);
      return `
        <div class="album-card" data-album="${escHtml(cat)}">
          <img src="${escHtml(driveThumbUrl(cover.doc, 600))}" alt="${escHtml(cat)}" loading="lazy" onerror="handleImgFallback(this, '${escHtml(cover.doc)}')" />
          <span class="album-badge">${items.length} foto</span>
          <div class="album-overlay">
            <div class="album-name">${escHtml(cat)}</div>
            <div class="album-meta">${fmtRp(totalAmt)}</div>
          </div>
        </div>`;
    }).join('');

    albumsGrid.querySelectorAll('.album-card').forEach((card) => {
      card.addEventListener('click', () => {
        state.galleryAlbum = card.dataset.album;
        renderGallery();
      });
    });
  } else {
    // TAMPILAN LEVEL 2: SEMUA FOTO DI DALAM KATEGORI YANG DIKLIK
    const items = albumMap[state.galleryAlbum] || [];
    const totalAmt = items.reduce((sum, x) => sum + (Number(x.a) || 0), 0);

    backBtn.hidden = false;
    $('galHeading').textContent = state.galleryAlbum;
    $('galSub').textContent = `${getActiveRangeLabel()} • ${fmtRp(totalAmt)}`;
    $('galTotalBadge').textContent = `${items.length} foto`;

    albumsGrid.hidden = true;
    photosGrid.hidden = false;

    photosGrid.innerHTML = items.map((t) => `
      <div class="photo-card" data-id="${escHtml(t.id)}">
        <div class="photo-thumb">
          <img src="${escHtml(driveThumbUrl(t.doc, 600))}" alt="${escHtml(t.n || t.c)}" loading="lazy" onerror="handleImgFallback(this, '${escHtml(t.doc)}')" />
          <span class="photo-date-tag">${fmtDateShort(t.d)}</span>
        </div>
        <div class="photo-body">
          <div class="photo-note">${escHtml(t.n || t.c)}</div>
          <div class="photo-amt">${fmtRp(t.a)}</div>
        </div>
      </div>
    `).join('');

    photosGrid.querySelectorAll('.photo-card').forEach((card) => {
      card.addEventListener('click', () => {
        const tx = items.find((x) => x.id === card.dataset.id);
        if (tx) openLightbox(tx);
      });
    });
  }
}

/* ==================== LIGHTBOX FOTO ==================== */
function openLightbox(tx) {
  $('lbCat').textContent = tx.c || 'Purchase';
  $('lbNote').textContent = tx.n || tx.c || 'Transaksi';
  $('lbDate').textContent = fmtDateShort(tx.d);
  $('lbAmount').textContent = fmtRp(tx.a);
  $('lbDriveLink').href = tx.doc;

  const img = $('lbImg');
  img.dataset.fallbackStep = '0';
  img.onerror = () => handleImgFallback(img, tx.doc);
  img.src = driveThumbUrl(tx.doc, 1000);

  $('lightboxModal').hidden = false;
}

/* ==================== MODAL TAMBAH / EDIT ==================== */
function openTxModal(tx = null) {
  state.editing = tx;
  state.photoData = null;
  state.removePhoto = false;
  $('modalErr').hidden = true;

  $('modalTitle').textContent = tx ? 'Edit transaksi' : 'Catat transaksi';
  $('btnDelete').hidden = !tx;

  const isInc = tx ? isIncome(tx) : false;
  setTxType(isInc ? 'income' : 'expense');

  $('fAmount').value = tx ? Number(tx.a).toLocaleString('id-ID') : '';
  $('fDate').value = tx ? tx.d : (state.today || new Date().toISOString().slice(0, 10));
  $('fNote').value = tx ? (tx.n || '') : '';

  // Pilihan sheet
  const fSheet = $('fSheet');
  fSheet.innerHTML = state.sheets.map((s) => `<option value="${escHtml(s.name)}">${escHtml(s.name)}</option>`).join('');
  fSheet.value = tx ? tx.s : (state.selectedSheet || detectCurrentSheetName());

  // Kategori chips
  const cats = state.cats.filter((c) => String(c).trim().toUpperCase() !== state.appCfg.incomeLabel);
  const chosenCat = tx ? tx.c : (cats[0] || '');
  $('catChips').innerHTML = cats.map((c) => `<button type="button" class="c-chip ${c.trim().toLowerCase() === String(chosenCat).trim().toLowerCase() ? 'active' : ''}" data-cat="${escHtml(c)}">${escHtml(c)}</button>`).join('');
  $('catChips').querySelectorAll('.c-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('catChips').querySelectorAll('.c-chip').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
    });
  });

  // Preview foto lama jika sedang edit
  $('fPhotoInput').value = '';
  if (tx && tx.doc) {
    $('fPhotoPreview').src = driveThumbUrl(tx.doc, 600);
    $('fPhotoPreviewWrap').hidden = false;
    $('fPhotoRemove').hidden = false;
  } else {
    $('fPhotoPreviewWrap').hidden = true;
    $('fPhotoRemove').hidden = true;
  }

  $('txModal').hidden = false;
}

function setTxType(type) {
  $('typeExpense').classList.toggle('active', type === 'expense');
  $('typeIncome').classList.toggle('active', type === 'income');
  $('catFieldWrap').hidden = type === 'income';
}

function compressImageFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Gagal membaca foto.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Format gambar tidak didukung.'));
      img.onload = () => {
        const maxSide = 1280;
        let w = img.width, h = img.height;
        if (w > maxSide || h > maxSide) {
          if (w > h) { h = Math.round((h * maxSide) / w); w = maxSide; }
          else { w = Math.round((w * maxSide) / h); h = maxSide; }
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        resolve({ data: canvas.toDataURL('image/jpeg', 0.78), type: 'image/jpeg' });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

async function saveTxForm() {
  const errEl = $('modalErr');
  errEl.hidden = true;

  const isInc = $('typeIncome').classList.contains('active');
  const amount = Number(String($('fAmount').value || '').replace(/[^\d]/g, ''));
  const date = $('fDate').value;
  const sheet = $('fSheet').value;
  const note = $('fNote').value.trim();
  const activeChip = $('catChips').querySelector('.c-chip.active');
  const category = isInc ? state.appCfg.incomeLabel : (activeChip ? activeChip.dataset.cat : '');

  if (!amount || amount <= 0) { errEl.textContent = 'Masukkan nominal yang valid.'; errEl.hidden = false; return; }
  if (!date) { errEl.textContent = 'Pilih tanggal transaksi.'; errEl.hidden = false; return; }
  if (!isInc && !category) { errEl.textContent = 'Pilih salah satu kategori.'; errEl.hidden = false; return; }

  const btn = $('btnSave');
  btn.disabled = true;
  btn.textContent = 'Menyimpan...';

  try {
    const payload = {
      type: isInc ? 'income' : 'expense',
      amount,
      date,
      sheet,
      category,
      note,
      photo: state.photoData,
      removePhoto: state.removePhoto
    };

    if (state.editing) {
      await apiCall({
        action: 'update',
        sheet: state.editing.s,
        row: state.editing.r,
        expect: { d: state.editing.d, a: state.editing.a, c: state.editing.c, n: state.editing.n },
        new: payload
      });
      showToast('Transaksi diperbarui');
    } else {
      await apiCall({
        action: 'add',
        reqId: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        ...payload
      });
      showToast('Transaksi tersimpan');
    }

    $('txModal').hidden = true;
    await syncData(true);
  } catch (err) {
    errEl.textContent = err.message || 'Gagal menyimpan.';
    errEl.hidden = false;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Simpan';
  }
}

async function deleteTxForm() {
  if (!state.editing || !confirm('Hapus transaksi ini dari spreadsheet?')) return;
  const btn = $('btnDelete');
  btn.disabled = true;
  try {
    await apiCall({
      action: 'delete',
      sheet: state.editing.s,
      row: state.editing.r,
      expect: { d: state.editing.d, a: state.editing.a, c: state.editing.c, n: state.editing.n }
    });
    $('txModal').hidden = true;
    showToast('Transaksi dihapus');
    await syncData(true);
  } catch (err) {
    $('modalErr').textContent = err.message || 'Gagal menghapus.';
    $('modalErr').hidden = false;
  } finally {
    btn.disabled = false;
  }
}

/* ==================== SINKRONISASI DATA ==================== */
async function syncData(silent = false) {
  const btn = $('btnRefresh');
  btn.classList.add('spinning');
  $('syncSub').textContent = 'Menyinkronkan...';
  try {
    const res = await apiCall({ action: 'list' });
    state.tx = res.tx || [];
    state.sheets = res.sheets || [];
    state.cats = res.cats || [];
    state.today = res.today || new Date().toISOString().slice(0, 10);
    if (res.cfg) state.appCfg = { ...state.appCfg, ...res.cfg };
    if (!state.selectedSheet || !state.sheets.some((s) => s.name === state.selectedSheet)) {
      state.selectedSheet = detectCurrentSheetName();
    }
    localStorage.setItem(LS_CACHE, JSON.stringify({
      tx: state.tx, sheets: state.sheets, cats: state.cats, today: state.today, appCfg: state.appCfg
    }));
    $('syncSub').textContent = `Tersinkron • ${new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}`;
    renderAll();
    if (!silent) showToast('Data diperbarui');
  } catch (err) {
    $('syncSub').textContent = 'Offline / gagal sinkron';
    showToast(err.message || 'Gagal memuat data');
  } finally {
    btn.classList.remove('spinning');
  }
}

/* ==================== INISIALISASI EVENT ==================== */
function switchView(viewName) {
  state.view = viewName;
  $('viewHome').hidden = viewName !== 'home';
  $('viewAnalysis').hidden = viewName !== 'analysis';
  $('viewGallery').hidden = viewName !== 'gallery';
  document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === viewName));
  if (viewName === 'gallery') renderGallery();
}

function initEvents() {
  // Setup awal
  $('setupSave').addEventListener('click', async () => {
    const url = $('setupUrl').value.trim();
    const key = $('setupKey').value.trim();
    const errEl = $('setupErr');
    errEl.hidden = true;
    if (!url || !key) { errEl.textContent = 'Isi Alamat Web App dan Kunci akses.'; errEl.hidden = false; return; }
    $('setupSave').disabled = true;
    $('setupSave').textContent = 'Menghubungkan...';
    try {
      state.cfg = { url, key };
      await apiCall({ action: 'ping' });
      localStorage.setItem(LS_CFG, JSON.stringify(state.cfg));
      $('setupScreen').hidden = true;
      $('appShell').hidden = false;
      await syncData(true);
    } catch (err) {
      state.cfg = null;
      errEl.textContent = err.message || 'Gagal terhubung.';
      errEl.hidden = false;
    } finally {
      $('setupSave').disabled = false;
      $('setupSave').textContent = 'Hubungkan';
    }
  });

  // Navigasi bawah
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });
  $('fabAdd').addEventListener('click', () => openTxModal(null));
  $('btnRefresh').addEventListener('click', () => syncData(false));

  // Filter tanggal global (berlaku untuk Beranda, Analisa, dan Galeri)
  document.querySelectorAll('.pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filterMode = btn.dataset.mode;
      renderAll();
    });
  });
  $('sheetSelect').addEventListener('change', (e) => {
    state.selectedSheet = e.target.value;
    renderAll();
  });
  $('customFrom').addEventListener('change', (e) => {
    state.customFrom = e.target.value;
    renderAll();
  });
  $('customTo').addEventListener('change', (e) => {
    state.customTo = e.target.value;
    renderAll();
  });

  // Pencarian & filter kategori di Beranda
  $('searchInput').addEventListener('input', (e) => { state.search = e.target.value; renderHome(); });
  $('catFilter').addEventListener('change', (e) => { state.catFilter = e.target.value; renderHome(); });

  // Tombol kembali di Galeri (dari isi foto kategori -> daftar album kategori)
  $('galBackBtn').addEventListener('click', () => {
    state.galleryAlbum = null;
    renderGallery();
  });

  // Modal Transaksi & Foto
  $('modalClose').addEventListener('click', () => { $('txModal').hidden = true; });
  $('typeExpense').addEventListener('click', () => setTxType('expense'));
  $('typeIncome').addEventListener('click', () => setTxType('income'));
  $('fAmount').addEventListener('input', (e) => {
    const digits = e.target.value.replace(/[^\d]/g, '');
    e.target.value = digits ? Number(digits).toLocaleString('id-ID') : '';
  });

  $('fPhotoBtn').addEventListener('click', () => $('fPhotoInput').click());
  $('fPhotoInput').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const compressed = await compressImageFile(file);
      state.photoData = compressed;
      state.removePhoto = false;
      $('fPhotoPreview').src = compressed.data;
      $('fPhotoPreviewWrap').hidden = false;
      $('fPhotoRemove').hidden = false;
    } catch (err) {
      showToast(err.message || 'Gagal memproses foto');
    }
  });
  $('fPhotoRemove').addEventListener('click', () => {
    state.photoData = null;
    state.removePhoto = true;
    $('fPhotoInput').value = '';
    $('fPhotoPreviewWrap').hidden = true;
    $('fPhotoRemove').hidden = true;
  });

  $('btnSave').addEventListener('click', saveTxForm);
  $('btnDelete').addEventListener('click', deleteTxForm);

  // Lightbox
  $('lbClose').addEventListener('click', () => { $('lightboxModal').hidden = true; });
  $('lightboxModal').addEventListener('click', (e) => { if (e.target === $('lightboxModal')) $('lightboxModal').hidden = true; });

  // Pengaturan koneksi
  $('btnSettings').addEventListener('click', () => {
    $('setUrl').value = (state.cfg && state.cfg.url) || '';
    $('setKey').value = (state.cfg && state.cfg.key) || '';
    $('setInfo').textContent = `Tersimpan ${state.tx.length} transaksi di cache lokal.`;
    $('settingsModal').hidden = false;
  });
  $('setClose').addEventListener('click', () => { $('settingsModal').hidden = true; });
  $('setSave').addEventListener('click', async () => {
    const url = $('setUrl').value.trim();
    const key = $('setKey').value.trim();
    if (!url || !key) return;
    state.cfg = { url, key };
    localStorage.setItem(LS_CFG, JSON.stringify(state.cfg));
    $('settingsModal').hidden = true;
    await syncData(false);
  });
  $('setReset').addEventListener('click', () => {
    if (!confirm('Putus koneksi dari spreadsheet ini?')) return;
    localStorage.removeItem(LS_CFG);
    localStorage.removeItem(LS_CACHE);
    location.reload();
  });
}

function boot() {
  initEvents();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  try {
    const saved = JSON.parse(localStorage.getItem(LS_CFG) || 'null');
    if (saved && saved.url && saved.key) state.cfg = saved;
  } catch (e) {}

  if (!state.cfg) {
    $('setupScreen').hidden = false;
    return;
  }

  $('appShell').hidden = false;
  try {
    const cached = JSON.parse(localStorage.getItem(LS_CACHE) || 'null');
    if (cached && Array.isArray(cached.tx)) {
      state.tx = cached.tx;
      state.sheets = cached.sheets || [];
      state.cats = cached.cats || [];
      state.today = cached.today || new Date().toISOString().slice(0, 10);
      if (cached.appCfg) state.appCfg = { ...state.appCfg, ...cached.appCfg };
      state.selectedSheet = detectCurrentSheetName();
      renderAll();
    }
  } catch (e) {}

  syncData(true);
}

boot();
