// Transcripts and the handoff of a temporary chat into a permanent one (spec §8). Pure functions.
import { storedZip, fromBase64, toBase64 } from './zip.js';

export const HANDOFF_INLINE_LIMIT = 12000;
export const MAX_DIRECT_FILES = 9;

const ROLES = { user: 'User', assistant: 'Assistant' };
const pad = (n) => String(n).padStart(2, '0');

/** Keeps user/assistant turns with text, trimmed. */
export function normalizeTurns(raw) {
  return (raw || [])
    .filter((t) => t && Object.hasOwn(ROLES, t.role) && typeof t.text === 'string')
    .map((t) => ({ role: t.role, text: t.text.trim() }))
    .filter((t) => t.text);
}

const body = (turns) => turns.map((t) => `## ${ROLES[t.role]}\n\n${t.text}\n`).join('\n');

const stamp = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;

/** The transcript as a Markdown document. */
export function toMarkdown(turns, { provider, date = new Date() }) {
  return `# ${provider} conversation\n\n_Exported ${stamp(date)}._\n\n${body(turns)}`;
}

/**
 * The first message of the permanent chat: its text and the files to paste with it.
 * attachments: [{ name, type, b64, image }] fetched assets; missing: names of assets that could not be fetched.
 * A file is { name, type, b64 } or, for the transcript itself, { name, type, content }.
 */
export function handoffPrompt(turns, { provider, attachments = [], missing = [] }) {
  const transcript = body(turns);
  const inline = transcript.length <= HANDOFF_INLINE_LIMIT;
  const files = inline ? [] : [{ name: 'conversation.md', type: 'text/markdown', content: toMarkdown(turns, { provider }) }];

  const ordered = [...attachments.filter((a) => a.image), ...attachments.filter((a) => !a.image)];
  const room = MAX_DIRECT_FILES - files.length;
  const direct = ordered.length > room ? ordered.slice(0, room - 1) : ordered;
  const overflow = ordered.slice(direct.length);
  files.push(...direct.map(({ name, type, b64 }) => ({ name, type, b64 })));
  if (overflow.length) {
    const zip = storedZip(overflow.map((a) => ({ name: a.name, bytes: fromBase64(a.b64) })));
    files.push({ name: 'more-files.zip', type: 'application/zip', b64: toBase64(zip) });
  }

  const notes = [];
  if (attachments.length) {
    notes.push(`The images and files the conversation refers to by name are attached${overflow.length ? ` (${overflow.length} of them inside more-files.zip)` : ''}.`);
  }
  if (missing.length) notes.push(`These files could not be copied: ${missing.join(', ')}.`);
  const intro = `Below is an earlier conversation I had with you in a temporary ${provider} chat. ` +
    'Treat it as the history of this chat and continue from it when I write next.' +
    (inline ? '' : ' It is attached as conversation.md.') + (notes.length ? ` ${notes.join(' ')}` : '');
  const outro = 'Answer this message only with a one-line acknowledgement.';
  return { text: inline ? `${intro}\n\n${transcript}\n${outro}` : `${intro}\n\n${outro}`, files };
}

/** `<provider>-<yyyy-mm-dd-hhmm>.md`, in UTC. */
export function exportFileName(providerId, date = new Date()) {
  return `${providerId}-${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}.md`;
}
