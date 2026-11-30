import test from 'node:test';
import assert from 'node:assert/strict';
import { Ledger } from '../src/ledger.mjs';
import { readFile } from 'node:fs/promises';

const records = JSON.parse(await readFile(new URL('../fixtures/round2/records.json', import.meta.url), 'utf8'));

test('审计上次装夹、加载路径与点位结果是否可用于本轮判断', () => {
  const ledger = new Ledger(records.events);
  const audit = ledger.audit(2);
  assert.equal(audit.canJudgeDistance, true); // fit=1 的有证距离可沿用
  assert.equal(audit.canJudgeAbsolutePose, false); // 新装夹欠校准
  assert.ok(audit.owedCalibration.some((o) => o.frame === 'cam' && o.fit === 2));
  assert.ok(audit.staleAbsoluteEvidence.length >= 2);
});

test('改挂接后：旧有证距离因刚体不变量继续适用，同时指出新装夹欠的校验', () => {
  const ledger = new Ledger(records.events);
  const review = ledger.remountReview(1, 2);
  assert.deepEqual(review.distanceEvidenceCarried, [3]);
  assert.match(review.whyOldDistanceStillApplies, /刚体/);
  assert.ok(review.whatNewMountStillOwes.some((o) => o.missing.includes('校准')));
});

test('完成本 fit 校准后绝对位姿判断解锁', () => {
  const events = [
    ...records.events,
    { device: 'desk', kind: 'calibrated', fit: 2, frame: 'cam', residual: 0.01 },
  ];
  const audit = new Ledger(events).audit(2);
  assert.ok(!audit.owedCalibration.some((o) => o.frame === 'cam'));
});

test('迟到证据被单独标记，不静默并入本轮', () => {
  const audit = new Ledger(records.events).audit(2);
  assert.ok(audit.lateEvidence.some((e) => e.difference === 3));
});
