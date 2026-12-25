import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decode, normalizeId } from '../dist/protocol.js';
import { ID, status } from './fixture.js';

test('decodes a full status', () => {
  const message = decode(status());
  assert.equal(message.type, 'status');
  assert.equal(message.id, ID);
  assert.deepEqual(message.state, {
    firmware: '87', mode: 'Adaptive', inputTds: 1000.4, outputTds: 80.6,
    lifetimeWater: 2500, waterSaved: 6600, tankLevel: 8, runtime: 600,
    filters: { pre: 80, sediment: 80, carbon: 80, ro: 80, uf: 90, uv: 90, pump: 90, alkaliser: 80 },
  });
});

test('accepts the 53 and 61 field variants', () => {
  assert.equal(decode(status({}, 53)).state.filters.ro, 80);
  assert.equal(decode(status({}, 61)).state.filters.ro, 80);
});

test('uses the raw counters for the first 100 scaled litres', () => {
  const { filters } = decode(status({ 40: '100000', 24: '40000', 25: '20000' })).state;
  assert.equal(filters.pre, 100);
  assert.equal(filters.ro, 100);
  assert.equal(decode(status({ 40: '100000', 24: '1250000', 25: '0' })).state.filters.ro, 90);
});

test('invalid counters are unknown, never zero', () => {
  const { state } = decode(status({ 6: '', 40: 'nan', 26: '-5' }));
  assert.equal(state.inputTds, undefined);
  assert.equal(state.filters.pre, undefined);
  assert.equal(state.filters.ro, undefined);
  assert.equal(state.filters.uv, undefined);
  assert.equal(state.filters.uf, 90);
});

test('life is kept within 0 to 100', () => {
  assert.equal(decode(status({ 19: '99999999' })).state.filters.alkaliser, 0);
});

test('decodes beacons and ignores everything else', () => {
  assert.deepEqual(decode(Buffer.from(`${ID}_W2`)), { type: 'beacon', id: ID });
  for (const text of ['', `${ID}_R1`, 'hello', 'abc', Buffer.from('null').toString('hex'), Buffer.from('{"a":1}').toString('hex')]) {
    assert.equal(decode(Buffer.from(text)), undefined);
  }
  assert.equal(decode(status({ 2: 'R1' })), undefined);
  assert.equal(decode(status({}, 40)), undefined);
  assert.equal(decode(Buffer.alloc(9000, 'a')), undefined);
});

test('normalizes device IDs', () => {
  assert.equal(normalizeId('02:00:00-00:00:0A'), '02000000000a');
  assert.equal(normalizeId('nope'), undefined);
});
