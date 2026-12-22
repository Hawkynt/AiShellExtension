// Services a talk can be held with (spec §11): online AIs in a tab of their own, and the jina.ai reader.
// Like the chat providers, the selectors are a hypothesis about third-party pages, read from the live sites
// on 2026-12-22; a mismatch shows as "composer not found" or an empty answer, never as a wrong action.
// Selector lists are tried in order; no single selector in them contains a comma.

const chat = (id, name, hosts, start, selectors, extra = {}) => ({ id, name, hosts, start, selectors: { busy: '', ...selectors }, ...extra });

export const SERVICES = {
  chatgpt: chat('chatgpt', 'ChatGPT', ['chatgpt.com', 'chat.openai.com'], 'https://chatgpt.com/?temporary-chat=true', {
    composer: 'div.ProseMirror[data-composer-markdown], #prompt-textarea, div.ProseMirror[contenteditable="true"]',
    send: 'button[data-testid="send-button"], button#composer-submit-button, button[aria-label="Send prompt"], button[aria-label="Send"]',
    busy: 'button[data-testid="stop-button"], [data-talvt-turn-state]:not([data-talvt-turn-state="complete"])',
    answer: '[data-turn-response="answer"], [data-message-author-role="assistant"]',
    content: '[data-markdown-text-style="assistant-message"], .markdown',
  }),
  claude: chat('claude', 'Claude', ['claude.ai'], 'https://claude.ai/new?incognito', {
    composer: '[data-testid="chat-input"], div.ProseMirror[contenteditable="true"]',
    send: 'button[data-testid="chat-input-send"], button[aria-label="Send message"]',
    busy: 'button[data-testid="chat-input-stop"], [data-is-streaming="true"]',
    answer: '[data-testid="assistant-message"], .font-claude-response',
    content: '.standard-markdown, [data-cds="Prose"]',
  }),
  gemini: chat('gemini', 'Gemini', ['gemini.google.com'], 'https://gemini.google.com/app', {
    temporary: 'button[data-test-id="temp-chat-button"]',
    composer: '[data-test-id="prompt-input"], div[role="textbox"][contenteditable="true"]',
    send: 'button[data-test-id="send-button"]',
    busy: '[data-test-id="model-response"]:not([data-turn-status="settled"])',
    answer: '[data-test-id="model-response"]',
  }),
  google: chat('google', 'Google AI Mode', ['www.google.com', 'google.com'], 'https://www.google.com/search?udm=50', {
    composer: '[data-xid="aim-mars-input-plate"] textarea',
    send: 'button[data-xid="input-plate-send-button"]',
    answer: '[data-scope-id="turn"] [data-container-id="main-col"]',
  }, { promptParam: 'q' }),
  bing: chat('bing', 'Bing AI Mode', ['www.bing.com', 'bing.com'], 'https://www.bing.com/copilotsearch', {
    composer: 'textarea[id^="b_copilot_composer"]',
    send: 'button.b_csb_submit',
    answer: '#b_copilot_results .cht_container',
    content: '.cht_text',
  }, { promptParam: 'q' }),
  jina: { id: 'jina', name: 'jina.ai reader', reader: true },
};

const PROMPT_IN_URL_MAX = 1800;
const CONTEXT_MAX = 12000;

/** Where a new talk with the service starts; services taking the first prompt in the address get it there. */
export function startUrl(service, prompt) {
  const url = new URL(service.start);
  if (service.promptParam) url.searchParams.set(service.promptParam, prompt);
  return url.href;
}

/** The longest first message a new service tab takes (earlier turns included). */
export const firstPromptMax = (service) => (service.promptParam ? PROMPT_IN_URL_MAX : CONTEXT_MAX);

/** Whether a tab at href is still on the service. */
export function onService(service, href) {
  let url;
  try { url = new URL(href); } catch { return false; }
  return url.protocol === 'https:' && (service.hosts || []).some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`));
}

export const readerUrl = (url) => `https://r.jina.ai/${url}`;

export const READER_REFUSAL = 'the reader reads web pages: give an address (https://…); to ask about this page, pick an AI';

/** The address a prompt to the reader means (spec §11): a URL, a bare host, or the fallback for an empty prompt; null otherwise. */
export function readerTarget(prompt, fallback = '') {
  const p = (prompt || '').trim();
  if (!p) return fallback || null;
  if (/\s/.test(p)) return null;
  if (/^https?:\/\//i.test(p)) return p;
  if (/^[a-z][a-z0-9+.-]*:/i.test(p)) return null;
  return /^[\w-]+(\.[\w-]+)+(:\d+)?([/?#].*)?$/.test(p) ? `https://${p}` : null;
}

/** The reader's answer split into { title, url, markdown }: header lines (Title, URL Source, …) end at "Markdown Content:". */
export function parseReader(text, url) {
  const at = text.search(/^Markdown Content:[ \t]*$/m);
  if (at < 0) return { title: '', url, markdown: text.trim() };
  const head = Object.fromEntries(text.slice(0, at).split('\n').map((l) => /^([\w ]+):[ \t]*(.*)$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2].trim()]));
  return { title: head.Title || '', url: head['URL Source'] || url, markdown: text.slice(text.indexOf('\n', at) + 1).trim() };
}
