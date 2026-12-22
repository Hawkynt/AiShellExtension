// Drives a service page for a talk (spec §11). A classic script, injected into the service tab together
// with markdownify.js, called as globalThis.__aishellService.start / send / probe / answer(selectors, …).
(() => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms) => { const end = Date.now() + ms; for (;;) { const v = fn(); if (v || Date.now() > end) return v || null; await sleep(250); } };
  const list = (sel) => (sel || '').split(',').map((x) => x.trim()).filter(Boolean);
  const first = (sel) => { for (const s of list(sel)) { const el = document.querySelector(s); if (el) return el; } return null; };
  const outermost = (els) => els.filter((el) => !els.some((o) => o !== el && o.contains(el)));
  const answers = (sel) => outermost(list(sel.answer).flatMap((s) => [...document.querySelectorAll(s)]));
  const ready = (b) => b && !b.disabled && b.getAttribute('aria-disabled') !== 'true';

  function enter(composer, text) {
    composer.focus();
    if ('value' in composer && composer.tagName !== 'DIV') {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(composer), 'value').set;
      setter.call(composer, text);
      composer.dispatchEvent(new Event('input', { bubbles: true }));
      composer.dispatchEvent(new Event('change', { bubbles: true }));
      return composer.value;
    }
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    composer.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    if (!(composer.innerText || '').trim()) document.execCommand('insertText', false, text);
    return composer.innerText || '';
  }

  globalThis.__aishellService = {
    /** A new tab: switches the service's temporary chat on where it has one. */
    async start(sel) {
      if (!sel.temporary) return { ok: true };
      const button = await until(() => first(sel.temporary), 15000);
      if (!button) return { ok: true, notice: 'temporary chat switch not found' };
      if (button.getAttribute('aria-pressed') !== 'true') button.click();
      await sleep(1000);
      return { ok: true };
    },

    /** Enters the prompt and sends it; answers how many answers there were before. */
    async send(sel, text) {
      const composer = await until(() => first(sel.composer), 30000);
      if (!composer) return { error: 'composer not found' };
      await sleep(600); // editors wire their handlers after they appear
      const before = answers(sel).length;
      let content = enter(composer, text);
      if (!content.trim()) { await sleep(500); content = enter(composer, text); }
      if (!content.trim()) return { error: 'could not enter the prompt into the composer' };
      await sleep(400);
      const button = await until(() => { const b = first(sel.send); return ready(b) ? b : null; }, 20000);
      if (!button) return { error: 'the send button never became ready' };
      button.click();
      return { ok: true, before };
    },

    /** One look at the page while waiting for the answer; the background decides when it is done. */
    probe(sel, before) {
      const all = answers(sel);
      return {
        count: all.length,
        text: all.length > before ? (all[all.length - 1].innerText || '').trim() : '',
        busy: !!(sel.busy && first(sel.busy)),
        composer: !!first(sel.composer),
      };
    },

    /** The last answer as Markdown; marks it for the visuals collection. */
    answer(sel) {
      const all = answers(sel);
      const el = all[all.length - 1];
      if (!el) return { error: 'no answer' };
      for (const old of document.querySelectorAll('[data-aishell-answer]')) old.removeAttribute('data-aishell-answer');
      el.setAttribute('data-aishell-answer', '');
      const content = (sel.content && first(sel.content) && list(sel.content).map((s) => el.querySelector(s)).find(Boolean)) || el;
      return { ok: true, markdown: globalThis.__aishellMarkdown(content) };
    },
  };
})();
