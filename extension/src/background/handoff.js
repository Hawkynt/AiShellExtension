// Temporary chat -> permanent chat, and Markdown export (spec §8).
import { api, waitLoaded } from './platform.js';
import { providerFor } from '../domain/providers.js';
import { normalizeTurns, toMarkdown, handoffPrompt, exportFileName } from '../domain/transcript.js';

// Runs in the new chat page: waits for the composer, pastes the prompt (and file), sends it.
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
  if (prompt.file) {
    const dt = new DataTransfer();
    dt.items.add(new File([prompt.file.content], prompt.file.name, { type: 'text/markdown' }));
    paste(dt);
    await sleep(1500);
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
  }, prompt.file ? 90000 : 20000);
  if (!send) return { error: 'the send button never became ready' };
  send.click();
  return { ok: true };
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

export async function makePermanent(tabId) {
  const tab = await api.tabs.get(tabId);
  const { provider, turns } = await readTranscript(tab);
  const prompt = handoffPrompt(turns, { provider: provider.name });
  const fresh = await api.tabs.create({ url: provider.newChatUrl, index: tab.index + 1, windowId: tab.windowId, active: true });
  await waitLoaded(fresh.id);
  const [r] = await api.scripting.executeScript({ target: { tabId: fresh.id }, func: pasteAndSend, args: [provider.selectors, prompt] });
  const result = r?.result ?? { error: 'no answer from the new chat' };
  if (result.error) throw new Error(`${result.error}. The transcript is still in the temporary chat; try "Save chat as Markdown".`);
  return { ok: true, turns: turns.length };
}

export async function saveMarkdown(tabId) {
  const tab = await api.tabs.get(tabId);
  const { provider, turns } = await readTranscript(tab);
  const md = toMarkdown(turns, { provider: provider.name });
  const url = typeof URL.createObjectURL === 'function'
    ? URL.createObjectURL(new Blob([md], { type: 'text/markdown' }))
    : `data:text/markdown;charset=utf-8,${encodeURIComponent(md)}`;
  await api.downloads.download({ url, filename: exportFileName(provider.id), saveAs: true });
  return { ok: true, turns: turns.length };
}
