// ChatGPT's conversation data -> handoff turns and assets (spec §8, rich handoff). Pure functions.
// Ported from pionxzh/chatgpt-exporter (MIT): branch walk, skip rules, asset pointer and sandbox link patterns.

const IMAGE_POINTER = /^(?:sediment|file-service):\/\/(.+)$/;
// `![alt](sandbox:/mnt/data/x)` and `[label](sandbox:/mnt/data/x)`; the path may hold balanced parentheses
const SANDBOX_LINK = /(!?)\[[^\]\n]*\]\((sandbox:(\/mnt\/data\/(?:[^()\s]|\([^()\s]*\))+))(?:\s+"[^"\n]*")?\)/g;

/** The conversation id of a ChatGPT chat URL (`…/c/<id>`), or null. */
export function conversationIdFromUrl(href) {
  try { return new URL(href).pathname.match(/\/c\/([\w-]+)/)?.[1] ?? null; } catch { return null; }
}

function branch(conversation) {
  const mapping = conversation?.mapping || {};
  let id = conversation?.current_node
    || Object.values(mapping).find((n) => !n.children || n.children.length === 0)?.id;
  const path = [];
  const seen = new Set();
  while (id && mapping[id] && !seen.has(id)) {
    seen.add(id);
    if (mapping[id].message) path.push(mapping[id].message);
    id = mapping[id].parent;
  }
  return path.reverse();
}

const isImagePart = (p) => p && typeof p === 'object' && p.content_type === 'image_asset_pointer' && typeof p.asset_pointer === 'string';

function executionImages(m) {
  return m.content?.content_type === 'execution_output'
    ? (m.metadata?.aggregate_result?.messages || []).filter((x) => x.message_type === 'image') : [];
}

function skip(m) {
  if (!m?.content) return true;
  if (m.recipient != null && m.recipient !== 'all') return true;
  const type = m.content.content_type;
  if (type === 'thoughts' || type === 'reasoning_recap') return true;
  if (m.metadata?.is_visually_hidden_from_conversation || m.metadata?.is_thinking_preamble_message) return true;
  if (m.author?.role === 'system') return true;
  if (m.author?.role === 'assistant' && type === 'text' && !(m.content.parts || []).join('').trim()) return true;
  if (m.author?.role === 'tool') {
    if (m.author.name === 'file_search' || m.metadata?.command === 'context_stuff') return true;
    const images = executionImages(m).length || (type === 'multimodal_text' && (m.content.parts || []).some(isImagePart));
    if (!images) return true;
  }
  return false;
}

const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

class Assets {
  constructor() { this.list = []; this.byKey = new Map(); this.names = new Set(); }
  add(key, wanted, asset) {
    if (this.byKey.has(key)) return this.byKey.get(key).name;
    let name = wanted;
    const dot = wanted.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [wanted.slice(0, dot), wanted.slice(dot)] : [wanted, ''];
    for (let i = 2; this.names.has(name); i++) name = `${stem}-${i}${ext}`;
    this.names.add(name);
    const entry = { name, ...asset };
    this.list.push(entry);
    this.byKey.set(key, entry);
    return name;
  }
}

/** Turns of the current branch, with markers, and the assets to fetch for them. */
export function planHandoff(conversation) {
  const assets = new Assets();
  const turns = [];
  for (const m of branch(conversation)) {
    if (skip(m)) continue;
    const role = m.author?.role === 'user' ? 'user' : 'assistant';
    const attachments = m.metadata?.attachments || [];
    const nameOf = (fileId) => attachments.find((a) => a.id === fileId)?.name;
    const image = (pointer) => {
      const fileId = IMAGE_POINTER.exec(pointer)?.[1];
      if (!fileId) return '[image]';
      return `[image: ${assets.add(fileId, nameOf(fileId) || 'image.png', { image: true, kind: 'file', fileId })}]`;
    };
    const sandbox = (str) => (role !== 'assistant' ? str : str.replace(SANDBOX_LINK, (_all, bang, _link, path) => {
      const realPath = decode(path);
      const name = assets.add(`${m.id}\n${realPath}`, realPath.split('/').pop() || 'file', { image: !!bang, kind: 'sandbox', messageId: m.id, path: realPath });
      return bang ? `[image: ${name}]` : `[generated file: ${name}]`;
    }));

    const pieces = [];
    const type = m.content.content_type;
    if (type === 'text' || type === 'multimodal_text') {
      for (const part of m.content.parts || []) {
        if (typeof part === 'string') { if (part.trim()) pieces.push(sandbox(part)); } else if (isImagePart(part)) pieces.push(image(part.asset_pointer));
      }
    } else if (type === 'execution_output') {
      for (const x of executionImages(m)) pieces.push(image(x.image_url));
    } else if (typeof m.content.text === 'string' && m.content.text.trim()) {
      pieces.push(m.content.text);
    }
    for (const a of attachments) {
      if (!a.name || a.mime_type?.startsWith('image/')) continue;
      pieces.push(`[attached file: ${assets.add(a.id, a.name, { image: false, kind: 'file', fileId: a.id })}]`);
    }
    const textOut = pieces.join('\n').trim();
    if (!textOut) continue;
    const last = turns.at(-1);
    if (last && last.role === role) { last.text += `\n\n${textOut}`; last.ids.push(m.id); } else turns.push({ role, text: textOut, ids: [m.id] });
  }
  return { turns, assets: assets.list };
}

/** The messages of the current branch an export shows (chatgpt-exporter's shouldSkipMessageInExport). */
export function exportMessages(conversation) {
  return branch(conversation).filter((m) => !skip(m));
}

/** Title, id, model and times of the conversation data. */
export function conversationMeta(conversation) {
  const c = conversation || {};
  return { title: c.title || '', id: c.conversation_id || c.id || '', model: c.default_model_slug || '', createTime: c.create_time ?? null, updateTime: c.update_time ?? null };
}

/** Turns whose markers for the given asset names say the file is not available. */
export function markMissing(turns, names) {
  if (!names.length) return turns;
  const wanted = new Set(names);
  return turns.map((t) => ({ ...t, text: t.text.replace(/\[(?:image|attached file|generated file): ([^\]\n]+)\]/g, (all, name) => (wanted.has(name) ? `[file not available: ${name}]` : all)) }));
}

const visibleText = (m) => (m.content?.content_type === 'text' || m.content?.content_type === 'multimodal_text')
  ? (m.content.parts || []).filter((p) => typeof p === 'string').join('\n').trim() : '';

/**
 * Replay steps of the current branch (spec §8): per question its uploads, the answer's original text
 * (sandbox links kept), the code sent to the Python tool, and pictures no code of the step drew.
 */
export function planReplay(conversation) {
  const assets = new Assets();
  const steps = [];
  let step = null;
  let codeImages = [];
  const fresh = () => ({ question: '', uploads: [], answer: '', code: [], pictures: [] });
  const answered = (s) => !!(s.answer || s.code.length || s.pictures.length || codeImages.length);
  const close = () => {
    if (!step) return;
    if (!step.code.length) step.pictures.push(...codeImages.map((p) => assets.add(p.fileId, 'image.png', { image: true, kind: 'file', fileId: p.fileId })));
    codeImages = [];
    steps.push(step);
    step = null;
  };
  const pointer = (p) => IMAGE_POINTER.exec(p)?.[1] ?? null;

  for (const m of branch(conversation)) {
    if (!m?.content) continue;
    const role = m.author?.role;
    const meta = m.metadata || {};
    if (meta.is_visually_hidden_from_conversation || meta.is_thinking_preamble_message || role === 'system') continue;
    const type = m.content.content_type;
    if (type === 'thoughts' || type === 'reasoning_recap') continue;

    if (role === 'user' && (m.recipient == null || m.recipient === 'all')) {
      if (step && answered(step)) close();
      if (!step) step = fresh();
      const attachments = meta.attachments || [];
      const text = visibleText(m);
      if (text) step.question = step.question ? `${step.question}\n\n${text}` : text;
      for (const part of type === 'multimodal_text' ? m.content.parts || [] : []) {
        const id = isImagePart(part) && pointer(part.asset_pointer);
        if (id) step.uploads.push(assets.add(id, attachments.find((a) => a.id === id)?.name || 'image.png', { image: true, kind: 'file', fileId: id }));
      }
      for (const a of attachments) {
        if (a.name && !a.mime_type?.startsWith('image/')) step.uploads.push(assets.add(a.id, a.name, { image: false, kind: 'file', fileId: a.id }));
      }
      continue;
    }
    if (!step) step = fresh();
    if (role === 'assistant' && /python/.test(m.recipient || '') && typeof m.content.text === 'string') {
      step.code.push(m.content.text);
    } else if (role === 'assistant' && (m.recipient == null || m.recipient === 'all')) {
      const text = visibleText(m);
      if (text) step.answer = step.answer ? `${step.answer}\n\n${text}` : text;
    } else if (role === 'tool') {
      for (const x of executionImages(m)) { const id = pointer(x.image_url); if (id) codeImages.push({ fileId: id }); }
      if (type === 'multimodal_text') {
        for (const part of m.content.parts || []) {
          const id = isImagePart(part) && pointer(part.asset_pointer);
          if (id) step.pictures.push(assets.add(id, 'image.png', { image: true, kind: 'file', fileId: id }));
        }
      }
    }
  }
  close();
  return { steps, assets: assets.list };
}
