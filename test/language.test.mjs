import test from 'node:test';
import assert from 'node:assert/strict';
import { parseProgram } from '../src/dsl.mjs';
import { buildModel, SemanticError, nominalValues } from '../src/model.mjs';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../fixtures/round2/program.txt', import.meta.url), 'utf8');

test('语言可声明帧组合、点/向量类型、安装 fit 与共享/独立校准量', () => {
  const ir = parseProgram(source);
  assert.ok(ir.frames.some((f) => f.name === 'cam' && f.fit === 1));
  assert.ok(ir.frames.some((f) => f.name === 'cam' && f.fit === 2));
  assert.deepEqual(ir.params.map((p) => p.name), ['d', 'theta']);
  assert.equal(ir.params[0].scope, 'shared');
  assert.equal(ir.params[1].scope, 'param');
  assert.ok(ir.observations.some((o) => o.norm === true));
  assert.ok(ir.observations.some((o) => o.expr.kind === 'project'));
});

test('旧版 program.txt 语法保持可解析', async () => {
  const old = await readFile(new URL('../fixtures/program.txt', import.meta.url), 'utf8');
  const model = buildModel(parseProgram(old));
  assert.ok(model.frames.has('cam'));
  assert.equal(model.pointDefs.size, 2);
});

test('点取含平移投影，向量只取线性部分', () => {
  const model = buildModel(parseProgram(source));
  const values = nominalValues(model.params);
  const p = model.projectPoint('cam', [4, 0], values, 'world', 1);
  const v = model.projectVector('cam', [3, 0], values, 'world', 1);
  // 链序 turn90 再 shift(d,0)：(4,0) 旋转到 (0,4) 再平移到 (d,4)，d 标称 0
  assert.ok(Math.abs(p[0]) < 1e-9 && Math.abs(p[1] - 4) < 1e-9);
  // 向量 (3,0) -> (0,3)，平移 d 无论多大都不出现
  assert.ok(Math.abs(v[0]) < 1e-9 && Math.abs(v[1] - 3) < 1e-9);
  const shifted = { ...values, d: 5 };
  const p2 = model.projectPoint('cam', [4, 0], shifted, 'world', 1);
  const v2 = model.projectVector('cam', [3, 0], shifted, 'world', 1);
  assert.ok(Math.abs(p2[0] - 5) < 1e-9 && Math.abs(p2[1] - 4) < 1e-9);
  assert.ok(Math.abs(v2[0]) < 1e-9 && Math.abs(v2[1] - 3) < 1e-9);
});

test('类型纪律：点减点得向量，点加向量非法，禁止隐式转换', () => {
  const bad = parseProgram('frame w; point p in w (1,0); point q in w (2,0); observe w(p)+w(q);');
  assert.throws(() => buildModel(bad), SemanticError);
  const good = parseProgram('frame w; point p in w (1,0); point q in w (2,0); observe w(p)-w(q) norm;');
  assert.doesNotThrow(() => buildModel(good));
  const vectorNorm = parseProgram('frame w; point p in w (1,0); point q in w (2,0); observe w(p)-w(q);');
  assert.doesNotThrow(() => buildModel(vectorNorm));
});

test('未声明坐标系与重复 fit 定义被拒绝', () => {
  assert.throws(() => buildModel(parseProgram('frame a in ghost shift (0,0);')), SemanticError);
  const dup = parseProgram('frame w; frame c in w shift (0,0) at fit=1; frame c in w shift (1,0) at fit=1;');
  assert.throws(() => buildModel(dup), SemanticError);
});
