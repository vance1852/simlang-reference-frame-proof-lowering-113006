// 目标虚拟机：既能按运行时空间变换逐边执行，也能执行静态编成的矩阵。
// 执行全程记录每个输入/输出的证据坐标，供事后回查“同一条差值”。

import { applyPoint, applyVector, homogeneous, identity } from './geometry.mjs';

const f64ToF32 = (x) => Math.fround(x);

export class VirtualMachine {
  constructor({ profile }) {
    this.profile = profile;
    this.evidence = [];
  }

  runPoint(pipeline, point, { label = 'point' } = {}) {
    const trace = [];
    let value = [...point];
    if (pipeline.kind === 'runtime-frames') {
      let T = identity();
      for (const step of pipeline.ops) {
        if (step.op === 'turn') {
          const rad = (step.angleDeg * Math.PI) / 180;
          T = { theta: T.theta + rad, tx: T.tx, ty: T.ty };
        } else if (step.op === 'shift') {
          T = { theta: T.theta, tx: T.tx + step.t[0], ty: T.ty + step.t[1] };
        }
        trace.push({ step: step.op, after: applyPoint(T, value) });
      }
      value = applyPoint(T, point);
    } else if (pipeline.kind === 'static-matrix') {
      for (const step of pipeline.ops) {
        if (step.op === 'matmul') {
          const H = step.matrix;
          const [x, y] = value;
          value = [
            H[0][0] * x + H[0][1] * y + H[0][2],
            H[1][0] * x + H[1][1] * y + H[1][2],
          ];
          trace.push({ step: 'matmul', after: [...value] });
        } else if (step.op === 'convert') {
          value = value.map(f64ToF32);
          trace.push({ step: 'convert-f32', after: [...value] });
        }
      }
    } else throw new Error(`未知管线种类 ${pipeline.kind}`);

    const record = {
      label,
      kind: 'point',
      input: [...point],
      output: value,
      target: this.profile.name,
      pipeline: pipeline.kind,
      trace,
      bound: pipeline.guarantees?.errorBound,
    };
    this.evidence.push(record);
    return value;
  }

  // 向量路径：所有平移边被跳过，只保留旋转/线性部分
  runVector(pipeline, vector, { label = 'vector' } = {}) {
    let value = [...vector];
    if (pipeline.kind === 'runtime-frames') {
      let T = identity();
      for (const step of pipeline.ops) {
        if (step.op === 'turn') T = { theta: T.theta + (step.angleDeg * Math.PI) / 180, tx: 0, ty: 0 };
      }
      value = applyVector(T, vector);
    } else if (pipeline.kind === 'static-matrix') {
      const matmul = pipeline.ops.find((s) => s.op === 'matmul');
      if (matmul) {
        const H = matmul.matrix;
        value = [H[0][0] * vector[0] + H[0][1] * vector[1], H[1][0] * vector[0] + H[1][1] * vector[1]];
      }
      if (pipeline.ops.some((s) => s.op === 'convert')) value = value.map(f64ToF32);
    }
    const record = { label, kind: 'vector', input: [...vector], output: value, target: this.profile.name, pipeline: pipeline.kind };
    this.evidence.push(record);
    return value;
  }

  distance(pipeA, pipeB, pointA, pointB, { id } = {}) {
    const a = this.runPoint(pipeA, pointA, { label: `${id ?? 'd'}.A` });
    const b = this.runPoint(pipeB, pointB, { label: `${id ?? 'd'}.B` });
    const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
    const record = {
      id: id ?? `distance-${this.evidence.length}`,
      kind: 'distance',
      coordinates: { A: a, B: b },
      value: d,
      sourcePoints: { A: pointA, B: pointB },
    };
    this.evidence.push(record);
    return { distance: d, evidenceId: record.id };
  }
}
