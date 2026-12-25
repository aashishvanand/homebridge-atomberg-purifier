import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { HomebridgeAPI } from '../node_modules/homebridge/dist/api.js';
import { PurifierClient } from '../dist/client.js';
import { AtombergPurifierPlatform } from '../dist/platform.js';
import { ID, status } from './fixture.js';

const log = Object.fromEntries(['info', 'warn', 'error', 'debug'].map(level => [level, () => {}]));

async function freePort() {
  const socket = createSocket('udp4').bind(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  return port;
}

/** Answers reads like a purifier, except that it replies by unicast. */
async function setup(config = {}, cached = []) {
  const purifier = createSocket('udp4').bind(0, '127.0.0.1');
  await once(purifier, 'listening');
  const statePort = await freePort();
  const fake = { reads: [], reply: () => status() };
  const send = data => purifier.send(data, statePort, '127.0.0.1');
  purifier.on('message', data => {
    fake.reads.push(data.toString());
    const reply = fake.reply();
    if (reply) {
      send(reply);
    }
  });
  const api = new HomebridgeAPI();
  const added = [];
  api.registerPlatformAccessories = (_plugin, _platform, list) => added.push(...list);
  api.updatePlatformAccessories = () => {};
  const platform = new AtombergPurifierPlatform(log, { platform: 'AtombergPurifier', ...config }, api,
    new PurifierClient(statePort, purifier.address().port));
  cached.forEach(accessory => platform.configureAccessory(accessory));
  api.signalFinished();
  await sleep(50);
  return { api, added, fake, platform, send, stop: () => { api.signalShutdown(); purifier.close(); } };
}

const value = async (accessory, service, subtype, type) =>
  accessory.getServiceById(service, subtype).getCharacteristic(type).handleGetRequest();

test('finds a purifier from its beacon and publishes its readings', async () => {
  const t = await setup();
  try {
    t.send(`${ID}_W2`);
    await sleep(150);
    assert.equal(t.added.length, 1);
    assert.deepEqual([...new Set(t.fake.reads)], ['{"read":1}']);
    const { Service: S, Characteristic: C } = t.api.hap;
    const [accessory] = t.added;
    assert.equal(await value(accessory, S.LightSensor, 'input-tds', C.CurrentAmbientLightLevel), 1000);
    assert.equal(await value(accessory, S.LightSensor, 'output-tds', C.CurrentAmbientLightLevel), 81);
    assert.equal(await value(accessory, S.FilterMaintenance, 'filter-ro', C.FilterLifeLevel), 80);
    assert.equal(await value(accessory, S.ContactSensor, 'replace-filter', C.ContactSensorState), 0);
    assert.equal(accessory.getServiceById(S.HumiditySensor, 'tile-ro'), undefined);
    const mode = accessory.getServiceById(S.ContactSensor, 'replace-filter').characteristics.find(c => c.displayName === 'Purification Mode');
    assert.equal(mode.value, 'Adaptive');
  } finally {
    t.stop();
  }
});

test('opens the replace sensor at the threshold', async () => {
  const t = await setup({ replaceThreshold: 10 });
  try {
    t.fake.reply = () => status({ 19: '11250000' });
    t.send(`${ID}_W2`);
    await sleep(150);
    const { Service: S, Characteristic: C } = t.api.hap;
    const [accessory] = t.added;
    assert.equal(await value(accessory, S.FilterMaintenance, 'filter-alkaliser', C.FilterLifeLevel), 10);
    assert.equal(await value(accessory, S.FilterMaintenance, 'filter-alkaliser', C.FilterChangeIndication), 1);
    assert.equal(await value(accessory, S.FilterMaintenance, 'filter-ro', C.FilterChangeIndication), 0);
    assert.equal(await value(accessory, S.ContactSensor, 'replace-filter', C.ContactSensorState), 1);
  } finally {
    t.stop();
  }
});

test('goes unavailable without inventing readings, then recovers', async () => {
  const t = await setup({ devices: [{ id: ID, name: 'Kitchen', ip: '127.0.0.1' }] });
  try {
    await sleep(100);
    const { Service: S, Characteristic: C } = t.api.hap;
    const [accessory] = t.added;
    assert.equal(accessory.displayName, 'Kitchen');
    const read = () => value(accessory, S.LightSensor, 'input-tds', C.CurrentAmbientLightLevel);
    const active = () => accessory.getServiceById(S.LightSensor, 'input-tds').getCharacteristic(C.StatusActive).value;
    assert.equal(await read(), 1000);
    assert.equal(active(), true);

    const device = t.platform.devices.get(ID);
    t.fake.reply = () => undefined;
    device.lastStatus = 0;
    t.platform.started = 0;
    t.platform.poll();
    await assert.rejects(read);
    assert.equal(active(), false);

    t.fake.reply = () => status({ 6: '900' });
    t.platform.poll();
    await sleep(100);
    assert.equal(await read(), 900);
    assert.equal(active(), true);
  } finally {
    t.stop();
  }
});

test('reuses the cached accessory and toggles filter tiles', async () => {
  const first = await setup({ filterTiles: true });
  first.send(`${ID}_W2`);
  await sleep(150);
  first.stop();
  const { Service: S, Characteristic: C } = first.api.hap;
  const [accessory] = first.added;
  assert.equal(await value(accessory, S.HumiditySensor, 'tile-ro', C.CurrentRelativeHumidity), 80);

  const second = await setup({}, [accessory]);
  try {
    await sleep(100);
    assert.equal(second.added.length, 0);
    assert.equal(accessory.getServiceById(S.HumiditySensor, 'tile-ro'), undefined);
    assert.equal(await value(accessory, S.FilterMaintenance, 'filter-ro', C.FilterLifeLevel), 80);
  } finally {
    second.stop();
  }
});
