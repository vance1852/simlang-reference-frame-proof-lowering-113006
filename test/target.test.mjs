import test from 'node:test';
import assert from 'node:assert/strict';
import { parseProgram } from '../src/dsl.mjs';
import { buildModel } from '../src/model.mjs';
import { compileChain, compileObservation, withProfile, CompileError, TARGET_PROFILES } from '../src/target.mjs';
import { VirtualMachine } from '../src/vm.mjs';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../fixtures/round2/program.txt', import.meta.url), 'utf8');
const model = buildModel(parseProgram(source));

test('desk 目标编译为运行时帧管线并随附位移误差上界', () => {
  const pipe = compileChain(model, 'cam', { profile: withProfile('desk'), fit: 2 });
  assert.equal(pipe.kind, 'runtime-frames');
  assert.ok(pipe.guarantees.errorBound.positionNorm > 0);
  assert.ok(pipe.guarantees.paramNames.includes('d'));
});

test('无运行时帧目标编译为静态编成矩阵，虚拟机可执行', () => {
  const pipe = compileChain(model, 'cam', { profile: withProfile('bare'), fit: 2 });
  assert.equal(pipe.kind, 'static-matrix');
  assert.equal(pipe.ops[0].op, 'matmul');
  assert.equal(pipe.ops[0].dimension, 3);
  const vm = new VirtualMachine({ profile: TARGET_PROFILES.bare });
  const out = vm.runPoint(pipe, [4, 0]);
  // 与模型直接投影一致
  const expected = model.projectPoint('cam', [4, 0], { d: 0 }, 'world', 2);
  assert.ok(Math.abs(out[0] - expected[0]) < 1e-12 && Math.abs(out[1] - expected[1]) < 1e-12);
});

test('f64→f32 必须显式 convert 并报告舍入上界，不做隐式转换', () => {
  const pipe = compileChain(model, 'rig', { profile: withProfile('micro'), fit: 1 });
  const convert = pipe.ops.find((o) => o.op === 'convert');
  assert.ok(convert);
  assert.equal(convert.explicit, true);
  assert.ok(convert.roundoff.perElementAbs >= 0);
});

test('超过 cap 的矩阵维度被拒绝，可换目标继续编译', () => {
  assert.throws(() => compileChain(model, 'cam', { profile: withProfile('nano'), fit: 2 }), CompileError);
  // 同一模型换到 desk 即可继续
  assert.doesNotThrow(() => compileChain(model, 'cam', { profile: withProfile('desk'), fit: 2 }));
});

test('向量执行跳过全部平移边', () => {
  const pipe = compileChain(model, 'rig', { profile: withProfile('desk'), fit: 1 });
  const vm = new VirtualMachine({ profile: TARGET_PROFILES.desk });
  const out = vm.runVector(pipe, [3, 0]);
  assert.deepEqual(out, [3, 0]); // rig 只有平移，向量投影必须恒等
});

test('观测编译产出语义合法的双管线并标注点距语义', () => {
  const obs = model.ir.observations.find((o) => o.norm === true);
  const compiled = compileObservation(model, obs, { profile: withProfile('bare'), fit: 1 });
  assert.equal(compiled.kind, 'distance');
  assert.equal(compiled.points.pointA, 'p');
  assert.equal(compiled.points.pointB, 'q');
  assert.match(compiled.semantic, /点-点=向量/);
  assert.equal(compiled.pipelines.A.kind, 'static-matrix');
});

test('运行时帧与静态矩阵两条管线对同一点给出一致结果', () => {
  const rt = compileChain(model, 'cam', { profile: withProfile('desk'), fit: 1 });
  const sm = compileChain(model, 'cam', { profile: withProfile('bare'), fit: 1 });
  const a = new VirtualMachine({ profile: TARGET_PROFILES.desk }).runPoint(rt, [4, 0]);
  const b = new VirtualMachine({ profile: TARGET_PROFILES.bare }).runPoint(sm, [4, 0]);
  assert.ok(Math.abs(a[0] - b[0]) < 1e-12 && Math.abs(a[1] - b[1]) < 1e-12);
});
