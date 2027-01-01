// The command vocabulary agents use to steer the browser (spec §5). Pure data and checks, no browser API.
import { FORMATS } from './export.js';
import { DIALECTS } from './dialects.js';
import { SERVICES } from './services.js';
import { listenWait } from './owner.js';

// bridge/aishell.py carries the same table for its MCP tools; tests/test_aishell.py keeps the two equal.

const ELEMENT = {
  selector: 'string',
  text: 'string',
  timeout: 'number',
};

const command = (doc, args = {}, required = [], anyOf = []) => ({ doc, args, required, anyOf });
const onElement = (doc, args = {}, required = [], need = true) =>
  command(doc, { ...ELEMENT, ...args }, required, need ? ['selector', 'text'] : []);

export const COMMANDS = {
  tabs: command('List the tabs of the current window.'),
  open: command('Open a URL in a new tab; it becomes the agent tab. background: true leaves it behind the current tab, without raising the browser.', { url: 'string', background: 'boolean' }, ['url']),
  navigate: command('Load a URL in the target tab and wait until it has loaded.', { url: 'string' }, ['url']),
  activate: command('Focus the target tab.'),
  back: command('Go back in the target tab\'s history.'),
  forward: command('Go forward in the target tab\'s history.'),
  reload: command('Reload the target tab.'),
  close: command('Close the target tab.'),
  screenshot: command('Screenshot (PNG) of the visible part of the target tab.'),
  inspect: command('Summary of the page: fields, buttons, links, headings and visible text.', { chars: 'number' }),
  outline: command('Structure of the page (or of an element) without its text: tags, ids, classes, data/role/aria attributes and text lengths.', { selector: 'string', depth: 'number', limit: 'number' }),
  text: command('Inner text of an element (CSS selector) or of the whole page.', { selector: 'string' }),
  click: onElement('Click an element found by CSS selector or by its exact visible text.'),
  fill: onElement('Replace the value of an input or textarea.', { value: 'string' }, ['value']),
  type: onElement('Type into a rich-text editor (contenteditable).', { value: 'string', clear: 'boolean' }, ['value']),
  select: onElement('Pick a <select> option by value or visible text.', { value: 'string' }, ['value']),
  press: onElement('Press a key (Enter, Escape, Tab, ArrowDown, …) on an element or the focused one.', { key: 'string' }, ['key'], false),
  scroll: onElement('Scroll an element into view, or the page by y pixels.', { y: 'number' }, [], false),
  wait: command('Wait for an element to appear, or for ms milliseconds.', { ...ELEMENT, ms: 'number' }, [], ['selector', 'text', 'ms']),
  eval: command('Evaluate a JavaScript expression in the page and return its JSON value (subject to the page\'s CSP).', { code: 'string' }, ['code']),
  upload: onElement('Put local files into a file input, as if the owner had picked them.', { files: 'array' }, ['files']),
  chats: command('List the owner\'s ChatGPT chats (id, title, updated), 100 per page, through the target ChatGPT tab.', { offset: 'number' }),
  permanent: command('Start making the target tab\'s temporary ChatGPT/Claude chat permanent (replayed into a new chat); answers a job id.'),
  export: command('Start exporting the target tab\'s chat (or, with ids, several ChatGPT chats into one zip) to the owner\'s download folder; answers a job id. format: markdown, html, pdf, docx, pptx, xlsx, png, json, tavern, ooba or text; dialect (Markdown): gfm, glfm, commonmark, obsidian, pandoc, markdown or basic.', { format: 'string', dialect: 'string', visuals: 'boolean', ids: 'array' }, ['format']),
  job: command('State, progress and result of a permanent, export or ask job.', { job: 'string' }, ['job']),
  ask: command('Ask an online AI in a background tab (service: chatgpt, claude, gemini, google, bing; or jina with a URL as prompt) in a new talk, or go on with a talk; answers { talk, answer } (Markdown), or { talk, job } once wait ms (default 50000) have passed.', { prompt: 'string', service: 'string', talk: 'string', wait: 'number' }, ['prompt'], ['service', 'talk']),
  talks: command('List the talks with online AIs (the owner\'s and agents\'), 50 per page, newest first.', { offset: 'number' }),
  talk: command('A talk as Markdown: every prompt and answer; pictures appear as [visual: name].', { talk: 'string' }, ['talk']),
  listen: command('Wait until the owner writes to you in the step log, or resumes after a pause; say is the question they see there. Answers { messages, paused }; messages is empty when wait ms (default 50000, at most 300000) pass first.', { wait: 'number' }),
  reader: command('A web page as Markdown through the jina.ai reader, without opening it.', { url: 'string' }, ['url']),
};

const MAIN_ARG = ['url', 'selector', 'text', 'key', 'code', 'prompt'];

/** Returns null for a valid command, else the reason it is refused. */
export function validate(cmd) {
  const spec = cmd && Object.hasOwn(COMMANDS, cmd.cmd) ? COMMANDS[cmd.cmd] : null;
  if (!spec) return `unknown command ${cmd?.cmd}`;
  const name = cmd.cmd;
  for (const r of spec.required) if (cmd[r] === undefined) return `${name} needs ${r}`;
  if (spec.anyOf.length && !spec.anyOf.some((k) => cmd[k] !== undefined)) return `${name} needs one of ${spec.anyOf.join(', ')}`;
  for (const [k, type] of Object.entries(spec.args)) {
    if (type === 'array') { if (cmd[k] !== undefined && !Array.isArray(cmd[k])) return `${name}: ${k} must be a list`; continue; }
    if (cmd[k] !== undefined && typeof cmd[k] !== type) return `${name}: ${k} must be a ${type}`;
  }
  if (cmd.tab !== undefined && !(cmd.tab === 'active' || cmd.tab === 'agent' || Number.isInteger(cmd.tab))) {
    return `${name}: tab must be "active", "agent" or a tab id`;
  }
  if (cmd.say !== undefined && typeof cmd.say !== 'string') return `${name}: say must be a string`;
  if (cmd.agent !== undefined && typeof cmd.agent !== 'string') return `${name}: agent must be a string`;
  if (name === 'export') return exportProblem(cmd);
  if (name === 'ask' && cmd.service !== undefined && !Object.hasOwn(SERVICES, cmd.service)) return `ask: unknown service ${cmd.service} (${Object.keys(SERVICES).join(', ')})`;
  return null;
}

function exportProblem(cmd) {
  if (!Object.hasOwn(FORMATS, cmd.format)) return `export: unknown format ${cmd.format} (${Object.keys(FORMATS).join(', ')})`;
  if (cmd.dialect !== undefined && !Object.hasOwn(DIALECTS, cmd.dialect)) return `export: unknown dialect ${cmd.dialect} (${Object.keys(DIALECTS).join(', ')})`;
  if (cmd.ids && cmd.format === 'text') return 'export: text exports one chat, not several';
  return null;
}

/** The step-log line for a command. */
export function describe(cmd) {
  if (cmd.say) return cmd.say;
  const main = MAIN_ARG.map((k) => cmd[k]).find((v) => typeof v === 'string');
  return main ? `${cmd.cmd} ${main.length > 80 ? `${main.slice(0, 77)}…` : main}` : cmd.cmd;
}

export const ASK_WAIT = 50000;
const LOADS = new Set(['open', 'navigate', 'back', 'forward', 'reload']);

/** Milliseconds a command may take in the browser (spec §5). */
export function deadline(cmd) {
  if (cmd.cmd === 'screenshot') return 10000;
  if (LOADS.has(cmd.cmd) || cmd.cmd === 'chats' || cmd.cmd === 'reader') return 60000;
  if (cmd.cmd === 'listen') return listenWait(cmd) + 15000;
  if (cmd.cmd === 'ask') return (cmd.wait ?? ASK_WAIT) + 15000;
  const spec = COMMANDS[cmd.cmd];
  if (cmd.cmd === 'wait' && cmd.ms !== undefined && cmd.selector === undefined && cmd.text === undefined) return cmd.ms + 10000;
  if (spec && 'timeout' in spec.args) return (cmd.timeout ?? 10000) + 10000;
  return 30000;
}

/** The command's result, or an error once its deadline has passed. */
export function withDeadline(work, cmd, ms = deadline(cmd)) {
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => {
      const hint = cmd.cmd === 'screenshot'
        ? ': a hidden or covered window draws nothing in Chromium-based browsers; bring it to the front with activate first'
        : '';
      resolve({ error: `${cmd.cmd} did not finish within ${ms / 1000} s${hint}` });
    }, ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** The tabs.create properties of an `open` (spec §5): in front, unless `background` asks otherwise. */
export function openProperties(cmd) {
  return { url: cmd.url, active: cmd.background !== true };
}
