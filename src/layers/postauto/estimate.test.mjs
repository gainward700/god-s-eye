import assert from 'node:assert/strict';
import test from 'node:test';
import {
  estimateAlongStops,
  estimateTrip,
  isPostAutoOperator,
} from './estimate.js';

const stops = [
  {
    name: 'A',
    lat: 46.0,
    lon: 7.0,
    arrivalMs: null,
    departureMs: Date.parse('2026-12-20T21:00:00+01:00'),
    delayMin: 0,
  },
  {
    name: 'B',
    lat: 46.1,
    lon: 7.2,
    arrivalMs: Date.parse('2026-12-20T21:10:00+01:00'),
    departureMs: Date.parse('2026-12-20T21:10:00+01:00'),
    delayMin: 1,
  },
];

test('only PostAuto operators are kept', () => {
  assert.equal(isPostAutoOperator('PAG'), true);
  assert.equal(isPostAutoOperator('PAG/BCS'), true);
  assert.equal(isPostAutoOperator('SVB Auto'), false);
});

test('a bus halfway between stops is interpolated and marked as a schedule estimate', () => {
  const now = Date.parse('2026-12-20T21:05:00+01:00');
  const place = estimateAlongStops(stops, now);
  assert.equal(place.phase, 'between-stops');
  assert.equal(place.lat, 46.05);
  assert.equal(place.lon, 7.1);
  assert.equal(place.nextStop, 'B');
});

test('a trip that has not left is not placed', () => {
  const trip = {
    operator: 'PAG',
    number: '60',
    to: 'Spiez',
    trip: { id: 'trip-1' },
    passList: [
      {
        station: {
          name: 'A',
          coordinate: { x: 46, y: 7 },
        },
        departure: '2026-12-20T21:00:00+0100',
        prognosis: { departure: '2026-12-20T21:00:00+0100' },
      },
      {
        station: {
          name: 'B',
          coordinate: { x: 46.1, y: 7.2 },
        },
        arrival: '2026-12-20T21:10:00+0100',
        prognosis: { arrival: '2026-12-20T21:10:00+0100' },
      },
    ],
  };
  assert.equal(estimateTrip(trip, Date.parse('2026-12-20T20:50:00+01:00')), null);
  const placed = estimateTrip(trip, Date.parse('2026-12-20T21:05:00+01:00'));
  assert.equal(placed.positionSource, 'schedule');
  assert.equal(placed.line, '60');
});
