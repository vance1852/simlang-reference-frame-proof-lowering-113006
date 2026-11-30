// 证据库：每条派生结果绑定“同一坐标 + 来源声明 + 装夹版本”。
// 换模型、参考系或目标重新编译后，证据 id 由语义坐标稳定生成，可回查同一条差值。

import { createHash } from 'node:crypto';

export class EvidenceStore {
  constructor() {
    this.items = new Map();
  }

  // 稳定 id：语义坐标决定，与目标管线/数值格式无关
  static stableId(kind, coordinates) {
    const canonical = JSON.stringify({ kind, coordinates });
    return 'ev-' + createHash('sha256').update(canonical).digest('hex').slice(0, 12);
  }

  add({ kind, coordinates, value, provenance, fit, model }) {
    const id = EvidenceStore.stableId(kind, coordinates);
    const entry = {
      id,
      kind,
      coordinates,
      value,
      fit,
      model,
      provenance,
      recordedAt: new Date(0).toISOString(),
    };
    // 同 id 保留全部产生方式，便于跨目标回查
    if (!this.items.has(id)) this.items.set(id, { ...entry, variants: [] });
    const existing = this.items.get(id);
    existing.variants.push({ target: provenance?.target, pipeline: provenance?.pipeline, value, fit, model });
    return id;
  }

  get(id) {
    return this.items.get(id);
  }

  // 按语义坐标回查（不依赖具体目标）
  findByCoordinates(kind, coordinates) {
    return this.get(EvidenceStore.stableId(kind, coordinates));
  }

  all() {
    return [...this.items.values()];
  }
}
