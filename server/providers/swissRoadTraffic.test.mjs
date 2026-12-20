import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseMeasured,
  parseSites,
  parseSituations,
  tag,
  tmcCoord,
  vehiclesInLastMinute,
} from './swissRoadTraffic.js';

test('hourly flow divisible by 60 becomes vehicles in the last minute', () => {
  assert.equal(vehiclesInLastMinute(120), 2);
  assert.equal(vehiclesInLastMinute(0), 0);
});

test('speed tag ignores the averageVehicleSpeed wrapper', () => {
  const xml =
    '<dx223:averageVehicleSpeed><dx223:speed>46</dx223:speed></dx223:averageVehicleSpeed>';
  assert.equal(tag(xml, 'speed'), '46');
});

test('one detector keeps car and lorry readings apart', () => {
  const sites = parseSites(`
    <measurementSiteRecord id="BE.CH:3231.01">
      <latitude>46.7</latitude><longitude>7.8</longitude>
      <measurementSpecificCharacteristics index="11">
        <specificMeasurementValueType>trafficFlow</specificMeasurementValueType>
        <vehicleType>car</vehicleType>
      </measurementSpecificCharacteristics>
      <measurementSpecificCharacteristics index="12">
        <specificMeasurementValueType>trafficSpeed</specificMeasurementValueType>
        <vehicleType>car</vehicleType>
      </measurementSpecificCharacteristics>
      <measurementSpecificCharacteristics index="21">
        <specificMeasurementValueType>trafficFlow</specificMeasurementValueType>
        <vehicleType>lorry</vehicleType>
      </measurementSpecificCharacteristics>
    </measurementSiteRecord>`);
  const { measured } = parseMeasured(`
    <siteMeasurements>
      <measurementSiteReference id="BE.CH:3231.01"></measurementSiteReference>
      <measurementTimeDefault>2026-12-20T20:34:00Z</measurementTimeDefault>
      <measuredValue index="11"><vehicleFlowRate>120</vehicleFlowRate></measuredValue>
      <measuredValue index="12"><averageVehicleSpeed><speed>46</speed></averageVehicleSpeed></measuredValue>
      <measuredValue index="21"><vehicleFlowRate>0</vehicleFlowRate></measuredValue>
    </siteMeasurements>`);
  assert.equal(sites.get('BE.CH:3231.01').lat, 46.7);
  assert.equal(sites.get('BE.CH:3231.01').lane, null);
  assert.equal(measured.get('BE.CH:3231.01').values['11'].flow, 120);
  assert.equal(measured.get('BE.CH:3231.01').values['12'].speed, 46);
});

test('TMC integer coordinates become WGS84 degrees', () => {
  assert.equal(tmcCoord('+00612956'), 6.12956);
  assert.equal(tmcCoord('+4621373'), 46.21373);
});

test('an active situation is placed from its TMC point', () => {
  const tables = { '7.5': new Map([['11187', { lat: 46.2, lon: 6.1 }]]) };
  const situations = parseSituations(
    `<situationRecord xsi:type="dx:AbnormalTraffic" id="situation.1">
      <validityStatus>active</validityStatus>
      <value lang="de-CH">A2 Gotthard</value>
      <alertCLocationTableVersion>7.5</alertCLocationTableVersion>
      <specificLocation>11187</specificLocation>
    </situationRecord>`,
    tables,
  );
  assert.equal(situations.length, 1);
  assert.equal(situations[0].lat, 46.2);
  assert.equal(situations[0].text, 'A2 Gotthard');
});
