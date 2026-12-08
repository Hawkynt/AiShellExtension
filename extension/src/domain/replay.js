// Replay of an old chat in a new one (spec §8): steps from a screen transcript, and the message per step.
import { MAX_DIRECT_FILES } from './transcript.js';
import { storedZip, fromBase64, toBase64 } from './zip.js';

/** Steps from screen turns: consecutive turns of one role merge; a trailing question has no answer. */
export function stepsFromTurns(turns) {
  const steps = [];
  let step = null;
  for (const t of turns) {
    if (t.role === 'user') {
      if (!step || step.answer) { step = { question: '', uploads: [], answer: '', code: [], pictures: [] }; steps.push(step); }
      step.question = step.question ? `${step.question}\n\n${t.text}` : t.text;
    } else {
      if (!step) { step = { question: '', uploads: [], answer: '', code: [], pictures: [] }; steps.push(step); }
      step.answer = step.answer ? `${step.answer}\n\n${t.text}` : t.text;
    }
  }
  return steps;
}

const list = (names) => names.join(', ');

/**
 * The message replaying a step: its text and files ({ name, type, content } or { name, type, b64 }).
 * files: fetched uploads and pictures ({ name, type, b64, image }); missing: names that could not be fetched.
 */
export function replayMessage(step, { n, total, files = [], missing = [] }) {
  const byName = new Map(files.map((f) => [f.name, f]));
  const lost = [...new Set([...missing, ...[...step.uploads, ...step.pictures].filter((x) => !byName.has(x))])];
  const pick = (names) => names.filter((x) => byName.has(x)).map((x) => { const f = byName.get(x); return { name: f.name, type: f.type, b64: f.b64 }; });
  const uploads = pick(step.uploads);
  const pictures = pick(step.pictures);
  const fixed = [];
  if (step.answer) fixed.push({ name: `answer-${n}.md`, type: 'text/markdown', content: step.answer });
  if (step.code.length) fixed.push({ name: `code-${n}.py`, type: 'text/x-python', content: `${step.code.join('\n\n')}\n` });

  const others = [...uploads, ...pictures];
  const room = MAX_DIRECT_FILES - fixed.length;
  const direct = others.length > room ? others.slice(0, room - 1) : others;
  const overflow = others.slice(direct.length);
  const directUploads = direct.filter((f) => uploads.includes(f));
  const directPictures = direct.filter((f) => pictures.includes(f));
  const out = [...directUploads, ...fixed, ...directPictures];
  if (overflow.length) {
    out.push({ name: 'more-files.zip', type: 'application/zip', b64: toBase64(storedZip(overflow.map((f) => ({ name: f.name, bytes: fromBase64(f.b64) })))) });
  }

  const note = lost.length ? `These files could not be copied: ${list(lost)}.` : '';
  if (!step.answer && !step.code.length && !step.pictures.length) {
    return { text: [step.question, note].filter(Boolean).join('\n\n'), files: out };
  }
  const shown = step.pictures.filter((x) => byName.has(x));
  const said = [];
  if (step.code.length) said.push(`First run the attached code-${n}.py with the code tool, so its charts and files appear again.`);
  if (step.answer) said.push(`${step.code.length ? 'Then reply' : 'Reply'} by reproducing the attached answer-${n}.md exactly, with its formatting, adding nothing else.`);
  if (shown.length) {
    const what = `the attached picture${shown.length > 1 ? 's' : ''} ${list(shown)}`;
    said.push(step.answer ? `Show ${what} where the answer refers to them.` : `Show ${what} as your reply, adding nothing else.`);
  }
  if (overflow.length) said.push(`Some of the files are inside more-files.zip.`);
  if (note) said.push(note);
  const head = step.question ? `${step.question}\n\n` : '';
  return { text: `${head}---\nRestoring an earlier conversation, step ${n} of ${total}. ${said.join(' ')}`, files: out };
}
