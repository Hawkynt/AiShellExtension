// Reads the turns of a chat page (spec §8). A classic script: injected into the chat tab, then called as
// globalThis.__aishellExtract(selectors). The tests load it with a fake DOM.
(() => {
  const LABEL = /^\s*(you said|chatgpt said|claude said)\s*:?\s*$/i;
  const SKIP = 'form, header, footer, nav';

  const clean = (t) => (t || '').split('\n').filter((l) => !LABEL.test(l)).join('\n').trim();
  // innerText follows the rendering; a virtualized turn off screen may render nothing, its text content remains
  const textOf = (el) => { const t = el.innerText || ''; return t.trim() ? t : (el.textContent || ''); };
  const outermost = (list) => list.filter((el) => !list.some((o) => o !== el && o.contains(el)));
  const texty = (el) => textOf(el).trim().length > 0;
  // a restored view (restore.js) holds copies of an old chat: never read them as this chat's messages
  const all = (root, sel) => (sel ? [...root.querySelectorAll(sel)].filter((el) => !el.closest?.('[data-aishell-restored]')) : []);

  // Text of el without the excluded elements and without what sel.ignore marks (separators, labels, buttons).
  function textWithout(el, excluded, ignore) {
    if (excluded.includes(el) || (ignore && el.matches(ignore))) return '';
    const inside = excluded.some((x) => el.contains(x)) || (ignore && el.querySelector(ignore));
    if (!inside) return textOf(el);
    return [...el.childNodes]
      .map((n) => (n.nodeType === 3 ? n.textContent.trim() : n.nodeType === 1 ? textWithout(n, excluded, ignore) : ''))
      .filter((t) => t.trim()).join('\n');
  }

  function byTurnSelector(root, sel) {
    return outermost(all(root, sel.turn)).map((el) => ({
      role: sel.roleAttr ? el.getAttribute(sel.roleAttr) : (el.matches(sel.userTurn) ? 'user' : 'assistant'),
      text: clean(textOf(el)),
    }));
  }

  function byStructure(root, sel) {
    const users = outermost(all(root, sel.userAnchor)).filter(texty);
    if (!users.length) return [];
    let list = users[0].parentElement;
    if (users.length > 1) {
      while (list && !users.every((u) => list.contains(u))) list = list.parentElement;
    } else {
      while (list && list.parentElement && list.children.length && [...list.children].filter(texty).length < 2) list = list.parentElement;
    }
    if (!list) return [];
    const turns = [];
    for (const child of list.children) {
      if (!texty(child) || child.matches(SKIP) || (sel.composer && child.querySelector(sel.composer))) continue;
      const mine = users.filter((u) => child.contains(u));
      for (const u of mine) turns.push({ role: 'user', text: clean(textOf(u)) });
      const rest = clean(textWithout(child, mine, sel.ignore));
      if (rest) turns.push({ role: 'assistant', text: rest });
    }
    return turns.filter((t) => t.text);
  }

  globalThis.__aishellExtract = (sel, root = document) => {
    const turns = byTurnSelector(root, sel).filter((t) => t.text);
    if (turns.length) return { strategy: 'turn', turns };
    const structural = byStructure(root, sel);
    return {
      strategy: structural.length ? 'structure' : 'none',
      turns: structural,
      probe: { turns: all(root, sel.turn).length, anchors: all(root, sel.userAnchor).length },
    };
  };
})();
