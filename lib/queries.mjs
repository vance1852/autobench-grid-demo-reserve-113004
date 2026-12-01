// 查询：调用已交量、未用承诺占用、提早离台保留电量。

import { settleCalls } from './reconcile.mjs';

const EPS = 1e-9;

// 1) 某笔调用（按调用序号或引用）已经实际交付多少备用。
export function deliveredForCall(replayResult, callRef) {
  const rows = settleCalls(replayResult);
  const idx = typeof callRef === 'number' ? callRef : rows.findIndex(r => r.call === callRef);
  const row = rows[idx];
  if (!row) throw new Error('找不到该调用');
  return {
    span: row.call.span,
    direction: row.call.direction,
    deliveredReserve: row.deliveredReserve,
    baselineExcluded: row.baselineEnergy,
    perCar: row.perCar,
  };
}

// 2) 未用承诺仍需占用：逐窗对照承诺量与已调用量，折算出仍被锁定的能量。
// commitmentReport: buildCommitment 的产物；at: 查询时点。
const round3 = x => Math.round(x * 1000) / 1000;

export function outstandingCommitments(commitmentReport, replayResult, at) {
  const settled = settleCalls(replayResult);
  const result = [];
  for (const w of commitmentReport.windows) {
    const [s, e] = w.window;
    // 调用可能只覆盖报价窗内的一段时隙，按“调用窗落入报价窗”匹配。
    const settleRow = settled.find(r => r.call.span[0] >= s && r.call.span[1] <= e);
    const passed = e <= at;
    const remainingSlots = Math.max(0, e - Math.max(at, s));
    const deliveredUp = settleRow && settleRow.call.direction === 'up' ? settleRow.deliveredReserve : 0;
    const deliveredDown = settleRow && settleRow.call.direction === 'down' ? settleRow.deliveredReserve : 0;
    const unused = {
      up: Math.max(0, round3(w.commit.up - deliveredUp)),
      down: Math.max(0, round3(w.commit.down - Math.abs(deliveredDown))),
    };
    const perCar = w.detail
      .filter(d => d.status === 'firm')
      .map(d => {
        // 该车在本窗的承诺份额按 firm 总量比例归属（同量纲功率）。
        const shareUp = round3(w.firm.up > EPS ? (d.up / w.firm.up) * w.commit.up : 0);
        const shareDown = round3(w.firm.down > EPS ? (d.down / w.firm.down) * w.commit.down : 0);
        const windowLength = e - s;
        return {
          car: d.car,
          committed: { up: shareUp, down: shareDown },
          // 未过窗：剩余时隙仍按承诺功率锁定；已过窗：未调用部分作为已释放的沉没占用留痕。
          lockedEnergy: (shareUp + shareDown) * (passed ? 0 : remainingSlots),
          releasedUnusedEnergy: passed ? (shareUp + shareDown) * windowLength : 0,
        };
      });
    result.push({
      window: [s, e],
      state: passed ? 'passed' : s <= at ? 'active' : 'open',
      committed: { ...w.commit },
      delivered: { up: deliveredUp, down: deliveredDown },
      unused,
      lockedEnergy: round3(perCar.reduce((a, d) => a + d.lockedEnergy, 0)),
      releasedUnusedEnergy: round3(perCar.reduce((a, d) => a + d.releasedUnusedEnergy, 0)),
      perCar,
    });
  }
  return result;
}

// 3) 提早离台保留：哪些车的离台被提前、必须留下多少电、当前还能再放多少。
export function departureReservations(replayResult, records) {
  const original = Object.fromEntries(Object.entries(records.cars).map(([id, c]) => [id, c.departure]));
  const out = [];
  for (const [id, car] of Object.entries(replayResult.cars)) {
    const movedEarlier = car.departure < original[id];
    const slotsLeft = Math.max(0, car.departure);
    // 必须保留到离台的可证电量；可再放电量受余量与剩余时隙功率双约束。
    const retainEnergy = car.minimum;
    const headroomEnergy = Math.max(0, car.energyLo - car.minimum);
    const headroomByTime = slotsLeft * car.power;
    out.push({
      car: id,
      originalDeparture: original[id],
      departure: car.departure,
      movedEarlier,
      retainEnergy,
      certifiedEnergy: car.energyLo,
      additionalDischargeAvailable: Math.min(headroomEnergy, headroomByTime),
    });
  }
  return out;
}
