import test from 'node:test';
import assert from 'node:assert/strict';
import { connect, createServer } from 'node:net';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { reassemble, frameStream, encodeSessions } from '../src/wire.mjs';
import { readBundle } from '../src/bundle.mjs';

test('round2 两个会话的分片重组为完整装夹/采样事件', async () => {
  const sessions = JSON.parse(await readFile(new URL('../fixtures/round2/wire.json', import.meta.url), 'utf8'));
  const records = sessions.flatMap((chunks) => reassemble(chunks));
  assert.equal(records.length, 5);
  assert.ok(records.some((r) => r.record.kind === 'mounted' && r.record.fit === 2));
  assert.ok(records.every((r) => r.channel === 'events'));
});

test('增量组帧在任意分片边界下得到同一序列', async () => {
  const sessions = JSON.parse(await readFile(new URL('../fixtures/round2/wire.json', import.meta.url), 'utf8'));
  const stream = frameStream();
  const got = [];
  for (const chunks of sessions) {
    for (const hex of chunks) got.push(...stream.push(Buffer.from(hex, 'hex')));
  }
  got.push(...stream.flush());
  const whole = sessions.flatMap((chunks) => reassemble(chunks));
  assert.deepEqual(got, whole);
});

test('回环 TCP 重传 round2 报文，字节原样', async () => {
  const sessions = JSON.parse(await readFile(new URL('../fixtures/round2/wire.json', import.meta.url), 'utf8'));
  let index = 0;
  const relay = createServer((socket) => {
    const chunks = sessions[index++];
    for (const chunk of chunks) socket.write(Buffer.from(chunk, 'hex'));
    socket.end();
  });
  relay.listen({ host: '127.0.0.1', port: 0 });
  await once(relay, 'listening');
  try {
    const { port } = relay.address();
    for (const chunks of sessions) {
      const observed = [];
      const client = connect({ host: '127.0.0.1', port });
      for await (const buf of client) observed.push(buf);
      assert.equal(Buffer.concat(observed).toString('hex'), chunks.join(''));
    }
  } finally {
    relay.close();
    await once(relay, 'close');
  }
});

test('编码与重组互逆', () => {
  const recs = [{ a: 1 }, { b: '中文' }];
  const sessions = encodeSessions([recs]);
  assert.deepEqual(reassemble(sessions[0]).map((r) => r.record ?? r), recs);
});

test('资料包可按清单读取并通过 SHA-256 校验', async () => {
  const ok = await readBundle(new URL('../fixtures/round2/', import.meta.url).pathname);
  assert.ok(ok.files['program.txt']);
  assert.ok(ok.files['wire.json']);
});
