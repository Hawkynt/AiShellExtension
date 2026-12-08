// Restored view (spec §8): puts the snapshot of the old temporary chat back at the top of the new chat,
// only in this browser. Content script on the chat providers' sites; needs thread.js.
(() => {
  const ID = 'aishell-restored';
  const rt = (globalThis.browser ?? globalThis.chrome)?.runtime;
  if (globalThis.__aishellRestore?.alive()) return; // a copy from a reloaded extension is dead and replaced

  function blobUrl(file) {
    const s = atob(file.b64);
    const bytes = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
    return URL.createObjectURL(new Blob([bytes], { type: file.type || 'application/octet-stream' }));
  }

  function download(file) {
    const a = document.createElement('a');
    a.href = blobUrl(file);
    a.download = file.name;
    a.click();
  }

  function build(entry, doc) {
    const wrap = doc.createElement('div');
    wrap.id = ID;
    wrap.dataset.aishellRestored = '';
    wrap.dataset.key = entry.key;
    wrap.style.display = 'contents';

    const head = doc.createElement('div');
    head.style.cssText = 'display:flex;align-items:center;gap:10px;margin:12px auto;padding:8px 12px;max-width:48rem;width:100%;box-sizing:border-box;' +
      'border:1px dashed rgba(232,131,58,.7);border-radius:10px;font:13px/1.4 system-ui,sans-serif;color:inherit;opacity:.85';
    const label = doc.createElement('span');
    label.style.flex = '1';
    const when = new Date(entry.savedAt).toLocaleString();
    label.textContent = `↺ Earlier conversation, restored from a temporary chat on ${when} — shown only in this browser by AI Shell`;
    const toggle = doc.createElement('button');
    toggle.type = 'button';
    toggle.textContent = 'Hide';
    toggle.style.cssText = 'font:inherit;padding:2px 10px;border-radius:6px;border:1px solid rgba(127,127,127,.4);background:transparent;color:inherit;cursor:pointer';
    head.append(label, toggle);

    const body = doc.createElement('div');
    body.style.display = 'contents';
    body.innerHTML = entry.html;

    const bar = doc.createElement('div');
    const files = entry.files || [];
    if (files.length) {
      bar.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;margin:8px auto 16px;max-width:48rem;width:100%;box-sizing:border-box;font:12px system-ui,sans-serif';
      for (const f of files) {
        const a = doc.createElement('a');
        a.download = f.name;
        a.href = blobUrl(f);
        a.title = `Download ${f.name}`;
        a.style.cssText = 'display:flex;align-items:center;gap:6px;padding:4px 8px;border:1px solid rgba(127,127,127,.35);border-radius:8px;color:inherit;text-decoration:none';
        if (f.image) {
          const img = doc.createElement('img');
          img.src = a.href;
          img.alt = '';
          img.style.cssText = 'width:32px;height:32px;object-fit:cover;border-radius:4px';
          a.append(img);
        }
        a.append(doc.createTextNode(f.name));
        bar.append(a);
      }
      // file chips of the old chat download the file of the same name
      const byName = new Map(files.map((f) => [f.name, f]));
      for (const el of body.querySelectorAll('*')) {
        const f = el.children.length <= 3 && byName.get(el.textContent.trim());
        if (f && !el.closest('a[download]')) {
          el.style.cursor = 'pointer';
          el.title = `Download ${f.name}`;
          el.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); download(f); });
        }
      }
    }

    toggle.addEventListener('click', () => {
      const hidden = body.style.display === 'none';
      body.style.display = hidden ? 'contents' : 'none';
      bar.style.display = hidden ? (files.length ? 'flex' : '') : 'none';
      toggle.textContent = hidden ? 'Hide' : 'Show';
    });
    wrap.append(head, body, bar);
    return wrap;
  }

  /** Puts the view first in the conversation list; true when it is there. */
  function insert(entry, sel, doc = document) {
    const list = globalThis.__aishellThread(sel, doc);
    if (!list) return false;
    let view = doc.getElementById(ID);
    if (view && view.dataset.key !== entry.key) { view.remove(); view = null; }
    if (view && view.parentElement === list && list.firstElementChild === view) return true;
    if (!view) view = build(entry, doc);
    list.insertBefore(view, list.firstChild);
    return true;
  }

  globalThis.__aishellRestore = { insert, alive: () => { try { return !!rt?.id; } catch { return false; } } };
  if (!rt?.id) return; // loaded outside the extension (tests)

  let lastUrl = null;
  let entry = null;
  let asking = false;
  const state = { loaded: true, url: null, asked: 0, entry: false, inserted: false, error: null };
  async function tick() {
    if (location.href !== lastUrl && !asking) {
      asking = true;
      lastUrl = location.href;
      state.url = lastUrl;
      state.asked += 1;
      try { entry = await rt.sendMessage({ type: 'history', url: location.href }); state.error = null; } catch (e) { entry = null; state.error = String(e.message || e); }
      asking = false;
      if (!entry?.html) { entry = null; document.getElementById(ID)?.remove(); }
      state.entry = !!entry;
    }
    if (entry) {
      try { state.inserted = insert(entry, entry.selectors); } catch (e) { state.inserted = false; state.error = String(e.message || e); }
    }
  }
  rt.onMessage.addListener((m, _sender, sendResponse) => {
    if (m?.type === 'aishell-history-updated') lastUrl = null;
    if (m?.type === 'aishell-restore-ping') { sendResponse({ ...state }); return false; }
    return false;
  });
  const timer = setInterval(() => { if (!globalThis.__aishellRestore.alive()) clearInterval(timer); else tick(); }, 1000);
  tick();
})();
