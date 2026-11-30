// 区间算术：给误差上界提供不依赖抽样的保守传播。
// 角度区间宽度小于 2π 时，按 sin/cos 极值点切分后取端点。

export const interval = (lo, hi) => {
  if (lo > hi) throw new Error(`区间端点反转 ${lo} > ${hi}`);
  return { lo, hi };
};

export const iadd = (a, b) => interval(a.lo + b.lo, a.hi + b.hi);
export const isub = (a, b) => interval(a.lo - b.hi, a.hi - b.lo);
export const ineg = (a) => interval(-a.hi, -a.lo);

export function imul(a, b) {
  const v = [a.lo * b.lo, a.lo * b.hi, a.hi * b.lo, a.hi * b.hi];
  return interval(Math.min(...v), Math.max(...v));
}

export const iscale = (k, a) => (k >= 0 ? interval(k * a.lo, k * a.hi) : interval(k * a.hi, k * a.lo));

// 在 [lo, hi] 内收集满足 value = base + k*period 的全部极值分点
function extremaInside(lo, hi, base, period) {
  const cuts = [lo, hi];
  const k0 = Math.ceil((lo - base) / period);
  const k1 = Math.floor((hi - base) / period);
  for (let k = k0; k <= k1; k++) cuts.push(base + k * period);
  return cuts;
}

export function isin(i) {
  if (i.hi - i.lo >= 2 * Math.PI) return interval(-1, 1);
  const cuts = extremaInside(i.lo, i.hi, Math.PI / 2, 2 * Math.PI);
  const vals = cuts.map(Math.sin);
  return interval(Math.min(...vals), Math.max(...vals));
}

export function icos(i) {
  if (i.hi - i.lo >= 2 * Math.PI) return interval(-1, 1);
  const cuts = extremaInside(i.lo, i.hi, 0, 2 * Math.PI);
  const vals = cuts.map(Math.cos);
  return interval(Math.min(...vals), Math.max(...vals));
}

export const iwidth = (a) => a.hi - a.lo;
