// Tiny escaping template: html`<p>${userText}</p>` escapes; raw() marks trusted markup.
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = (s) => new Raw(String(s));
export const esc = (v) => (v instanceof Raw ? v.s : String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c]));
const part = (v) => (Array.isArray(v) ? v.map(part).join('') : v === false || v === null || v === undefined ? '' : esc(v));
export function html(strings, ...values) {
  let out = strings[0];
  values.forEach((v, i) => { out += part(v) + strings[i + 1]; });
  return raw(out);
}
