// Chat providers (spec §8). The page structure of these sites is not a published interface: the selectors
// are a hypothesis, checked against the live sites. A mismatch shows as an empty transcript or
// "composer not found", never as a wrong action. Selector lists for composer and send are tried in order.

export const PROVIDERS = [
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    hosts: ['chatgpt.com', 'chat.openai.com'],
    newChatUrl: 'https://chatgpt.com/',
    isTemporary: (url) => url.searchParams.get('temporary-chat') === 'true',
    chatId: (url) => url.pathname.match(/\/c\/([\w-]+)/)?.[1] ?? null,
    selectors: {
      threadItem: '[data-virtualized-turn]',
      turn: '[data-message-author-role]',
      roleAttr: 'data-message-author-role',
      // seen on chatgpt.com 2026-12: no role attribute on turns; the owner's messages carry class group/user-message
      userAnchor: '[data-message-author-role="user"], [class*="user-message"]',
      ignore: '[role="separator"], .sr-only, button',
      // tried in this order; answers contain editable code boxes (cm-content), so the composer is named precisely first
      composer: 'div.ProseMirror[data-composer-markdown], #prompt-textarea, textarea[name="prompt-textarea"], div.ProseMirror[contenteditable="true"]',
      send: 'button[aria-label="Send"], button[data-testid="send-button"], button#composer-submit-button',
    },
  },
  {
    id: 'claude',
    name: 'Claude',
    hosts: ['claude.ai'],
    newChatUrl: 'https://claude.ai/new',
    isTemporary: (url) => url.searchParams.has('incognito'),
    chatId: (url) => url.pathname.match(/\/chat\/([\w-]+)/)?.[1] ?? null,
    selectors: {
      turn: '[data-testid="user-message"], .font-claude-response, .font-claude-message',
      userTurn: '[data-testid="user-message"]',
      userAnchor: '[data-testid="user-message"]',
      ignore: '[role="separator"], .sr-only, button',
      composer: 'div.ProseMirror[contenteditable="true"], [data-testid="chat-input"] [contenteditable="true"]',
      send: 'button[aria-label="Send message"], button[aria-label="Send Message"]',
    },
  },
];

/** The provider whose site the URL belongs to, or null. */
export function providerFor(href) {
  let url;
  try { url = new URL(href); } catch { return null; }
  if (url.protocol !== 'https:') return null;
  return PROVIDERS.find((p) => p.hosts.some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`))) || null;
}

/** Storage key of a chat's restored view (`history:<provider>:<chat id>`), or null; never for a temporary chat. */
export function historyKey(href) {
  const provider = providerFor(href);
  if (!provider) return null;
  const url = new URL(href);
  if (provider.isTemporary(url)) return null;
  const id = provider.chatId(url);
  return id ? `history:${provider.id}:${id}` : null;
}
