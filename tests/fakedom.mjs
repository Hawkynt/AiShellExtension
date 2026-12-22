// A fake DOM just rich enough for the page scripts under test: tags, attributes, classes, text, simple selectors.
export class El {
  constructor(tag, attrs = {}, kids = []) {
    this.tagName = tag.toUpperCase();
    this.attrs = attrs;
    this.childNodes = [];
    this.parentElement = null;
    for (const k of kids) this.append(k);
  }
  // like the real HTMLCollection: iterable and indexed, without array methods
  get children() { const els = this.childNodes.filter((c) => c instanceof El); return { length: els.length, item: (i) => els[i] ?? null, [Symbol.iterator]: () => els[Symbol.iterator]() }; }
  append(k) { const node = typeof k === 'string' ? new Text(k) : k; node.parentElement = this; this.childNodes.push(node); }
  get innerText() { return this.childNodes.map((c) => c.innerText).filter((t) => t !== '').join('\n'); }
  get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
  getAttribute(n) { return n === 'class' ? (this.attrs.class ?? null) : (this.attrs[n] ?? null); }
  contains(o) { for (let e = o; e; e = e.parentElement) if (e === this) return true; return false; }
  get nodeType() { return 1; }
  *walk() { for (const c of this.children) { yield c; yield* c.walk(); } }
  matches(sel) { return sel.split(',').some((s) => simple(this, s.trim())); }
  querySelectorAll(sel) { return [...this.walk()].filter((e) => e.matches(sel)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
}
export class Text { constructor(t) { this.innerText = this.textContent = t; this.parentElement = null; this.nodeType = 3; } }

function simple(el, s) {
  const m = s.match(/^([a-z0-9]*)((?:\[[^\]]+\]|\.[\w-]+|#[\w-]+)*)$/i);
  if (!m) throw new Error(`fake DOM cannot parse ${s}`);
  if (m[1] && el.tagName !== m[1].toUpperCase()) return false;
  for (const part of m[2].match(/\[[^\]]+\]|\.[\w-]+|#[\w-]+/g) || []) {
    if (part[0] === '.') { if (!(el.attrs.class || '').split(/\s+/).includes(part.slice(1))) return false; continue; }
    if (part[0] === '#') { if (el.attrs.id !== part.slice(1)) return false; continue; }
    const a = part.slice(1, -1).match(/^([\w-]+)(?:(\*?=)"([^"]*)")?$/);
    const v = el.getAttribute(a[1]);
    if (v === null) return false;
    if (a[2] === '=' && v !== a[3]) return false;
    if (a[2] === '*=' && !v.includes(a[3])) return false;
  }
  return true;
}
export const h = (tag, attrs, ...kids) => new El(tag, attrs || {}, kids);
