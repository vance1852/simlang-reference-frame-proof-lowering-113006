// 两条传感器路径在何种版本与参数范围内可相互替代；不能替代时给出超差观测。
//
// 路径用 records 风格的 op 序列表达：{turn:角度}、{shift:[expr,expr]}，
// expr 为数字或 {ref:'参数名'}。判定结合：
//   1) 解析特判——共轭平移 R(θ)·t·R⁻¹(θ) 与直接平移 t 的偏差由 sinθ 决定，
//      可直接反解“可替代参数范围”；
//   2) 参数网格穷举——对每个参数区间取端点与中点，找最大偏差和超差点。

import { applyPoint, chainAll, compose, identity, invert, shift, turn } from './geometry.mjs';

const DEG = Math.PI / 180;

function toMount(op) {
  if ('turn' in op) return turn(op.turn * DEG);
  const [x, y] = op.shift;
  return shift(typeof x === 'number' ? x : 0, typeof y === 'number' ? y : 0);
}

const scalarOf = (e, values) => {
  if (typeof e === 'number') return e;
  if (e.kind === 'ref' || 'ref' in e) return values[e.ref];
  if (e.neg) return -scalarOf(e.neg, values);
  throw new Error(`不支持的路径表达式 ${JSON.stringify(e)}`);
};

// 把 op 在给定参数字典下实例化为 SE(2)
function evalOp(op, values) {
  if ('turn' in op) return turn(scalarOf(op.turn, values) * DEG);
  return shift(scalarOf(op.shift[0], values), scalarOf(op.shift[1], values));
}

const evalPath = (ops, values) => chainAll(ops.map((op) => evalOp(op, values)));

function refNames(ops) {
  const names = [];
  const walk = (e) => {
    if (typeof e === 'number') return;
    if (e.kind === 'ref' || 'ref' in e) { if (!names.includes(e.ref)) names.push(e.ref); }
    else if (e.neg) walk(e.neg);
  };
  for (const op of ops) {
    const exprs = 'turn' in op ? [op.turn] : op.shift;
    for (const e of Array.isArray(exprs) ? exprs : [exprs]) walk(e);
  }
  return names;
}

// 识别 turn θ; shift(t); turn -θ 共轭平移模式，返回 {thetaDegExpr, t} 或 null
function conjugatePattern(ops) {
  if (ops.length !== 3) return null;
  const [a, b, c] = ops;
  if (!('turn' in a) || !('shift' in b) || !('turn' in c)) return null;
  const thetaA = a.turn;
  const thetaC = c.turn;
  const cancels =
    (typeof thetaA === 'number' && typeof thetaC === 'number' && Math.abs(thetaA + thetaC) < 1e-12) ||
    (typeof thetaA !== 'number' && typeof thetaC !== 'number' &&
      ('ref' in thetaA) && thetaC.neg && ('ref' in thetaC.neg) && thetaA.ref === thetaC.neg.ref);
  if (!cancels) return null;
  return { theta: thetaA, t: b.shift };
}

// 参数网格：每个参数取 端点×2 + 中点
function grid(names, ranges) {
  const axes = names.map((n) => {
    const [lo, hi] = ranges[n];
    return [lo, (lo + hi) / 2, hi];
  });
  const out = [];
  const walk = (i, acc) => {
    if (i === names.length) { out.push({ ...acc }); return; }
    for (const v of axes[i]) { acc[names[i]] = v; walk(i + 1, acc); }
  };
  walk(0, {});
  return out;
}

const PROBE_POINTS = [
  [1, 0], [0, 1], [1, 1], [-1, 0.5], [2, -1], [0.5, 2], [-1, -1], [3, 0],
];

// 比较两条路径：返回最坏偏差、发生位置与（若超差）反例观测
export function comparePaths(pathA, pathB, ranges = {}, { tolerance = 0, probePoints = PROBE_POINTS } = {}) {
  const names = [...new Set([...refNames(pathA), ...refNames(pathB)])];
  for (const n of names) if (!(n in ranges)) ranges[n] = [0, 0];
  const samples = grid(names, ranges);

  let worst = { deviation: -1 };
  for (const values of samples) {
    const TA = evalPath(pathA, values);
    const TB = evalPath(pathB, values);
    for (const p of probePoints) {
      const a = applyPoint(TA, p);
      const b = applyPoint(TB, p);
      const deviation = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (deviation > worst.deviation) {
        worst = {
          deviation,
          probePoint: p,
          params: values,
          outputA: a,
          outputB: b,
        };
      }
    }
  }

  const interchangeable = worst.deviation <= tolerance + 1e-12;
  const result = {
    paramNames: names,
    gridSize: samples.length,
    tolerance,
    worstCase: worst,
    interchangeable,
  };
  if (!interchangeable) {
    result.counterexample = {
      observation: `在参数 ${JSON.stringify(worst.params)} 下对点 ${JSON.stringify(worst.probePoint)}，` +
        `路径A输出 ${worst.outputA.map((x) => +x.toFixed(6))}，路径B输出 ${worst.outputB.map((x) => +x.toFixed(6))}，` +
        `偏差 ${worst.deviation.toFixed(6)} > 容差 ${tolerance}`,
      ...worst,
    };
  }
  return result;
}

// 带版本与参数范围结论的完整分析
export function analyzePathCase(pathCase, ranges, { version = 1 } = {}) {
  const direct = pathCase.compareWith ?? [];
  const tolerance = pathCase.tolerance ?? 0;
  const verdict = comparePaths(pathCase.ops, direct, { ...ranges }, { tolerance });

  const pattern = conjugatePattern(pathCase.ops);
  const analytic = pattern ? analyticConjugate(pattern, direct, ranges, tolerance) : null;

  return {
    name: pathCase.name,
    version,
    tolerance,
    interchangeable: verdict.interchangeable,
    gridVerdict: verdict,
    analytic,
    conclusion: verdict.interchangeable
      ? `版本 v${version}、给定参数范围内两路径最坏偏差 ${verdict.worstCase.deviation.toExponential(3)} ≤ ${tolerance}，可相互替代`
      : `版本 v${version} 下两路径不可替代：${verdict.counterexample.observation}`,
  };
}

// 共轭平移的解析结论：R t R⁻¹ 与 t 的偏差 = 2|sin(θ/2)|·|t|（二维向量旋转角）
function analyticConjugate(pattern, directOps, ranges, tolerance) {
  const directT = chainAll(directOps.map(toMount));
  const tExpr = pattern.t;
  const tNominal = shift(
    typeof tExpr[0] === 'number' ? tExpr[0] : (ranges[tExpr[0].name]?.reduce((a, b) => a + b, 0) / 2),
    typeof tExpr[1] === 'number' ? tExpr[1] : (ranges[tExpr[1].name]?.reduce((a, b) => a + b, 0) / 2),
  );
  const tMag = Math.hypot(tNominal.tx, tNominal.ty);
  const thetaExpr = pattern.theta;
  let thetaDegRange;
  if (typeof thetaExpr === 'number') thetaDegRange = [thetaExpr, thetaExpr];
  else if ('ref' in thetaExpr) thetaDegRange = ranges[thetaExpr.ref] ?? [0, 0];
  else thetaDegRange = [0, 0];
  const maxSin = Math.max(...thetaDegRange.map((d) => Math.abs(Math.sin((d * DEG) / 2))));
  const analyticDeviation = 2 * maxSin * tMag;
  // 反解可替代角度范围：2|sin(θ/2)|·|t| ≤ tol → |θ| ≤ 2 asin(tol/(2|t|))
  const allowableDeg = tMag > 0 ? (2 * Math.asin(Math.min(1, tolerance / (2 * tMag)))) / DEG : Infinity;
  return {
    kind: 'conjugate-shift',
    directTranslation: [directT.tx, directT.ty],
    leverMagnitude: tMag,
    thetaDegRange,
    worstDeviation: analyticDeviation,
    allowableAbsThetaDeg: Number.isFinite(allowableDeg) ? allowableDeg : null,
    interchangeableWithinDeclaredRange: analyticDeviation <= tolerance + 1e-12,
    note: `偏差上界 = 2|sin(θ/2)|·|t|；要满足容差 ${tolerance} 需 |θ| ≤ ${Number.isFinite(allowableDeg) ? allowableDeg.toFixed(4) + '°' : '任意'}`,
  };
}

// 便于测试与目标端复用的路径求值
export const evaluateOps = (ops, values) => evalPath(ops, values);
export const composeOps = (ops) => ops.reduce((acc, op) => compose(acc, toMount(op)), identity());
export const invertOps = (ops) => invert(evaluateOps(ops, {}));
