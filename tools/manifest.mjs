// The extension manifest per target browser (spec §9).

export const GECKO_ID = 'aishell@hawkynt.github.io';

export function manifest(target, version) {
  if (!/^\d+(\.\d+){0,3}$/.test(version) || version.split('.').some((p) => Number(p) > 65535 || (p.length > 1 && p.startsWith('0')))) {
    throw new Error(`invalid extension version ${version}`);
  }
  if (target !== 'chromium' && target !== 'firefox') throw new Error(`unknown target ${target}`);
  const m = {
    manifest_version: 3,
    name: 'AI Shell',
    short_name: 'AI Shell',
    version,
    description: 'Let a local AI agent steer this browser while you allow it, ask an AI to act in the browser, and keep temporary ChatGPT/Claude chats.',
    icons: { 16: 'icons/icon-16.png', 32: 'icons/icon-32.png', 48: 'icons/icon-48.png', 128: 'icons/icon-128.png' },
    action: {
      default_title: 'AI Shell',
      default_popup: 'src/ui/popup.html',
      default_icon: { 16: 'icons/icon-16.png', 32: 'icons/icon-32.png' },
    },
    permissions: ['tabs', 'scripting', 'storage', 'unlimitedStorage', 'alarms', 'downloads'],
    host_permissions: ['<all_urls>'],
    content_scripts: [{
      matches: ['https://chatgpt.com/*', 'https://chat.openai.com/*', 'https://claude.ai/*'],
      js: ['src/page/thread.js', 'src/page/restore.js'],
      run_at: 'document_idle',
    }],
  };
  if (target === 'chromium') {
    m.background = { service_worker: 'src/background/main.js', type: 'module' };
    m.minimum_chrome_version = '116';
  } else {
    m.background = { scripts: ['src/background/main.js'], type: 'module' };
    m.browser_specific_settings = { gecko: { id: GECKO_ID, strict_min_version: '128.0', data_collection_permissions: { required: ['none'] } } };
  }
  return m;
}
