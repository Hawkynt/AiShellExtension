// Rendered visuals of a chat page as images (spec §8.1): diagrams, charts, maps, widgets — whatever the
// page draws that the conversation data holds no file for. A classic script, injected on demand, called as
// globalThis.__aishellVisuals.collect(answerSelector, options) and .focus(answerSelector, key).
(() => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const SKIP = 'button, [role="button"], nav, form, [data-block-actions], [contenteditable="true"]';
  const DATA_IMAGE = /estuary|oaiusercontent|\/backend-api\/files/;
  const SVG_PROPS = ['fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-dasharray', 'stroke-linecap',
    'stroke-linejoin', 'opacity', 'font-family', 'font-size', 'font-weight', 'font-style', 'text-anchor', 'dominant-baseline',
    'alignment-baseline', 'letter-spacing', 'color', 'visibility', 'display', 'marker-start', 'marker-mid', 'marker-end', 'stop-color', 'stop-opacity'];
  const HTML_PROPS = ['color', 'background-color', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'text-align',
    'white-space', 'padding', 'margin', 'border', 'border-radius', 'display', 'width', 'height', 'box-sizing', 'overflow', 'text-decoration'];

  const outermost = (list) => list.filter((el) => !list.some((o) => o !== el && o.contains(el)));

  function background() {
    for (const el of [document.body, document.documentElement]) {
      const c = el && getComputedStyle(el).backgroundColor;
      if (c && c !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(c)) return c;
    }
    return '#ffffff';
  }

  function scroller(from) {
    for (let el = from; el && el !== document.body; el = el.parentElement) {
      const s = getComputedStyle(el);
      if (/(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 10) return el;
    }
    return document.scrollingElement || document.documentElement;
  }

  function idsOf(answer) {
    const ids = new Set();
    const holders = [answer, ...answer.querySelectorAll('[data-chatgpt-selection-message-id], [data-chatgpt-search-message-ids]')];
    for (let el = answer.parentElement; el && el !== document.body; el = el.parentElement) {
      if (el.hasAttribute('data-chatgpt-search-message-ids') || el.hasAttribute('data-chatgpt-selection-message-id')) { holders.push(el); break; }
    }
    for (const el of holders) {
      const one = el.getAttribute('data-chatgpt-selection-message-id');
      if (one) ids.add(one);
      for (const id of (el.getAttribute('data-chatgpt-search-message-ids') || '').split(/[\s,]+/)) if (id) ids.add(id);
    }
    return [...ids];
  }

  function candidates(answer, skipDataImages) {
    const found = [...answer.querySelectorAll('svg, canvas, iframe, img')].filter((el) => {
      const tag = el.tagName.toLowerCase();
      const r = el.getBoundingClientRect();
      const min = tag === 'svg' || tag === 'canvas' ? 32 : 64;
      if (r.width < min || r.height < min || el.closest(SKIP)) return false;
      if (tag === 'img' && skipDataImages && DATA_IMAGE.test(el.currentSrc || el.src || '')) return false;
      return true;
    });
    return outermost(found);
  }

  function textBefore(answer, el) {
    try {
      const range = document.createRange();
      range.setStart(answer, 0);
      range.setEndBefore(el);
      return range.toString().replace(/\s+/g, ' ').trim().slice(-80);
    } catch { return ''; }
  }

  function inline(src, dst) {
    const html = !(src instanceof SVGElement);
    const cs = getComputedStyle(src);
    const props = html ? HTML_PROPS : SVG_PROPS;
    dst.setAttribute('style', `${props.map((p) => `${p}:${cs.getPropertyValue(p)}`).join(';')};${dst.getAttribute('style') || ''}`);
    const a = src.children;
    const b = dst.children;
    for (let i = 0; i < a.length && i < b.length; i++) inline(a[i], b[i]);
  }

  function canvasFor(w, h, scale) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.ceil(w * scale));
    c.height = Math.max(1, Math.ceil(h * scale));
    const g = c.getContext('2d');
    g.fillStyle = background();
    g.fillRect(0, 0, c.width, c.height);
    return { c, g };
  }

  async function draw(el) {
    const tag = el.tagName.toLowerCase();
    const r = el.getBoundingClientRect();
    const scale = (window.devicePixelRatio || 1) * 2;
    if (tag === 'iframe') return null;
    if (tag === 'svg') {
      const clone = el.cloneNode(true);
      inline(el, clone);
      clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      clone.setAttribute('width', String(r.width));
      clone.setAttribute('height', String(r.height));
      // the page's background goes into the SVG too, so light text on a dark page stays readable as a file
      const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      for (const [k, v] of [['x', '0'], ['y', '0'], ['width', '100%'], ['height', '100%'], ['fill', background()]]) bg.setAttribute(k, v);
      clone.insertBefore(bg, clone.firstChild);
      const svg = new XMLSerializer().serializeToString(clone);
      const img = new Image();
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
      await img.decode();
      const { c, g } = canvasFor(r.width, r.height, scale);
      g.drawImage(img, 0, 0, c.width, c.height);
      return { png: c.toDataURL('image/png'), svg };
    }
    const source = tag === 'img' ? await (el.decode?.().then(() => el, () => el) ?? el) : el;
    const { c, g } = canvasFor(r.width, r.height, tag === 'canvas' ? (el.width / r.width || 1) : scale);
    g.drawImage(source, 0, 0, c.width, c.height);
    return { png: c.toDataURL('image/png'), svg: null }; // throws for a tainted canvas or a cross-origin image
  }

  // Visits every answer the page renders while scrolling from top to bottom; fn(answer, order) per answer.
  async function sweep(answerSelector, fn, { scroll = true } = {}) {
    const first = document.querySelector(answerSelector);
    if (!first) return;
    const box = scroller(first);
    const start = box.scrollTop;
    const visit = async () => {
      const answers = outermost([...document.querySelectorAll(answerSelector)]);
      for (let i = 0; i < answers.length; i++) if (await fn(answers[i], i)) return true;
      return false;
    };
    if (!scroll) { await visit(); return; }
    box.scrollTop = 0;
    await sleep(700);
    for (let guard = 0; guard < 2000; guard++) {
      if (await visit()) return;
      if (box.scrollTop + box.clientHeight >= box.scrollHeight - 2) break;
      box.scrollTop += Math.max(200, box.clientHeight * 0.7);
      await sleep(450);
    }
    box.scrollTop = start;
  }

  let skipping = false; // the candidate rule of the last collect, so focus counts visuals the same way
  const keyOf = (ids, order, k) => `${ids[0] || `answer-${order}`}#${k}`;

  globalThis.__aishellVisuals = {
    /** [{ key, ids, order, before, png (data URL) | null }] in page order. */
    async collect(answerSelector, { skipDataImages = false, scroll = true } = {}) {
      skipping = skipDataImages;
      const items = new Map();
      await sweep(answerSelector, async (answer, order) => {
        const ids = idsOf(answer);
        const list = candidates(answer, skipDataImages);
        for (let k = 0; k < list.length; k++) {
          const key = keyOf(ids, order, k);
          if (items.has(key)) continue;
          let png = null;
          let svg = null;
          try { ({ png, svg } = (await draw(list[k])) || { png: null, svg: null }); } catch { png = null; }
          items.set(key, { key, ids, order, before: textBefore(answer, list[k]), png, svg, tag: list[k].tagName.toLowerCase(), width: Math.round(list[k].getBoundingClientRect().width) });
        }
        return false;
      }, { scroll });
      return { ok: true, items: [...items.values()] };
    },
    /** Scrolls the visual into view; its rectangle in CSS pixels and the viewport size, or null. */
    async focus(answerSelector, key) {
      let hit = null;
      const look = async (answer, order) => {
        const ids = idsOf(answer);
        candidates(answer, skipping).forEach((el, k) => { if (!hit && keyOf(ids, order, k) === key) hit = el; });
        return !!hit;
      };
      await sweep(answerSelector, look, { scroll: false });
      if (!hit) await sweep(answerSelector, look);
      if (!hit) return null;
      hit.scrollIntoView({ block: 'center', inline: 'nearest' });
      await sleep(500);
      const r = hit.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height, vw: window.innerWidth, vh: window.innerHeight };
    },
  };
})();
