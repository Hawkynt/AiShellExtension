// Jobs (spec §5): permanent, export and a long ask run for minutes, so the command answers a job id at once and
// the port goes on; `job` reads the state. Kept in memory and mirrored to the session storage, so a
// restarted service worker can still tell a finished job from one it lost.
import { api } from './platform.js';
import { makePermanent } from './handoff.js';

const KEEP = 20;
const jobs = new Map(); // id -> { state, progress, result }
const exports = new Map(); // id -> { spec, tabId, done(result) }
const finished = new Map(); // id -> promise of the result, while the job is known
let seq = 0;

async function remember(id, job) {
  jobs.set(id, job);
  const { jobs: stored = {} } = await api.storage.session.get('jobs');
  stored[id] = job;
  const ids = Object.keys(stored);
  for (const old of ids.slice(0, Math.max(0, ids.length - KEEP))) delete stored[old];
  await api.storage.session.set({ jobs: stored });
}

/** Starts work as a job; answers its id. */
export function startJob(kind, work) {
  const id = `${kind}-${Date.now().toString(36)}-${++seq}`;
  const job = { state: 'running', progress: 'starting', result: null };
  remember(id, job);
  const progress = (text) => { job.progress = text; };
  const result = work(progress).then((r) => r, (e) => ({ error: String(e?.message || e) }));
  finished.set(id, result);
  result.then((r) => {
    remember(id, { state: r?.error ? 'failed' : 'done', progress: '', result: r });
    setTimeout(() => finished.delete(id), 60000);
  });
  return id;
}
const start = startJob;

/** The result of a job once it ends ({ error } when it failed). */
export const jobDone = (id) => finished.get(id) ?? Promise.resolve({ error: `unknown job ${id}` });

/** The state of a job, or null when it is unknown. */
export async function jobState(id) {
  if (jobs.has(id)) return jobs.get(id);
  const { jobs: stored = {} } = await api.storage.session.get('jobs');
  const job = stored[id];
  if (!job) return null;
  return job.state === 'running'
    ? { state: 'failed', progress: '', result: { error: 'the extension restarted while the job ran' } }
    : job;
}

/** Starts the handoff of a tab's temporary chat (spec §8). */
export function startPermanent(tabId) {
  return start('permanent', async (progress) => {
    progress('replaying the chat into a new one');
    const keepAlive = setInterval(() => api.runtime.getPlatformInfo(), 20000); // a replay outlasts the idle timeout
    try { return await makePermanent(tabId); } finally { clearInterval(keepAlive); }
  });
}

/** Starts an export (spec §8.1) in an export window opened behind the chat tab. */
export function startExport(tab, spec) {
  return start('export', (progress) => new Promise((resolve, reject) => {
    const id = `x${Date.now().toString(36)}${++seq}`;
    let windowTab = null;
    const finish = (result) => {
      exports.delete(id);
      if (windowTab) api.tabs.remove(windowTab.id).catch(() => {});
      resolve(result);
    };
    exports.set(id, { spec, tabId: tab.id, progress, done: finish });
    const url = `${api.runtime.getURL('src/ui/export.html')}?tab=${tab.id}&job=${id}`;
    api.tabs.create({ url, active: false, windowId: tab.windowId, index: tab.index + 1 }).then((t) => { windowTab = t; }, (e) => {
      exports.delete(id);
      reject(e);
    });
  }));
}

/** Messages from an export window running a job. */
export const jobActions = {
  async exportJobSpec({ job }) {
    const x = exports.get(job);
    return x ? { spec: x.spec, tabId: x.tabId } : { error: 'unknown job' };
  },
  async exportJobProgress({ job, text }) {
    exports.get(job)?.progress(String(text));
    return { ok: true };
  },
  async exportJobDone({ job, result }) {
    exports.get(job)?.done(result);
    return { ok: true };
  },
};
