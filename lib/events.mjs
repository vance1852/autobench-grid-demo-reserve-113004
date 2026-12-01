// 时间线构建与事件回放：实插/批准/调用/实测功率/提早离台。
// 回放产物同时服务于对账（reconcile）与查询（queries）。

import { makeCar, applyGateEvent, applyMeasuredPower, UP, DOWN } from './car.mjs';

const EPS = 1e-9;

export function validateEvent(ev, carIds) {
  if (!ev.kind) throw new Error('事件缺少 kind');
  if (ev.kind === 'call') {
    if (ev.device !== 'grid') throw new Error('调用事件必须来自 grid');
    if (![UP, DOWN].includes(ev.direction)) throw new Error('调用方向非法');
    if (!Array.isArray(ev.span) || ev.span[1] <= ev.span[0]) throw new Error('调用 span 非法');
  } else if (ev.kind === 'power') {
    if (!carIds.includes(ev.device)) throw new Error(`功率事件来自未知车辆 ${ev.device}`);
    if (!Array.isArray(ev.span) || ev.span[1] <= ev.span[0]) throw new Error('功率 span 非法');
    if (typeof ev.actual !== 'number' || typeof ev.base !== 'number') throw new Error('功率事件缺少 actual/base');
  } else if (ev.kind === 'station-meter') {
    if (!Array.isArray(ev.span) || ev.span[1] <= ev.span[0]) throw new Error('站表 span 非法');
  } else {
    if (!carIds.includes(ev.device)) throw new Error(`事件来自未知车辆 ${ev.device}`);
    if (ev.kind === 'earlier-departure' && !(ev.newTime > ev.at)) throw new Error('提早离台时间必须晚于当前时刻');
    if (ev.kind === 'enabled' && !['up', 'down', 'both'].includes(ev.direction)) throw new Error('许可方向非法');
  }
}

// 只回放截至 at 的门控事件（实插/批准/提早离台），得到承诺所需的车辆状态，
// 不叠加实测功率，避免把已发生时隙的能量变化重复计入后续仿真。
export function gateState(records, at, extraEvents = []) {
  const cars = Object.fromEntries(Object.entries(records.cars).map(([id, spec]) => [id, makeCar(id, spec)]));
  const gates = [...(records.events ?? []), ...extraEvents]
    .filter(e => e.kind === 'paired' || e.kind === 'enabled' || e.kind === 'earlier-departure')
    .filter(e => e.at <= at)
    .sort((a, b) => a.at - b.at || a.kind.localeCompare(b.kind));
  for (const ev of gates) cars[ev.device] = applyGateEvent(cars[ev.device], ev);
  return cars;
}

// 承诺所需的车辆状态：先应用截至 at 的门控事件，再用已发生的实测功率
// 把物理状态（可证电量、持续计数、转换冷却）推进到 at。
// 这样短放完成后不会保留原先完整的充/放储备。
export function stateForCommitment(records, at, extraEvents = []) {
  const gated = gateState(records, at, extraEvents);
  return advanceState(gated, records, at, extraEvents);
}

// 按实测功率把车辆物理状态推进到 at（门控事件须由调用方先应用到 cars）。
// 用于“短放完成后再承诺”的场景——后续承诺必须基于真实剩余可证电量、
// 持续计数与转换冷却，而不是保留原先完整的充/放储备。
export function advanceState(cars, records, at, extraPowerEvents = []) {
  const powers = [...(records.events ?? []), ...extraPowerEvents].filter(e => e.kind === 'power');
  const next = Object.fromEntries(Object.entries(cars).map(([id, c]) => [id, { ...c, enabled: { ...c.enabled }, enabledAt: { ...c.enabledAt }, baseline: c.baseline.slice() }]));
  for (let t = 0; t < at; t++) {
    for (const id of Object.keys(next)) {
      const p = powers.find(e => e.device === id && t >= e.span[0] && t < e.span[1]);
      if (p) next[id] = applyMeasuredPower(next[id], t, p.actual);
      else if (t < next[id].departure) next[id] = applyMeasuredPower(next[id], t, 0);
    }
  }
  return next;
}

// records: 与 fixtures/records.json 同结构；extraEvents: 网络报文等附加事件。
export function replay(records, extraEvents = []) {
  const cars = Object.fromEntries(Object.entries(records.cars).map(([id, spec]) => [id, makeCar(id, spec)]));
  const events = [...(records.events ?? []), ...extraEvents];
  for (const ev of events) validateEvent(ev, Object.keys(cars));

  const gateAt = new Map(); // at -> 事件列表
  const calls = [];
  const powers = [];
  const meters = [];
  for (const ev of events) {
    if (ev.kind === 'call') calls.push(ev);
    else if (ev.kind === 'power') powers.push(ev);
    else if (ev.kind === 'station-meter') meters.push(ev);
    else {
      const k = ev.at;
      if (!gateAt.has(k)) gateAt.set(k, []);
      gateAt.get(k).push(ev);
    }
  }

  const horizonEnd = Math.max(
    ...events.flatMap(ev => (ev.span ? [ev.span[1]] : [ev.at ?? 0])),
    ...Object.values(cars).map(c => c.departure),
  );

  const states = new Map(); // slot 结束后快照
  const log = [];
  for (let t = 0; t < horizonEnd; t++) {
    for (const ev of [...(gateAt.get(t) ?? [])].sort((a, b) => a.kind.localeCompare(b.kind))) {
      cars[ev.device] = applyGateEvent(cars[ev.device], ev);
      log.push({ slot: t, type: 'gate', event: ev });
    }
    for (const id of Object.keys(cars)) {
      const p = powers.find(e => e.device === id && t >= e.span[0] && t < e.span[1]);
      if (p) {
        cars[id] = applyMeasuredPower(cars[id], t, p.actual);
        log.push({ slot: t, type: 'power', device: id, actual: p.actual, base: p.base });
      } else if (t < cars[id].departure) {
        cars[id] = applyMeasuredPower(cars[id], t, 0);
      }
    }
    states.set(t, Object.fromEntries(Object.entries(cars).map(([id, c]) => [id, { ...c, enabled: { ...c.enabled }, enabledAt: { ...c.enabledAt } }])));
  }
  return { cars, states, log, calls, powers, meters, horizonEnd };
}

// 把一段 span 展开为逐时隙的实测/计划功率。
export function slotPowers(powerEvents, device, span) {
  const out = [];
  for (let t = span[0]; t < span[1]; t++) {
    const p = powerEvents.find(e => e.device === device && t >= e.span[0] && t < e.span[1]);
    out.push({ slot: t, actual: p?.actual ?? 0, base: p?.base ?? 0 });
  }
  return out;
}

export { EPS };
