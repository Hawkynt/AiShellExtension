// Page agent (spec §5): injected on demand, runs one element command at a time and shows what happens — a step
// log panel and an orange outline on the element it touches. Classic script; injecting it twice is harmless.
(() => {
  const rt = (globalThis.browser ?? globalThis.chrome).runtime;
  // step aside only for a copy whose extension instance still lives; one left by a reloaded extension is dead
  if (window !== window.top || window.__aishellAgent?.()) return;
  window.__aishellAgent = () => { try { return !!rt.id; } catch { return false; } };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let panel;

  function render(log) {
    if (!panel || !document.documentElement.contains(panel)) {
      panel = document.createElement('div');
      panel.id = 'aishell-step-log';
      panel.style.cssText = 'all:initial;position:fixed;right:12px;bottom:12px;z-index:2147483647;width:380px;max-height:45vh;overflow:auto;' +
        'background:#1F2A3A;color:#fff;font:12px/1.45 ui-monospace,monospace;border-radius:8px;box-shadow:0 4px 18px rgba(0,0,0,.35);padding:10px 12px;opacity:.95';
      document.documentElement.appendChild(panel);
    }
    const row = 'all:initial;display:block;color:#fff;font:12px/1.45 ui-monospace,monospace;margin:0 0 2px;white-space:normal';
    const esc = (s) => String(s).replace(/[<&>]/g, (c) => ({ '<': '&lt;', '&': '&amp;', '>': '&gt;' })[c]);
    panel.innerHTML = '<div style="all:initial;display:block;font:700 12px ui-monospace,monospace;color:#E8833A;margin-bottom:4px">AI Shell · an agent is steering this tab</div>' +
      log.slice(-18).map((l) => `<div style="${row}"><span style="all:initial;color:#9fb3c8;font:inherit">${esc(l.t)}</span> ${esc(l.text)}</div>`).join('');
    panel.scrollTop = panel.scrollHeight;
  }

  const visible = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);

  function find(cmd) {
    if (cmd.selector) return document.querySelector(cmd.selector);
    if (cmd.text) {
      const xp = "//*[self::button or self::a or self::label or self::option or self::summary or @role='button' or @role='link' or @role='option' or @role='menuitem' or @role='tab'][normalize-space(.)=" +
        `${JSON.stringify(cmd.text)}]`;
      const hits = document.evaluate(xp, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
      for (let i = 0; i < hits.snapshotLength; i++) if (visible(hits.snapshotItem(i))) return hits.snapshotItem(i);
      return hits.snapshotLength ? hits.snapshotItem(0) : null;
    }
    return null;
  }

  async function waitFor(cmd, timeout) {
    const end = Date.now() + timeout;
    for (;;) { const el = find(cmd); if (el || Date.now() >= end) return el; await sleep(200); }
  }

  async function highlight(el) {
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    const { outline, outlineOffset } = el.style;
    el.style.outline = '3px solid #E8833A';
    el.style.outlineOffset = '2px';
    await sleep(400);
    setTimeout(() => { el.style.outline = outline; el.style.outlineOffset = outlineOffset; }, 1200);
  }

  async function element(cmd) {
    const el = await waitFor(cmd, cmd.timeout ?? 10000);
    if (!el) throw new Error(`not found: ${cmd.selector || cmd.text}`);
    await highlight(el);
    return el;
  }

  function setValue(el, value) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value); // frameworks track the native setter
  }

  const label = (e) => ((e.id && document.querySelector(`label[for="${CSS.escape(e.id)}"]`)?.innerText) ||
    e.getAttribute('aria-label') || e.closest('label')?.innerText || '').trim().slice(0, 60);

  const handlers = {
    async inspect(cmd) {
      return { ok: true, value: {
        url: location.href, title: document.title,
        fields: [...document.querySelectorAll('input,select,textarea,[contenteditable="true"]')].filter(visible).slice(0, 40).map((e) => ({
          tag: e.tagName.toLowerCase(), type: e.type, name: e.name, id: e.id, placeholder: e.placeholder || '', label: label(e),
          value: e.type === 'password' ? (e.value ? '***' : '') : String(e.value ?? e.innerText ?? '').slice(0, 60), checked: e.checked })),
        buttons: [...document.querySelectorAll('button,[role=button],input[type=submit]')].filter(visible)
          .map((b) => (b.innerText || b.value || b.getAttribute('aria-label') || '').trim()).filter(Boolean).slice(0, 30),
        links: [...document.querySelectorAll('a[href]')].filter(visible).slice(0, 30).map((a) => ({ text: a.innerText.trim().slice(0, 60), href: a.href })),
        headings: [...document.querySelectorAll('h1,h2,h3')].filter(visible).map((h) => h.innerText.trim()).slice(0, 12),
        text: document.body.innerText.slice(0, cmd.chars ?? 1500),
      } };
    },
    async outline(cmd) {
      const root = cmd.selector ? document.querySelector(cmd.selector) : (document.querySelector('main') || document.body);
      if (!root) throw new Error(`not found: ${cmd.selector}`);
      const limit = cmd.limit ?? 400;
      const maxDepth = cmd.depth ?? 12;
      let count = 0;
      const walk = (el, depth) => {
        if (count >= limit) return null;
        count += 1;
        const node = { tag: el.tagName.toLowerCase() };
        if (el.id) node.id = el.id;
        if (typeof el.className === 'string' && el.className) node.cls = el.className.slice(0, 100);
        const attrs = [...el.attributes].filter((a) => /^(data-|role$|aria-label$)/.test(a.name)).map((a) => `${a.name}=${a.value.slice(0, 40)}`);
        if (attrs.length) node.attrs = attrs;
        node.len = (el.textContent || '').length;
        if (depth < maxDepth) {
          const kids = [...el.children].filter((c) => !/^(script|style|svg|path|noscript|template)$/i.test(c.tagName)).map((c) => walk(c, depth + 1)).filter(Boolean);
          if (kids.length) node.kids = kids;
        } else if (el.children.length) {
          node.more = el.children.length;
        }
        return node;
      };
      const value = walk(root, 0);
      return { ok: true, value, truncated: count >= limit };
    },
    async text(cmd) {
      const el = cmd.selector ? document.querySelector(cmd.selector) : document.body;
      if (!el) throw new Error(`not found: ${cmd.selector}`);
      return { ok: true, value: el.innerText };
    },
    async click(cmd) { (await element(cmd)).click(); return { ok: true }; },
    async fill(cmd) {
      const el = await element(cmd);
      el.focus();
      setValue(el, '');
      let typed = '';
      for (const ch of cmd.value) {
        typed += ch;
        setValue(el, typed);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        if (cmd.value.length < 200) await sleep(12);
      }
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true };
    },
    async upload(cmd) {
      const el = await element(cmd);
      if (!(el instanceof HTMLInputElement) || el.type !== 'file') throw new Error('not a file input');
      const dt = new DataTransfer();
      for (const f of cmd.files) {
        const bin = atob(f.data), bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        dt.items.add(new File([bytes], f.name, { type: f.type || 'application/octet-stream' }));
      }
      el.files = dt.files;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, value: [...el.files].map((f) => f.name) };
    },
    async type(cmd) {
      const el = await element(cmd);
      el.click(); el.focus(); await sleep(150);
      if (cmd.clear) { document.execCommand('selectAll', false, null); document.execCommand('delete', false, null); }
      const dt = new DataTransfer();
      dt.setData('text/plain', cmd.value);
      const before = el.innerText;
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      await sleep(200);
      if (el.innerText === before) document.execCommand('insertText', false, cmd.value);
      return { ok: true, value: (el.innerText || el.value || '').slice(0, 80) };
    },
    async select(cmd) {
      const el = await element(cmd);
      const opt = [...el.options].find((o) => o.value === cmd.value || o.text.trim() === cmd.value);
      if (!opt) throw new Error(`no option ${cmd.value}`);
      setValue(el, opt.value);
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true };
    },
    async press(cmd) {
      const el = cmd.selector || cmd.text ? await element(cmd) : (document.activeElement || document.body);
      el.focus?.();
      for (const type of ['keydown', 'keypress', 'keyup']) {
        el.dispatchEvent(new KeyboardEvent(type, { key: cmd.key, code: cmd.key.length === 1 ? `Key${cmd.key.toUpperCase()}` : cmd.key, bubbles: true, cancelable: true }));
      }
      if (cmd.key === 'Enter' && el.form && el.tagName === 'INPUT') el.form.requestSubmit?.();
      return { ok: true };
    },
    async scroll(cmd) {
      if (cmd.selector || cmd.text) await element(cmd); else window.scrollBy({ top: cmd.y ?? window.innerHeight * 0.8, behavior: 'smooth' });
      return { ok: true };
    },
    async wait(cmd) {
      if (cmd.selector || cmd.text) return (await waitFor(cmd, cmd.timeout ?? cmd.ms ?? 10000)) ? { ok: true } : { error: 'timeout' };
      await sleep(cmd.ms);
      return { ok: true };
    },
  };

  rt.onMessage.addListener((m, _sender, sendResponse) => {
    if (m?.type === 'aishell-log') { render(m.log); return false; }
    if (m?.type !== 'aishell-cmd') return false;
    render(m.log);
    const fn = handlers[m.cmd.cmd];
    (fn ? fn(m.cmd) : Promise.resolve({ error: `unknown command ${m.cmd.cmd}` }))
      .catch((e) => ({ error: String(e.message || e) }))
      .then((r) => { if (r.error) render([...m.log, { t: new Date().toLocaleTimeString(), text: `⚠ ${r.error}` }]); sendResponse(r); });
    return true;
  });
})();
