import { readResponseJsonCapped } from '../../sources/httpBody.js';

function createSource(path, key) {
  return {
    async getSnapshot({ signal } = {}) {
      signal?.throwIfAborted();
      const response = await fetch(path, { signal });
      if (!response.ok) throw new Error(`Traffic unavailable (HTTP ${response.status})`);
      const payload = await readResponseJsonCapped(response, 4 * 1024 * 1024, signal);
      signal?.throwIfAborted();
      if (!Array.isArray(payload?.[key])) throw new Error('Malformed traffic response');
      return payload;
    },
  };
}

export function createTrafficCountersSource() {
  return createSource('/api/traffic-counters', 'sites');
}

export function createTrafficSituationsSource() {
  return createSource('/api/traffic-situations', 'situations');
}
