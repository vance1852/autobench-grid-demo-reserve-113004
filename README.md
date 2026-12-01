# 车网互动演示的双向备用与实交响应量

合成展车电池在台架上演练双向充放电：演示端向模拟电网承诺上调（增加净送出/放电）
与下调（吸收多余电量/充电）备用，并在事件发生后完成对账与查询。所有车辆、功率、
电量、时间均为抽象合成单位，功率正=送出、负=吸收，区间一律半开 `[start,end)`。

## 资料目录

- `fixtures/`：第一套班次（V1/V2），含 `wire.json` 分片 TCP 报文。
- `fixtures2/`：第二套班次（A/B），覆盖最大持续时长、充放转换间隔、计划补能、
  站表差异、提早离台等边界。
- 每套含 `program.txt`（源声明）、`records.json`（业务记录）、`manifest.json`（SHA-256）。
- `tools/make-manifest.mjs` 可在更换合成资料后重算清单：
  `node tools/make-manifest.mjs fixtures fixtures2`

`records.json` 字段：

- `cars`：`energy`=[可证保守值, 估计值]（承诺只用可证值）、`capacity`、`departure`、
  `minimum`（离站余量硬下限）、`power`（功率上限）、`switchWait`（反转最少空闲时隙）、
  `maxDuration`（同方向最大连续时隙）、`baseline`（原计划功率）。
- `bids`：报价窗 `window`、双向请求量 `up/down`、单次调用最长 `duration`。
- `events`：`paired`（实插）、`enabled`（方向批准，up/down/both）、`call`（电网调用）、
  `power`（实测 actual + 计划 base）、`earlier-departure`（临时提早离台）、
  `station-meter`（站表反向计量）。

## 模块

- `lib/car.mjs`：单车状态机。逐时隙施加净功率，强制功率上限、可证电量不被击穿、
  容量不溢出、离站余量任何时隙都是硬下限、转换间隔（空闲不抹掉最近方向记忆）、
  最大持续时长。
- `lib/engine.mjs`：鲁棒可行性。枚举每个报价窗内方向块贴起点/终点的全部连续调度
  情景（含跨窗相接反转），同一辆车在每种情景下都可兑现才允许承诺；`carOffers`
  跨窗贪心取联合可行的最大功率，离台后的窗报价为 0，跨离台窗按时隙截断。
- `lib/commitment.mjs`：聚合承诺。按实插/批准状态分 `firm`（可立即承诺）、
  `near-pair`（物理可行，只差实插实读）、`near-enable`（已实插但差方向批准）。
- `lib/wire.mjs`：分片 TCP 流重组，处理跨分片 UTF-8 字节，按换行还原 JSON。
- `lib/events.mjs`：事件校验与回放；`stateForCommitment` 先应用门控事件再按实测
  功率推进物理状态，保证一次短放完成后不会保留原先完整的充/放储备。
- `lib/reconcile.mjs`：车表/站表对账。备用交付只认实际响应 `actual-base`，
  计划补能 `base` 单列且绝不计入备用；站表读数与车端净值逐窗对照并标出差异。
- `lib/queries.mjs`：三类查询——某笔调用已交多少、未用承诺仍锁定/已释放的能量、
  哪辆车须保留提早离台电量及还可放多少。

## 运行

```
node --test            # 全部 36 个测试
node input.mjs         # 输入摘要（可加资料目录参数）
node demo.mjs fixtures 4    # 端到端演示：资料目录 + 承诺时点
node demo.mjs fixtures2 2
```

更换另一套合成电池、事件与班次后，同一入口与查询可继续给出承诺窗口、
已交量、未用承诺占用与离台保留电量。
