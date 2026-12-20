import { readResponseJsonCapped } from '../../sources/httpBody.js';

/** Same-origin source for estimated PostAuto positions around the current view. */
export function createPostAutoSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  return {
    async getSnapshot({ lat, lon, signal } = {}) {
      signal?.throwIfAborted();
      const params = new URLSearchParams({
        lat: String(lat),
        lon: String(lon),
      });
      const response = await fetchImpl(`/api/postauto?${params}`, { signal });
      if (!response.ok)
        throw new Error(`PostAuto unavailable (HTTP ${response.status})`);
      const payload = await readResponseJsonCapped(
        response,
        2 * 1024 * 1024,
        signal,
      );
      signal?.throwIfAborted();
      if (!Array.isArray(payload?.vehicles))
        throw new Error('Malformed PostAuto response');
      return payload;
    },
  };
}
