import { scrapeHtml, type ScrapedProduct } from '../shared/riya/parse';
import { send } from '../shared/messages';
import { RIYA_FETCH_DELAY_MS } from '../shared/config';
import { initInjection } from './inject';

/**
 * Riya content script: adds a small floating panel to Riya pages.
 * - Product page: grabs that product (keyed by SKU).
 * - Listing page (category / brand / search): grabs every card, then opens each
 *   product page in the background (same-origin fetch) to get description, barcode and stock.
 * Data is read from Nuxt's server-rendered __NUXT_DATA__ payload, re-fetched from the
 * current URL so it is never stale after client-side navigation.
 */

type Lang = 'en' | 'ar';
const T: Record<Lang, Record<string, string>> = {
  en: {
    title: 'Shopsze',
    grabProduct: 'Save this product',
    grabListing: 'Save all on this page',
    open: 'Open importer',
    working: 'Reading page…',
    nothing: 'No products found on this page.',
    saved: 'Saved {n} product(s). {total} in your list.',
    progress: 'Reading products {i}/{n}…',
    failed: 'Could not read this page: {msg}',
    partial: '{n} product page(s) could not be read; saved card data only.',
  },
  ar: {
    title: 'شوبزي',
    grabProduct: 'حفظ هذا المنتج',
    grabListing: 'حفظ كل منتجات الصفحة',
    open: 'فتح المستورد',
    working: 'جاري قراءة الصفحة…',
    nothing: 'لا توجد منتجات في هذه الصفحة.',
    saved: 'تم حفظ {n} منتج. لديك {total} في القائمة.',
    progress: 'جاري قراءة المنتجات {i}/{n}…',
    failed: 'تعذرت قراءة الصفحة: {msg}',
    partial: 'تعذرت قراءة {n} صفحة منتج؛ تم حفظ بيانات البطاقة فقط.',
  },
};

let lang: Lang = document.documentElement.lang?.startsWith('ar') || location.pathname.startsWith('/ar') ? 'ar' : 'en';
function t(key: string, vars: Record<string, string | number> = {}) {
  return T[lang][key].replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fetchHtml(url: string): Promise<string> {
  const res = await fetch(url, { credentials: 'same-origin', headers: { Accept: 'text/html' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

// ---------- UI (shadow DOM so Riya's CSS does not leak in) ----------

const host = document.createElement('div');
host.id = 'shopsze-importer-root';
host.style.all = 'initial';
const shadow = host.attachShadow({ mode: 'closed' });
shadow.innerHTML = `
<style>
  .box{box-sizing:border-box;position:fixed;bottom:20px;inset-inline-end:20px;z-index:2147483646;max-width:calc(100vw - 40px);font:13px/1.4 system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif;
    background:#fff;color:#111827;border:1px solid #e5e7eb;border-radius:12px;box-shadow:0 8px 24px rgba(0,0,0,.15);padding:12px;width:240px}
  .row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}
  b{font-size:14px}
  button{all:unset;box-sizing:border-box;cursor:pointer;display:block;width:100%;text-align:center;padding:8px 10px;border-radius:8px;
    background:#4f46e5;color:#fff;font-weight:600;margin-top:6px}
  button.secondary{background:#eef2ff;color:#3730a3}
  button:disabled{opacity:.6;cursor:default}
  button:focus-visible{outline:2px solid #1d4ed8;outline-offset:2px}
  .x{all:unset;cursor:pointer;color:#6b7280;font-size:16px;line-height:1;padding:2px 6px}
  .msg{margin-top:8px;color:#374151;white-space:pre-wrap}
  .msg.err{color:#b91c1c}
  .mini{position:fixed;bottom:20px;inset-inline-end:20px;z-index:2147483646;width:auto;padding:8px 12px;border-radius:999px}
</style>
<div class="box" part="box">
  <div class="row"><b id="title"></b><span class="x" id="min" role="button" aria-label="Minimize">–</span></div>
  <button id="grab"></button>
  <button id="open" class="secondary"></button>
  <div class="msg" id="msg" aria-live="polite"></div>
</div>
<button class="mini" id="mini" hidden></button>`;
const $ = (id: string) => shadow.getElementById(id)!;
const box = shadow.querySelector('.box') as HTMLElement;
const grabBtn = $('grab') as HTMLButtonElement;
const openBtn = $('open') as HTMLButtonElement;
const minBtn = $('min');
const miniBtn = $('mini') as HTMLButtonElement;
const msg = $('msg');

function setMsg(text: string, isErr = false) {
  msg.textContent = text;
  msg.className = isErr ? 'msg err' : 'msg';
}

function render() {
  box.dir = lang === 'ar' ? 'rtl' : 'ltr';
  $('title').textContent = t('title');
  grabBtn.textContent = isProductUrl() ? t('grabProduct') : t('grabListing');
  openBtn.textContent = t('open');
  miniBtn.textContent = t('title');
}

function isProductUrl() {
  return /\/product\//.test(location.pathname);
}

minBtn.addEventListener('click', () => {
  box.hidden = true;
  miniBtn.hidden = false;
});
miniBtn.addEventListener('click', () => {
  box.hidden = false;
  miniBtn.hidden = true;
});
openBtn.addEventListener('click', () => {
  send('ui/openApp', { hash: '#/imports' }).catch((e) => setMsg(e.message, true));
});

let busy = false;
grabBtn.addEventListener('click', async () => {
  if (busy) return;
  busy = true;
  grabBtn.disabled = true;
  setMsg(t('working'));
  try {
    const page = scrapeHtml(await fetchHtml(location.href), location.origin);
    let products: ScrapedProduct[] = [];
    let failed = 0;
    if (page.kind === 'product' && page.product) {
      products = [page.product];
    } else if (page.kind === 'listing' && page.cards.length) {
      for (let i = 0; i < page.cards.length; i++) {
        const card = page.cards[i];
        setMsg(t('progress', { i: i + 1, n: page.cards.length }));
        try {
          const detail = scrapeHtml(await fetchHtml(card.url), location.origin);
          products.push(detail.product && detail.product.sku === card.sku ? detail.product : card);
          if (!detail.product) failed++;
        } catch {
          products.push(card);
          failed++;
        }
        if (i < page.cards.length - 1) await sleep(RIYA_FETCH_DELAY_MS);
      }
    }
    if (!products.length) {
      setMsg(t('nothing'), true);
      return;
    }
    const r = await send('imports/save', { products });
    setMsg(t('saved', { n: r.saved, total: r.total }) + (failed ? '\n' + t('partial', { n: failed }) : ''));
  } catch (e) {
    setMsg(t('failed', { msg: e instanceof Error ? e.message : String(e) }), true);
  } finally {
    busy = false;
    grabBtn.disabled = false;
  }
});

// Follow the extension's language setting if the user picked one.
const injection = initInjection(() => lang);

chrome.storage.local.get('lang').then((r) => {
  if (r.lang === 'en' || r.lang === 'ar') {
    lang = r.lang;
    render();
    injection.repaint();
  }
});

// Nuxt navigates client-side: refresh the button label when the URL changes.
let lastHref = location.href;
setInterval(() => {
  if (location.href !== lastHref) {
    lastHref = location.href;
    setMsg('');
    render();
  }
}, 800);

render();
document.body.appendChild(host);
