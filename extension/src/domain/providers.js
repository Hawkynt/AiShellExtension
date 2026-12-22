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
    selectors: {
      turn: '[data-message-author-role]',
      roleAttr: 'data-message-author-role',
      // seen on chatgpt.com 2026-12: no role attribute on turns; the owner's messages carry class group/user-message
      userAnchor: '[data-message-author-role="user"], [class*="user-message"]',
      ignore: '[role="separator"], .sr-only, button',
      // tried in this order; answers contain editable code boxes (cm-content), so the composer is named precisely first
      composer: 'div.ProseMirror[data-composer-markdown], #prompt-textarea, textarea[name="prompt-textarea"], div.ProseMirror[contenteditable="true"]',
      send: 'button[aria-label="Send"], button[data-testid="send-button"], button#composer-submit-button',
      stop: 'button[data-testid="stop-button"], button[aria-label="Stop streaming"], button[aria-label="Stop"]',
      // seen on chatgpt.com 2026-12-22: answers carry data-turn-response="answer", no role attribute
      answer: '[data-turn-response="answer"], [data-message-author-role="assistant"], [data-conversation-role="assistant"]',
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
      userAnchor: '[data-testid="user-message"]',
      ignore: '[role="separator"], .sr-only, button',
      composer: 'div.ProseMirror[contenteditable="true"], [data-testid="chat-input"] [contenteditable="true"]',
      send: 'button[aria-label="Send message"], button[aria-label="Send Message"]',
      stop: 'button[aria-label="Stop response"], button[aria-label="Stop Response"]',
      answer: '.font-claude-response, .font-claude-message',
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

