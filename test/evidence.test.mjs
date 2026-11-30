import test from 'node:test';
import assert from 'node:assert/strict';
import { EvidenceStore } from '../src/evidence.mjs';

test('证据 id 由语义坐标稳定生成，与目标/数值格式无关', () => {
  const id1 = EvidenceStore.stableId('point-world', { frame: 'cam', local: [4, 0] });
  const id2 = EvidenceStore.stableId('point-world', { frame: 'cam', local: [4, 0] });
  const id3 = EvidenceStore.stableId('point-world', { frame: 'cam', local: [1, 0] });
  assert.equal(id1, id2);
  assert.notEqual(id1, id3);
});

test('同一坐标在不同目标下的多次产生归入同一证据并保留变体', () => {
  const store = new EvidenceStore();
  const coords = { frame: 'cam', local: [4, 0] };
  store.add({ kind: 'point-world', coordinates: coords, value: [0, 4], fit: 2, provenance: { target: 'desk', pipeline: 'runtime-frames' } });
  store.add({ kind: 'point-world', coordinates: coords, value: [0, 4], fit: 2, provenance: { target: 'bare', pipeline: 'static-matrix' } });
  const found = store.findByCoordinates('point-world', coords);
  assert.equal(found.variants.length, 2);
  assert.deepEqual(found.variants.map((v) => v.target).sort(), ['bare', 'desk']);
});

test('可回查一条差值使用的同一坐标与证据', () => {
  const store = new EvidenceStore();
  const id = store.add({
    kind: 'distance',
    coordinates: { A: [4, 0], B: [1, 0] },
    value: 3,
    fit: 1,
    provenance: { target: 'desk' },
  });
  const back = store.get(id);
  assert.equal(back.value, 3);
  assert.deepEqual(back.coordinates, { A: [4, 0], B: [1, 0] });
});
