// The toolbar menu: port switch, Ask AI, talks, chat handoff and export (spec §3, §7, §8, §11).
// Opened outside the extension (no runtime id) it shows deterministic demo data, used for the screenshots.
import { providerFor } from '../domain/providers.js';

const api = globalThis.browser ?? globalThis.chrome;
const demo = !api?.runtime?.id;
const $ = (id) => document.getElementById(id);

if (demo) document.body.classList.add('demo');
const send = (msg) => (demo ? Promise.resolve({ ok: true }) : api.runtime.sendMessage(msg));

async function load() {
  const state = demo
    ? { portEnabled: true, bridgeState: 'on', bridgePort: 8765, identity: { name: 'vivaldi', product: 'Vivaldi' } }
    : await send({ type: 'state' });
  const [tab] = demo
    ? [{ id: 1, url: 'https://chatgpt.com/?temporary-chat=true' }]
    : await api.tabs.query({ active: true, currentWindow: true });

  $('port').classList.toggle('on', state.portEnabled);
  $('port').setAttribute('aria-checked', String(state.portEnabled));
  $('port-hint').textContent = state.portEnabled
    ? 'On — local agents may steer this browser'
    : 'Off — no agent can reach this browser';
  $('pause').disabled = !state.portEnabled;
  $('pause').classList.toggle('on', !!state.paused);
  $('pause').setAttribute('aria-checked', String(!!state.paused));
  $('pause-hint').textContent = state.paused ? 'Paused — agents can do nothing until you resume' : 'Every agent waits until you resume';
  $('dot').className = `dot ${state.bridgeState}`;
  $('bridge').textContent = {
    on: 'Bridge connected', waiting: 'Waiting for aishell serve…', off: 'Bridge not used',
    conflict: `Another browser uses the name ${state.identity.name}: rename this one`,
  }[state.bridgeState];
  $('bridge-port').value = state.bridgePort;
  $('browser-name').value = state.identity.name;
  $('browser-name').title = `${state.identity.product} — name on the bridge`;

  const provider = tab && providerFor(tab.url);
  $('permanent').disabled = $('save').disabled = !provider;
  if (provider) {
    const temporary = provider.isTemporary(new URL(tab.url));
    $('chat-hint').textContent = temporary
      ? `Temporary ${provider.name} chat → replayed in a new saved chat`
      : `${provider.name} chat (not recognized as temporary) → replay in a new chat`;
  }

  $('port').onclick = async () => { await send({ type: 'setPort', on: !state.portEnabled }); load(); };
  $('pause').onclick = async () => { await send({ type: 'ownerPause', on: !state.paused }); load(); };
  $('bridge-port').onchange = async (e) => { await send({ type: 'setBridgePort', port: e.target.value }); load(); };
  $('browser-name').onchange = async (e) => {
    const r = await send({ type: 'setBrowserName', name: e.target.value });
    $('status').textContent = r?.error ?? '';
    load();
  };
  $('ask').onclick = async () => {
    if (demo) return;
    await api.windows.create({ url: api.runtime.getURL(`src/ui/ask.html?tab=${tab?.id ?? ''}`), type: 'popup', width: 440, height: 620 });
    window.close();
  };
  const talkWindow = async (query = '') => {
    if (demo) return;
    await api.windows.create({ url: api.runtime.getURL(`src/ui/talk.html${query}`), type: 'popup', width: 820, height: 680 });
    window.close();
  };
  $('read').disabled = !/^https?:/.test(tab?.url || '');
  $('talk').onclick = () => talkWindow(/^https?:/.test(tab?.url || '') ? `?from=${encodeURIComponent(tab.url)}` : '');
  $('read').onclick = () => talkWindow(`?read=${encodeURIComponent(tab.url)}`);
  const run = (type, busy) => async () => {
    $('status').textContent = busy;
    const r = await send({ type, tabId: tab.id });
    $('status').textContent = r?.error ?? '';
    if (!r?.error) window.close();
  };
  $('permanent').onclick = run('makePermanent', 'Reading the chat…');
  $('save').onclick = async () => {
    if (demo) return;
    await api.windows.create({ url: api.runtime.getURL(`src/ui/export.html?tab=${tab.id}`), type: 'popup', width: 460, height: 640 });
    window.close();
  };
}

load();
