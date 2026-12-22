// The export window (spec §8.1): chooses a format and options, exports the chat of the tab it was opened
// for, or several of the owner's ChatGPT chats.
import { providerFor } from '../domain/providers.js';
import { DIALECTS } from '../domain/dialects.js';
import { FORMATS, exportChat, listChats, exportMany, askPdfPermission, pdfAllowed } from './exporter.js';

const api = globalThis.browser ?? globalThis.chrome;
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const tabId = Number(params.get('tab'));
const jobId = params.get('job');
let tab = null;
let offset = 0;

const report = (text) => { $('progress').textContent = text; };
const format = () => document.querySelector('input[name="format"]:checked')?.value;

function busy(on) {
  for (const b of document.querySelectorAll('button')) b.disabled = on;
  if (!on) $('go-many').disabled = !document.querySelector('#chats input:checked');
}

async function run(job) {
  busy(true);
  $('notes').textContent = '';
  try {
    const r = await job();
    report(r.done);
    $('notes').textContent = (r.notes || []).join('\n');
  } catch (e) {
    report('');
    $('notes').textContent = e.message || String(e);
  } finally { busy(false); }
}

function showFormats(chatgpt) {
  for (const [id, f] of Object.entries(FORMATS)) {
    const label = document.createElement('label');
    const input = Object.assign(document.createElement('input'), { type: 'radio', name: 'format', value: id, checked: id === 'markdown', disabled: !!f.chatgpt && !chatgpt });
    label.append(input, ` ${f.label}`);
    if (input.disabled) { label.classList.add('off'); label.title = 'Needs ChatGPT’s conversation data'; }
    $('formats').append(label);
  }
  for (const [id, d] of Object.entries(DIALECTS)) $('dialect').append(new Option(d.label, id));
  const sync = () => {
    $('visuals-row').classList.toggle('off', !FORMATS[format()].files);
    $('dialect-row').hidden = format() !== 'markdown';
  };
  $('formats').onchange = sync;
  sync();
}

// PDF in Chromium needs a permission, asked for straight from the click (browsers want a user gesture).
const exporting = (job) => () => {
  const asked = format() === 'pdf' ? askPdfPermission() : Promise.resolve(true);
  run(async () => {
    if (!await asked) throw new Error('PDF export needs the permission to print the page; it was not given.');
    return job();
  });
};

async function loadChats() {
  const page = await listChats(tab, offset);
  for (const c of page.items) {
    const label = document.createElement('label');
    const input = Object.assign(document.createElement('input'), { type: 'checkbox', value: c.id });
    label.append(input, ` ${c.title}`);
    label.title = c.updated ? new Date(c.updated).toLocaleString() : '';
    $('chats').append(label);
  }
  offset += page.items.length;
  $('more').hidden = !(page.items.length && (page.total == null || offset < page.total));
  return { done: `${offset}${page.total != null ? ` of ${page.total}` : ''} chats shown.` };
}

function demoMode() { // opened outside the extension: deterministic data for the screenshots
  $('context').textContent = 'ChatGPT: Quarterly sales review';
  showFormats(true);
  $('many').hidden = false;
  for (const [title, on] of [['Quarterly sales review', true], ['Mermaid flow for the onboarding', true], ['Holiday plan Lisbon', false], ['Kodak RAW support', false]]) {
    const label = document.createElement('label');
    label.append(Object.assign(document.createElement('input'), { type: 'checkbox', checked: on }), ` ${title}`);
    $('chats').append(label);
  }
  $('go-many').disabled = false;
  report('Exported 14 turns, 3 rendered visual(s).');
}

// An agent's export job (spec §5): the background hands over the options, this window runs and closes.
async function runJob() {
  $('context').textContent = 'Exporting for an agent…';
  busy(true);
  const say = (text) => { report(text); api.runtime.sendMessage({ type: 'exportJobProgress', job: jobId, text }).catch(() => {}); };
  let result;
  try {
    const { spec, error } = await api.runtime.sendMessage({ type: 'exportJobSpec', job: jobId });
    if (error) throw new Error(error);
    tab = await api.tabs.get(tabId);
    if (spec.format === 'pdf' && !await pdfAllowed()) {
      throw new Error('PDF needs the permission to print, which the owner grants once by exporting a PDF from the AI Shell menu.');
    }
    const options = { visuals: spec.visuals, report: say, dialect: spec.dialect };
    result = spec.ids ? await exportMany(tab, spec.ids, spec.format, options)
      : await exportChat(tab, spec.format, { ...options, clipboard: false });
  } catch (e) {
    result = { error: e.message || String(e) };
  }
  await api.runtime.sendMessage({ type: 'exportJobDone', job: jobId, result });
}

(async () => {
  if (!api?.runtime?.id) { demoMode(); return; }
  if (jobId) { await runJob(); return; }
  try { tab = await api.tabs.get(tabId); } catch { tab = null; }
  const provider = tab && providerFor(tab.url);
  if (!provider) { $('context').textContent = 'Open a ChatGPT or Claude chat first.'; busy(true); return; }
  $('context').textContent = `${provider.name}: ${tab.title || tab.url}`;
  showFormats(provider.id === 'chatgpt');
  $('many').hidden = provider.id !== 'chatgpt';
  $('go').onclick = exporting(() => exportChat(tab, format(), { visuals: $('visuals').checked, report, dialect: $('dialect').value }));
  $('load').onclick = () => run(loadChats);
  $('more').onclick = () => run(loadChats);
  $('all').onchange = (e) => { for (const c of document.querySelectorAll('#chats input')) c.checked = e.target.checked; busy(false); };
  $('chats').onchange = () => busy(false);
  $('go-many').onclick = exporting(() => exportMany(tab, [...document.querySelectorAll('#chats input:checked')].map((c) => c.value), format(),
    { visuals: $('many-visuals').checked, report, dialect: $('dialect').value }));
})();
