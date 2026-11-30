import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

test("两个全局读数各有范围但共享同一偏移。", async () => {
  const source = new URL('./fixtures/records.json', import.meta.url);
  const records = JSON.parse(await readFile(source, 'utf8'));
  assert.deepEqual(records.events[1].x.map((x,i)=>x-records.events[2].x[i]),[3,3]);
  assert.notEqual(records.events[3].fit,records.events[4].fit);
});
