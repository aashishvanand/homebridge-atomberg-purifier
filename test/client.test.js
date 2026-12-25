import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { test } from 'node:test';
import { PurifierClient } from '../dist/client.js';
import { ID } from './fixture.js';

test('reports a port in use, then recovers when it is free', async () => {
  const blocker = createSocket('udp4').bind(0);
  await once(blocker, 'listening');
  const { port } = blocker.address();
  const client = new PurifierClient(port, 5600, 50);
  try {
    const failed = once(client, 'error');
    client.start();
    assert.equal((await failed)[0].code, 'EADDRINUSE');
    client.read('127.0.0.1');
    const listening = once(client, 'listening');
    blocker.close();
    await listening;
    const received = once(client, 'message');
    const sender = createSocket('udp4');
    sender.send(`${ID}_W2`, port, '127.0.0.1', () => sender.close());
    assert.equal((await received)[0].id, ID);
  } finally {
    client.stop();
  }
});

test('a bad address does not throw', async () => {
  const client = new PurifierClient(0);
  const listening = once(client, 'listening');
  client.start();
  await listening;
  client.read('not an address');
  await new Promise(resolve => setTimeout(resolve, 200));
  client.stop();
  client.read('127.0.0.1');
});
