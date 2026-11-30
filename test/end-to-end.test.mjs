import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, cp, writeFile, rm, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execute } from '../run.mjs';
import { readBundle } from '../src/bundle.mjs';
import { createHash } from 'node:crypto';

test('端到端：语言→编译→双路径→台账→证据回查全链路可复验', async () => {
  const report = await execute('fixtures/round2', { target: 'desk' });
  assert.equal(report.fit, 2);
  // 共享/独立对照确实产出分歧
  const rig = report.sections.distance.find((d) => d.frame === 'rig');
  assert.ok(rig.shared.errorBound < 1e-9);
  assert.ok(rig.independent.errorBound > 1);
  // 一条可替代、一条不可替代并带反例（按名称定位，不依赖数组顺序）
  const byName = Object.fromEntries(report.sections.paths.map((p) => [p.name, p]));
  assert.equal(byName['conjugate-within-tolerance'].interchangeable, true);
  assert.equal(byName['conjugate-exceeds-tolerance'].interchangeable, false);
  assert.ok(byName['conjugate-exceeds-tolerance'].gridVerdict.counterexample.deviation > 0.5);
  assert.equal(report.sections.ledger.audit.canJudgeAbsolutePose, false);
  // 证据回查：同一坐标在所有成功编译的目标下 id 稳定（被 cap 拒绝的目标不产生证据）
  const ok = report.sections.traceability.filter((t) => t.point === 'p' && !t.rejected);
  assert.ok(ok.length >= 2);
  const ids = new Set(ok.map((t) => t.evidenceId));
  assert.equal(ids.size, 1);
});

test('换目标继续编译：desk 运行时帧、bare 静态矩阵、nano 被 cap 拒绝', async () => {
  const desk = await execute('fixtures/round2', { target: 'desk' });
  const bare = await execute('fixtures/round2', { target: 'bare' });
  const nano = await execute('fixtures/round2', { target: 'nano' });
  assert.equal(desk.sections.compilation.frames.cam.pipelineKind, 'runtime-frames');
  assert.equal(bare.sections.compilation.frames.cam.pipelineKind, 'static-matrix');
  assert.match(nano.sections.compilation.frames.cam.compileError, /cap/);
});

test('换 fit 重新审计：fit=1 下绝对位姿证据有效', async () => {
  const report = await execute('fixtures/round2', { target: 'desk', fit: 1 });
  assert.equal(report.sections.ledger.audit.owedCalibration.length, 0);
});

test('资料字节被篡改时哈希校验拒绝执行', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'round2-tamper-'));
  try {
    await cp('fixtures/round2', dir, { recursive: true });
    await appendFile(join(dir, 'records.json'), '\n');
    await assert.rejects(execute(dir, {}), /清单不符/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('换模型（shared→independent）后证据坐标仍可回查同一条差值', async () => {
  const shared = await execute('fixtures/round2', { target: 'bare', model: 'shared' });
  const independent = await execute('fixtures/round2', { target: 'bare', model: 'independent' });
  const id = (r, point) => r.sections.traceability.find((t) => t.target === 'bare' && t.point === point).evidenceId;
  assert.equal(id(shared, 'p'), id(independent, 'p'));
});

test('重新生成清单后资料恢复可读', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'round2-rehash-'));
  try {
    await cp('fixtures/round2', dir, { recursive: true });
    await writeFile(join(dir, 'records.json'), JSON.stringify({ version: 99 }));
    const manifest = {};
    for (const f of ['program.txt', 'records.json', 'wire.json']) {
      const { readFile } = await import('node:fs/promises');
      manifest[f] = createHash('sha256').update(await readFile(join(dir, f))).digest('hex');
    }
    await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    const bundle = await readBundle(dir);
    assert.equal(JSON.parse(bundle.files['records.json'].toString('utf8')).version, 99);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
