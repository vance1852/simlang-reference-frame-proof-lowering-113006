// 目标端能力描述与编译器。
// 每条目标声明自己支持什么；编译必须同时保住：
//   1) 位移误差上界（来自不确定度模块，随管线一起交付）
//   2) 一条语义合法的目标管线（点走 point 操作、向量走 vector 操作）
// 禁止只按数值格式做隐式转换：目标要求 f32 而模型是 f64 时，必须显式 convert 且
// 要给出转换带来的舍入上界，否则编译失败。

import { homogeneous } from './geometry.mjs';
import { nominalValues } from './model.mjs';
import { poseUncertainty } from './uncertainty.mjs';

export const TARGET_PROFILES = {
  desk: { name: 'desk', runtimeFrames: true, matrix: true, cap: 4, float: 'f64' },
  bare: { name: 'bare', runtimeFrames: false, matrix: true, cap: 4, float: 'f64' },
  micro: { name: 'micro', runtimeFrames: false, matrix: true, cap: 3, float: 'f32' },
  nano: { name: 'nano', runtimeFrames: false, matrix: true, cap: 2, float: 'f32' },
};

export class CompileError extends Error {}

function assertCap(profile, dimension) {
  if (dimension > profile.cap) {
    throw new CompileError(`目标 ${profile.name} 的矩阵维度上限 cap=${profile.cap}，管线需要 ${dimension} 维`);
  }
}

// f64→f32 显式转换的逐元素舍入上界（相对 + 绝对）
function f32Roundoff(matrix) {
  let maxAbs = 0;
  for (const row of matrix) for (const v of row) maxAbs = Math.max(maxAbs, Math.abs(v));
  const eps32 = 2 ** -23;
  return { kind: 'f32-roundoff', perElementAbs: maxAbs * eps32, maxAbs };
}

function checkFloatPolicy(profile, modelFloat) {
  if (profile.float === modelFloat) return { converted: false };
  if (profile.float === 'f32' && modelFloat === 'f64') return null; // 由调用方补显式 convert
  throw new CompileError(`不支持的数值格式 ${modelFloat} → ${profile.float}，不做隐式转换`);
}

// 把一条安装边链编译为目标管线
export function compileChain(model, frameName, { profile = TARGET_PROFILES.desk, fit = null, modelFloat = 'f64' } = {}) {
  const edges = model.chainUp(frameName, fit);
  const values = nominalValues(model.params);
  const pose = poseUncertainty(model, frameName, { fit });

  const guarantees = {
    errorBound: pose.bound,
    covariance: pose.covariance,
    paramNames: pose.paramNames,
    note: '误差上界随管线交付；共享校准量的相关列保留在雅可布里',
  };

  const semanticChecks = [];
  const runtimeOps = edges.map((edge, i) => {
    if (edge.kind === 'turn') {
      // 语法 turn 以度为单位，运行时操作直接携带度数
      const angleDeg = model.evalExpr(edge.angle, values);
      return { op: 'turn', angleDeg, index: i, accepts: 'point|vector' };
    }
    return {
      op: 'shift',
      t: edge.xy.map((e) => model.evalExpr(e, values)),
      index: i,
      pointOnly: true,
      note: '向量执行时跳过平移',
    };
  });
  semanticChecks.push({ rule: '点取仿射、向量只取线性', ops: runtimeOps.length });

  let pipeline;
  if (profile.runtimeFrames) {
    pipeline = {
      kind: 'runtime-frames',
      target: profile.name,
      ops: runtimeOps,
      guarantees,
    };
  } else if (profile.matrix) {
    const T = model.transformBetween(frameName, 'world', values, fit);
    const H = homogeneous(T);
    assertCap(profile, H.length);
    const ops = [{ op: 'matmul', matrix: H, dimension: H.length, pointHomogeneous: true }];
    const floatPolicy = checkFloatPolicy(profile, modelFloat);
    if (floatPolicy === null) {
      ops.push({ op: 'convert', from: 'f64', to: 'f32', explicit: true, roundoff: f32Roundoff(H) });
    }
    pipeline = {
      kind: 'static-matrix',
      target: profile.name,
      ops,
      frozenAt: { fit, values },
      guarantees,
    };
  } else {
    throw new CompileError(`目标 ${profile.name} 既无运行时帧也无矩阵能力，无法编译`);
  }
  return pipeline;
}

// 编译一条观测（world(p)-world(q) [norm]），产出语义合法的双管线与误差上界
export function compileObservation(model, observation, opts = {}) {
  const expr = observation.expr;
  if (expr.kind !== 'minus' || !expr.left.nested || !expr.right.nested) {
    throw new CompileError('该观测形态暂不支持目标编译');
  }
  const pointA = expr.left.args[0].name;
  const pointB = expr.right.args[0].name;
  const defA = model.pointDefs.get(pointA);
  const defB = model.pointDefs.get(pointB);
  if (!defA || !defB) throw new CompileError(`观测引用了未声明的点 ${pointA} 或 ${pointB}`);
  const chainA = compileChain(model, defA.frame, opts);
  const chainB = compileChain(model, defB.frame, opts);
  return {
    kind: observation.norm ? 'distance' : 'point-difference',
    target: chainA.target,
    pipelines: { A: chainA, B: chainB },
    points: { pointA, pointB },
    semantic: '点-点=向量' + (observation.norm ? '，再取范数得标量距离' : ''),
  };
}

export function withProfile(name) {
  const profile = TARGET_PROFILES[name];
  if (!profile) throw new CompileError(`未知目标 ${name}`);
  return profile;
}
