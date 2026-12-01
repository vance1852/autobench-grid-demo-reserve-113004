// 单车模型：可证电量、充放转换间隔、最大持续时长、离站余量。
// 功率约定：正值=放电（送出/上调），负值=充电（吸收/下调），0=空闲。
// 时间为离散时隙，区间一律半开 [start, end)，能量单位与功率×时隙同量纲（合成单位）。

export const UP = 'up'; // 放电，增加净送出
export const DOWN = 'down'; // 充电，减少净送出
export const IDLE = 'idle';

const EPS = 1e-9;

export function dirOfPower(p) {
  if (p > EPS) return UP;
  if (p < -EPS) return DOWN;
  return IDLE;
}

// energy 为二元组 [可证保守值, 估计值]：承诺只允许依赖可证保守值。
export function makeCar(id, spec) {
  const [certified, estimated] = spec.energy;
  return {
    id,
    energyLo: certified,
    energyHi: estimated,
    capacity: spec.capacity,
    departure: spec.departure,
    minimum: spec.minimum,
    power: spec.power ?? 3,
    switchWait: spec.switchWait ?? 0,
    maxDuration: spec.maxDuration ?? Number.POSITIVE_INFINITY,
    mode: IDLE,
    lastActiveSlot: -Number.POSITIVE_INFINITY,
    runLength: 0,
    paired: false,
    pairedAt: null,
    enabled: { up: false, down: false },
    enabledAt: { up: null, down: null },
    departed: false,
    baseline: spec.baseline ?? [],
  };
}

export function cloneCar(car) {
  return { ...car, enabled: { ...car.enabled }, enabledAt: { ...car.enabledAt }, baseline: car.baseline.slice() };
}

// 应用“配对/双向批准”类事件，返回新状态。
export function applyGateEvent(car, ev) {
  const next = cloneCar(car);
  if (ev.kind === 'paired') {
    next.paired = true;
    next.pairedAt = ev.at;
  } else if (ev.kind === 'enabled') {
    const dirs = ev.direction === 'both' ? [UP, DOWN] : [ev.direction];
    for (const d of dirs) {
      next.enabled[d] = true;
      next.enabledAt[d] = ev.at;
    }
  } else if (ev.kind === 'earlier-departure') {
    next.departure = Math.min(next.departure, ev.newTime);
  }
  return next;
}

// 在一个时隙内施加净功率（含计划 base 与调度响应的合计），返回 {ok, reason, car}。
export function step(car, slot, power) {
  const next = cloneCar(car);
  if (slot >= car.departure) {
    // 离台时隙起车辆已不在台架；离站余量在离台时点校验。
    if (slot === car.departure && car.energyLo + EPS < car.minimum) {
      return { ok: false, reason: 'below-departure-minimum', car };
    }
    next.departed = true;
    return { ok: true, car: next };
  }

  const dir = dirOfPower(power);
  if (dir !== IDLE) {
    if (Math.abs(power) > car.power + EPS) return { ok: false, reason: 'power-limit', car };
    // mode 保留最近一次活动方向（空闲不清空），以判断跨空闲时隙的反向转换。
    if (car.mode !== IDLE && dir !== car.mode) {
      const gap = slot - car.lastActiveSlot - 1;
      if (gap < car.switchWait) return { ok: false, reason: 'switch-wait', car };
      next.runLength = 0; // 反转后持续计数重新开始
    }
    next.mode = dir;
    next.lastActiveSlot = slot;
    // 与上一活动时隙相邻才是同一段连续运行，否则从 1 重新计。
    next.runLength = slot === car.lastActiveSlot + 1 ? car.runLength + 1 : 1;
    if (next.runLength > car.maxDuration) return { ok: false, reason: 'max-duration', car };
  } else {
    // 空闲只中断持续计数，不抹掉最近方向，转换冷却仍由 lastActiveSlot 计算。
    next.runLength = 0;
  }

  const lo = car.energyLo - Math.max(power, 0) + Math.max(-power, 0);
  const hi = car.energyHi - Math.max(power, 0) + Math.max(-power, 0);
  if (lo < -EPS) return { ok: false, reason: 'energy-empty', car };
  if (hi > car.capacity + EPS) return { ok: false, reason: 'capacity-full', car };
  next.energyLo = Math.max(lo, 0);
  next.energyHi = Math.min(hi, car.capacity);

  // 离站余量是硬约束：不依赖任何尚未发生的计划补能，任何时隙后可证电量
  // 跌破 minimum 即意味着可能无法带着余量离台。
  if (next.energyLo + EPS < car.minimum) {
    return { ok: false, reason: 'below-departure-minimum', car };
  }
  return { ok: true, car: next };
}

// 按实测功率推进真实状态（事件回放用），不做可行性裁剪，仅施加物理边界检查。
export function applyMeasuredPower(car, slot, actual) {
  const r = step(car, slot, actual);
  if (!r.ok) throw new Error(`${car.id} 时隙 ${slot} 实测功率 ${actual} 违反约束：${r.reason}`);
  return r.car;
}

export function readiness(car, at) {
  const block = {};
  if (!car.paired || (car.pairedAt !== null && car.pairedAt > at)) block.pair = true;
  for (const d of [UP, DOWN]) {
    if (!car.enabled[d] || (car.enabledAt[d] !== null && car.enabledAt[d] > at)) {
      block[d] = car.paired ? 'enable' : 'pair';
    }
  }
  return block;
}
