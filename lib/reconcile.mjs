// 车表/站表对账。
// 备用交付只归属实际响应 (actual - base)：本来就计划给车辆的补能（base）
// 属于计划能量，绝不能计入备用交付；站表反向计量按实际响应归属对照。

import { EPS } from './events.mjs';

function sum(items, pick) {
  return items.reduce((acc, x) => acc + pick(x), 0);
}

// 逐调用事件生成交付明细：每个调用窗内按车汇总实际响应、计划能量与归属方向。
export function settleCalls(replayResult) {
  const { calls, powers } = replayResult;
  const rows = [];
  for (const call of calls) {
    const [s, e] = call.span;
    const perCar = {};
    for (let t = s; t < e; t++) {
      const active = powers.filter(p => t >= p.span[0] && t < p.span[1]);
      for (const p of active) {
        const entry = (perCar[p.device] ??= {
          device: p.device,
          response: 0,
          baseline: 0,
          actual: 0,
          slots: 0,
        });
        entry.response += p.actual - p.base;
        entry.baseline += p.base;
        entry.actual += p.actual;
        entry.slots += 1;
      }
    }
    const delivered = sum(Object.values(perCar), r => r.response);
    rows.push({
      call,
      perCar: Object.values(perCar),
      // 上调备用只统计正响应，下调备用只统计负响应，防止反向串计。
      deliveredReserve: call.direction === 'up' ? Math.max(0, delivered) : Math.min(0, delivered),
      baselineEnergy: sum(Object.values(perCar), r => r.baseline),
    });
  }
  return rows;
}

// 站表反向计量对照：station-meter 事件给出站端净读数，与车端实际净值比对。
export function reconcileMeters(replayResult) {
  const { meters, powers } = replayResult;
  const findings = [];
  for (const m of meters) {
    const [s, e] = m.span;
    let carNet = 0;
    for (let t = s; t < e; t++) {
      for (const p of powers) {
        if (t >= p.span[0] && t < p.span[1]) carNet += p.actual;
      }
    }
    // 站表读数约定 reading：正=站端送出（与车端放电同号）。
    const reading = m.reading ?? 0;
    const delta = reading - carNet;
    findings.push({
      span: [s, e],
      stationReading: reading,
      carSideNet: carNet,
      difference: delta,
      ok: Math.abs(delta) <= (m.tolerance ?? EPS),
    });
  }
  return findings;
}

// 备用交付汇总：分别给出实际响应量与被排除的计划补能量，防止混算。
export function deliverySummary(replayResult) {
  const rows = settleCalls(replayResult);
  return {
    rows,
    totalUpReserve: rows.filter(r => r.call.direction === 'up').reduce((a, r) => a + r.deliveredReserve, 0),
    totalDownReserve: rows.filter(r => r.call.direction === 'down').reduce((a, r) => a + r.deliveredReserve, 0),
    excludedBaselineEnergy: rows.reduce((a, r) => a + r.baselineEnergy, 0),
  };
}
