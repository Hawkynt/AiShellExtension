// Reads ChatGPT's own conversation data and files in the ChatGPT tab, with the owner's session (spec §8,
// rich handoff). Endpoints as used by pionxzh/chatgpt-exporter (MIT). Classic script, injected on demand;
// nothing leaves the browser except these requests to chatgpt.com and its signed download URLs.
(() => {
  // redefined on every injection: a copy left by an older extension instance must not shadow this one
  // Firefox content scripts reach the page's own fetch (cookies, origin) through `content`
  const pageFetch = globalThis.content?.fetch ? globalThis.content.fetch.bind(globalThis.content) : globalThis.fetch.bind(globalThis);
  const MAX_BYTES = 25 * 1024 * 1024;
  let token = null;

  async function headers() {
    if (!token) {
      const r = await pageFetch('/api/auth/session', { credentials: 'include' });
      if (!r.ok) throw new Error(`session: HTTP ${r.status}`);
      token = (await r.json())?.accessToken;
      if (!token) throw new Error('not signed in');
    }
    return { Authorization: `Bearer ${token}`, 'X-Authorization': `Bearer ${token}` };
  }

  async function api(path) {
    const r = await pageFetch(`/backend-api${path}`, { headers: await headers(), credentials: 'include' });
    if (!r.ok) throw new Error(`${path.split('?')[0]}: HTTP ${r.status}`);
    return r.json();
  }

  async function toBase64(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }

  const enc = encodeURIComponent;
  const safe = (fn) => async (...args) => { try { return await fn(...args); } catch (e) { return { error: String(e.message || e) }; } };

  globalThis.__aishellChatGPT = {
    conversation: safe(async (id) => ({ ok: true, value: await api(`/conversation/${enc(id)}`) })),
    list: safe(async (offset, limit) => ({ ok: true, value: await api(`/conversations?offset=${Number(offset) || 0}&limit=${Number(limit) || 100}&order=updated`) })),
    download: safe(async (asset, conversationId) => {
      const path = asset.kind === 'sandbox'
        ? `/conversation/${enc(conversationId)}/interpreter/download?message_id=${enc(asset.messageId)}&sandbox_path=${enc(asset.path)}`
        : `/files/download/${enc(asset.fileId)}?post_id=&inline=false`;
      const d = await api(path);
      if (d.status === 'error' || !d.download_url) throw new Error(d.error_message || d.error_code || 'no download url');
      const r = await pageFetch(d.download_url);
      if (!r.ok) throw new Error(`download: HTTP ${r.status}`);
      const blob = await r.blob();
      if (blob.size > MAX_BYTES) throw new Error('larger than 25 MB');
      return { ok: true, type: blob.type || r.headers.get('content-type') || 'application/octet-stream', b64: await toBase64(blob) };
    }),
  };
})();
