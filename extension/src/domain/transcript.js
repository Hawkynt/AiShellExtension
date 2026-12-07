// Transcripts and the handoff of a temporary chat into a permanent one (spec §8). Pure functions.

export const HANDOFF_INLINE_LIMIT = 12000;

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

/** The first message of the permanent chat: text, and a file when the transcript is too long to paste inline. */
export function handoffPrompt(turns, { provider }) {
  const intro = `Below is an earlier conversation I had with you in a temporary ${provider} chat. ` +
    'Treat it as the history of this chat and continue from it when I write next.';
  const outro = 'Answer this message only with a one-line acknowledgement.';
  const transcript = body(turns);
  if (transcript.length <= HANDOFF_INLINE_LIMIT) return { text: `${intro}\n\n${transcript}\n${outro}`, file: null };
  return {
    text: `${intro} It is attached as conversation.md.\n\n${outro}`,
    file: { name: 'conversation.md', content: toMarkdown(turns, { provider }) },
  };
}

/** `<provider>-<yyyy-mm-dd-hhmm>.md`, in UTC. */
export function exportFileName(providerId, date = new Date()) {
  return `${providerId}-${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}.md`;
}
