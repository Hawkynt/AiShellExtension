// Talks with online AIs and the reader (spec §11): storage, service tabs and asking.
import { api, sleep, waitLoaded, ownerWindowId } from './platform.js';
import { SERVICES, startUrl, onService, readerUrl, readerTarget, READER_REFUSAL, parseReader, firstPromptMax } from '../domain/services.js';
import { newTalk, withTurn, placeAnswer, summary, talkMarkdown, contextPrompt, page, aboutPrompt, readerPage } from '../domain/talks.js';
import { ASK_WAIT } from '../domain/commands.js';
import { startJob, jobDone } from './jobs.js';
import { logInTab } from './executor.js';

const ANSWER_TIMEOUT = 5 * 60 * 1000;
const IDLE_CLOSE = 15 * 60 * 1000;
const key = (id) => `talk:${id}`;
const asking = new Set(); // talk ids waiting for their service

function notify(id) {
  api.runtime.sendMessage({ type: 'talkChanged', id, asking: asking.has(id) }).catch(() => {}); // no talk window open
}

async function index() {
  const { talks = [] } = await api.storage.local.get('talks');
  return talks;
}

export async function getTalk(id) {
  const got = await api.storage.local.get(key(id));
  return got[key(id)] || null;
}

async function putTalk(talk) {
  const rest = (await index()).filter((t) => t.id !== talk.id);
  await api.storage.local.set({ [key(talk.id)]: talk, talks: [summary(talk), ...rest].sort((a, b) => b.updated - a.updated) });
  notify(talk.id);
}

export async function listTalks(offset = 0) {
  return page(await index(), offset);
}

export async function talkText(id) {
  const t = await getTalk(id);
  if (!t) throw new Error(`unknown talk ${id}`);
  return { id: t.id, service: t.service, title: t.title, url: t.url, markdown: talkMarkdown(t) };
}

// ---------------------------------------------------------------------------------------------------
// Service tabs

async function tabs() {
  const { talkTabs = {} } = await api.storage.session.get('talkTabs');
  return talkTabs;
}

async function setTab(id, entry) {
  const all = await tabs();
  if (entry) all[id] = entry; else delete all[id];
  await api.storage.session.set({ talkTabs: all });
}

async function liveTab(talk) {
  const entry = (await tabs())[talk.id];
  if (!entry) return null;
  try {
    const tab = await api.tabs.get(entry.tab);
    return onService(SERVICES[talk.service], tab.url) ? tab : null;
  } catch { return null; }
}

async function openTab(url) {
  const win = await ownerWindowId();
  const [front] = win === null ? [] : await api.tabs.query({ windowId: win, active: true });
  const tab = await api.tabs.create({ url, active: false, ...(win === null ? {} : { windowId: win }), ...(front ? { index: front.index + 1 } : {}) });
  await sleep(100);
  await waitLoaded(tab.id);
  return tab;
}

/** Brings a talk's service tab to the front. */
export async function showTab(id) {
  const talk = await getTalk(id);
  const tab = talk && await liveTab(talk);
  if (!tab) return { error: 'the talk has no open tab' };
  await api.tabs.update(tab.id, { active: true });
  await api.windows.update(tab.windowId, { focused: true });
  return { ok: true };
}

/** Closes service tabs left alone for 15 minutes (spec §11). */
export async function closeIdleTabs(now = Date.now()) {
  for (const [id, entry] of Object.entries(await tabs())) {
    if (asking.has(id) || now - entry.used < IDLE_CLOSE) continue;
    await api.tabs.remove(entry.tab).catch(() => {});
    await setTab(id, null);
  }
}

export async function deleteTalk(id) {
  const entry = (await tabs())[id];
  if (entry) { await api.tabs.remove(entry.tab).catch(() => {}); await setTab(id, null); }
  await api.storage.local.remove(key(id));
  await api.storage.local.set({ talks: (await index()).filter((t) => t.id !== id) });
  notify(id);
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------------
// Asking

const SCRIPTS = ['src/page/markdownify.js', 'src/page/service.js', 'src/page/visuals.js'];

// A page call that cannot hang the ask: a document that navigates away may never answer.
async function run(tabId, func, ...args) {
  const call = api.scripting.executeScript({ target: { tabId }, func, args });
  const [r] = await Promise.race([call, sleep(70000).then(() => [{ error: 'the page did not answer' }])]); // longer than send's own waits
  if (r?.error) return { error: `the page script failed: ${r.error.message || r.error}` }; // Firefox reports a throw here
  return r?.result ?? { error: 'no answer from the page' };
}

/** A web page through the reader. */
export async function readPage(url) {
  const r = await fetch(readerUrl(url), { headers: { 'X-Return-Format': 'markdown' } });
  if (!r.ok) throw new Error(`reader: HTTP ${r.status}`);
  return parseReader(await r.text(), url);
}

/** The talk an ask goes to: the named one, or a new one with the service. */
export async function openTalk({ service, talk: id }) {
  const talk = id ? await getTalk(id) : newTalk(service, { id: crypto.randomUUID().slice(0, 8) });
  if (!talk) throw new Error(`unknown talk ${id}`);
  if (asking.has(talk.id)) throw new Error(`the talk is still waiting for ${SERVICES[talk.service].name}`);
  return talk;
}

async function askService(talk, prompt, progress, { context = true } = {}) {
  const service = SERVICES[talk.service];
  const sel = service.selectors;
  let tab = await liveTab(talk);
  let viaUrl = false;
  let fresh = false;
  let text = prompt;
  if (!tab) {
    fresh = true;
    text = context ? contextPrompt(talk, prompt, firstPromptMax(service)) : prompt;
    if (service.promptParam && text.length > firstPromptMax(service)) throw new Error(`the prompt is too long for a first message to ${service.name} (${text.length} of ${firstPromptMax(service)} characters)`);
    progress(`opening ${service.name}`);
    tab = await openTab(startUrl(service, text));
    viaUrl = !!service.promptParam;
  }
  await setTab(talk.id, { tab: tab.id, used: Date.now() });
  await logInTab(tab.id, `Talk: asking ${service.name} — ${prompt.length > 70 ? `${prompt.slice(0, 67)}…` : prompt}`);
  await api.scripting.executeScript({ target: { tabId: tab.id }, files: SCRIPTS });
  let before = 0;
  if (!viaUrl) {
    if (fresh && sel.temporary) await run(tab.id, (s) => globalThis.__aishellService.start(s), sel);
    const sent = await run(tab.id, (s, t) => globalThis.__aishellService.send(s, t), sel, text);
    if (sent.error) throw new Error(sent.error);
    before = sent.before;
  }
  progress(`${service.name} is answering`);
  await awaitAnswer(tab.id, service, before);
  const answer = await run(tab.id, (s) => globalThis.__aishellService.answer(s), sel);
  if (answer.error && answer.error !== 'no answer') throw new Error(answer.error);
  if (!answer.markdown) throw new Error(`${service.name} answered nothing readable`);
  progress('collecting pictures');
  const vis = await run(tab.id, () => globalThis.__aishellVisuals.collect('[data-aishell-answer]', { scroll: false }));
  const items = (vis.items || []).filter((v) => v.png && v.tag !== 'img').map((v) => ({ b64: v.png.slice(v.png.indexOf(',') + 1), before: v.before }));
  await setTab(talk.id, { tab: tab.id, used: Date.now() });
  return { markdown: answer.markdown, items, url: (await api.tabs.get(tab.id)).url };
}

/**
 * Waits until a new answer is there, the service is not busy and the answer's text has not changed for
 * 2.5 s (spec §11), looking at the page every 0.7 s; a page that navigated gets the scripts again.
 */
async function awaitAnswer(tabId, service, before) {
  const start = Date.now();
  let last = null;
  let since = Date.now();
  while (Date.now() - start < ANSWER_TIMEOUT) {
    await sleep(700);
    const p = await run(tabId, (s, b) => globalThis.__aishellService?.probe(s, b) ?? { error: 'gone' }, service.selectors, before);
    if (p.error) {
      if (p.error === 'gone') await api.scripting.executeScript({ target: { tabId }, files: SCRIPTS }).catch(() => {});
      continue;
    }
    if (p.count <= before && Date.now() - start > 30000 && !p.composer) {
      throw new Error(`${service.name} shows no conversation in its tab (a sign-in, consent or captcha page?); open it with Show tab`);
    }
    if (p.busy || !p.text || p.text !== last) { last = p.text; since = Date.now(); continue; }
    if (Date.now() - since >= 2500) return;
  }
  throw new Error(`no answer from ${service.name} within 5 minutes`);
}

/** Sends the prompt to the talk's service and stores both turns; answers { talk, answer, visuals }. */
export async function askTalk(talk, prompt, progress = () => {}, { shown, was } = {}) {
  let target = null;
  if (SERVICES[talk.service].reader) {
    target = readerTarget(prompt, talk.url);
    if (!target) throw new Error(READER_REFUSAL);
    if (!prompt.trim()) prompt = target;
  }
  asking.add(talk.id);
  const keepAlive = setInterval(() => api.runtime.getPlatformInfo(), 20000); // an answer can outlast the idle timeout
  let current = withTurn({ ...talk, error: undefined }, 'user', shown ?? prompt);
  await putTalk(current);
  try {
    let markdown;
    let items = [];
    let url = current.url;
    if (SERVICES[talk.service].reader) {
      progress('reading the page');
      const page = await readPage(target);
      markdown = page.title ? `# ${page.title}\n\n${page.markdown}` : page.markdown;
      url = page.url;
    } else {
      ({ markdown, items, url } = await askService(talk, prompt, progress, { context: shown === undefined })); // the talk before this prompt, for the context
    }
    const placed = placeAnswer(current, markdown, items);
    current = { ...withTurn(current, 'assistant', placed.text, { visuals: placed.visuals, url }), visuals: placed.count };
    asking.delete(talk.id);
    await putTalk(current);
    return { talk: current.id, answer: placed.text, visuals: placed.visuals.length };
  } catch (e) {
    asking.delete(talk.id);
    await putTalk({ ...current, ...(was ? { service: was } : {}), error: String(e.message || e) }); // a failed switch stays a reader talk
    throw e;
  } finally { clearInterval(keepAlive); }
}

export const isAsking = (id) => asking.has(id);

/** Starts an ask as a job; answers { talk, job }. */
export async function startAsk(cmd) {
  const talk = await openTalk(cmd);
  const job = startJob('ask', (progress) => askTalk(talk, cmd.prompt, progress, { shown: cmd.shown }));
  return { talk: talk.id, job };
}

/** Goes on with an AI in a reader talk, about the page it read last (spec §11); answers { talk, job }. */
export async function startAskAbout({ talk: id, service, prompt }) {
  const reader = await getTalk(id);
  const page = reader && readerPage(reader);
  if (!page) throw new Error('read a page first');
  const s = SERVICES[service];
  if (!s || s.reader) throw new Error(`unknown AI ${service}`);
  if (asking.has(reader.id)) throw new Error('the talk is still reading');
  const { send, shown } = aboutPrompt(page, prompt.trim(), firstPromptMax(s), { withPage: !s.promptParam });
  const talk = { ...reader, service };
  const job = startJob('ask', (progress) => askTalk(talk, send, progress, { shown, was: reader.service }));
  return { talk: talk.id, job };
}

/** The ask command (spec §5): the answer when it comes within wait, else the job to read it from. */
export async function askCommand(cmd) {
  const { talk, job } = await startAsk(cmd);
  const r = await Promise.race([jobDone(job), sleep(cmd.wait ?? ASK_WAIT).then(() => null)]);
  if (!r) return { ok: true, value: { talk, job } };
  return r.error ? { error: r.error } : { ok: true, value: r };
}
