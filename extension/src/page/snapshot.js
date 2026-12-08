// Snapshot of a chat as rendered (spec §8, restored view): the conversation list as HTML, every image and
// canvas turned into a data: copy, controls defused. Classic script; needs thread.js.
(() => {
  // redefined on every injection: a copy left by an older extension instance must not shadow this one
  const pageFetch = globalThis.content?.fetch ? globalThis.content.fetch.bind(globalThis.content) : globalThis.fetch.bind(globalThis);

  const asDataUrl = (blob) => new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

  globalThis.__aishellSnapshot = async (sel) => {
    try {
      const list = globalThis.__aishellThread(sel);
      if (!list) return { error: 'conversation not found' };
      const clone = list.cloneNode(true);

      // images first, matched by position before canvases add more of them
      const originals = [...list.querySelectorAll('img')];
      const copies = [...clone.querySelectorAll('img')];
      const cache = new Map();
      let failed = 0;
      for (let i = 0; i < copies.length; i++) {
        const img = copies[i];
        const src = originals[i]?.currentSrc || originals[i]?.src || img.getAttribute('src');
        img.removeAttribute('srcset');
        img.removeAttribute('loading');
        img.removeAttribute('sizes');
        if (!src || src.startsWith('data:')) continue;
        try {
          if (!cache.has(src)) {
            const r = await pageFetch(new URL(src, location.href).href, { credentials: 'include' });
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            cache.set(src, await asDataUrl(await r.blob()));
          }
          img.setAttribute('src', cache.get(src));
        } catch {
          failed += 1;
        }
      }

      const canvases = [...list.querySelectorAll('canvas')];
      [...clone.querySelectorAll('canvas')].forEach((c, i) => {
        try {
          const img = document.createElement('img');
          img.setAttribute('src', canvases[i].toDataURL('image/png'));
          img.style.cssText = `width:${canvases[i].clientWidth || canvases[i].width}px;max-width:100%;height:auto`;
          c.replaceWith(img);
        } catch { failed += 1; } // a canvas tainted by foreign images cannot be read
      });

      clone.querySelectorAll('script, noscript, template, source, input, textarea, form').forEach((e) => e.remove());
      clone.querySelectorAll('button').forEach((b) => {
        if (!b.textContent.trim() && !b.querySelector('img')) b.remove();
        else { b.setAttribute('disabled', ''); b.setAttribute('tabindex', '-1'); }
      });
      clone.querySelectorAll('[id]').forEach((e) => e.removeAttribute('id'));
      clone.querySelectorAll('[contenteditable]').forEach((e) => e.removeAttribute('contenteditable'));
      clone.querySelectorAll('[data-aishell-restored]').forEach((e) => e.remove());
      return { ok: true, html: clone.innerHTML, images: copies.length, failed };
    } catch (e) {
      return { error: String(e.message || e) };
    }
  };
})();
