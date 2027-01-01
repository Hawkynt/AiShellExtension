// What the owner says back to the agents (spec §5.1). Pure state, no browser API: which agent steers which
// tab, and the messages the owner wrote in a step log that their agent has not read yet.

export const EMPTY = { tabs: {}, mail: [], next: 1 };
export const MESSAGE_MAX = 4000;
export const LISTEN_WAIT = 50000;
export const LISTEN_MAX = 300000;

export const PAUSED = 'paused by the owner: nothing was done. Do not look for another way; call listen (browser_listen) to wait until they resume or write to you';
export const interrupted = (name) => `paused by the owner while ${name} was running; it may be half done. Call listen (browser_listen) to wait until they resume or write to you, then look at the page before going on`;

/** The name shown for an agent id `<name>#<random>`; agents that send none are just "an agent". */
export const agentName = (agent) => String(agent || '').split('#')[0].trim().slice(0, 40) || 'an agent';

/** An agent acts in a tab: it is the one the owner talks to there, also about what is still unread. */
export function steer(desk, tab, agent = '') {
  return { ...desk, tabs: { ...desk.tabs, [tab]: agent }, mail: desk.mail.map((m) => (m.tab === tab ? { ...m, agent } : m)) };
}

/** The owner writes a message in a tab's step log. Blank text leaves the desk as it is. */
export function post(desk, tab, text) {
  const clean = String(text ?? '').trim().slice(0, MESSAGE_MAX);
  if (!clean) return desk;
  return { ...desk, next: desk.next + 1, mail: [...desk.mail, { id: desk.next, tab, agent: desk.tabs[tab] ?? '', text: clean }] };
}

/** Hands an agent its unread messages, oldest first. */
export function take(desk, agent = '') {
  const mine = desk.mail.filter((m) => m.agent === agent);
  return { desk: mine.length ? { ...desk, mail: desk.mail.filter((m) => m.agent !== agent) } : desk, mail: mine };
}

/** Messages that could not be handed over become unread again, in their old order. */
export function putBack(desk, mail) {
  return { ...desk, mail: [...mail, ...desk.mail].sort((a, b) => a.id - b.id) };
}

/** A closed tab is steered by nobody; what was written in it stays for its agent. */
export function closed(desk, tab) {
  const { [tab]: _, ...tabs } = desk.tabs;
  return { ...desk, tabs };
}

export const unread = (desk, tab) => desk.mail.filter((m) => m.tab === tab).length;

/** Milliseconds a `listen` waits. */
export const listenWait = (cmd) => Math.min(Math.max(cmd.wait ?? LISTEN_WAIT, 0), LISTEN_MAX);
