import { describe, it, expect } from 'vitest';
import { sanitizeHtml } from '../src/shared/sanitize';
import { extractFieldErrors } from '../src/shared/api/errors';

describe('sanitizeHtml (Riya description → storefront v-html)', () => {
  it('keeps allowed formatting', () => {
    expect(sanitizeHtml('<p dir="rtl"><strong>Hi</strong><br/>there</p>')).toBe('<p dir="rtl"><strong>Hi</strong><br>there</p>');
  });
  it('drops scripts, event handlers and javascript: links', () => {
    const out = sanitizeHtml('<p onclick="x()">a</p><script>alert(1)</script><img src=x onerror=alert(1)><a href="javascript:alert(1)">l</a><a href="https://ok.com">k</a>');
    expect(out).not.toMatch(/script|onerror|onclick|javascript|<img/i);
    expect(out).toContain('<a href="https://ok.com">k</a>');
    expect(out).toContain('<p>a</p>');
  });
  it('plain "<" in text is escaped, not turned into a tag', () => {
    expect(sanitizeHtml('<p>a < b</p>')).toBe('<p>a &lt; b</p>');
  });
  it('reassembled tags from broken markup are neutralised', () => {
    expect(sanitizeHtml('<<x>img src=x onerror=alert(1)>')).not.toMatch(/<img/i);
    expect(sanitizeHtml('<<x>a href="javascript:alert(1)">x')).not.toMatch(/<a /i);
  });
  it('removes iframes/styles with content and comments', () => {
    expect(sanitizeHtml('<iframe src="x">t</iframe><style>p{}</style><!-- c --><p>ok</p>')).toBe('<p>ok</p>');
  });
});

describe('extractFieldErrors', () => {
  it('flattens nested bags to dotted keys', () => {
    expect(extractFieldErrors({ errors: { name: { en: ['required'] }, sku: ['taken'] } })).toEqual({ 'name.en': ['required'], sku: ['taken'] });
  });
});
