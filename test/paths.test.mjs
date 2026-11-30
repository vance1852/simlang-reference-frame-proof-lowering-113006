import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzePathCase, comparePaths, evaluateOps } from '../src/paths.mjs';
import { applyPoint } from '../src/geometry.mjs';

const ranges = { theta: [-10, 10] };

test('参数范围内两路径可相互替代时，给出版本与可替代角度范围', () => {
  const verdict = analyzePathCase(
    {
      name: 'small-angle',
      ops: [{ turn: { ref: 'theta' } }, { shift: [2, 0] }, { turn: { neg: { ref: 'theta' } } }],
      compareWith: [{ shift: [2, 0] }],
      tolerance: 0.5,
    },
    ranges,
    { version: 2 },
  );
  assert.equal(verdict.interchangeable, true);
  assert.match(verdict.conclusion, /v2/);
  assert.ok(verdict.analytic.allowableAbsThetaDeg >= 14);
  assert.ok(verdict.analytic.interchangeableWithinDeclaredRange);
});

test('超出容差时返回一组让差异超过容差的具体观测', () => {
  const verdict = analyzePathCase(
    {
      name: 'right-angle',
      ops: [{ turn: 90 }, { shift: [2, 0] }, { turn: -90 }],
      compareWith: [{ shift: [2, 0] }],
      tolerance: 0.5,
    },
    {},
    { version: 2 },
  );
  assert.equal(verdict.interchangeable, false);
  assert.ok(verdict.gridVerdict.counterexample.deviation > 0.5);
  assert.match(verdict.gridVerdict.counterexample.observation, /偏差/);
  // 反例必须是真实可执行的观测，而不是抽样伪影
  const TA = evaluateOps(verdict.gridVerdict.counterexample && [{ turn: 90 }, { shift: [2, 0] }, { turn: -90 }], {});
  const p = verdict.gridVerdict.worstCase.probePoint;
  assert.deepEqual(applyPoint(TA, p).map((x) => +x.toFixed(9)), verdict.gridVerdict.worstCase.outputA.map((x) => +x.toFixed(9)));
});

test('无参数恒等路径偏差为零', () => {
  const r = comparePaths([{ shift: [1, 1] }], [{ shift: [1, 1] }], {}, { tolerance: 0 });
  assert.equal(r.interchangeable, true);
  assert.equal(r.worstCase.deviation, 0);
});
