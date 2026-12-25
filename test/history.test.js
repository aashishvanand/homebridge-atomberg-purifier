import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HomebridgeAPI } from '../node_modules/homebridge/dist/api.js';
import { PurifierAccessory } from '../dist/accessory.js';
import { dailyAverage, record, restore } from '../dist/history.js';
import { decode } from '../dist/protocol.js';
import { ID, status } from './fixture.js';

const DAY = 86_400_000;

test('averages over a rolling week', () => {
  let samples = [];
  // 10 L a day for 20 days, then 20 L a day for 10 days, read every 6 hours.
  const litresAt = day => day <= 20 ? 1000 + 10 * day : 1200 + 20 * (day - 20);
  for (let day = 0; day <= 30; day += 0.25) {
    samples = record(samples, litresAt(day), day * DAY);
    if (day === 0.75) {
      assert.equal(dailyAverage(samples, litresAt(day), day * DAY), undefined);
    }
    if (day === 15) {
      assert.equal(dailyAverage(samples, litresAt(day), day * DAY), 10);
    }
  }
  assert.equal(dailyAverage(samples, litresAt(30), 30 * DAY), 20);
  assert.ok(samples.length <= 9);
});

test('starts again after a counter reset or a clock change', () => {
  const samples = [{ time: 0, litres: 100 }, { time: DAY, litres: 110 }];
  assert.deepEqual(record(samples, 5, 2 * DAY), [{ time: 2 * DAY, litres: 5 }]);
  assert.deepEqual(record(samples, 110, 0), [{ time: 0, litres: 110 }]);
  assert.equal(record(samples, 111, 1.5 * DAY), samples);
});

test('ignores damaged cache data', () => {
  assert.deepEqual(restore(undefined), []);
  assert.deepEqual(restore([null, { time: 'x', litres: 1 }, { time: 1, litres: 2 }]), [{ time: 1, litres: 2 }]);
});

test('shows runtime at once and the daily average after a day, across restarts', async () => {
  const api = new HomebridgeAPI();
  let saves = 0;
  api.updatePlatformAccessories = () => { saves++; };
  const accessory = new api.platformAccessory('Purifier', api.hap.uuid.generate(ID));
  const options = { replaceThreshold: 10, filterTiles: false };
  const find = name => accessory.getServiceById(api.hap.Service.ContactSensor, 'replace-filter')
    .characteristics.find(c => c.displayName === name);

  const first = new PurifierAccessory(api, accessory, ID, options);
  first.update(decode(status({ 19: '2500000' })).state, 0);
  first.update(decode(status({ 19: '2501000' })).state, DAY / 2);
  assert.equal(await find('Runtime').handleGetRequest(), 600);
  assert.equal(find('Daily Average'), undefined);
  assert.equal(saves, 1);

  accessory.context = JSON.parse(JSON.stringify(accessory.context));
  const second = new PurifierAccessory(api, accessory, ID, options);
  second.update(decode(status({ 19: '2524000' })).state, 2 * DAY);
  assert.equal(await find('Daily Average').handleGetRequest(), 12);
});
