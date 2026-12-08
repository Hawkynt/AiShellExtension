// Temporary chat -> permanent chat, and Markdown export (spec §8).
import { api, waitLoaded } from './platform.js';
import { providerFor, historyKey } from '../domain/providers.js';
import { normalizeTurns, toMarkdown, handoffPrompt, exportFileName } from '../domain/transcript.js';
import { conversationIdFromUrl, planHandoff, markMissing } from '../domain/chatgpt.js';

// Runs in the new chat page: waits for the composer, pastes the files and the prompt, sends it.
async function pasteAndSend(sel, prompt) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(250); } return null; };
  const first = (list) => list.split(',').map((x) => x.trim()).map((x) => document.querySelector(x)).find(Boolean) || null;
  const composer = await until(() => first(sel.composer), 30000);
  if (!composer) return { error: 'composer not found' };
  await sleep(800); // the editor wires its handlers after it appears
  composer.focus();
  const content = () => ('value' in composer ? composer.value : composer.innerText) || '';
  const paste = (dt) => composer.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  const bytes = (b64) => { const s = atob(b64); const out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); return out; };
  if (prompt.files.length) {
    const dt = new DataTransfer();
    for (const f of prompt.files) dt.items.add(new File([f.content ?? bytes(f.b64)], f.name, { type: f.type || 'application/octet-stream' }));
    paste(dt);
    await sleep(1500 + 300 * prompt.files.length);
  }
  const dt = new DataTransfer();
  dt.setData('text/plain', prompt.text);
  paste(dt);
  await sleep(600);
  if (!content().trim()) {
    if ('value' in composer) {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(composer), 'value').set.call(composer, prompt.text);
      composer.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      document.execCommand('insertText', false, prompt.text);
    }
    await sleep(400);
  }
  if (!content().trim()) return { error: 'could not enter the text into the composer' };
  const send = await until(() => {
    const b = first(sel.send);
    return b && !b.disabled && b.getAttribute('aria-disabled') !== 'true' ? b : null;
  }, 20000 + 30000 * prompt.files.length); // uploads must finish before ChatGPT enables Send
  if (!send) return { error: 'the send button never became ready' };
  send.click();
  return { ok: true };
}

async function inTab(tabId, func, ...args) {
  const [r] = await api.scripting.executeScript({ target: { tabId }, func, args });
  return r?.result;
}

// ChatGPT's own conversation data with every image and file (spec §8, rich handoff). Throws when unreadable.
async function readRich(tab, { files = true } = {}) {
  const id = conversationIdFromUrl(tab.url);
  if (!id) throw new Error('the chat has no conversation id in its address yet');
  await api.scripting.executeScript({ target: { tabId: tab.id }, files: ['src/page/chatgpt-api.js'] });
  const conv = await inTab(tab.id, (cid) => globalThis.__aishellChatGPT.conversation(cid), id);
  if (!conv?.ok) throw new Error(conv?.error || 'no answer');
  const plan = planHandoff(conv.value);
  if (!plan.turns.length) throw new Error('the conversation data holds no messages');
  const attachments = [];
  const missing = [];
  for (const asset of files ? plan.assets : []) {
    const r = await inTab(tab.id, (a, cid) => globalThis.__aishellChatGPT.download(a, cid), asset, id);
    if (r?.ok) attachments.push({ name: asset.name, image: asset.image, type: r.type, b64: r.b64 });
    else missing.push(asset.name);
  }
  return { turns: markMissing(plan.turns, missing), attachments, missing };
}

async function readTranscript(tab) {
  const provider = providerFor(tab.url);
  if (!provider) throw new Error('This tab is not a ChatGPT or Claude chat.');
  await api.scripting.executeScript({ target: { tabId: tab.id }, files: ['src/page/extract.js'] });
  const [r] = await api.scripting.executeScript({
    target: { tabId: tab.id }, args: [provider.selectors], func: (sel) => globalThis.__aishellExtract(sel),
  });
  const found = r?.result ?? { turns: [], probe: { turns: 0, anchors: 0 } };
  const turns = normalizeTurns(found.turns);
  if (!turns.length) {
    const p = found.probe || {};
    throw new Error(`No messages found in this chat (turn markers: ${p.turns ?? '?'}, own-message markers: ${p.anchors ?? '?'}). The page layout may have changed.`);
  }
  return { provider, turns };
}

// The richest transcript available: ChatGPT's data with files, else what the screen shows.
async function readBest(tab, options) {
  const provider = providerFor(tab.url);
  if (provider?.id === 'chatgpt') {
    try {
      return { provider, ...(await readRich(tab, options)), notice: null };
    } catch (e) {
      const { turns } = await readTranscript(tab);
      return { provider, turns, attachments: [], missing: [], notice: `Copied the text only; images and files could not be read (${e.message || e}).` };
    }
  }
  return { provider, ...(await readTranscript(tab)), attachments: [], missing: [], notice: null };
}

// The old chat as rendered, for the restored view; null when it cannot be taken.
async function takeSnapshot(tab, provider, report) {
  try {
    await api.scripting.executeScript({ target: { tabId: tab.id }, files: ['src/page/thread.js', 'src/page/snapshot.js'] });
    const r = await inTab(tab.id, (sel) => globalThis.__aishellSnapshot(sel), provider.selectors);
    report.snapshot = r?.ok ? { ok: true, bytes: r.html.length, images: r.images, failed: r.failed } : { ok: false, error: r?.error ?? 'no result' };
    return r?.ok ? r : null;
  } catch (e) {
    report.snapshot = { ok: false, error: String(e.message || e) };
    return null;
  }
}

async function waitForChat(tabId, timeout = 60000) {
  for (const end = Date.now() + timeout; Date.now() < end;) {
    let tab;
    try { tab = await api.tabs.get(tabId); } catch { return null; }
    const key = historyKey(tab.url || '');
    if (key) return key;
    await new Promise((r) => setTimeout(r, 500));
  }
  return null;
}

export async function makePermanent(tabId) {
  const tab = await api.tabs.get(tabId);
  const { provider, turns, attachments, missing, notice } = await readBest(tab);
  const report = { at: new Date().toISOString(), from: tab.url, files: attachments.length, missing };
  const snapshot = await takeSnapshot(tab, provider, report);
  const prompt = handoffPrompt(turns, { provider: provider.name, attachments, missing });
  const fresh = await api.tabs.create({ url: provider.newChatUrl, index: tab.index + 1, windowId: tab.windowId, active: true });
  if (snapshot) {
    try {
      await api.storage.local.set({ [`pending:${fresh.id}`]: { html: snapshot.html, title: tab.title, savedAt: Date.now(),
        files: attachments.map(({ name, type, b64, image }) => ({ name, type, b64, image })) } });
      report.pending = true;
    } catch (e) {
      report.pending = false;
      report.storeError = String(e.message || e);
    }
  }
  await waitLoaded(fresh.id);
  const [r] = await api.scripting.executeScript({ target: { tabId: fresh.id }, func: pasteAndSend, args: [provider.selectors, prompt] });
  const result = r?.result ?? { error: 'no answer from the new chat' };
  report.sent = result.error ? { ok: false, error: result.error } : { ok: true };
  await api.storage.session.set({ lastHandoff: report });
  if (result.error) throw new Error(`${result.error}. The transcript is still in the temporary chat; try "Save chat as Markdown".`);
  let restored = null;
  if (!snapshot) restored = 'The old chat could not be captured for display in the new one.';
  else if (!report.pending) restored = `The old chat could not be stored for display: ${report.storeError}.`;
  else {
    const key = await waitForChat(fresh.id);
    report.key = key;
    if (key) {
      report.stored = await claimPending(fresh.id, key);
      api.tabs.sendMessage(fresh.id, { type: 'aishell-history-updated' }).catch(() => {});
    } else {
      restored = 'The new chat got no address in time; the old chat will appear once it has one.';
    }
  }
  report.notice = [notice, restored].filter(Boolean).join(' ') || null;
  await api.storage.session.set({ lastHandoff: report });
  const lost = missing.length ? `These files could not be copied: ${missing.join(', ')}.` : null;
  return { ok: true, turns: turns.length, files: attachments.length, notice: [notice, lost, restored].filter(Boolean).join(' ') || null };
}

export async function saveMarkdown(tabId) {
  const tab = await api.tabs.get(tabId);
  const { provider, turns, notice } = await readBest(tab, { files: false });
  const md = toMarkdown(turns, { provider: provider.name });
  const url = typeof URL.createObjectURL === 'function'
    ? URL.createObjectURL(new Blob([md], { type: 'text/markdown' }))
    : `data:text/markdown;charset=utf-8,${encodeURIComponent(md)}`;
  await api.downloads.download({ url, filename: exportFileName(provider.id), saveAs: true });
  return { ok: true, turns: turns.length, notice };
}

/** Moves the pending snapshot of a tab to the chat's history key; true when the chat has an entry now. */
export async function claimPending(tabId, key) {
  const pendingKey = `pending:${tabId}`;
  const got = await api.storage.local.get([pendingKey, key]);
  if (got[pendingKey]) {
    await api.storage.local.set({ [key]: got[pendingKey] });
    await api.storage.local.remove(pendingKey);
    return true;
  }
  return !!got[key];
}

export async function dropPending(tabId) {
  await api.storage.local.remove(`pending:${tabId}`);
}

/** The restored view of a chat, for the content script; null when it has none. */
export async function history(url, tabId) {
  const key = historyKey(url);
  if (!key) return null;
  if (tabId !== undefined) await claimPending(tabId, key);
  const entry = (await api.storage.local.get(key))[key];
  return entry ? { ...entry, key, selectors: providerFor(url).selectors } : null;
}

export async function hasHistory(url) {
  const key = historyKey(url);
  return !!key && Object.hasOwn(await api.storage.local.get(key), key);
}

export async function forgetHistory(url) {
  const key = historyKey(url);
  if (key) await api.storage.local.remove(key);
  return { ok: !!key };
}

/** Diagnostic state of the restored view in a tab (the `restored` command). */
export async function restoredStatus(tab) {
  const key = historyKey(tab.url || '');
  const stored = key ? (await api.storage.local.get(key))[key] : undefined;
  let script;
  try { script = await api.tabs.sendMessage(tab.id, { type: 'aishell-restore-ping' }); } catch (e) { script = { loaded: false, error: String(e.message || e) }; }
  const { lastHandoff = null } = await api.storage.session.get('lastHandoff');
  return {
    key,
    stored: stored ? { bytes: stored.html.length, files: (stored.files || []).length, savedAt: new Date(stored.savedAt).toISOString() } : null,
    script: script ?? { loaded: false },
    lastHandoff,
  };
}
