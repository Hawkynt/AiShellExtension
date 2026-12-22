// Talks (spec §11): a conversation with one service, as the extension keeps it. Pure functions.
// A talk: { id, service, title, url, created, updated, turns: [{ role, text, at, visuals }], visuals, error? }
// `visuals` on the talk counts the pictures so far, so their names stay unique within it.
import { SERVICES } from './services.js';
import { placeVisuals } from './export.js';

export const TITLE_MAX = 80;
const PAGE = 50;

export function newTalk(service, { id, now = Date.now() }) {
  return { id, service, title: '', url: '', created: now, updated: now, turns: [], visuals: 0 };
}

const titleOf = (text) => {
  const line = text.trim().replace(/\s+/g, ' ');
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line;
};

/** The talk with one more turn. */
export function withTurn(talk, role, text, { visuals = [], now = Date.now(), url } = {}) {
  const turn = { role, text: text.trim(), at: now, visuals };
  return {
    ...talk,
    title: talk.title || (role === 'user' ? titleOf(text) : ''),
    url: url ?? talk.url,
    updated: now,
    turns: [...talk.turns, turn],
  };
}

/**
 * An answer's rendered visuals named for the talk and placed in its text.
 * items: [{ b64, before }] in page order. Answers { text, visuals: [{ name, b64 }], count }.
 */
export function placeAnswer(talk, text, items) {
  const named = items.map((v, i) => ({ name: `${talk.id}-${talk.visuals + i + 1}.png`, b64: v.b64, before: v.before, order: 0 }));
  const [placed] = placeVisuals([{ role: 'assistant', text }], named);
  return { text: placed.text, visuals: named.map(({ name, b64 }) => ({ name, b64 })), count: talk.visuals + named.length };
}

export const summary = (t) => ({ id: t.id, service: t.service, title: t.title, turns: t.turns.length, updated: t.updated });

const nameOf = (t) => SERVICES[t.service]?.name ?? t.service;
const section = (talk, turn) => `## ${turn.role === 'user' ? 'You' : nameOf(talk)}\n\n${turn.text}\n`;

/** The talk as Markdown: a head, then a section per turn. */
export function talkMarkdown(talk) {
  const meta = [`- Service: ${nameOf(talk)}`, talk.url && `- Source: ${talk.url}`].filter(Boolean).join('\n');
  return `# ${talk.title || `${nameOf(talk)} talk`}\n\n${meta}\n\n${talk.turns.map((t) => section(talk, t)).join('\n')}`;
}

/** The first message of a new service tab: as many of the newest earlier turns as fit in max, then the prompt. */
export function contextPrompt(talk, prompt, max) {
  if (!talk.turns.length) return prompt;
  const head = 'Earlier in this conversation:\n\n';
  const tail = `\n---\n\n${prompt}`;
  const kept = [];
  let used = head.length + tail.length;
  for (let i = talk.turns.length - 1; i >= 0; i--) {
    const s = `${section(talk, talk.turns[i])}\n`;
    if (used + s.length > max) break;
    kept.unshift(s);
    used += s.length;
  }
  return kept.length ? `${head}${kept.join('').replace(/\n+$/, '\n')}${tail}` : prompt;
}

/** The talk as an export model (spec §8.1), so the export writers can save it. */
export function talkModel(talk, exported = new Date()) {
  return {
    provider: { id: talk.service, name: nameOf(talk) },
    title: talk.title || `${nameOf(talk)} talk`,
    url: talk.url,
    model: '',
    exported,
    turns: talk.turns.map(({ role, text }) => ({ role, text })),
    files: talk.turns.flatMap((t) => (t.visuals || []).map((v) => ({ name: v.name, image: true, type: 'image/png', b64: v.b64 }))),
    conversation: null,
    notes: [],
  };
}

/** One page of talks (newest first already). */
export const page = (list, offset = 0) => ({ items: list.slice(offset, offset + PAGE), total: list.length });
