import test from 'node:test';
import assert from 'node:assert/strict';
import { parseProgram } from '../src/dsl.mjs';
import { buildModel } from '../src/model.mjs';
import { distanceUncertainty, poseUncertainty, jacobian } from '../src/uncertainty.mjs';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../fixtures/round2/program.txt', import.meta.url), 'utf8');
const model = buildModel(parseProgram(source));

test('共享校准量在纯平移链的间距中完全对消，误差上界为零', () => {
  const r = distanceUncertainty(model, 'a', 'b', { fit: 1, mode: 'shared' });
  assert.equal(r.cancels, true);
  assert.ok(r.errorBound < 1e-9);
  assert.deepEqual(r.paramNames, ['d']); // 同名参数只有一列，相关性保留
});

test('把两个安装偏差误当独立误差，会把可证实间距算成未知', () => {
  const r = distanceUncertainty(model, 'a', 'b', { fit: 1, mode: 'independent' });
  assert.equal(r.cancels, false);
  // d ∈ [-1,1] 半宽 1，独立两点各偏一份，线性化上界 = 2
  assert.ok(Math.abs(r.errorBound - 2) < 1e-6);
  assert.deepEqual(r.paramNames, ['d#a', 'd#b']);
});

test('同帧两点即便独立取偏差，旋转+平移仍保持点距；跨帧独立偏差才破坏间距', () => {
  const shared = distanceUncertainty(model, 'p', 'q', { fit: 1, mode: 'shared' });
  const sameFrameIndependent = distanceUncertainty(model, 'p', 'q', { fit: 1, mode: 'independent' });
  assert.ok(shared.errorBound < 1e-9);
  // 同帧两点共用同一刚体贴装：刚体变换保持距离，独立实例化也救不出误差
  assert.ok(sameFrameIndependent.errorBound < 1e-7);

  // 跨帧：cam 的 p 与 rig 的 b 各持一份独立杠杆臂，间距上界严格为正
  const cross = distanceUncertainty(model, 'p', 'b', { fit: 1, mode: 'independent' });
  assert.ok(cross.errorBound > 0);
  const crossShared = distanceUncertainty(model, 'p', 'b', { fit: 1, mode: 'shared' });
  assert.ok(crossShared.errorBound <= cross.errorBound);
});

test('位姿协方差传播保留共享参数相关，且误差上界不依赖抽样', () => {
  const pose = poseUncertainty(model, 'rig', { fit: 1 });
  assert.equal(pose.paramNames.length, 1);
  assert.equal(pose.covariance.length, 3);
  assert.ok(pose.bound.positionNorm >= 1 - 1e-9); // d 半宽 1
  assert.equal(pose.bound.theta, 0);
});

test('雅可比有限差分在零参数处仍可分辨独立扰动', () => {
  const J = jacobian((v) => [v[0] - v[1]], [0, 0], 1)[0];
  assert.deepEqual(J.map((x) => Math.round(x)), [1, -1]);
});
