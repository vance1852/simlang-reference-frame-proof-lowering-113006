// 装夹台账审计：接收上次装夹、实际加载路径与点位结果，核其能否用于本轮判断。
//
// 关键物理事实：刚体变换保持点距。因此旧 fit 下“有证的距离”在新装夹下
// 仍然适用（与杠杆臂/旋转无关）；但绝对位姿类证据随装夹失效，且新装夹
// 必须补一份本 fit 的校准校验后才能产出新的绝对位姿证据。

export class Ledger {
  constructor(events = []) {
    this.events = events;
  }

  // 当前各帧在指定 fit 时点的状态：晚于该 fit 的装夹事件不计入
  frameState(atFit = Number.POSITIVE_INFINITY) {
    const state = new Map();
    for (const e of this.events) {
      if (e.kind === 'mounted') {
        if (e.fit > atFit) continue;
        state.set(e.frame, { fit: e.fit, mounted: true, calibrated: false, loadedPath: null });
      } else if (e.kind === 'calibrated') {
        if (e.fit > atFit) continue;
        const cur = state.get(e.frame) ?? { fit: e.fit, mounted: true, calibrated: false, loadedPath: null };
        if (cur.fit === e.fit) cur.calibrated = true;
        cur.residual = e.residual;
        state.set(e.frame, cur);
      } else if (e.kind === 'loaded') {
        if (e.fit > atFit) continue;
        for (const frame of e.path ?? []) {
          const cur = state.get(frame) ?? { fit: e.fit, mounted: false, calibrated: false, loadedPath: null };
          cur.loadedPath = e.path;
          cur.loadedAtFit = e.fit;
          state.set(frame, cur);
        }
      }
    }
    return state;
  }

  samplesAt(fit) {
    return this.events.filter((e) => e.kind === 'sample' && e.fit === fit);
  }

  certifiedDistances() {
    return this.events.filter((e) => e.kind === 'observed' && typeof e.difference === 'number');
  }

  // 本轮判断前的适用性审计。只看 fit ≤ currentFit 的事件，
  // 未来装夹（如先到的 mounted fit=2）不污染 fit=1 的结论。
  audit(currentFit) {
    const state = this.frameState(currentFit);
    const findings = [];
    const usable = [];
    const stale = [];
    const owed = [];

    for (const [frame, s] of state) {
      if (frame === 'world') continue; // 根参考系不参与装夹
      if (s.fit !== currentFit) {
        findings.push(`帧 ${frame} 停留在 fit=${s.fit}，本轮 fit=${currentFit} 需要新装夹记录`);
      }
      if (s.mounted && !s.calibrated && s.fit === currentFit) {
        owed.push({ frame, fit: s.fit, missing: '本 fit 的校准校验（shared 参数范围与残差）' });
      }
    }

    for (const cert of this.certifiedDistances()) {
      // 距离在刚体变换下不变 → 旧装夹的距离证据继续适用
      usable.push({
        event: cert,
        reason: `点距是刚体不变量，fit=${cert.fit} 的有证距离 ${cert.difference} 与本 fit 安装偏差无关，继续适用`,
      });
    }

    // 绝对位姿/采样类证据：fit 不匹配即过期
    for (const e of this.events) {
      if ((e.kind === 'sample' || e.kind === 'loaded') && e.fit !== currentFit) {
        stale.push({ event: e, reason: `绝对位姿类证据绑定 fit=${e.fit}，当前 fit=${currentFit}，已过期` });
      }
    }

    const lateEvidence = this.events.filter((e) => e.late);
    return {
      currentFit,
      frameState: Object.fromEntries(state),
      usableDistanceEvidence: usable,
      staleAbsoluteEvidence: stale,
      owedCalibration: owed,
      lateEvidence,
      canJudgeAbsolutePose: owed.length === 0 && [...state.values()].every((s) => s.fit === currentFit),
      canJudgeDistance: usable.length > 0,
      summary: [
        ...findings,
        ...usable.map((u) => `可沿用：${u.reason}`),
        ...stale.map((s) => `已过期：${s.reason}`),
        ...owed.map((o) => `欠校验：${o.frame} 在 fit=${o.fit} 缺 ${o.missing}`),
      ],
    };
  }

  // 挂接方式后改时，显式回答两个问题
  remountReview(oldFit, newFit) {
    const audit = this.audit(newFit);
    return {
      oldFit,
      newFit,
      whyOldDistanceStillApplies:
        '新旧装夹之差是一组刚体变换（旋转+平移），两点同时变换时差向量的范数不变，' +
        '故旧 fit 证实的距离不需要重新建立即可继续引用',
      whatNewMountStillOwes: audit.owedCalibration.length
        ? audit.owedCalibration
        : [{ missing: `未见 fit=${newFit} 的 mounted 事件，新装夹本身未登记` }],
      distanceEvidenceCarried: audit.usableDistanceEvidence.map((u) => u.event.difference),
    };
  }
}
