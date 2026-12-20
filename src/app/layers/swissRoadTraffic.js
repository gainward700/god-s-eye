import {
  createTrafficCountersLayer,
  createTrafficSituationsLayer,
} from '../../layers/swissRoadTraffic/index.js';

export function createApplicationTrafficCounters({ source }) {
  return createTrafficCountersLayer({ source });
}

export function createApplicationTrafficSituations({ source }) {
  return createTrafficSituationsLayer({ source });
}
