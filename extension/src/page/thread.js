// Finds a chat page's conversation list (spec §8): for ChatGPT the parent of its thread items, otherwise the
// common container of the owner's messages. Classic script, shared by snapshot.js and restore.js.
(() => {
  // redefined on every injection: a copy left by an older extension instance must not shadow this one
  const texty = (el) => ((el.innerText || el.textContent || '').trim().length > 0);
  // the restored view holds copies of the old chat's items: never count them as the page's own
  const own = (root, sel) => (sel ? [...root.querySelectorAll(sel)].filter((el) => !el.closest('[data-aishell-restored]')) : []);
  globalThis.__aishellThread = (sel, root = document) => {
    const item = own(root, sel.threadItem)[0];
    if (item?.parentElement) return item.parentElement;
    const all = own(root, sel.userAnchor);
    const users = all.filter((el) => !all.some((o) => o !== el && o.contains(el)));
    if (!users.length) return null;
    let list = users[0].parentElement;
    if (users.length > 1) {
      while (list && !users.every((u) => list.contains(u))) list = list.parentElement;
    } else {
      while (list && list.parentElement && [...list.children].filter(texty).length < 2) list = list.parentElement;
    }
    return list;
  };
})();
