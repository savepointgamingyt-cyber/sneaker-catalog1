
// =========================
// НАСТРОЙКИ (поменяй 2 строки)
// =========================
const CSV_URL = "https://docs.google.com/spreadsheets/d/e/2PACX-1vR0jBSjWhb8LlSj_nyeq_yQhRh889UhEwV-HjQM1MFNsA6Ou3ISYiaZYpBkBdPdxVJbwlB4TxsYHuiK/pub?gid=170382353&single=true&output=csv";
const TG_USERNAME = "Kuharen7"; // без @
// (необязательно) CSV с промокодами (лист PROMO → Опубликовать в интернете → CSV)
// Колонки: code,type,value,min_price,active
// Пример: ROOM300,fixed,300,2500,TRUE
const PROMO_CSV_URL = ""; // вставь CSV ссылку на лист PROMO (если хочешь управлять кодами из таблицы)

// (запасной вариант) промокоды прямо здесь (работает даже без PROMO_CSV_URL)
// fixed = скидка в рублях, percent = процент
const PROMO_FALLBACK = {
  ROOM200: { type: "fixed", value: 200, min_price: 0, active: true },
  ROOM300: { type: "fixed", value: 300, min_price: 0, active: true },
  OTZIV500: { type: "fixed", value: 500, min_price: 3000, active: true },
  SALE7: { type: "percent", value: 7, min_price: 4000, active: true },
};

const SELECTED_SIZE_STORAGE = 'sneaker_selected_sizes_v1';
const FAVORITES_STORAGE = 'sneaker_favorites_v1';

const PROMO_STORAGE_KEY = "sneaker_catalog_promo_v1";
// (необязательно) ссылка на саму таблицу (для кнопки "Таблица")
const SHEET_URL = "";

// Cache / auto-refresh settings
const CACHE_TTL_MS = 1000 * 60 * 10; // 10 минут - считаем кеш «свежим»
const AUTO_REFRESH_MS = 1000 * 60 * 15; // 15 минут между авто-обновлениями (0 = disabled)

// Если true — клик по главной картинке не будет открывать лайтбокс (быстрая опция)
const DISABLE_MAIN_LIGHTBOX = true;

// =========================
// CSV parser (корректно читает кавычки)
// =========================
function parseCSV(text) {
  const rows = [];
  let row = [];
  let cur = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (ch === '"') {
      if (inQuotes && next === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }

    if (!inQuotes && (ch === ',' || ch === '\n' || ch === '\r')) {
      if (ch === '\r' && next === '\n') continue;
      row.push(cur);
      cur = "";
      if (ch === '\n') {
        rows.push(row);
        row = [];
      }
      continue;
    }
    cur += ch;
  }
  row.push(cur);
  rows.push(row);

  const cleaned = rows
    .filter(r => r.some(c => String(c).trim() !== ""))
    .map(r => r.map(c => String(c ?? "").trim()));

  if (cleaned.length < 2) return [];
  const headers = cleaned[0].map(h => h.trim());

  return cleaned.slice(1).map(cols => {
    const obj = {};
    headers.forEach((h, idx) => obj[h] = cols[idx] ?? "");
    return obj;
  });
}

function logError(err, ctx) {
  try {
    console.error("[sneaker_catalog]", ctx || "error", err);
  } catch (e) {}
}

function norm(s) { return String(s ?? "").trim(); }

// Нормализует URL изображения для точного сравнения:
// - извлекает Google Drive ID если есть
// - убирает query-параметры и суффиксы размера
// - декодирует URI
function normalizeImgUrl(u){
  try {
    if (!u) return '';
    let s = String(u || '').trim();
    const m = s.match(/(?:\/d\/|[?&]id=)([a-zA-Z0-9_-]{10,})/);
    if (m) return `drive:${m[1]}`;
    s = s.split('?')[0];
    s = s.replace(/(?:=w\d+|=s\d+)$/, '');
    s = s.replace(/\/+$/, '');
    try { s = decodeURIComponent(s); } catch(e){}
    return s;
  } catch (e) { return String(u); }
}

function parseList(str) {
  if (!str) return [];
  return String(str).split(",").map(s => s.trim()).filter(Boolean);
}

function buildPairs(euStr, cmStr) {
  const eu = parseList(euStr);
  const cm = parseList(cmStr);
  if (cm.length === 0) return eu.map(v => ({ eu: v, cm: "" }));
  const n = Math.min(eu.length, cm.length);
  const pairs = [];
  for (let i = 0; i < n; i++) pairs.push({ eu: eu[i], cm: cm[i] });
  return pairs;
}

function statusText(s) {
  if (s === "in_stock") return { text: "✅ В наличии", cls: "good" };
  if (s === "preorder") return { text: "⏳ Под заказ", cls: "warn" };
  return { text: "❌ Нет", cls: "bad" };
}

function money(v) {
  const n = Number(String(v).replace(/\s+/g, ""));
  return Number.isFinite(n) ? n.toLocaleString("ru-RU") : v;
}

function toNumber(v) {
  const n = Number(String(v ?? "").replace(/\s+/g, "").replace(/[^\d.]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

function parseDate(value) {
  const s = norm(value);
  if (!s) return null;
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) {
    const d = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const ru = s.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (ru) {
    const d = new Date(Number(ru[3]), Number(ru[2]) - 1, Number(ru[1]));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function computeTag(p) {
  const d = parseDate(p.date);
  if (!d) return null;
  const diffDays = (Date.now() - d.getTime()) / (1000 * 60 * 60 * 24);
  if (diffDays <= 14) return { text: "Новинка", cls: "tag--new" };
  return null;
}

// =========================
// PROMO (логика)
// =========================
let PROMO_MAP = new Map();
let APPLIED_PROMO = null; // {code,type,value,min_price,active}

function normalizePromoCode(s) {
  return String(s || "").trim().toUpperCase();
}

function setPromoStatus(text, ok = true) {
  const elStatus = document.getElementById("promoStatus");
  if (!elStatus) return;
  elStatus.textContent = text;
  elStatus.style.color = ok ? "#37d67a" : "#ff5a5a";
}

function computeDiscount(basePrice, promo) {
  if (!promo || !promo.active) return { final: basePrice, discount: 0 };
  const minPrice = toNumber(promo.min_price);
  if (minPrice && basePrice < minPrice) return { final: basePrice, discount: 0 };

  let discount = 0;
  if (promo.type === "fixed") discount = toNumber(promo.value);
  else if (promo.type === "percent") discount = Math.round(basePrice * (toNumber(promo.value) / 100));

  const final = Math.max(basePrice - discount, 0);
  return { final, discount };
}

function applyPromo(codeRaw) {
  const code = normalizePromoCode(codeRaw);
  const input = document.getElementById("promoInput");

  if (!code) {
    APPLIED_PROMO = null;
    try { localStorage.removeItem(PROMO_STORAGE_KEY); } catch {}
    if (input) input.value = "";
    setPromoStatus("Промокод сброшен.", true);
    render();
    return;
  }

  const promo = PROMO_MAP.get(code);
  if (!promo || !promo.active) {
    APPLIED_PROMO = null;
    try { localStorage.removeItem(PROMO_STORAGE_KEY); } catch {}
    setPromoStatus("Промокод не найден или неактивен.", false);
    render();
    return;
  }

  APPLIED_PROMO = { ...promo, code };
  try { localStorage.setItem(PROMO_STORAGE_KEY, code); } catch {}
  if (input) input.value = code;
  setPromoStatus(`Промокод применён: ${code}`, true);
  render();
}

async function loadPromos() {
  // 1) fallback
  PROMO_MAP = new Map();
  Object.entries(PROMO_FALLBACK || {}).forEach(([code, p]) => {
    const c = normalizePromoCode(code);
    PROMO_MAP.set(c, {
      type: String(p.type || "fixed"),
      value: toNumber(p.value),
      min_price: toNumber(p.min_price),
      active: Boolean(p.active),
    });
  });

  // 2) override from CSV (если задан)
  if (PROMO_CSV_URL && !PROMO_CSV_URL.startsWith("PASTE_")) {
    try {
      const res = await fetch(PROMO_CSV_URL, { cache: "no-store" });
      const text = await res.text();
      const rows = parseCSV(text);
      rows.forEach(r => {
        const c = normalizePromoCode(r.code);
        if (!c) return;
        const active = String(r.active).toUpperCase() === "TRUE" || String(r.active) === "1";
        PROMO_MAP.set(c, {
          type: String(r.type || "fixed").toLowerCase(),
          value: toNumber(r.value),
          min_price: toNumber(r.min_price),
          active,
        });
      });
    } catch (e) {
      console.warn("Не удалось загрузить PROMO_CSV_URL, использую PROMO_FALLBACK", e);
    }
  }

  // восстановим промокод
  try {
    const saved = localStorage.getItem(PROMO_STORAGE_KEY);
    const code = normalizePromoCode(saved);
    if (code && PROMO_MAP.has(code) && PROMO_MAP.get(code).active) {
      APPLIED_PROMO = { ...PROMO_MAP.get(code), code };
    }
  } catch {}
}

function ensurePromoBar() {
  if (document.getElementById("promoBar")) return;

  // вставим над каталогом
  const wrap = document.createElement("div");
  wrap.id = "promoBar";
  wrap.className = "promo-bar";
  wrap.innerHTML = `
    <input id="promoInput" class="promo-input" placeholder="Промокод (например ROOM300)" autocomplete="off" />
    <button id="promoApplyBtn" class="promo-btn" type="button">Применить</button>
    <button id="promoResetBtn" class="promo-btn promo-btn--ghost" type="button">Сбросить</button>
    <div id="promoStatus" class="promo-status"></div>
  `;

  const parent = el.grid?.parentElement;
  if (parent) parent.insertBefore(wrap, el.grid);
  else document.body.prepend(wrap);

  // handlers
  const input = document.getElementById("promoInput");
  const applyBtn = document.getElementById("promoApplyBtn");
  const resetBtn = document.getElementById("promoResetBtn");

  if (input && APPLIED_PROMO?.code) input.value = APPLIED_PROMO.code;
  if (APPLIED_PROMO?.code) setPromoStatus(`Промокод применён: ${APPLIED_PROMO.code}`, true);

  if (applyBtn) applyBtn.addEventListener("click", () => applyPromo(input?.value || ""));
  if (resetBtn) resetBtn.addEventListener("click", () => applyPromo(""));
  if (input) input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") applyPromo(input.value);
  });
}

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function productSearchBlob(p) {
  return [
    p.code, p.sex, p.brand, p.model, p.price, p.status, p.sizes_eu, p.sizes_cm
  ].map(norm).join(" | ").toLowerCase();
}

// =========================
// UI
// =========================
const el = {
  grid: document.getElementById("grid"),
  meta: document.getElementById("meta"),
  q: document.getElementById("q"),
  sex: document.getElementById("sex"),
  brand: document.getElementById("brand"),
  size: document.getElementById("size"),
  priceMin: document.getElementById("priceMin"),
  priceMax: document.getElementById("priceMax"),
  status: document.getElementById("status"),
  sort: document.getElementById("sort"),
  refreshBtn: document.getElementById("refreshBtn"),
  clearFiltersBtn: document.getElementById("clearFiltersBtn"),
  openSheet: document.getElementById("openSheet"),
};

// Mobile: кнопка "Фильтры" открывает панель (controls) поверх каталога
const filtersBtn = document.getElementById("filtersBtn");
const filtersBackdrop = document.getElementById("filtersBackdrop");

function openFilters() {
  document.body.classList.add("filters-open");
  if (filtersBackdrop) filtersBackdrop.hidden = false;
}
function closeFilters() {
  document.body.classList.remove("filters-open");
  if (filtersBackdrop) filtersBackdrop.hidden = true;
}

if (filtersBtn) {
  filtersBtn.addEventListener("click", () => {
    const opened = document.body.classList.contains("filters-open");
    if (opened) closeFilters(); else openFilters();
  });
}
if (filtersBackdrop) {
  filtersBackdrop.addEventListener("click", closeFilters);
}
window.addEventListener("resize", () => {
  if (window.innerWidth > 560) closeFilters();
});



let PRODUCTS = [];
let FILTERED = [];

// favorites
const FAVORITES = new Set();
function loadFavorites(){
  try{
    const raw = localStorage.getItem(FAVORITES_STORAGE);
    if (!raw) return;
    const arr = JSON.parse(raw || '[]');
    arr.forEach(x => x && FAVORITES.add(String(x)));
  }catch(e){ logError(e,'loadFavorites'); }
}
function saveFavorites(){
  try{ localStorage.setItem(FAVORITES_STORAGE, JSON.stringify(Array.from(FAVORITES))); }catch(e){ logError(e,'saveFavorites'); }
}
function isFavorite(code){ return FAVORITES.has(String(code)); }
function toggleFavorite(code, buttonEl){
  try{
    const key = String(code);
    if (FAVORITES.has(key)) { FAVORITES.delete(key); if (buttonEl) buttonEl.classList.remove('fav--active'); showToast('Убрано из избранного', 'info'); }
    else { FAVORITES.add(key); if (buttonEl) buttonEl.classList.add('fav--active'); showToast('Добавлено в избранное', 'success'); }
    saveFavorites();
  }catch(e){ logError(e,'toggleFavorite'); }
}

// per-product selected size and photo
const selectedSizeByCode = new Map();
// tracks whether user explicitly chose a size (to require explicit selection)
const userChosenSizeByCode = new Map();
const selectedPhotoIndexByCode = new Map();
const CURRENT_PHOTOS_BY_CODE = new Map();

function saveSelectedSizes() {
  try {
    const obj = {};
    selectedSizeByCode.forEach((v, k) => { if (v && v.eu) obj[k] = v; });
    const chosen = {};
    userChosenSizeByCode.forEach((v,k)=> { if (v) chosen[k] = true; });
    localStorage.setItem(SELECTED_SIZE_STORAGE, JSON.stringify({ sizes: obj, chosen }));
  } catch (e) { logError(e, 'saveSelectedSizes'); }
}

function loadSelectedSizes() {
  try {
    const raw = localStorage.getItem(SELECTED_SIZE_STORAGE);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    const sizes = parsed?.sizes || {};
    const chosen = parsed?.chosen || {};
    Object.entries(sizes).forEach(([k,v])=> selectedSizeByCode.set(k, v));
    Object.keys(chosen).forEach(k => userChosenSizeByCode.set(k, true));
  } catch (e) { logError(e, 'loadSelectedSizes'); }
}

function setMeta(text) { if (el.meta) el.meta.textContent = text; }

function setOpenSheetLink() {
  if (!el.openSheet) return;
  if (SHEET_URL) {
    el.openSheet.href = SHEET_URL;
    el.openSheet.style.display = "inline-flex";
  } else {
    el.openSheet.style.display = "none";
  }
}

function fillBrandOptions(items) {
  if (!el.brand) return;
  const brands = Array.from(new Set(items.map(p => norm(p.brand)).filter(Boolean)))
    .sort((a,b)=>a.localeCompare(b));
  el.brand.innerHTML = '<option value="">Все</option>' +
    brands.map(b => `<option value="${escapeHtml(b)}">${escapeHtml(b)}</option>`).join("");
}

function fillSizeOptions(items) {
  if (!el.size) return;
  const sizes = new Set();
  items.forEach(p => parseList(p.sizes_eu).forEach(s => sizes.add(s)));
  const sorted = Array.from(sizes).sort((a,b)=>Number(a)-Number(b));
  el.size.innerHTML = '<option value="">Все</option>' +
    sorted.map(s => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("");
}

function applyFilters() {
  const q = el.q ? norm(el.q.value) : "";
  const sex = el.sex ? norm(el.sex.value) : "";
  const brand = el.brand ? norm(el.brand.value) : "";
  const size = el.size ? norm(el.size.value) : "";
  const status = el.status ? norm(el.status.value) : "";
  const sort = el.sort ? norm(el.sort.value) : "";
  const minPrice = el.priceMin ? toNumber(el.priceMin.value) : 0;
  const maxPrice = el.priceMax ? toNumber(el.priceMax.value) : 0;

  let out = PRODUCTS;

  if (q) {
    const qq = q.toLowerCase();
    out = out.filter(p => productSearchBlob(p).includes(qq));
  }
  if (sex) out = out.filter(p => norm(p.sex) === sex);
  if (brand) out = out.filter(p => norm(p.brand) === brand);
  if (status) out = out.filter(p => norm(p.status) === status);
  if (size) out = out.filter(p => parseList(p.sizes_eu).includes(size));

  if (minPrice) out = out.filter(p => toNumber(p.price) >= minPrice);
  if (maxPrice) out = out.filter(p => toNumber(p.price) <= maxPrice);

  if (sort === "price_asc") out = [...out].sort((a,b)=>toNumber(a.price)-toNumber(b.price));
  if (sort === "price_desc") out = [...out].sort((a,b)=>toNumber(b.price)-toNumber(a.price));
  if (sort === "brand_asc") out = [...out].sort((a,b)=>norm(a.brand).localeCompare(norm(b.brand)));
  if (sort === "brand_desc") out = [...out].sort((a,b)=>norm(b.brand).localeCompare(norm(a.brand)));

  FILTERED = out;
  render();
  // На телефоне после применения фильтров закрываем панель
  if (window.innerWidth <= 560) closeFilters();
}

function render() {
  ensurePromoBar();
  setMeta(`Показано: ${FILTERED.length} из ${PRODUCTS.length}`);

  if (!el.grid) {
    console.warn('render: #grid element not found');
    return;
  }

  if (!FILTERED.length) {
    el.grid.innerHTML = `<div class="skeleton">Ничего не найдено. Попробуй убрать фильтры или изменить запрос.</div>`;
    return;
  }

  el.grid.innerHTML = FILTERED.map(p => renderCard(p)).join("");
  attachCardEvents();
}

function attachCardEvents() {
  FILTERED.forEach(p => {
    const code = p.code;

    // size chips
    const chipWrap = document.querySelector(`[data-chips="${cssEsc(code)}"]`);
    if (chipWrap) {
      chipWrap.querySelectorAll(".chip").forEach(ch => {
        if (ch.dataset.scClick) return;
        ch.dataset.scClick = '1';
        ch.addEventListener("click", () => {
          const eu = ch.getAttribute("data-eu") || "";
          const cm = ch.getAttribute("data-cm") || "";
          const wasActive = ch.classList.contains('active');
          const userChosen = Boolean(userChosenSizeByCode.get(code));

          // If user clicks active chip and they had explicitly chosen a size earlier -> deselect
          if (wasActive && userChosen) {
            selectedSizeByCode.delete(code);
            userChosenSizeByCode.delete(code);
            chipWrap.querySelectorAll(".chip").forEach(x => x.classList.remove("active"));
            const b = document.querySelector(`[data-buy="${cssEsc(code)}"]`);
            if (b) {
              b.disabled = true;
              b.classList.add('btn--disabled');
              b.textContent = 'Написать в Telegram';
            }
            saveSelectedSizes();
            return;
          }

          // normal selection
          selectedSizeByCode.set(code, { eu, cm });
          userChosenSizeByCode.set(code, true);
          chipWrap.querySelectorAll(".chip").forEach(x => x.classList.remove("active"));
          ch.classList.add("active");
          // enable buy button when user explicitly chose a size
          const b = document.querySelector(`[data-buy="${cssEsc(code)}"]`);
          if (b) {
            b.disabled = false;
            b.classList.remove('btn--disabled');
            const label = `Написать — ${eu}${cm ? ` (${cm} см)` : ''}`;
            b.textContent = label;
            b.classList.add('btn--pulse');
            setTimeout(()=>b.classList.remove('btn--pulse'), 350);
          }
          saveSelectedSizes();
        });
      });
    }

    // thumbs
    const thumbs = document.querySelector(`[data-thumbs="${cssEsc(code)}"]`);
    if (thumbs) {
      thumbs.querySelectorAll(".thumb").forEach(th => {
        if (th.dataset.scClick) return;
        th.dataset.scClick = '1';
        th.addEventListener("click", () => {
          const idx = Number(th.getAttribute("data-idx"));
          selectPhoto(code, idx);
        });
      });
    }

      // favorite button
      const favBtn = document.querySelector(`[data-fav="${cssEsc(code)}"]`);
      if (favBtn && !favBtn.dataset.scClick) {
        favBtn.dataset.scClick = '1';
        favBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          toggleFavorite(code, favBtn);
        });
      }

          // view Telegram post
    const viewTgBtn = document.querySelector(`[data-viewtg="${cssEsc(code)}"]`);
    if (viewTgBtn && !viewTgBtn.dataset.scClick) {
      viewTgBtn.dataset.scClick = '1';
      viewTgBtn.addEventListener('click', () => {
        const raw = norm(p.tg_link);
        if (!raw) {
          showToast('Нет ссылки на пост в Telegram', 'warning');
          return;
        }
        let url = raw;
        if (!/^https?:\/\//i.test(url) && !/^tg:\/\//i.test(url)) {
          url = 'https://' + url;
        }
        openTelegramLink(url);
      });
    }

    // open lightbox when main photo clicked — compute index by matching the actual img src
    const mainImg = document.querySelector(`[data-mainphoto="${cssEsc(code)}"]`);
    if (mainImg) {
      if (!mainImg.dataset.scClick) {
        mainImg.dataset.scClick = '1';
        mainImg.addEventListener('click', (ev) => {
          try {
            // try matching against data-photos JSON (most reliable when render created it)
            const dataPhotosRaw = mainImg.getAttribute('data-photos');
            if (dataPhotosRaw) {
              try {
                const arr = JSON.parse(dataPhotosRaw || '[]');
                const curSrc = mainImg.getAttribute('src') || mainImg.src || '';
                const normTarget = normalizeImgUrl(curSrc);
                const found = arr.findIndex(x => x === normTarget);
                if (found >= 0) { openLightbox(code, found); return; }
              } catch(e) { /* ignore parse errors */ }
            }

                // Prefer explicit current index stored on the main image (keeps in-sync even if src was rewritten)
                const ds = mainImg.getAttribute('data-current-idx');
                if (ds !== null && ds !== undefined && ds !== '') {
                  const parsed = Number(ds);
                  if (!Number.isNaN(parsed)) {
                    openLightbox(code, parsed);
                    return;
                  }
                }
            const photos = CURRENT_PHOTOS_BY_CODE.get(code) || [];
            const curSrc = mainImg.getAttribute('src') || mainImg.src || '';
            const normTarget = normalizeImgUrl(curSrc);
            // normalized photos for debug
            const normPhotos = photos.map(p => normalizeImgUrl(p));
            console.debug('[sc] click main photo', { code, curSrc, normTarget, normPhotos });
            let idx = null;
            for (let i = 0; i < photos.length; i++) {
              if (normalizeImgUrl(photos[i]) === normTarget) { idx = i; break; }
            }
            // fallback: match by basename (last path segment) — helps when query/host differs
            if (idx === null) {
              const basename = (u)=>{ try{ const s = String(u||'').split('?')[0]; return s.split('/').filter(Boolean).pop() || ''; }catch(e){return String(u);} };
              const targetBase = basename(normTarget);
              for (let i = 0; i < photos.length; i++) {
                const pbase = basename(normalizeImgUrl(photos[i]));
                if (pbase && targetBase && (pbase === targetBase || pbase.includes(targetBase) || targetBase.includes(pbase))) { idx = i; break; }
              }
            }
            if (idx === null) {
              idx = selectedPhotoIndexByCode.get(code) ?? 0;
              console.debug('[sc] fallback to selectedPhotoIndex or 0', { code, idx });
            }
            openLightbox(code, idx);
          } catch (e) {
            openLightbox(code, selectedPhotoIndexByCode.get(code) ?? 0);
          }
        });
      }
    }

    // prev/next
    const prevBtn = document.querySelector(`[data-prev="${cssEsc(code)}"]`);
    const nextBtn = document.querySelector(`[data-next="${cssEsc(code)}"]`);
    if (prevBtn && !prevBtn.dataset.scClick) { prevBtn.dataset.scClick='1'; prevBtn.addEventListener("click", () => stepPhoto(code, -1)); }
    if (nextBtn && !nextBtn.dataset.scClick) { nextBtn.dataset.scClick='1'; nextBtn.addEventListener("click", () => stepPhoto(code, +1)); }

    // buy
    const btn = document.querySelector(`[data-buy="${cssEsc(code)}"]`);
    if (btn) {
      // initially disable unless user already explicitly chose size
      const userChosen = Boolean(userChosenSizeByCode.get(code));
      btn.disabled = !userChosen;
      if (!userChosen) btn.classList.add('btn--disabled');
      else {
        const chosen = selectedSizeByCode.get(code) || {};
        btn.textContent = `Написать — ${chosen.eu || ''}${chosen.cm ? ` (${chosen.cm} см)` : ''}`;
      }

      if (!btn.dataset.scClick) { btn.dataset.scClick='1'; btn.addEventListener("click", () => {
        const chosen = selectedSizeByCode.get(code);
        if (!chosen || !chosen.eu) {
          showToast('Пожалуйста, выберите размер перед покупкой', 'warning');
          return;
        }

        const basePrice = toNumber(p.price);
        const dd = computeDiscount(basePrice, APPLIED_PROMO);

        const lines = [];
        lines.push(`Хочу: ${p.brand} ${p.model}`);
        lines.push(`Код: ${code}`);
        lines.push(`Размер: ${chosen.eu}${chosen.cm ? ` (${chosen.cm} см)` : ""}`);

        if (dd.discount > 0 && APPLIED_PROMO?.code) {
          lines.push(`Цена: ${money(basePrice)} ₽ → ${money(dd.final)} ₽`);
          lines.push(`Промокод: ${APPLIED_PROMO.code} (−${money(dd.discount)} ₽)`);
        } else {
          lines.push(`Цена: ${money(basePrice)} ₽`);
        }

        const msg = encodeURIComponent(lines.join("\n"));
        if (!TG_USERNAME || TG_USERNAME.startsWith("PASTE_")) {
          showToast('В app.js нужно указать TG_USERNAME (без @).', 'error');
          return;
        }
        openTelegramLink(`https://t.me/${TG_USERNAME}?text=${msg}`);
      }); }
    }

  });
}


function openTelegramLink(url){
  // На некоторых телефонах/браузерах window.open может блокироваться — делаем fallback
  const w = window.open(url, "_blank", "noopener");
  if (!w) window.location.href = url;
}

// -----------------------------
// Toasts
// -----------------------------
function ensureToastRoot() {
  if (document.getElementById('toastRoot')) return;
  const root = document.createElement('div');
  root.id = 'toastRoot';
  root.style.position = 'fixed';
  root.style.zIndex = 9999;
  root.style.right = '16px';
  root.style.bottom = '16px';
  root.style.display = 'flex';
  root.style.flexDirection = 'column';
  root.style.gap = '8px';
  document.body.appendChild(root);
}

function showToast(msg, type = 'info', ttl = 3000) {
  try {
    ensureToastRoot();
    const root = document.getElementById('toastRoot');
    if (!root) return;
    const el = document.createElement('div');
    el.className = 'toast toast--' + type;
    el.textContent = msg;
    el.style.padding = '10px 14px';
    el.style.borderRadius = '12px';
    el.style.color = '#fff';
    el.style.fontSize = '13px';
    el.style.boxShadow = '0 6px 18px rgba(0,0,0,.6)';
    el.style.opacity = '0';
    el.style.transition = 'opacity .18s ease, transform .18s ease';
    if (type === 'error') el.style.background = 'linear-gradient(90deg,#ef4444,#c53030)';
    else if (type === 'success') el.style.background = 'linear-gradient(90deg,#10b981,#059669)';
    else if (type === 'warning') el.style.background = 'linear-gradient(90deg,#f59e0b,#d97706)';
    else el.style.background = 'rgba(20,24,30,.9)';
    root.appendChild(el);
    requestAnimationFrame(()=>{ el.style.opacity = '1'; el.style.transform = 'translateY(0)'; });
    setTimeout(()=>{
      el.style.opacity = '0';
      el.style.transform = 'translateY(6px)';
      setTimeout(()=>el.remove(), 220);
    }, ttl);
  } catch (e) { console.warn(e); }
}

// -----------------------------
// Lightbox (simple)
// -----------------------------
function ensureLightbox() {
  if (document.getElementById('scLightbox')) return;
  const lb = document.createElement('div');
  lb.id = 'scLightbox';
  lb.className = 'sc-lightbox';
  lb.innerHTML = `
    <div class="sc-lb-backdrop" data-lb-close></div>
    <button class="sc-lb-prev" aria-label="Предыдущее">‹</button>
    <div class="sc-lb-inner">
      <div class="sc-lb-track"></div>
    </div>
    <button class="sc-lb-next" aria-label="Следующее">›</button>
    <button class="sc-lb-close" data-lb-close aria-label="Закрыть">✕</button>
  `;
  document.body.appendChild(lb);

  let photos = [];
  let cur = 0;
  let track, innerEl;
  let width = 0;

  function buildTrack() {
    innerEl = lb.querySelector('.sc-lb-inner');
    track = lb.querySelector('.sc-lb-track');
    track.innerHTML = '';
    // indicators
    let inds = lb.querySelector('.sc-lb-indicators');
    if (!inds) {
      inds = document.createElement('div');
      inds.className = 'sc-lb-indicators';
      innerEl.parentElement.appendChild(inds);
    }
    inds.innerHTML = '';
    photos.forEach((src, i) => {
      const s = document.createElement('div');
      s.className = 'sc-lb-slide';
      const img = document.createElement('img');
      img.className = 'sc-lb-slide-img';
      img.src = src;
      img.onerror = () => window.fixDriveImage(img);
      img.alt = '';
      s.appendChild(img);
      track.appendChild(s);
      const dot = document.createElement('button');
      dot.className = 'sc-lb-dot';
      dot.setAttribute('aria-label', `Слайд ${i+1}`);
      dot.addEventListener('click', ()=> setSlide(i));
      inds.appendChild(dot);
    });
    // compute sizes
    requestAnimationFrame(() => { resize(); setSlide(cur, false); });
  }

  function resize() {
    width = innerEl.clientWidth || window.innerWidth;
    track.querySelectorAll('.sc-lb-slide').forEach(sl => { sl.style.minWidth = width + 'px'; });
    setSlide(cur, false);
  }

  function setSlide(idx, animate = true) {
    cur = Math.max(0, Math.min(idx, photos.length - 1));
    if (animate) track.style.transition = 'transform .32s cubic-bezier(.22,.9,.26,1)';
    else track.style.transition = 'none';
    track.style.transform = `translateX(${-cur * width}px)`;
    // update indicators
    const dots = lb.querySelectorAll('.sc-lb-dot');
    dots.forEach((d,i)=> d.classList.toggle('active', i===cur));
  }

  function open(pList, start=0) {
    photos = pList || [];
    if (!photos.length) return;
    lb.style.display = 'flex';
    document.body.style.overflow = 'hidden';
    buildTrack();
    setSlide(start || 0, false);
  }

  function close() {
    lb.style.display = 'none';
    document.body.style.overflow = '';
  }

  // pointer-drag with velocity
  let pointer = {down:false,startX:0,startT:0,startTranslate:0,lastX:0,lastT:0};
  // zoom state
  let zoom = { scale: 1, tx: 0, ty: 0, lastTap:0 };
  function resetZoomForSlide(i){
    const img = track.querySelectorAll('.sc-lb-slide-img')[i];
    if (!img) return;
    zoom.scale = 1; zoom.tx = 0; zoom.ty = 0;
    img.style.transform = '';
  }

  function onPointerDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // if image is zoomed >1 and pointer is on image — start panning image
    const targetImg = e.target.closest ? e.target.closest('.sc-lb-slide-img') : null;
    if (targetImg && zoom.scale > 1) {
      pointer.down = false; // don't start track drag
      pointer.imagePan = true;
      pointer.img = targetImg;
      pointer.imgStartX = e.clientX;
      pointer.imgStartY = e.clientY;
      pointer.imgTx = zoom.tx;
      pointer.imgTy = zoom.ty;
      (e.target || e.srcElement).setPointerCapture?.(e.pointerId);
      return;
    }
    pointer.down = true;
    pointer.startX = e.clientX;
    pointer.lastX = e.clientX;
    pointer.startT = pointer.lastT = performance.now();
    const style = window.getComputedStyle(track);
    const tr = style.transform;
    const m = tr.match(/matrix\(([-0-9., ]+)\)/);
    let curTranslate = 0;
    if (m) {
      const vals = m[1].split(',');
      curTranslate = parseFloat(vals[4]) || 0;
    }
    pointer.startTranslate = curTranslate;
    track.style.transition = 'none';
    (e.target || e.srcElement).setPointerCapture?.(e.pointerId);
  }

  function onPointerMove(e) {
    if (pointer.imagePan) {
      const dx = e.clientX - pointer.imgStartX;
      const dy = e.clientY - pointer.imgStartY;
      zoom.tx = pointer.imgTx + dx;
      zoom.ty = pointer.imgTy + dy;
      pointer.img.style.transform = `scale(${zoom.scale}) translate(${zoom.tx/zoom.scale}px, ${zoom.ty/zoom.scale}px)`;
      return;
    }
    if (!pointer.down) return;
    const dx = e.clientX - pointer.startX;
    const tx = pointer.startTranslate + dx;
    track.style.transform = `translateX(${tx}px)`;
    pointer.lastX = e.clientX;
    pointer.lastT = performance.now();
  }

  function onPointerUp(e) {
    if (pointer.imagePan) {
      pointer.imagePan = false;
      return;
    }
    if (!pointer.down) return;
    pointer.down = false;
    const dx = pointer.lastX - pointer.startX;
    const dt = Math.max(1, pointer.lastT - pointer.startT);
    const vx = dx / dt; // px per ms
    const threshold = width * 0.25;
    // decide
    if (dx > threshold || vx > 0.5) setSlide(cur - 1, true);
    else if (dx < -threshold || vx < -0.5) setSlide(cur + 1, true);
    else setSlide(cur, true);
  }

  lb.addEventListener('pointerdown', onPointerDown);
  lb.addEventListener('pointermove', onPointerMove);
  lb.addEventListener('pointerup', onPointerUp);
  lb.addEventListener('pointercancel', onPointerUp);
  // clicks
  lb.querySelectorAll('[data-lb-close]').forEach(el => el.addEventListener('click', close));
  lb.querySelector('.sc-lb-prev').addEventListener('click', ()=> setSlide(cur-1));
  lb.querySelector('.sc-lb-next').addEventListener('click', ()=> setSlide(cur+1));

  // double-tap and pinch for touch devices
  let pinch = {active:false, startDist:0, startScale:1};
  lb.addEventListener('touchstart', (ev)=>{
    if (ev.touches.length === 2) {
      pinch.active = true;
      pinch.startDist = Math.hypot(ev.touches[0].clientX-ev.touches[1].clientX, ev.touches[0].clientY-ev.touches[1].clientY);
      pinch.startScale = zoom.scale || 1;
    } else if (ev.touches.length === 1) {
      const t = ev.touches[0];
      const now = Date.now();
      const dt = now - (zoom.lastTap || 0);
      zoom.lastTap = now;
      if (dt < 300) {
        // double tap -> toggle zoom
        const img = ev.target.closest ? ev.target.closest('.sc-lb-slide-img') : null;
        if (!img) return;
        if (zoom.scale > 1) {
          zoom.scale = 1; zoom.tx = 0; zoom.ty = 0; img.style.transform = '';
        } else {
          zoom.scale = 2;
          // set transform-origin to tap point
          const rect = img.getBoundingClientRect();
          const ox = ((t.clientX - rect.left) / rect.width) * 100;
          const oy = ((t.clientY - rect.top) / rect.height) * 100;
          img.style.transformOrigin = `${ox}% ${oy}%`;
          img.style.transform = `scale(${zoom.scale})`;
        }
      }
    }
  });
  lb.addEventListener('touchmove', (ev)=>{
    if (pinch.active && ev.touches.length === 2) {
      const d = Math.hypot(ev.touches[0].clientX-ev.touches[1].clientX, ev.touches[0].clientY-ev.touches[1].clientY);
      const s = pinch.startScale * (d / pinch.startDist);
      const img = track.querySelectorAll('.sc-lb-slide-img')[cur];
      if (!img) return;
      zoom.scale = Math.max(1, Math.min(4, s));
      img.style.transform = `scale(${zoom.scale})`;
    }
  });
  lb.addEventListener('touchend', (ev)=>{
    if (pinch.active && ev.touches.length < 2) {
      pinch.active = false;
    }
  });

  // keyboard
  document.addEventListener('keydown', (e)=>{
    if (lb.style.display !== 'flex') return;
    if (e.key === 'Escape') close();
    if (e.key === 'ArrowLeft') setSlide(cur-1);
    if (e.key === 'ArrowRight') setSlide(cur+1);
  });

  window.addEventListener('resize', resize);

  // expose
  window.__sc_lightbox = { open, close, setSlide };
  lb.style.display = 'none';
}

function openLightbox(code, startIdx) {
  if (DISABLE_MAIN_LIGHTBOX) {
    console.debug('[sc] openLightbox suppressed by DISABLE_MAIN_LIGHTBOX', code, startIdx);
    return;
  }
  const photos = CURRENT_PHOTOS_BY_CODE.get(code) || [];
  if (!photos.length) return;
  ensureLightbox();
  // determine start index from current main image src if possible
  try {
    const mainImg = document.querySelector(`[data-mainphoto="${cssEsc(code)}"]`);
    const src = mainImg?.getAttribute('src') || null;
    let idx = startIdx ?? (selectedPhotoIndexByCode.get(code) ?? 0);
    if (src) {
      const target = normalizeImgUrl(src);
      const normPhotos = photos.map(p=>normalizeImgUrl(p));
      console.debug('[sc] openLightbox matching', { code, src, target, normPhotos });
      for (let i = 0; i < photos.length; i++) {
        if (normalizeImgUrl(photos[i]) === target) { idx = i; break; }
      }
      // fallback by basename
      if (idx === null) {
        const basename = (u)=>{ try{ const s = String(u||'').split('?')[0]; return s.split('/').filter(Boolean).pop() || ''; }catch(e){return String(u);} };
        const targetBase = basename(target);
        for (let i = 0; i < photos.length; i++) {
          const pbase = basename(normalizeImgUrl(photos[i]));
          if (pbase && targetBase && (pbase === targetBase || pbase.includes(targetBase) || targetBase.includes(pbase))) { idx = i; break; }
        }
      }
    }
    window.__sc_lightbox.open(photos, idx || 0);
  } catch (e) {
    window.__sc_lightbox.open(photos, startIdx || 0);
  }
}

function cssEsc(s) { return String(s).replaceAll('"', '\\"'); }
function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }

function getPhotos(p) {
  const arr = [];
  for (let i = 1; i <= 8; i++) {
    const v = norm(p[`photo_${i}`]);
    if (v) arr.push(v);
  }
  return arr;
}

// Try to fix common Google Drive URLs or retry with cache-bust when image fails to load
window.fixDriveImage = function(el){
  try {
    if (!el) return;
    const src = el.getAttribute('src') || '';
    const tried = el.getAttribute('data-tried') || '';
    // if it's a Drive sharer link like /file/d/ID or open?id=ID, convert to uc?export=view&id=ID
    if (src.includes('drive.google.com') && !src.includes('uc?export=view') && !tried.includes('drive')){
      let id = null;
      const m1 = src.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
      const m2 = src.match(/[?&]id=([a-zA-Z0-9_-]+)/);
      if (m1) id = m1[1];
      else if (m2) id = m2[1];
      if (id) {
        el.setAttribute('data-tried', (tried + ' drive').trim());
        el.src = `https://drive.google.com/uc?export=view&id=${id}`;
        return;
      }
    }
    // next, try cache-bust once
    if (!tried.includes('bust')){
      el.setAttribute('data-tried', (tried + ' bust').trim());
      const sep = src.includes('?') ? '&' : '?';
      el.src = src + sep + 'v=' + Date.now();
      return;
    }
    // final fallback: hide
    el.style.opacity = '0.2';
  } catch (e) { console.warn('fixDriveImage', e); }
}

function selectPhoto(code, idx) {
  selectedPhotoIndexByCode.set(code, idx);
  const img = document.querySelector(`[data-mainphoto="${cssEsc(code)}"]`);
  const thumbs = document.querySelector(`[data-thumbs="${cssEsc(code)}"]`);
  const photos = CURRENT_PHOTOS_BY_CODE.get(code) || [];
  const safeIdx = clamp(idx, 0, Math.max(0, photos.length - 1));
  if (img && photos[safeIdx]) img.src = photos[safeIdx];
  // keep explicit attribute in sync so click handler can rely on it
  try { if (img) img.setAttribute('data-current-idx', String(safeIdx)); } catch(e){}

  if (thumbs) {
    thumbs.querySelectorAll(".thumb").forEach(t => t.classList.remove("active"));
    const active = thumbs.querySelector(`.thumb[data-idx="${safeIdx}"]`);
    if (active) active.classList.add("active");
  }
}

function stepPhoto(code, delta) {
  const photos = CURRENT_PHOTOS_BY_CODE.get(code) || [];
  if (photos.length <= 1) return;
  const cur = selectedPhotoIndexByCode.get(code) ?? 0;
  const next = (cur + delta + photos.length) % photos.length;
  selectPhoto(code, next);
}

function renderCard(p) {
  const code = norm(p.code);
  const pairs = buildPairs(p.sizes_eu, p.sizes_cm);
  const st = statusText(norm(p.status));
  const tag = computeTag(p);
  const sub = [
    norm(p.sex) === "M" ? "Мужские" : norm(p.sex) === "W" ? "Женские" : norm(p.sex) === "Z" ? "Зимние" : "Унисекс",
    code
  ].filter(Boolean).join("  ");

  // sizes
  const sizeChips = pairs.map((x, idx) => {
    const label = x.cm ? `${x.eu} (${x.cm} см)` : `${x.eu}`;
    const existing = selectedSizeByCode.get(code);
    const active = (!existing && idx === 0) || (existing && existing.eu === x.eu);
    if (!existing && idx === 0) selectedSizeByCode.set(code, { eu: x.eu, cm: x.cm });
    return `<span class="chip ${active ? "active" : ""}" data-eu="${escapeHtml(x.eu)}" data-cm="${escapeHtml(x.cm)}">${escapeHtml(label)}</span>`;
  }).join("");

  // photos 1..8
  const photos = getPhotos(p);
  CURRENT_PHOTOS_BY_CODE.set(code, photos);
  const initialIdx = clamp(selectedPhotoIndexByCode.get(code) ?? 0, 0, Math.max(0, photos.length - 1));
  const main = photos[initialIdx] || "";

  const thumbsHtml = photos.length > 1
    ? `<div class="thumbs" data-thumbs="${escapeHtml(code)}">
        ${photos.map((u, i) => `<img class="thumb ${i===initialIdx ? "active" : ""}" data-idx="${i}" src="${escapeHtml(u)}" alt="" loading="lazy" onerror="window.fixDriveImage(this)">`).join("")}
      </div>`
    : "";

  const navHtml = photos.length > 1
    ? `<div class="nav">
         <button type="button" aria-label="Предыдущее фото" data-prev="${escapeHtml(code)}">‹</button>
         <button type="button" aria-label="Следующее фото" data-next="${escapeHtml(code)}">›</button>
       </div>`
    : "";

  // favorite button overlay + spinner (loading class)
  const favClass = isFavorite(code) ? 'fav--active' : '';
  const photoBlock = main
    ? `<div class="photoWrap loading">
        <button class="fav-btn ${favClass}" data-fav="${escapeHtml(code)}" aria-label="Добавить в избранное">☆</button>
        <img class="photo" data-mainphoto="${escapeHtml(code)}" data-current-idx="${initialIdx}" data-photos='${escapeHtml(JSON.stringify(photos.map(u=>normalizeImgUrl(u))))}' src="${escapeHtml(main)}" alt="${escapeHtml(p.model)}" loading="lazy" onload="this.closest('.photoWrap').classList.remove('loading')" onerror="window.fixDriveImage(this)">
         ${navHtml}
       </div>
       ${thumbsHtml}`
    : `<div class="photoWrap"><div class="photo" aria-hidden="true"></div></div>`;

  const basePrice = toNumber(p.price);
  const dd = computeDiscount(basePrice, APPLIED_PROMO);
  const tgLink = norm(p.tg_link);
  const viewTgClass = tgLink ? "" : " btn--disabled";
  const viewTgAttrs = tgLink ? "" : " disabled";
  const priceHtml = dd.discount > 0
    ? `<div class="priceWrap">
         <div class="priceOld">${money(basePrice)} ₽</div>
         <div class="price">${money(dd.final)} ₽</div>
         <div class="priceSave">−${money(dd.discount)} ₽</div>
       </div>`
    : `<div class="price">${money(basePrice)} ₽</div>`;

  return `
    <article class="card">
      ${photoBlock}
      <div class="pad">
        <div class="title">${escapeHtml(p.brand)} · ${escapeHtml(p.model)}</div>
        ${tag ? `<div class="tag ${tag.cls}">${tag.text}</div>` : ""}
        <div class="sub">${escapeHtml(sub)}</div>
        <div class="row">
          ${priceHtml}
          <div class="badge ${st.cls}">${st.text}</div>
        </div>
        <div class="sizes"><b>Размеры:</b></div>
        <div class="chips" data-chips="${escapeHtml(code)}">${sizeChips}</div>
      </div>
            <div class="cta">
        <button class="btn" data-buy="${escapeHtml(code)}">Написать в Telegram</button>
        <button class="btn btn--ghost${viewTgClass}" data-viewtg="${escapeHtml(code)}" title="Посмотреть в телеграм"${viewTgAttrs}>Посмотреть в телеграм</button>
      </div>
    </article>
  `;
}

// =========================
// Data loading + caching
// =========================
function getCacheKey() { return "sneaker_catalog_cache_drive8_v1"; }

function loadCache() {
  try {
    const raw = localStorage.getItem(getCacheKey());
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed?.items)) return null;
    return parsed;
  } catch { return null; }
}

function saveCache(items) {
  try { localStorage.setItem(getCacheKey(), JSON.stringify({ items, savedAt: Date.now() })); } catch {}
}


async function fetchTextWithTimeout(url, ms = 15000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const res = await fetch(url, { cache: "no-store", signal: ctl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(t);
  }
}

async function fetchProducts(force = false) {
  if (!CSV_URL || CSV_URL.startsWith("PASTE_")) {
    if (el.grid) {
      el.grid.innerHTML = `<div class="skeleton">
      <b>Нужно вставить CSV ссылку.</b><br>
      Google Sheets → Файл → Опубликовать в интернете → CSV.<br>
      Потом вставь ссылку в <code>CSV_URL</code> в <code>app.js</code> и залей на GitHub Pages.
    </div>`;
    } else {
      console.warn('CSV_URL not set and #grid element not found');
    }
    return;
  }

  if (!force) {
    const cached = loadCache();
    if (cached?.items?.length) {
      PRODUCTS = cached.items;
      fillBrandOptions(PRODUCTS);
      fillSizeOptions(PRODUCTS);
      FILTERED = PRODUCTS;
      applyFilters();
      const dt = new Date(cached.savedAt);
      setMeta(`Показано: ${FILTERED.length} из ${PRODUCTS.length} · кеш: ${dt.toLocaleString("ru-RU")}`);
    }
  }

  try {
    setMeta("Обновляю данные…");
    const bust = (CSV_URL.includes("?") ? "&" : "?") + "v=" + Date.now();
    const url = CSV_URL + bust;

    let csv;
    try {
      csv = await fetchTextWithTimeout(url, 15000);
    } catch (e1) {
      // один ретрай — иногда Google Sheets подвисает/даёт 429
      try {
        csv = await fetchTextWithTimeout(url + "&r=1", 15000);
      } catch (e2) {
        throw e2;
      }
    }
    const raw = parseCSV(csv);
    if (!Array.isArray(raw) || raw.length === 0) {
      throw new Error("CSV пустой или некорректный (не удалось распарсить строки).");
    }
    // базовая валидация колонок
    const required = ["code","brand","model","price","sizes_eu","sizes_cm","status"];
    const missing = required.filter(h => !(h in raw[0]));
    if (missing.length) {
      throw new Error("В CSV отсутствуют обязательные колонки: " + missing.join(", ") + ". Проверь README.");
    }

    const items = raw
      .map(r => {
        const obj = {
          code: norm(r.code),
          sex: norm(r.sex),
          brand: norm(r.brand),
          model: norm(r.model),
          price: norm(r.price),
          sizes_eu: norm(r.sizes_eu),
          sizes_cm: norm(r.sizes_cm),
          status: norm(r.status),
          date: norm(r.date),
          tg_link: norm(r.tg_link),
        };
        for (let i = 1; i <= 8; i++) obj[`photo_${i}`] = norm(r[`photo_${i}`]);
        return obj;
      })
      .filter(p => p.code && p.brand && p.model);

    PRODUCTS = items;
    saveCache(items);

    fillBrandOptions(PRODUCTS);
    fillSizeOptions(PRODUCTS);
    FILTERED = PRODUCTS;
    applyFilters();
  } catch (e) {
    logError(e, { where: 'fetchProducts', url: CSV_URL });
    // Если кеш уже показан — просто сообщим, не ломая каталог
    const msg = `Не удалось загрузить CSV: ${String(e && e.message ? e.message : e)}.`;
    setMeta(msg + " Проверь CSV_URL и открой ссылку напрямую.");
    if (el.grid) {
      el.grid.innerHTML = `<div class="skeleton">Ошибка загрузки CSV.<br><a href="${escapeHtml(CSV_URL)}" target="_blank" rel="noreferrer">Открыть CSV в новой вкладке</a><br><small>${escapeHtml(String(e && e.message ? e.message : e))}</small></div>`;
    }
    console.error('[sneaker_catalog] fetchProducts error', e);
  }
}

// =========================
// init
// =========================
setOpenSheetLink();
if (el.refreshBtn) el.refreshBtn.addEventListener("click", () => fetchProducts(true));

["input", "change"].forEach(evt => {
  if (el.q) el.q.addEventListener(evt, applyFilters);
  if (el.sex) el.sex.addEventListener(evt, applyFilters);
  if (el.brand) el.brand.addEventListener(evt, applyFilters);
  if (el.size) el.size.addEventListener(evt, applyFilters);
  if (el.priceMin) el.priceMin.addEventListener(evt, applyFilters);
  if (el.priceMax) el.priceMax.addEventListener(evt, applyFilters);
  if (el.status) el.status.addEventListener(evt, applyFilters);
  if (el.sort) el.sort.addEventListener(evt, applyFilters);
});

if (el.clearFiltersBtn) {
  el.clearFiltersBtn.addEventListener('click', () => {
    if (el.q) el.q.value = '';
    if (el.sex) el.sex.value = '';
    if (el.brand) el.brand.value = '';
    if (el.size) el.size.value = '';
    if (el.status) el.status.value = '';
    if (el.sort) el.sort.value = 'relevance';
    if (el.priceMin) el.priceMin.value = '';
    if (el.priceMax) el.priceMax.value = '';
    applyFilters();
    closeFilters();
    showToast('Фильтры сброшены', 'info');
  });
}

// сначала промокоды, потом товары
(async function init() {
  await loadPromos();
  // бар появится при первом render(), но мы можем создать его заранее
  ensurePromoBar();
  // load persisted selected sizes (if any)
  loadSelectedSizes();

  // Если кеш старый — инициируем принудительное обновление в фоне.
  try {
    const cached = loadCache();
    if (cached && cached.savedAt && (Date.now() - cached.savedAt) > CACHE_TTL_MS) {
      // Показываем кеш (fetchProducts(false) сам покажет кеш), но сразу обновим в фоне
      fetchProducts(false);
      // фон
      fetchProducts(true).catch(err => logError(err, 'background-refresh'));
    } else {
      fetchProducts(false);
    }
  } catch (e) {
    logError(e, 'init-load-cache');
    fetchProducts(false);
  }

  // Авто-обновление (опционально)
  if (AUTO_REFRESH_MS && AUTO_REFRESH_MS > 0) {
    setInterval(() => {
      fetchProducts(true).catch(err => logError(err, 'auto-refresh'));
    }, AUTO_REFRESH_MS);
  }
})();

// ---------- PROMO styles fallback (если в style.css нет классов) ----------
// Ничего не сломает: просто добавит минимальный CSS.
(function injectPromoCss() {
  const id = "promoCssFallback";
  if (document.getElementById(id)) return;
  const css = `
    .promo-bar{display:flex;gap:10px;align-items:center;margin:10px 0 14px;flex-wrap:wrap}
    .promo-input{padding:10px 12px;border-radius:10px;border:1px solid #2a3340;background:#0f1720;color:#fff;min-width:220px}
    .promo-input::placeholder{color:#7a8797}
    .promo-btn{padding:10px 12px;border-radius:10px;border:1px solid #2a3340;background:#6d28d9;color:#fff;cursor:pointer}
    .promo-btn--ghost{background:transparent}
    .promo-status{font-size:13px;opacity:.95}
    .priceWrap{display:flex;flex-direction:column;gap:2px}
    .priceOld{text-decoration:line-through;opacity:.65;font-size:13px}
    .priceSave{font-size:12px;opacity:.9}
  `;
  const st = document.createElement("style");
  st.id = id;
  st.textContent = css;
  document.head.appendChild(st);
})();



