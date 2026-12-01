import { scrapeHtml } from '../shared/riya/parse';
import { send } from '../shared/messages';
import { KEYS } from '../shared/storage';
import type { ImportRecord } from '../shared/riya/sync';

/**
 * Adds an "Import to Shopsze" icon to every product card (listing pages, related products)
 * and an "Import to Shopsze" button under the title on product pages.
 * Cards are `<a href="/xx/product/<slug>">` containing `<span data-sku="BY-...">`.
 */

type Lang = 'en' | 'ar';
type State = 'idle' | 'loading' | 'saved' | 'sent' | 'error';

const TXT: Record<Lang, Record<State | 'import', string>> = {
  en: {
    import: 'Import to Shopsze',
    idle: 'Import to Shopsze',
    loading: 'Importing…',
    saved: 'Saved — click to refresh',
    sent: 'Sent to Shopsze — click to refresh',
    error: 'Import failed — click to retry',
  },
  ar: {
    import: 'استيراد إلى شوبزي',
    idle: 'استيراد إلى شوبزي',
    loading: 'جاري الاستيراد…',
    saved: 'تم الحفظ — اضغط للتحديث',
    sent: 'تم الإرسال لشوبزي — اضغط للتحديث',
    error: 'فشل الاستيراد — اضغط لإعادة المحاولة',
  },
};

const ICONS: Record<State, string> = {
  idle: '<path d="M12 3v12m0 0-4.5-4.5M12 15l4.5-4.5M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
  loading: '<path d="M12 3a9 9 0 1 0 9 9" class="shz-spin"/>',
  saved: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  sent: '<path d="m2.5 12.5 4.5 4.5L16.5 7.5M10 16l1 1 9.5-9.5"/>',
  error: '<path d="M12 7v6m0 4h.01M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18z"/>',
};

const CSS = `
.shz-btn{all:initial;box-sizing:border-box;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;
  font:600 13px/1 system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif;color:#fff;background:#4f46e5;border-radius:999px;
  box-shadow:0 2px 8px rgba(0,0,0,.25);transition:transform .12s,background .12s;-webkit-tap-highlight-color:transparent}
.shz-btn:hover{transform:scale(1.07)}
.shz-btn:focus-visible{outline:2px solid #fff;box-shadow:0 0 0 4px #1d4ed8}
.shz-btn svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round;flex:none}
.shz-card{position:absolute;top:8px;inset-inline-end:8px;z-index:5;width:36px;height:36px;padding:0}
.shz-title{margin-top:10px;padding:9px 16px}
.shz-btn[data-state=saved],.shz-btn[data-state=sent]{background:#047857}
.shz-btn[data-state=error]{background:#b91c1c}
.shz-btn[data-state=loading]{background:#6366f1;cursor:progress}
.shz-spin{transform-origin:12px 12px;animation:shz-rot .8s linear infinite}
@keyframes shz-rot{to{transform:rotate(360deg)}}
`;

let lang: Lang = location.pathname.startsWith('/ar') ? 'ar' : 'en';
/** SKU → state from storage (saved / sent). */
let known = new Map<string, 'saved' | 'sent'>();
const busy = new Set<string>();
const errors = new Map<string, string>();

function productPath(href: string): string | null {
  try {
    const u = new URL(href, location.href);
    if (u.origin !== location.origin) return null;
    return /\/product\/[^/?#]+/.test(u.pathname) ? u.origin + u.pathname : null;
  } catch {
    return null;
  }
}

function stateFor(sku: string | null): State {
  if (sku && busy.has(sku)) return 'loading';
  if (sku && errors.has(sku)) return 'error';
  return (sku && known.get(sku)) || 'idle';
}

function paint(btn: HTMLElement) {
  const sku = btn.dataset.sku || null;
  const st = stateFor(sku);
  btn.dataset.state = st;
  const tip = st === 'error' && sku ? `${TXT[lang].error}\n${errors.get(sku)}` : TXT[lang][st];
  btn.title = tip;
  btn.setAttribute('aria-label', TXT[lang][st]);
  const svg = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[st]}</svg>`;
  btn.innerHTML = btn.classList.contains('shz-title') ? `${svg}<span>${TXT[lang].import}</span>` : svg;
}

function repaintAll() {
  document.querySelectorAll<HTMLElement>('.shz-btn').forEach(paint);
}

async function importProduct(url: string, skuHint: string | null, btn: HTMLElement) {
  const key = skuHint ?? url;
  if (busy.has(key)) return;
  busy.add(key);
  errors.delete(key);
  btn.dataset.sku = key;
  paint(btn);
  try {
    const res = await fetch(url, { credentials: 'same-origin', headers: { Accept: 'text/html' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const page = scrapeHtml(await res.text(), location.origin);
    if (!page.product) throw new Error('No product data on this page');
    await send('imports/save', { products: [page.product] });
    if (!skuHint) btn.dataset.sku = page.product.sku;
    if (!known.has(page.product.sku)) known.set(page.product.sku, 'saved');
  } catch (e) {
    errors.set(key, e instanceof Error ? e.message : String(e));
  } finally {
    busy.delete(key);
    repaintAll();
  }
}

function makeButton(kind: 'card' | 'title', url: string, sku: string | null): HTMLElement {
  const btn = document.createElement('span');
  btn.className = `shz-btn shz-${kind}`;
  btn.setAttribute('role', 'button');
  btn.tabIndex = 0;
  if (sku) btn.dataset.sku = sku;
  // Cards are links: swallow events so the click never navigates.
  const stop = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  };
  btn.addEventListener('pointerdown', stop, true);
  btn.addEventListener('mousedown', stop, true);
  btn.addEventListener('click', (e) => {
    stop(e);
    importProduct(url, btn.dataset.sku || sku, btn);
  }, true);
  btn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      stop(e);
      importProduct(url, btn.dataset.sku || sku, btn);
    }
  });
  paint(btn);
  return btn;
}

function decorateCards() {
  document.querySelectorAll<HTMLAnchorElement>('a[href*="/product/"]').forEach((a) => {
    const url = productPath(a.getAttribute('href') || '');
    const img = a.querySelector('img');
    if (!url || !img) return; // only image cards, not text links
    const sku = a.querySelector<HTMLElement>('[data-sku]')?.dataset.sku?.trim() || null;
    const existing = a.querySelector<HTMLElement>('.shz-card');
    if (existing) {
      if (existing.dataset.url === url) return;
      existing.remove(); // card was reused for another product (client-side paging)
    }
    const wrap = (img.closest('div.relative') as HTMLElement | null) ?? img.parentElement;
    if (!wrap || !a.contains(wrap)) return;
    if (getComputedStyle(wrap).position === 'static') wrap.style.position = 'relative';
    const btn = makeButton('card', url, sku);
    btn.dataset.url = url;
    wrap.appendChild(btn);
  });
}

function decorateTitle() {
  const url = productPath(location.href);
  const existing = document.querySelector<HTMLElement>('.shz-title');
  if (!url) {
    existing?.remove();
    return;
  }
  if (existing && existing.dataset.url === url) return;
  existing?.remove();
  const h1 = document.querySelector('h1');
  if (!h1) return;
  const skuText = h1.parentElement?.textContent?.match(/\bBY-\d+\b/)?.[0] ?? null;
  const btn = makeButton('title', url, skuText);
  btn.dataset.url = url;
  h1.insertAdjacentElement('afterend', btn);
}

function refreshKnown(all: Record<string, ImportRecord> | undefined) {
  known = new Map();
  for (const [sku, r] of Object.entries(all ?? {})) known.set(sku, r.sync?.status === 'synced' ? 'sent' : 'saved');
  repaintAll();
}

export function initInjection(getLang: () => Lang) {
  lang = getLang();
  const style = document.createElement('style');
  style.textContent = CSS;
  (document.head ?? document.documentElement).appendChild(style);

  chrome.storage.local.get(KEYS.imports).then((r) => refreshKnown(r[KEYS.imports]));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && KEYS.imports in changes) refreshKnown(changes[KEYS.imports].newValue);
  });

  let scheduled = false;
  const run = () => {
    scheduled = false;
    lang = getLang();
    decorateCards();
    decorateTitle();
  };
  new MutationObserver(() => {
    if (!scheduled) {
      scheduled = true;
      requestAnimationFrame(run);
    }
  }).observe(document.body, { childList: true, subtree: true });
  run();

  return { repaint: () => { lang = getLang(); repaintAll(); } };
}
