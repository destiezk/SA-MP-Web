import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MessageChannel } from 'node:worker_threads';
import { type DatagramPort, MessagePortTransport } from './message-port-transport.js';

function tick(): Promise<void> { return new Promise((resolve) => setImmediate(resolve)); }

test('port datagrams preserve view boundaries without detaching caller buffers; close stops delivery', async (context) => {
  const channel = new MessageChannel();
  const a = new MessagePortTransport(channel.port1 as unknown as DatagramPort);
  const b = new MessagePortTransport(channel.port2 as unknown as DatagramPort);
  context.after(() => { a.close(); b.close(); });
  const received = new Promise<Uint8Array>((resolve) => b.onReceive(resolve));
  const original = new Uint8Array([0, 1, 2, 3, 4]);
  a.send(original.subarray(1, 4));
  assert.deepEqual([...await received], [1, 2, 3]);
  assert.equal(original.byteLength, 5);
  let closedReason = '';
  b.onClose((reason) => { closedReason = reason; });
  a.close('finished');
  for (let i = 0; i < 5 && !closedReason; i++) await tick();
  assert.equal(closedReason, 'finished');
  b.send(new Uint8Array([9]));
});

test('port sends have bounded credit, drop oversize datagrams and resume after acknowledgments', () => {
  const sent: unknown[] = [];
  const port: DatagramPort = { onmessage: null, postMessage: (message) => { sent.push(message); }, start() {}, close() {} };
  const transport = new MessagePortTransport(port, 2);
  transport.send(new Uint8Array([1]));
  transport.send(new Uint8Array([2]));
  transport.send(new Uint8Array([3]));
  transport.send(new Uint8Array(1501));
  assert.equal(sent.length, 2);
  port.onmessage?.({ data: { type: 'ack' } });
  transport.send(new Uint8Array([4]));
  assert.equal(sent.length, 3);
  transport.close();
});
