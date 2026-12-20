import { createPostAutoLayer } from '../../layers/postauto/index.js';

/** Wire the estimated PostAuto layer into the application catalog. */
export function createApplicationPostAuto({ source }) {
  return createPostAutoLayer({ source });
}
