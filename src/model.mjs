// 语义分析：帧图解析 + 点/向量类型纪律。
// 拒绝隐式转换：点减点得向量、向量加减得向量、点加向量得点，其余组合非法。
// frame(...) 作用于点含平移；project frame(...) 只取线性部分，专用于速度等向量。

import { applyPoint, applyVector, chainAll, invert } from './geometry.mjs';

export class SemanticError extends Error {}

const evalExpr = (expr, values) => {
  switch (expr.kind) {
    case 'literal':
      return expr.value;
    case 'ref': {
      // 独立模式：边链求值器会注入 d#tag，优先于共享基名 d
      const exact = Object.keys(values).filter((k) => k === expr.name || k.startsWith(expr.name + '#'));
      exact.sort((x, y) => y.length - x.length); // 最长（带后缀）优先
      if (exact.length) return values[exact[0]];
      throw new SemanticError(`未声明的校准量 ${expr.name}`);
    }
    default:
      throw new SemanticError(`标量位置不支持的表达式 ${expr.kind}`);
  }
};

// 把语法安装边实例化为具体 SE(2) 变换。语言中 turn 以度为单位，此处换算为弧度。
function materialize(mount, values) {
  if (mount.kind === 'turn') return { theta: evalExpr(mount.angle, values) * Math.PI / 180, tx: 0, ty: 0 };
  return { theta: 0, tx: evalExpr(mount.xy[0], values), ty: evalExpr(mount.xy[1], values) };
}

export function buildModel(ir) {
  const params = {};
  for (const p of ir.params) {
    if (p.name in params) throw new SemanticError(`校准量重复声明 ${p.name}`);
    params[p.name] = { name: p.name, range: p.range ?? [0, 0], scope: p.scope };
  }

  const frames = new Map();
  for (const f of ir.frames) {
    if (!frames.has(f.name)) frames.set(f.name, []);
    const versions = frames.get(f.name);
    if (versions.some((v) => v.fit === f.fit)) throw new SemanticError(`帧 ${f.name} 在 fit=${f.fit} 重复定义`);
    versions.push({ name: f.name, parent: f.parent, mounts: f.mounts, fit: f.fit });
  }
  if (!frames.has('world')) frames.set('world', [{ name: 'world', parent: null, mounts: [], fit: 1 }]);

  const latest = (name) => {
    const versions = frames.get(name);
    if (!versions) throw new SemanticError(`未声明的坐标系 ${name}`);
    return versions.reduce((a, b) => (b.fit > a.fit ? b : a));
  };

  // 从子帧沿父链到根的安装边序列（前面的边先作用）
  function chainUp(name, fit = null) {
    const edges = [];
    const seen = new Set();
    let current = name;
    while (current) {
      if (seen.has(current)) throw new SemanticError(`坐标系存在环：${current}`);
      seen.add(current);
      const versions = frames.get(current);
      if (!versions) throw new SemanticError(`未声明的坐标系 ${current}`);
      const exact = fit && versions.find((x) => x.fit === fit);
      const v = exact ?? latest(current);
      if (!v.parent) break;
      edges.push(...v.mounts);
      current = v.parent;
    }
    return edges;
  }

  // 取 frameName → targetFrame 的有向 SE(2) 变换。
  // tag 非空时（独立偏差模型），边中参数 d 只读本 tag 的 d#tag，
  // 其他 tag 的键被隐藏——两条点链因此可以持有互不相关的同名偏差。
  function transformBetween(frameName, targetFrame, values, fit = null, tag = null) {
    const materializeTagged = (mount) => {
      if (!tag) return materialize(mount, values);
      const view = {};
      for (const [k, v] of Object.entries(values)) {
        if (k.includes('#')) {
          if (k.endsWith(`#${tag}`)) view[k.split('#')[0]] = v; // d#tag → d
        } else view[k] = v;
      }
      return materialize(mount, view);
    };
    const upEdges = chainUp(frameName, fit).map(materializeTagged);
    if (targetFrame === 'world' || !targetFrame) return chainAll(upEdges);
    const targetEdges = chainUp(targetFrame, fit).map((m) => invert(materializeTagged(m)));
    return chainAll([...upEdges, ...targetEdges]);
  }

  const pointDefs = new Map(ir.points.map((p) => [p.name, p]));
  const vectorDefs = new Map(ir.vectors.map((v) => [v.name, v]));

  function infer(expr) {
    switch (expr.kind) {
      case 'literal':
      case 'ref':
        return { kind: 'scalar' };
      case 'apply': {
        if (!frames.has(expr.frame)) throw new SemanticError(`表达式引用未声明坐标系 ${expr.frame}`);
        if (expr.nested) {
          // world(p)：把已声明点/向量投影到目标帧
          const inner = expr.args[0];
          if (inner.kind !== 'ref') throw new SemanticError('嵌套投影只接受点或向量名称');
          if (pointDefs.has(inner.name)) return { kind: 'point', frame: expr.frame };
          if (vectorDefs.has(inner.name)) return { kind: 'vector', frame: expr.frame };
          throw new SemanticError(`${inner.name} 不是已声明的点或向量`);
        }
        if (expr.args.length !== 2) throw new SemanticError(`坐标必须是二维，${expr.frame}(...) 得到 ${expr.args.length} 维`);
        const argKinds = expr.args.map((a) => infer(a).kind);
        if (!argKinds.every((k) => k === 'scalar')) {
          throw new SemanticError(`${expr.frame}(...) 只接受标量坐标，收到 ${argKinds.join(',')}`);
        }
        return { kind: 'point', frame: expr.frame };
      }
      case 'project': {
        if (!frames.has(expr.frame)) throw new SemanticError(`线性投影引用未声明坐标系 ${expr.frame}`);
        // 裸标识符按已声明向量（速度类）解析
        if (expr.inner.kind === 'ref') {
          if (!vectorDefs.has(expr.inner.name)) {
            throw new SemanticError(`project 的参数 ${expr.inner.name} 不是已声明向量`);
          }
          return { kind: 'vector', frame: expr.frame };
        }
        const inner = infer(expr.inner);
        if (inner.kind !== 'vector') throw new SemanticError(`project 只能作用于向量（速度类），收到 ${inner.kind}`);
        return { kind: 'vector', frame: expr.frame };
      }
      case 'minus': {
        const l = infer(expr.left);
        const r = infer(expr.right);
        if (l.kind === 'point' && r.kind === 'point') return { kind: 'vector' };
        if (l.kind === 'point' && r.kind === 'vector') return { kind: 'point' };
        if (l.kind === 'vector' && r.kind === 'vector') return { kind: 'vector' };
        if (l.kind === 'scalar' && r.kind === 'scalar') return { kind: 'scalar' };
        throw new SemanticError(`非法减法：${l.kind} - ${r.kind}；点/向量不做隐式转换`);
      }
      case 'plus': {
        const l = infer(expr.left);
        const r = infer(expr.right);
        if (l.kind === 'point' && r.kind === 'vector') return { kind: 'point' };
        if (l.kind === 'vector' && r.kind === 'vector') return { kind: 'vector' };
        if (l.kind === 'scalar' && r.kind === 'scalar') return { kind: 'scalar' };
        throw new SemanticError(`非法加法：${l.kind} + ${r.kind}；点不能加点，禁止隐式转换`);
      }
      default:
        throw new SemanticError(`未知表达式 ${expr.kind}`);
    }
  }

  for (const f of ir.frames) {
    if (f.parent && !ir.frames.some((x) => x.name === f.parent) && f.parent !== 'world') {
      throw new SemanticError(`帧 ${f.name} 的父坐标系 ${f.parent} 未声明`);
    }
  }
  for (const p of ir.points) if (!frames.has(p.frame)) throw new SemanticError(`点 ${p.name} 所在坐标系 ${p.frame} 未声明`);
  for (const v of ir.vectors) if (!frames.has(v.frame)) throw new SemanticError(`向量 ${v.name} 所在坐标系 ${v.frame} 未声明`);
  for (const obs of ir.observations) {
    const t = infer(obs.expr);
    if (obs.norm && t.kind !== 'vector') throw new SemanticError(`norm 只能作用于向量，收到 ${t.kind}`);
  }

  return {
    ir,
    params,
    frames,
    _chainAll: chainAll,
    pointDefs,
    vectorDefs,
    latest,    chainUp,
    materialize,
    transformBetween,
    // 点走完整仿射；向量丢弃平移。tag 用于独立偏差模型。
    projectPoint(frameName, pair, values, targetFrame = 'world', fit = null, tag = null) {
      return applyPoint(transformBetween(frameName, targetFrame, values, fit, tag), pair);
    },
    projectVector(frameName, pair, values, targetFrame = 'world', fit = null, tag = null) {
      return applyVector(transformBetween(frameName, targetFrame, values, fit, tag), pair);
    },
    infer,
    evalExpr,
  };
}

// 校准量取区间中点作为标称值
export function nominalValues(params) {
  const values = {};
  for (const [name, p] of Object.entries(params)) values[name] = (p.range[0] + p.range[1]) / 2;
  return values;
}
