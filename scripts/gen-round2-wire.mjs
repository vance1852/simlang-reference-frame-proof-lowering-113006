// 一次性夹具生成器：把 round2 事件编码为两个 TCP 会话的十六进制分片。
// 生成结果固化进 fixtures/round2/wire.json，本脚本用于复验生成过程。
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { encodeSessions } from '../src/wire.mjs';

const records = JSON.parse(await readFile(join('fixtures/round2/records.json'), 'utf8'));
const sessions = encodeSessions([
  records.events.slice(0, 2).map((record) => ({ channel: 'events', session: 'desk', record })),
  records.events.slice(2).map((record) => ({ channel: 'events', session: 'sense', record })),
]);
await writeFile(join('fixtures/round2/wire.json'), JSON.stringify(sessions, null, 2) + '\n');
console.log('wire.json 已生成，会话数', sessions.length);
