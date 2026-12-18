// Shows an export document for the PNG export (spec §8.1): the export window sends the document and
// scrolls this page while it captures it.
const api = globalThis.browser ?? globalThis.chrome;
const key = new URLSearchParams(location.search).get('key');
let ready = false;

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== 'renderScroll' || msg.key !== key || sender.id !== api.runtime.id) return false;
  if (ready) window.scrollTo(0, msg.y);
  sendResponse({ ready, at: window.scrollY, total: document.documentElement.scrollHeight, view: window.innerHeight, width: window.innerWidth });
  return false;
});

(async () => {
  const r = await api.runtime.sendMessage({ type: 'renderDocument', key });
  const doc = new DOMParser().parseFromString(r?.html || '<p>The document is gone.</p>', 'text/html');
  document.title = doc.title || document.title;
  for (const style of doc.querySelectorAll('style')) document.head.appendChild(style);
  document.head.appendChild(Object.assign(document.createElement('style'), { textContent: 'html{scrollbar-width:none}::-webkit-scrollbar{display:none}' }));
  document.body.replaceChildren(...doc.body.childNodes);
  await Promise.all([...document.images].map((img) => img.decode().catch(() => {})));
  ready = true;
})();
