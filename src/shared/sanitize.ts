/**
 * DOM-free HTML allowlist sanitizer for product descriptions (runs in the service worker, which has no DOM).
 * Same allowlist as the merchant dashboard's utils/sanitizeHtml.ts: the storefront renders descriptions with v-html.
 */
const ALLOWED_TAGS = new Set([
  'a', 'b', 'strong', 'i', 'em', 'u', 's', 'strike',
  'p', 'br', 'span', 'div',
  'ul', 'ol', 'li',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'blockquote', 'hr',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
]);
const ALLOWED_ATTR = new Set(['href', 'target', 'rel', 'style', 'dir']);
const ALLOWED_SCHEMES = /^(https?:|mailto:|tel:|#|\/)/i;
/** Elements removed together with their content. */
const DROP_WITH_CONTENT = /<(script|style|iframe|object|embed|noscript|template|svg|math)\b[\s\S]*?<\/\1\s*>/gi;

function cleanAttrs(raw: string): string {
  const out: string[] = [];
  const re = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const name = m[1].toLowerCase();
    if (!ALLOWED_ATTR.has(name)) continue;
    let value = (m[2] ?? m[3] ?? m[4] ?? '').trim();
    if (name === 'href') {
      const compact = value.replace(/[\s\u0000-\u001f]/g, '');
      if (!ALLOWED_SCHEMES.test(compact)) continue;
    }
    if (name === 'style' && /expression\s*\(|url\s*\(|javascript:/i.test(value)) continue;
    value = value.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    out.push(`${name}="${value}"`);
  }
  return out.length ? ' ' + out.join(' ') : '';
}

const SAFE_LT = new RegExp(`<(?!/?(?:${[...ALLOWED_TAGS].join('|')})[\\s>])`, 'g');

function pass(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(DROP_WITH_CONTENT, '')
    .replace(/<(\/?)([a-zA-Z][\w-]*)([^>]*)>/g, (_all, slash: string, tag: string, attrs: string) => {
      const t = tag.toLowerCase();
      if (!ALLOWED_TAGS.has(t)) return '';
      if (slash) return `</${t}>`;
      const selfClose = /\/\s*$/.test(attrs) || t === 'br' || t === 'hr';
      return `<${t}${cleanAttrs(attrs.replace(/\/\s*$/, ''))}${selfClose && (t === 'br' || t === 'hr') ? '' : ''}>`;
    })
    // Any "<" that does not start a tag we emitted (e.g. "<<x>img ...>" reassembled) is escaped.
    .replace(SAFE_LT, '&lt;');
}

export function sanitizeHtml(html: string): string {
  if (!html) return '';
  // Repeat until stable so removed fragments cannot reassemble a dangerous tag.
  let out = html;
  for (let i = 0; i < 5; i++) {
    const next = pass(out);
    if (next === out) break;
    out = next;
  }
  return out;
}
