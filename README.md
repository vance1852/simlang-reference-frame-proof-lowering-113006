# 多传感器观测的参考系类型与有证变换

合成运动实验把两个观测点送给本地位移推算。相机点坐标与底盘速度定义在不同坐标系：
固定旋转后单位看起来一致，但**点还要吃平移、速度不吃平移**；同一装夹的两个安装偏差
是**共享的未知校准量**，若误当成两份独立误差，本来能证实的点距会被算成未知。

本仓库用 Node.js（JavaScript ESM，仅标准库）实现参考系语言、语义类型检查、相关性保持的
不确定度传播、双传感器路径可替代性判定、目标编译与装夹台账审计。

## 目录

- `src/dsl.mjs` — 参考系语言词法/语法分析（帧组合、点/向量、`at fit`、`shared`/`param`）
- `src/model.mjs` — 帧图解析与类型纪律：点取仿射、向量只取线性，禁止隐式转换
- `src/geometry.mjs` — SE(2) 刚体变换、链组合、齐次矩阵
- `src/interval.mjs` — 区间算术（误差上界的保守传播，不依赖抽样）
- `src/uncertainty.mjs` — 共享/独立两种偏差模型、雅可比、协方差与区间上界
- `src/paths.mjs` — 双路径可替代性：解析角度范围 + 参数网格反例
- `src/target.mjs` — 目标能力描述与编译（运行时帧 / 静态矩阵 / cap / f32 策略）
- `src/vm.mjs` — 目标虚拟机，两种管线都可执行并记录证据轨迹
- `src/evidence.mjs` — 证据库，id 由语义坐标稳定生成，可跨目标回查同一条差值
- `src/ledger.mjs` — 装夹台账：审计上次装夹/加载路径/点位结果，回答改挂接后的适用性
- `src/wire.mjs` / `src/bundle.mjs` — 换行分隔 JSON 的分片重组与 SHA-256 资料包读取
- `run.mjs` — 可复验执行入口

## 语言要点

```
frame world;
frame cam in world turn 90 shift (d,0) at fit=1;   # 安装边按顺序组合
frame cam in world turn 90 shift (d,0) at fit=2;   # 同名帧的新装夹版本
shared d in [-1,1];                                 # 共享校准量（相关）
param theta in [-10,10];                            # 独立参数
point p in cam (4,0); point q in cam (1,0);
vector v in cam (3,0);                              # 速度类，平移对其无效
observe world(p)-world(q) norm;                     # 点-点=向量，再取范数
observe project world(v);                           # 线性投影，丢弃平移
```

类型纪律：点减点得向量、点加向量得点、向量加减得向量；点加点等非法组合在编译期拒绝，
不做任何按数值格式的隐式转换。

## 相关性：共享 vs 独立

同一 `fit` 内同名 `shared` 量是同一个未知数。两点投影共享同一参数列，纯平移链上
间距对杠杆臂的雅可比为零，**误差上界为零**。若把两个安装偏差实例化为互不相关的
`d#p`、`d#q`，相关性被切断，同一间距的误差上界膨胀（夹具 `rig` 下为 2.0）——
这正是“把能证实的间距算成未知”的机理。旋转装夹下同帧点距因刚体不变量恒为零，
跨帧独立偏差才会产生正上界，测试对两种情形分别锁定。

## 双传感器路径

`pathCases` 给两条 op 序列时：

- 共轭平移 `turn θ; shift t; turn -θ` 与直接 `shift t` 的偏差有解析上界
  `2|sin(θ/2)|·|t|`，据此反解满足容差的参数（角度）范围；
- 同时对参数区间做端点+中点网格穷举，最坏偏差超差时返回一组可执行的反例观测
  （参数取值、探针点、两条路径的实际输出）。

## 目标编译

| 目标 | 运行时帧 | 静态矩阵 | cap | 浮点 |
| --- | --- | --- | --- | --- |
| desk | ✓ | ✓ | 4 | f64 |
| bare | – | ✓ | 4 | f64 |
| micro | – | ✓ | 3 | f32（显式 convert + 舍入上界） |
| nano | – | ✓ | 2 | f32（3×3 矩阵超 cap，编译被拒） |

每条管线随附位移误差上界与协方差；静态矩阵在标称参数处一次编成，共享校准量的相关列
保留在雅可布里。f64→f32 不隐式发生，必须出现显式 `convert` 操作并报告逐元素舍入界。

## 装夹台账与证据回查

台账事件含 `loaded / sample / mounted / calibrated / observed`。审计按 `fit` 切片：

- 旧 `fit` 下有证的**距离**是刚体不变量，改挂接后继续适用；
- 绝对位姿类证据绑定旧 `fit`，新装夹下标记过期；
- 新装夹若缺本 `fit` 的校准校验，明确列入“欠校验”，绝对位姿判断保持锁定。

证据 id 由 `(kind, 语义坐标)` 哈希得到，与目标、管线、数值格式无关；换模型、参考系或
目标重新编译后，可用同一坐标回查同一条差值及其全部产生变体。

## 运行

```bash
node --test                          # 42 个测试
node run.mjs fixtures/round2                 # 完整报告
node run.mjs fixtures/round2 --target bare   # 切静态矩阵目标
node run.mjs fixtures/round2 --target nano   # 看 cap 拒绝
node run.mjs fixtures/round2 --fit 1         # 回到上一装夹版本审计
node run.mjs fixtures/round2 --json          # 机器可读输出
```

## 资料与复验

`fixtures/` 是上一轮、带哈希锁的原始资料（保持字节不变，旧测试继续通过）；
`fixtures/round2/` 是本轮场景，`manifest.json` 保存三份原件的 SHA-256，字节不符即拒绝执行。
`wire.json` 是两个 TCP 会话的十六进制分片，分片边界无消息含义，测试只用回环地址重传字节。
`scripts/gen-round2-wire.mjs` 可重新生成报文分片以便复验。
