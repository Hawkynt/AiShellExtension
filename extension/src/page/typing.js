// Text into a rich-text editor (spec §5, `type`): paste first, then insertText; when neither changes the editor
// (Firefox content scripts, editors that ignore a synthetic paste) write the text in and fire the input events a
// framework listens for. Classic script, injected before agent.js; defines globalThis.__aishellInsertText.
(() => {
  const settle = () => new Promise((r) => setTimeout(r, 200));

  function writeIn(el, value, clear) {
    if (clear) while (el.firstChild) el.removeChild(el.firstChild);
    value.split('\n').forEach((line, i) => {
      if (i) el.appendChild(document.createElement('br'));
      if (line) el.appendChild(document.createTextNode(line));
    });
  }

  globalThis.__aishellInsertText = async (el, value, clear) => {
    const start = el.innerText;
    if (clear) {
      document.execCommand('selectAll', false, null);
      document.execCommand('delete', false, null);
      // ProseMirror reads the deletion from its mutation observer and redraws: text pasted before that is lost. A timer,
      // not an animation frame: a background tab gets no frames.
      await settle();
    }
    const before = el.innerText;
    const dt = new DataTransfer();
    dt.setData('text/plain', value);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    await settle();
    if (el.innerText !== before) return;
    document.execCommand('insertText', false, value);
    if (el.innerText !== before) return;
    // nothing reached the editor: write it in ourselves (clear only if the select-all/delete above did nothing)
    el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: value }));
    writeIn(el, value, clear && el.innerText === start);
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
  };
})();
