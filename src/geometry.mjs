// SE(2) 刚体形变换。点取完整仿射（旋转+平移），向量只取线性部分。
// 约定：T 把子坐标系读数映射到父坐标系：p_parent = R(theta) * p_child + t。

export const identity = () => ({ theta: 0, tx: 0, ty: 0 });
export const turn = (theta) => ({ theta, tx: 0, ty: 0 });
export const shift = (tx, ty) => ({ theta: 0, tx, ty });

const cosT = (T) => Math.cos(T.theta);
const sinT = (T) => Math.sin(T.theta);

// 先作用 a，再作用 b，返回合并变换 b ∘ a
export function compose(a, b) {
  const c = cosT(b);
  const s = sinT(b);
  return {
    theta: a.theta + b.theta,
    tx: c * a.tx - s * a.ty + b.tx,
    ty: s * a.tx + c * a.ty + b.ty,
  };
}

export function invert(T) {
  const c = Math.cos(-T.theta);
  const s = Math.sin(-T.theta);
  return { theta: -T.theta, tx: c * -T.tx - s * -T.ty, ty: s * -T.tx + c * -T.ty };
}

export function applyPoint(T, p) {
  return [cosT(T) * p[0] - sinT(T) * p[1] + T.tx, sinT(T) * p[0] + cosT(T) * p[1] + T.ty];
}

// 向量不随原点平移：平移量必须被丢弃
export function applyVector(T, v) {
  return [cosT(T) * v[0] - sinT(T) * v[1], sinT(T) * v[0] + cosT(T) * v[1]];
}

export const linearOf = (T) => [
  [cosT(T), -sinT(T)],
  [sinT(T), cosT(T)],
];

// 齐次静态矩阵，目标端 matrix 能力执行的就是它
export function homogeneous(T) {
  return [
    [cosT(T), -sinT(T), T.tx],
    [sinT(T), cosT(T), T.ty],
    [0, 0, 1],
  ];
}

export const norm = (v) => Math.hypot(v[0], v[1]);
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
export const distance = (p, q) => norm(sub(p, q));

// 沿有向边序列归约：序列中前面的变换先作用
export const chainAll = (edges) => edges.reduce((acc, e) => compose(acc, e), identity());
