// 校准不确定度的两条传播路线，并严格区分共享与独立两种安装偏差模型。
//
// 共享模型（本语言语义）：同一 fit 内同名校准量是同一个未知数，两点引用相关，
//   间距对纯平移链的杠杆臂偏导为零——本来能证实的间距不会被算成未知。
// 独立模型（对照）：每次引用都实例化一份互不相关的偏差，相关性被人为切断，
//   平移误差被错误注入间距。
//
// 输出两类保证：
//   bound  —— 基于区间半宽线性化的误差上界（最坏情形，不依赖抽样）
//   sigma  —— 协方差传播（同名共享参数只有一列，相关在 J Σ Jᵀ 中保留）

import { distance } from './geometry.mjs';

const EPS = 1e-7;

// 边链中按出现顺序收集的参数基名
function paramNamesOf(edges) {
  const names = [];
  for (const e of edges) {
    const refs = e.kind === 'turn' ? [e.angle] : e.xy;
    for (const r of refs) if (r.kind === 'ref' && !names.includes(r.name)) names.push(r.name);
  }
  return names;
}

// 构造可代入数值的链求值器。tag 为 null 时共享参数；否则变量名加 #tag 后缀。
export function makeChain(model, frameName, { fit = null, tag = null } = {}) {
  const edges = model.chainUp(frameName, fit);
  const baseNames = paramNamesOf(edges);
  const names = baseNames.map((n) => (tag ? `${n}#${tag}` : n));
  const valuesFor = (vector) => Object.fromEntries(names.map((n, i) => [n, vector[i]]));
  const evalAt = (vector) => model._chainAll(edges.map((m) => model.materialize(m, valuesFor(vector))));
  return { edges, baseNames, names, tag, evalAt, valuesFor };
}

export function jacobian(fn, x0, dimOut) {
  const columns = [];
  for (let i = 0; i < x0.length; i++) {
    const step = Math.max(EPS, Math.abs(x0[i]) * 1e-6);
    const hi = x0.with(i, x0[i] + step);
    const lo = x0.with(i, x0[i] - step);
    const col = [];
    for (let k = 0; k < dimOut; k++) col.push((fn(hi)[k] - fn(lo)[k]) / (2 * step));
    columns.push(col);
  }
  return columns.length ? columns[0].map((_, k) => columns.map((col) => col[k])) : [];
}

const matMatT = (A, B) => A.map((row) => B[0].map((_, j) => row.reduce((s, a, k) => s + a * B[k][j], 0)));

const rangesOf = (model, baseNames) => baseNames.map((n) => model.params[n]?.range ?? [0, 0]);

// 位姿链的协方差与区间上界（输出 [tx, ty, theta]）
export function poseUncertainty(model, frameName, { fit = null } = {}) {
  const chain = makeChain(model, frameName, { fit });
  const ranges = rangesOf(model, chain.baseNames);
  const x0 = ranges.map((r) => (r[0] + r[1]) / 2);
  const half = ranges.map((r) => (r[1] - r[0]) / 2);
  const J = jacobian((v) => {
    const T = chain.evalAt(v);
    return [T.tx, T.ty, T.theta];
  }, x0, 3);
  const sigmas = ranges.map((r) => (r[1] - r[0]) / Math.sqrt(12));
  const Sigma = sigmas.map((s, i) => sigmas.map((t, j) => (i === j ? s * s : 0)));
  const zero3 = () => [0, 0, 0];
  const covariance = J.length ? matMatT(matMatT(J, Sigma), J) : Array.from({ length: 3 }, () => [0, 0, 0]);
  const linearHalf = J.length ? J.map((row) => row.reduce((s, a, i) => s + Math.abs(a) * half[i], 0)) : zero3();
  return {
    paramNames: chain.names,
    jacobian: J,
    covariance,
    bound: { tx: linearHalf[0], ty: linearHalf[1], theta: linearHalf[2], positionNorm: Math.hypot(linearHalf[0], linearHalf[1]) },
  };
}

function staticPair(model, exprPair, values) {
  return exprPair.map((e) => model.evalExpr(e, values));
}

// 间距传播。shared：同一参数向量同时驱动两点；independent：各持一份后缀参数。
export function distanceUncertainty(model, pointA, pointB, { fit = null, mode = 'shared' } = {}) {
  const defA = model.pointDefs.get(pointA);
  const defB = model.pointDefs.get(pointB);
  if (!defA || !defB) throw new Error(`点未声明：${pointA} 或 ${pointB}`);

  if (mode === 'shared') {
    // 同 fit 内同名参数是同一未知数：合并两条链的参数并去重，相关性由此保留
    const chainA = makeChain(model, defA.frame, { fit });
    const chainB = makeChain(model, defB.frame, { fit });
    const baseNames = [...new Set([...chainA.baseNames, ...chainB.baseNames])];
    const ranges = rangesOf(model, baseNames);
    const x0 = ranges.map((r) => (r[0] + r[1]) / 2);
    const half = ranges.map((r) => (r[1] - r[0]) / 2);
    const nominal = Object.fromEntries(baseNames.map((n, i) => [n, x0[i]]));
    const pA0 = model.projectPoint(defA.frame, staticPair(model, defA.xy, nominal), nominal, 'world', fit);
    const pB0 = model.projectPoint(defB.frame, staticPair(model, defB.xy, nominal), nominal, 'world', fit);
    const Jd = jacobian((v) => {
      const values = Object.fromEntries(baseNames.map((n, i) => [n, v[i]]));
      const a = model.projectPoint(defA.frame, staticPair(model, defA.xy, values), values, 'world', fit);
      const b = model.projectPoint(defB.frame, staticPair(model, defB.xy, values), values, 'world', fit);
      return [distance(a, b)];
    }, x0, 1)[0];
    const errorBound = Jd.reduce((s, j, i) => s + Math.abs(j) * half[i], 0);
    return {
      mode,
      nominalDistance: distance(pA0, pB0),
      jacobian: Jd,
      paramNames: baseNames,
      errorBound,
      cancels: errorBound < 1e-9,
      evidence: { pointA, pointB, fit, mode, frames: [defA.frame, defB.frame] },
    };
  }

  // 独立模型：两份互不相关的参数，相关性被切断
  const chainA = makeChain(model, defA.frame, { fit, tag: pointA });
  const chainB = makeChain(model, defB.frame, { fit, tag: pointB });
  const rA = rangesOf(model, chainA.baseNames);
  const rB = rangesOf(model, chainB.baseNames);
  const x0 = [...rA.map((r) => (r[0] + r[1]) / 2), ...rB.map((r) => (r[0] + r[1]) / 2)];
  const half = [...rA.map((r) => (r[1] - r[0]) / 2), ...rB.map((r) => (r[1] - r[0]) / 2)];
  const taggedNames = [...chainA.names, ...chainB.names];
  // 两份参数独立扰动；projectPoint 用 tag 区分 d#a 与 d#b
  const valuesFrom = (v) => Object.fromEntries(taggedNames.map((n, i) => [n, v[i]]));
  const Jd = jacobian((v) => {
    const values = valuesFrom(v);
    const a = model.projectPoint(defA.frame, staticPair(model, defA.xy, values), values, 'world', fit, pointA);
    const b = model.projectPoint(defB.frame, staticPair(model, defB.xy, values), values, 'world', fit, pointB);
    return [distance(a, b)];
  }, x0, 1)[0];
  const errorBound = Jd.reduce((s, j, i) => s + Math.abs(j) * half[i], 0);
  const values0 = valuesFrom(x0);
  const d0 = distance(
    model.projectPoint(defA.frame, staticPair(model, defA.xy, values0), values0, 'world', fit, pointA),
    model.projectPoint(defB.frame, staticPair(model, defB.xy, values0), values0, 'world', fit, pointB),
  );
  return {
    mode,
    nominalDistance: d0,
    jacobian: Jd,
    paramNames: taggedNames,
    errorBound,
    cancels: errorBound < 1e-9,
    evidence: { pointA, pointB, fit, mode, frames: [defA.frame, defB.frame] },
  };
}
