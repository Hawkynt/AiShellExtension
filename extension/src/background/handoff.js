// Temporary chat -> permanent chat, and Markdown export (spec §8).
import { api, waitLoaded, settings } from './platform.js';
import { providerFor } from '../domain/providers.js';
import { normalizeTurns, toMarkdown, exportFileName } from '../domain/transcript.js';
import { conversationIdFromUrl, planHandoff, markMissing, planReplay } from '../domain/chatgpt.js';
import { stepsFromTurns, replayMessage } from '../domain/replay.js';
import { setBadge } from './port.js';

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
  const answers = () => sel.answer.split(',').reduce((n, x) => n + document.querySelectorAll(x.trim()).length, 0);
  const before = answers();
  send.click();
  return { ok: true, before };
}

// Runs in the new chat page: waits until the provider has answered (a new answer, no stop control for 2 s).
async function awaitReply(sel, before, timeout) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const any = (list) => list.split(',').some((x) => document.querySelector(x.trim()));
  const answers = () => sel.answer.split(',').reduce((n, x) => n + document.querySelectorAll(x.trim()).length, 0);
  let quietSince = null;
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(500)) {
    if (any(sel.stop) || answers() <= before) { quietSince = null; continue; }
    quietSince ??= Date.now();
    if (Date.now() - quietSince >= 2000) return { ok: true };
  }
  return { error: 'no reply within 5 minutes' };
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

// Replay steps from ChatGPT's own data, with the files they need. Throws when unreadable.
async function readRichSteps(tab) {
  const id = conversationIdFromUrl(tab.url);
  if (!id) throw new Error('the chat has no conversation id in its address yet');
  await api.scripting.executeScript({ target: { tabId: tab.id }, files: ['src/page/chatgpt-api.js'] });
  const conv = await inTab(tab.id, (cid) => globalThis.__aishellChatGPT.conversation(cid), id);
  if (!conv?.ok) throw new Error(conv?.error || 'no answer');
  const { steps, assets } = planReplay(conv.value);
  if (!steps.length) throw new Error('the conversation data holds no messages');
  const files = [];
  const missing = [];
  for (const asset of assets) {
    const r = await inTab(tab.id, (a, cid) => globalThis.__aishellChatGPT.download(a, cid), asset, id);
    if (r?.ok) files.push({ name: asset.name, image: asset.image, type: r.type, b64: r.b64 });
    else missing.push(asset.name);
  }
  return { steps, files, missing };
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

async function readSteps(tab) {
  const provider = providerFor(tab.url);
  if (provider?.id === 'chatgpt') {
    try {
      return { provider, ...(await readRichSteps(tab)), notice: null };
    } catch (e) {
      const { turns } = await readTranscript(tab);
      return { provider, steps: stepsFromTurns(turns), files: [], missing: [], notice: `Replayed the text only; images and files could not be read (${e.message || e}).` };
    }
  }
  const { turns } = await readTranscript(tab);
  return { provider, steps: stepsFromTurns(turns), files: [], missing: [], notice: null };
}

const REPLY_TIMEOUT = 5 * 60 * 1000;

export async function makePermanent(tabId) {
  const tab = await api.tabs.get(tabId);
  const { provider, steps, files, missing, notice } = await readSteps(tab);
  const fresh = await api.tabs.create({ url: provider.newChatUrl, index: tab.index + 1, windowId: tab.windowId, active: true });
  await waitLoaded(fresh.id);
  try {
    for (let i = 0; i < steps.length; i++) {
      const n = i + 1;
      await api.action.setBadgeText({ text: `${n}/${steps.length}` });
      await api.action.setBadgeBackgroundColor({ color: '#e8833a' });
      const message = replayMessage(steps[i], { n, total: steps.length, files, missing });
      const [sent] = await api.scripting.executeScript({ target: { tabId: fresh.id }, func: pasteAndSend, args: [provider.selectors, message] });
      const s = sent?.result ?? { error: 'no answer from the new chat' };
      if (s.error) throw new Error(`Replay stopped at step ${n} of ${steps.length}: ${s.error}. The steps before it stay in the new chat.`);
      const [reply] = await api.scripting.executeScript({ target: { tabId: fresh.id }, func: awaitReply, args: [provider.selectors, s.before, REPLY_TIMEOUT] });
      const r = reply?.result ?? { error: 'the new chat stopped answering' };
      if (r.error) throw new Error(`Replay stopped at step ${n} of ${steps.length}: ${r.error}. The steps before it stay in the new chat.`);
    }
  } finally {
    await setBadge((await settings()).portEnabled ? 'waiting' : 'off');
  }
  const lost = missing.length ? `These files could not be copied: ${missing.join(', ')}.` : null;
  return { ok: true, steps: steps.length, files: files.length, notice: [notice, lost].filter(Boolean).join(' ') || null };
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
