// The step log panel (spec §5.1): what the agent does, and the owner's way to answer — move it, fold it, pause the
// agent, write to it. Classic script; injecting it twice is harmless. It sits in a closed shadow root and takes
// only trusted events, so the page can neither read it nor write or click in the owner's name.
(() => {
  if (globalThis.__aishellPanel) return;
  const api = globalThis.browser ?? globalThis.chrome;
  const MARGIN = 12;
  const FONT = '12px/1.45 ui-monospace,monospace';
  const ACCENT = '#E8833A';
  const clamp = (v, max) => Math.min(Math.max(v, 0), Math.max(max, 0));

  /** Keeps a position as the distance to the nearer edges, so that it survives a window of another size. */
  function anchor(box, win) {
    const right = win.width - box.left - box.width;
    const bottom = win.height - box.top - box.height;
    return { h: box.left < right ? 'left' : 'right', x: Math.round(Math.min(box.left, right)), v: box.top < bottom ? 'top' : 'bottom', y: Math.round(Math.min(box.top, bottom)) };
  }

  /** The place's distances, corrected so that the whole panel stays in the window. */
  function fit(place, size, win) {
    const ok = place && ['left', 'right'].includes(place.h) && ['top', 'bottom'].includes(place.v) && Number.isFinite(place.x) && Number.isFinite(place.y);
    const p = ok ? place : { h: 'right', x: MARGIN, v: 'bottom', y: MARGIN };
    return { h: p.h, x: clamp(p.x, win.width - size.width), v: p.v, y: clamp(p.y, win.height - size.height) };
  }

  const el = (tag, css, text) => {
    const e = document.createElement(tag);
    e.style.cssText = `all:initial;display:block;box-sizing:border-box;color:#fff;font:${FONT};${css}`;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const send = (msg) => { try { return Promise.resolve(api.runtime.sendMessage(msg)).catch(() => null); } catch { return Promise.resolve(null); } };
  const win = () => ({ width: document.documentElement.clientWidth || window.innerWidth, height: window.innerHeight });

  let ui = null;
  let place = null;
  let folded = false;
  let view = {};
  let lastKey = 0;

  function settle() {
    if (!ui) return;
    const r = ui.host.getBoundingClientRect();
    const p = fit(place, r, win());
    Object.assign(ui.host.style, { left: 'auto', right: 'auto', top: 'auto', bottom: 'auto', [p.h]: `${p.x}px`, [p.v]: `${p.y}px` });
  }

  function button(text, title, act) {
    const b = el('button', 'cursor:pointer;flex:none;padding:1px 8px;border-radius:5px;background:#33435a;text-align:center', text);
    b.type = 'button';
    b.title = title;
    b.addEventListener('click', (e) => { if (e.isTrusted) act(); });
    return b;
  }

  function movable(handle, host) {
    let from = null;
    handle.addEventListener('pointerdown', (e) => {
      if (!e.isTrusted || e.button !== 0 || e.target.tagName === 'BUTTON') return;
      const r = host.getBoundingClientRect();
      from = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      handle.setPointerCapture(e.pointerId);
      handle.style.cursor = 'grabbing';
      e.preventDefault();
    });
    handle.addEventListener('pointermove', (e) => {
      if (!from || !e.isTrusted) return;
      const r = host.getBoundingClientRect();
      const w = win();
      const left = clamp(e.clientX - from.dx, w.width - r.width);
      const top = clamp(e.clientY - from.dy, w.height - r.height);
      place = anchor({ left, top, width: r.width, height: r.height }, w);
      settle();
    });
    const drop = () => {
      if (!from) return;
      from = null;
      handle.style.cursor = 'grab';
      api.storage.local.set({ panelPlace: place });
    };
    handle.addEventListener('pointerup', drop);
    handle.addEventListener('pointercancel', drop);
  }

  function submit() {
    const text = ui.input.value.trim();
    if (!text) return;
    ui.input.value = '';
    lastKey = 0;
    send({ type: 'ownerSay', text }).then((r) => {
      if (r?.ok) return;
      if (!ui.input.value) ui.input.value = text;
      ui.state.textContent = 'Not sent: the extension did not answer. Reload the page and try again.';
    });
  }

  function build() {
    const host = document.createElement('div');
    host.id = 'aishell-step-log';
    host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;width:min(380px,calc(100vw - 8px));opacity:.96';
    const root = host.attachShadow({ mode: 'closed' });
    const box = el('div', 'background:#1F2A3A;border-radius:8px;box-shadow:0 4px 18px rgba(0,0,0,.35);overflow:hidden');
    const head = el('div', 'display:flex;align-items:center;gap:6px;padding:7px 8px 7px 12px;cursor:grab;user-select:none;touch-action:none;background:#18212e');
    const title = el('div', `flex:1;min-width:0;cursor:inherit;color:${ACCENT};font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap`);
    head.title = 'Drag to move';
    const pause = button('', '', () => send({ type: 'ownerPause', on: !view.paused }));
    const fold = button('', '', () => { folded = !folded; api.storage.local.set({ panelFolded: folded }); show(); });
    head.append(title, pause, fold);
    const body = el('div', 'padding:8px 12px 10px');
    const list = el('div', 'max-height:30vh;overflow:auto;overscroll-behavior:contain');
    const input = el('textarea', 'width:100%;height:46px;margin-top:8px;padding:5px 7px;resize:none;border-radius:5px;background:#fff;color:#111;white-space:pre-wrap;cursor:text');
    input.placeholder = 'Write to the agent… (Enter sends)';
    input.setAttribute('aria-label', 'Write to the agent');
    const foot = el('div', 'display:flex;align-items:center;gap:8px;margin-top:6px');
    const state = el('div', 'flex:1;color:#9fb3c8;font-size:11px');
    foot.append(state, button('Send', 'Give this text to the agent', submit));
    body.append(list, input, foot);
    box.append(head, body);
    root.append(box);
    input.addEventListener('keydown', (e) => {
      if (!e.isTrusted) { e.preventDefault(); return; }
      lastKey = Date.now();
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
    });
    input.addEventListener('input', () => send({ type: 'ownerDraft', text: input.value }));
    // the page's own shortcuts do not react to what the owner types here
    for (const type of ['keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'paste', 'focusin']) box.addEventListener(type, (e) => e.stopPropagation());
    movable(head, host);
    document.documentElement.appendChild(host);
    ui = { host, title, pause, fold, body, list, input, state, root };
  }

  function stateText() {
    if (view.unread) return view.listening ? 'Sent…' : `${view.unread} unread: the agent gets it with its next step`;
    if (view.paused) return 'Paused: the agent can do nothing here until you resume';
    return view.listening ? 'The agent is waiting for you' : 'The agent reads your text with its next step';
  }

  function show() {
    ui.title.textContent = view.paused ? 'AI Shell · paused' : `${view.agent || 'an agent'} is steering`;
    ui.title.title = `AI Shell: ${view.agent || 'an agent'} acts in this tab. Drag to move`;
    ui.pause.textContent = view.paused ? '▶ Resume' : '❚❚ Pause';
    ui.pause.title = view.paused ? 'Let the agents go on' : 'Stop the agents in this browser';
    ui.pause.style.background = view.paused ? '#2E7D32' : '#33435a';
    ui.fold.textContent = folded ? '▢' : '–';
    ui.fold.title = folded ? 'Unfold' : 'Fold to the title bar';
    ui.body.style.display = folded ? 'none' : 'block';
    ui.state.textContent = stateText();
    ui.state.style.color = view.listening || view.paused ? ACCENT : '#9fb3c8';
    ui.list.scrollTop = ui.list.scrollHeight;
    settle();
  }

  async function render(log, next) {
    view = next ?? view;
    if (!ui || !document.documentElement.contains(ui.host)) {
      const text = ui?.input.value;
      build();
      ui.input.value = text || view.draft || '';
      show();
      try {
        const s = await api.storage.local.get(['panelPlace', 'panelFolded']);
        place = s.panelPlace ?? place;
        folded = !!s.panelFolded;
      } catch { /* the default place */ }
    }
    ui.list.replaceChildren(...log.slice(-18).map((l) => {
      const row = el('div', `margin:0 0 2px;white-space:normal;overflow-wrap:anywhere;${l.owner ? `border-left:3px solid ${ACCENT};padding-left:6px` : ''}`);
      const time = el('span', 'display:inline;color:#9fb3c8', l.t);
      row.append(time, ` ${l.owner ? 'You: ' : ''}${l.text}`);
      return row;
    }));
    show();
  }

  /** Waits (at most `max` ms) while the owner is typing, so that an agent's focus does not catch their keys. */
  async function ownerQuiet(max = 5000) {
    const end = Date.now() + max;
    while (Date.now() - lastKey < 1500 && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  }

  /** Whether the owner's cursor is in the panel, and giving it back after an agent's step. */
  const focused = () => !!ui && ui.root.activeElement === ui.input;
  const refocus = () => ui?.input.focus({ preventScroll: true });

  window.addEventListener('resize', settle);
  globalThis.__aishellPanel = { render, ownerQuiet, focused, refocus, anchor, fit };
})();
