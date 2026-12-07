// Chat providers (spec §8). The page structure of these sites is not a published interface: the selectors
// are a hypothesis, checked against the live sites. A mismatch shows as an empty transcript or
// "composer not found", never as a wrong action.

export const PROVIDERS = [
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    hosts: ['chatgpt.com', 'chat.openai.com'],
    newChatUrl: 'https://chatgpt.com/',
    isTemporary: (url) => url.searchParams.get('temporary-chat') === 'true',
    selectors: {
      turn: '[data-message-author-role]',
      roleAttr: 'data-message-author-role',
      composer: '#prompt-textarea, div.ProseMirror[contenteditable="true"], textarea[name="prompt-textarea"]',
      send: 'button[data-testid="send-button"], button#composer-submit-button',
    },
  },
  {
    id: 'claude',
    name: 'Claude',
    hosts: ['claude.ai'],
    newChatUrl: 'https://claude.ai/new',
    isTemporary: (url) => url.searchParams.has('incognito'),
    selectors: {
      turn: '[data-testid="user-message"], .font-claude-response, .font-claude-message',
      userTurn: '[data-testid="user-message"]',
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
