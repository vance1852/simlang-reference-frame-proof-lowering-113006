// 可复验执行入口：
//   node run.mjs <资料目录> [--target desk|bare|micro] [--fit n] [--model shared|independent] [--json]
// 输出：语义检查、点/向量投影、共享 vs 独立误差对照、双路径可替代性、
//       目标管线（运行时帧/静态矩阵）、装夹台账审计与证据回查。

import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseProgram } from './src/dsl.mjs';
import { buildModel, nominalValues, SemanticError } from './src/model.mjs';
import { distanceUncertainty, poseUncertainty } from './src/uncertainty.mjs';
import { analyzePathCase } from './src/paths.mjs';
import { compileChain, compileObservation, withProfile, TARGET_PROFILES, CompileError } from './src/target.mjs';
import { VirtualMachine } from './src/vm.mjs';
import { EvidenceStore } from './src/evidence.mjs';
import { Ledger } from './src/ledger.mjs';
import { reassemble } from './src/wire.mjs';
import { readBundle } from './src/bundle.mjs';

function parseArgs(argv) {
  const args = { folder: argv[2] ?? 'fixtures/round2', target: 'desk', fit: null, model: 'shared', json: false };
  for (let i = 3; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--target') args.target = argv[++i];
    else if (a === '--fit') args.fit = Number(argv[++i]);
    else if (a === '--model') args.model = argv[++i];
    else if (a === '--json') args.json = true;
  }
  return args;
}

async function load(folder) {
  const bundle = await readBundle(folder);
  const source = bundle.files['program.txt'].toString('utf8');
  const records = JSON.parse(bundle.files['records.json'].toString('utf8'));
  let wireEvents = [];
  if (bundle.files['wire.json']) {
    const sessions = JSON.parse(bundle.files['wire.json'].toString('utf8'));
    wireEvents = sessions.flatMap((chunks) => reassemble(chunks)).map((m) => m.record);
  }
  return { source, records, wireEvents };
}

export async function execute(folder, opts = {}) {
  const { source, records, wireEvents } = await load(folder);
  const ir = parseProgram(source);
  const model = buildModel(ir);
  const profile = withProfile(opts.target ?? 'desk');
  const fit = opts.fit ?? Math.max(...[...model.frames.values()].flat().map((f) => f.fit));
  const values = nominalValues(model.params);

  const report = { folder: resolve(folder), fit, target: profile.name, sections: {} };

  // 1) 点与向量投影：点含平移，速度向量不含
  const points = {};
  for (const [name, def] of model.pointDefs) {
    const pair = def.xy.map((e) => model.evalExpr(e, values));
    points[name] = {
      frame: def.frame,
      local: pair,
      world: model.projectPoint(def.frame, pair, values, 'world', fit),
    };
  }
  const vectors = {};
  for (const [name, def] of model.vectorDefs) {
    const pair = def.xy.map((e) => model.evalExpr(e, values));
    vectors[name] = {
      frame: def.frame,
      local: pair,
      world: model.projectVector(def.frame, pair, values, 'world', fit),
      note: '向量只取线性部分，平移被丢弃',
    };
  }
  report.sections.projection = { points, vectors };

  // 2) 间距：共享 vs 独立两种安装偏差模型对照（按同帧点对分组）
  const distanceReports = [];
  const byFrame = new Map();
  for (const [name, def] of model.pointDefs) {
    if (!byFrame.has(def.frame)) byFrame.set(def.frame, []);
    byFrame.get(def.frame).push(name);
  }
  for (const [frame, names] of byFrame) {
    if (names.length < 2 || frame === 'world') continue;
    const pair = [names[0], names[1]];
    const shared = distanceUncertainty(model, pair[0], pair[1], { fit, mode: 'shared' });
    const independent = distanceUncertainty(model, pair[0], pair[1], { fit, mode: 'independent' });
    distanceReports.push({
      frame,
      pair,
      shared,
      independent,
      diagnosis: shared.cancels && !independent.cancels
        ? `共享模型下平移校准量在间距中对消（上界 ${shared.errorBound.toExponential(2)}）；` +
          `若误当独立误差，上界膨胀到 ${independent.errorBound.toFixed(4)}——本可证实的间距被算成未知`
        : `共享上界 ${shared.errorBound.toExponential(2)}，独立上界 ${independent.errorBound.toExponential(2)}`,
    });
  }
  report.sections.distance = distanceReports;

  // 3) 双传感器路径可替代性
  const ranges = Object.fromEntries(Object.values(model.params).map((p) => [p.name, p.range]));
  report.sections.paths = (records.pathCases ?? []).map((c) => analyzePathCase(c, ranges, { version: records.version ?? 1 }));

  // 4) 目标编译：运行时帧 / 静态矩阵，带误差上界与语义合法性
  const store = new EvidenceStore();
  const compiled = {};
  const vm = new VirtualMachine({ profile });
  for (const frame of model.frames.keys()) {
    if (frame === 'world') continue;
    try {
      const pipeline = compileChain(model, frame, { profile, fit, modelFloat: 'f64' });
      compiled[frame] = {
        pipelineKind: pipeline.kind,
        ops: pipeline.ops.map((o) => ({
          op: o.op,
          dimension: o.dimension,
          explicit: o.explicit ?? undefined,
          roundoff: o.roundoff ? o.roundoff.perElementAbs : undefined,
        })),
        guarantees: {
          positionErrorBound: pipeline.guarantees.errorBound.positionNorm,
          thetaBound: pipeline.guarantees.errorBound.theta,
          paramNames: pipeline.guarantees.paramNames,
        },
      };
      // 实际执行并沉淀证据
      for (const [name, def] of model.pointDefs) {
        if (def.frame !== frame) continue;
        const local = def.xy.map((e) => model.evalExpr(e, values));
        const out = vm.runPoint(pipeline, local, { label: name });
        store.add({
          kind: 'point-world',
          coordinates: { frame, local },
          value: out,
          fit,
          model: opts.model ?? 'shared',
          provenance: { target: profile.name, pipeline: pipeline.kind },
        });
      }
    } catch (err) {
      if (err instanceof CompileError) compiled[frame] = { compileError: err.message };
      else throw err;
    }
  }
  report.sections.compilation = { target: profile, frames: compiled };

  // 5) 装夹台账审计（优先采用 wire 实时事件，回退到 records.events）
  const ledgerEvents = wireEvents.length ? wireEvents : records.events ?? [];
  const ledger = new Ledger(ledgerEvents);
  report.sections.ledger = {
    audit: ledger.audit(fit),
    remountReview: ledger.remountReview(fit - 1, fit),
  };

  // 6) 证据回查：用同一语义坐标在不同目标下取同一条证据
  const traceability = [];
  for (const targetName of Object.keys(TARGET_PROFILES)) {
    const other = withProfile(targetName);
    const otherVm = new VirtualMachine({ profile: other });
    for (const [name, def] of model.pointDefs) {
      if (def.frame === 'world') continue;
      try {
        const pipe = compileChain(model, def.frame, { profile: other, fit, modelFloat: 'f64' });
        const local = def.xy.map((e) => model.evalExpr(e, values));
        const out = otherVm.runPoint(pipe, local, { label: name });
        const id = EvidenceStore.stableId('point-world', { frame: def.frame, local });
        traceability.push({ target: targetName, point: name, evidenceId: id, output: out, pipeline: pipe.kind });
      } catch (err) {
        traceability.push({ target: targetName, point: name, rejected: err.message });
      }
    }
  }
  report.sections.traceability = traceability;
  report.evidence = store.all().map((e) => ({ id: e.id, kind: e.kind, coordinates: e.coordinates, variants: e.variants.length }));
  return report;
}

function printReport(r) {
  const L = [];
  L.push(`== 资料 ${r.folder} | fit=${r.fit} | 目标=${r.target} ==`);
  const p = r.sections.projection;
  for (const [name, q] of Object.entries(p.points)) {
    L.push(`点 ${name} @${q.frame} 局部=${q.local.join(',')} → world=${q.world.map((x) => +x.toFixed(4)).join(',')}（含平移）`);
  }
  for (const [name, v] of Object.entries(p.vectors)) {
    L.push(`向量 ${name} @${v.frame} 局部=${v.local.join(',')} → world=${v.world.map((x) => +x.toFixed(4)).join(',')}（平移已丢弃）`);
  }
  if (r.sections.distance) {
    for (const d of r.sections.distance) {
      L.push(`间距 ${d.pair.join('~')} @${d.frame} 标称=${d.shared.nominalDistance}`);
      L.push(`  共享模型误差上界=${d.shared.errorBound.toExponential(3)} 对消=${d.shared.cancels}`);
      L.push(`  独立模型误差上界=${d.independent.errorBound.toFixed(4)} 对消=${d.independent.cancels}`);
      L.push(`  诊断：${d.diagnosis}`);
    }
  }
  for (const c of r.sections.paths) {
    L.push(`路径 ${c.name}：${c.conclusion}`);
    if (c.analytic) L.push(`  解析：${c.analytic.note}`);
    if (!c.interchangeable) L.push(`  反例：${c.gridVerdict.counterexample.observation}`);
  }
  for (const [frame, c] of Object.entries(r.sections.compilation.frames)) {
    L.push(c.compileError ? `编译 ${frame} 被拒：${c.compileError}` : `编译 ${frame} → ${c.pipelineKind}，位置误差上界=${c.guarantees.positionErrorBound.toExponential(2)}`);
  }
  L.push('-- 台账审计 --');
  for (const s of r.sections.ledger.audit.summary) L.push('  ' + s);
  L.push('-- 证据回查（同一坐标跨目标）--');
  for (const t of r.sections.traceability) {
    L.push(t.rejected ? `  ${t.target}/${t.point} 被拒：${t.rejected}` : `  ${t.target}/${t.point} → ${t.evidenceId} via ${t.pipeline}`);
  }
  return L.join('\n');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = parseArgs(process.argv);
  try {
    const report = await execute(args.folder, args);
    console.log(args.json ? JSON.stringify(report, null, 2) : printReport(report));
  } catch (err) {
    if (err instanceof SemanticError) {
      console.error('语义检查失败：' + err.message);
      process.exit(2);
    }
    throw err;
  }
}
