// 鲁棒可行性引擎。
// 承诺规则：允许把未调用的备用分给多个时段，但同一辆车在每种可发生的
// 连续调度情景（每个报价窗内方向块可在任意位置连续出现、长度受 duration
// 约束，窗口之间也可相接反转）下都必须仍能兑现，同时满足转换间隔、
// 最大持续时长、可证电量与离站余量。

import { UP, DOWN, IDLE, cloneCar, step } from './car.mjs';

const EPS = 1e-9;
// 每个报价窗的代表性连续方向块：空闲、块贴窗起点（左邻接最坏）、
// 块贴窗终点（右邻接/跨窗反转最坏）。块长 = min(duration, 窗长)。
export function directionScenarios(bids) {
  const perWindow = bids.map(b => {
    const [s, e] = b.window;
    const len = e - s;
    const d = Math.min(b.duration ?? len, len);
    const options = [{ kind: IDLE }];
    for (const dir of [UP, DOWN]) {
      if ((dir === UP ? b.up : b.down) <= 0) continue;
      options.push({ kind: 'block', dir, start: s, d });
      if (s + d < e) options.push({ kind: 'block', dir, start: e - d, d });
    }
    return options;
  });
  const combos = [[]];
  for (const options of perWindow) {
    const grown = [];
    for (const c of combos) for (const o of options) grown.push([...c, o]);
    combos.length = 0;
    combos.push(...grown);
  }
  return combos;
}

function expandScenario(bids, combo, departure = Number.POSITIVE_INFINITY) {
  const dirBySlot = new Map();
  bids.forEach((b, i) => {
    for (let t = b.window[0]; t < b.window[1]; t++) dirBySlot.set(t, IDLE);
    const choice = combo[i];
    if (choice.kind === 'block') {
      // 时隙级离台过滤：跨离台窗只有离台前的时隙可能被调用。
      for (let t = choice.start; t < choice.start + choice.d && t < departure; t++) {
        dirBySlot.set(t, choice.dir);
      }
    }
  });
  return dirBySlot;
}

export function baselineAt(car, slot) {
  for (const b of car.baseline) {
    if (slot >= b.span[0] && slot < b.span[1]) return b.power;
  }
  return 0;
}

// allocation: 与 bids 对齐的 [{window, up, down}]，份额为每时隙功率量。
export function feasible(car, bids, allocation, { horizonEnd } = {}) {
  // 整个窗都在离台之后的不参与；跨离台窗保留，由 expandScenario 按时隙截断。
  const live = bids
    .map((b, i) => ({ b, i }))
    .filter(({ b }) => b.window[0] < car.departure);
  const liveBids = live.map(({ b }) => b);
  const liveAlloc = live.map(({ i }) => allocation[i]);
  const end = horizonEnd ?? Math.max(...bids.map(b => b.window[1]), car.departure);
  for (const combo of directionScenarios(liveBids)) {
    const dirBySlot = expandScenario(liveBids, combo, car.departure);
    let sim = cloneCar(car);
    for (let t = 0; t < end; t++) {
      let power = baselineAt(sim, t);
      const dir = dirBySlot.get(t);
      if (dir === UP || dir === DOWN) {
        if (t >= sim.departure) return { ok: false, reason: 'already-departed', slot: t, scenario: combo };
        const i = liveBids.findIndex(b => t >= b.window[0] && t < b.window[1]);
        const share = liveAlloc[i];
        power += dir === UP ? share?.up ?? 0 : -(share?.down ?? 0);
      }
      const r = step(sim, t, power);
      if (!r.ok) return { ok: false, reason: r.reason, slot: t, scenario: combo };
      sim = r.car;
    }
    if (sim.energyLo + EPS < car.minimum) {
      return { ok: false, reason: 'below-departure-minimum', slot: car.departure, scenario: combo };
    }
  }
  return { ok: true };
}

// 求单车逐窗可承诺功率。按窗顺序贪心：先固定前窗份额，再在当前窗的
// 小整数网格上取联合（up×down）最大且全部情景可行的组合。
export function carOffers(car, bids, { resolution = 1 } = {}) {
  const acc = bids.map(b => ({ window: [...b.window], up: 0, down: 0 }));
  const offers = [];
  for (let i = 0; i < bids.length; i++) {
    const b = bids[i];
    // 窗起点已在离台之后：该车无法提供任何能力。
    if (b.window[0] >= car.departure) {
      offers.push({ window: [...b.window], up: 0, down: 0 });
      continue;
    }
    const maxUp = Math.min(car.power, b.up);
    const maxDown = Math.min(car.power, b.down);
    let best = { up: 0, down: 0, score: -1 };
    for (let down = 0; down <= maxDown + EPS; down += resolution) {
      for (let up = 0; up <= maxUp + EPS; up += resolution) {
        acc[i].up = up;
        acc[i].down = down;
        if (feasible(car, bids, acc).ok) {
          const score = up + down;
          if (score > best.score) best = { up, down, score };
        }
      }
    }
    acc[i].up = best.up;
    acc[i].down = best.down;
    offers.push({ window: [...b.window], up: best.up, down: best.down });
  }
  return offers;
}
