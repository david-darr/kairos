import { api } from './api.js';

// Which 2.4.0 field-report screens are on (GET /api/field/features; core/host_features.py, all off by default). The
// web app has no other flag map, so a page, a section or a switch for these features asks here first and draws
// nothing while its feature is off. One read per load, shared; a failed read counts as all off and is asked again.
let pending = null;

export function fieldFeatures({ fresh = false } = {}) {
  if (fresh || !pending) pending = api('/api/field/features', { toast: false }).then(answer => new Set(answer?.on || [])).catch(error => { if (!/^404\b/.test(error?.message || '')) pending = null; return new Set(); });
  return pending;
}

export async function fieldFeatureOn(name) {
  return (await fieldFeatures()).has(name);
}
