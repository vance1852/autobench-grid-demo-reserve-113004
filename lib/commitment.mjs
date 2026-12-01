// 聚合承诺：把各车鲁棒可承诺量按实插/双向批准状态分成
// firm（可立即承诺）、near-pair（只差实插）、near-enable（已实插但差方向批准）。

import { UP, DOWN, readiness } from './car.mjs';
import { carOffers } from './engine.mjs';

const EPS = 1e-9;

// at: 承诺时点；bids/records 同 fixtures 结构。只评估 at 之后仍开放的时隙。
export function buildCommitment(cars, bids, at, opts = {}) {
  const windows = bids.map(b => {
    const [s0, e] = b.window;
    const s = Math.max(s0, at);
    return {
      window: [...b.window],
      effective: [s, e],
      open: s < e,
      duration: b.duration ?? (e - s0),
      requested: { up: b.up, down: b.down },
      firm: { up: 0, down: 0 },
      nearPair: { up: 0, down: 0 },
      nearEnable: { up: 0, down: 0 },
      detail: [],
    };
  });

  const openBids = windows
    .map((w, i) => ({
      i,
      window: w.effective,
      up: w.requested.up,
      down: w.requested.down,
      duration: Math.min(w.duration, w.effective[1] - w.effective[0]),
    }))
    .filter(w => w.window[0] < w.window[1]);

  for (const [id, car] of Object.entries(cars)) {
    if (car.departed || at >= car.departure) continue;
    if (!openBids.length) continue;
    const offers = carOffers(car, openBids, opts);
    const gate = readiness(car, at);
    for (let i = 0; i < openBids.length; i++) {
      const ob = openBids[i];
      const w = windows[ob.i];
      const missing = [];
      if (gate.pair) missing.push('pair');
      for (const d of [UP, DOWN]) {
        const amount = d === UP ? offers[i].up : offers[i].down;
        if (amount <= EPS) continue;
        if (gate[d]) missing.push(`${d}:${gate[d]}`);
      }
      let status = 'firm';
      if (missing.length) {
        status = missing.every(m => m === 'pair' || m.endsWith(':pair')) ? 'near-pair' : 'near-enable';
      }
      // 物理上已无任何可承诺量（如离台后窗）的车不进入明细。
      if (offers[i].up <= EPS && offers[i].down <= EPS) continue;
      const entry = { car: id, up: offers[i].up, down: offers[i].down, status, missing: [...new Set(missing)] };
      w.detail.push(entry);
      if (status === 'firm') {
        w.firm.up += offers[i].up;
        w.firm.down += offers[i].down;
      } else if (status === 'near-pair') {
        w.nearPair.up += offers[i].up;
        w.nearPair.down += offers[i].down;
      } else {
        w.nearEnable.up += offers[i].up;
        w.nearEnable.down += offers[i].down;
      }
    }
  }

  for (const w of windows) {
    w.commit = {
      up: w.open ? Math.min(w.firm.up, w.requested.up) : 0,
      down: w.open ? Math.min(w.firm.down, w.requested.down) : 0,
    };
    w.shortfall = {
      up: w.open ? Math.max(0, w.requested.up - w.firm.up) : w.requested.up,
      down: w.open ? Math.max(0, w.requested.down - w.firm.down) : w.requested.down,
    };
  }
  return { at, windows };
}

export function formatCommitment(report) {
  const lines = [`承诺时点 t=${report.at}`];
  for (const w of report.windows) {
    const [s, e] = w.window;
    lines.push(`  窗 [${s},${e}) 请求 up=${w.requested.up} down=${w.requested.down}${w.open ? '' : '（已过窗）'}`);
    if (!w.open) continue;
    lines.push(`    firm: up=${w.firm.up} down=${w.firm.down} -> 承诺 up=${w.commit.up} down=${w.commit.down}`);
    if (w.nearPair.up || w.nearPair.down) lines.push(`    只差实插实读: up=${w.nearPair.up} down=${w.nearPair.down}`);
    if (w.nearEnable.up || w.nearEnable.down) lines.push(`    已实插但差方向批准: up=${w.nearEnable.up} down=${w.nearEnable.down}`);
    for (const d of w.detail) {
      lines.push(`    - ${d.car}: up=${d.up} down=${d.down} [${d.status}${d.missing.length ? ' 缺 ' + d.missing.join(',') : ''}]`);
    }
    if (w.shortfall.up || w.shortfall.down) lines.push(`    缺口: up=${w.shortfall.up} down=${w.shortfall.down}`);
  }
  return lines.join('\n');
}
