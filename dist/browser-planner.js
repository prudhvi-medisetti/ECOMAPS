// The private static site runs the original planner locally in the browser.
// In the downloadable server build the original REST endpoints remain in use.
import { optimize, osrmProvider } from './optimizer.js';
let analysis = null;
const key = 'ecoroute.saved-routes.v2';
const list = () => JSON.parse(localStorage.getItem(key) || '[]');
function persist(routes) {
  try {
    localStorage.setItem(key, JSON.stringify(routes));
  } catch {
    throw Error('Browser storage is full. Delete a route and retry.');
  }
}
export async function browserAPI(path, options) {
  const input = JSON.parse(options.body || '{}');
  if (path === 'config') return { mode: 'browser' };
  if (path === 'optimize') {
    analysis = {
      ...(await optimize(input, osrmProvider('https://router.project-osrm.org'))),
      analysisId: crypto.randomUUID(),
    };
    return analysis;
  }
  if (path === 'routes' && options.method === 'POST') {
    if (!analysis || input.analysisId !== analysis.analysisId)
      throw Error('Optimize again before saving.');
    const { analysisId, ...record } = analysis;
    const saved = { id: crypto.randomUUID(), ...record };
    persist([saved, ...list()].slice(0, 30));
    analysis = null;
    return saved;
  }
  if (path === 'routes') return list();
  if (path.startsWith('routes/') && options.method === 'DELETE') {
    persist(list().filter((r) => r.id !== path.split('/')[1]));
    return { ok: true };
  }
  throw Error('Unknown operation');
}
