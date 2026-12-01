// 本地联调入口：读取一套合成资料，输出承诺窗口、事件回放、对账与查询结果。
// 用法：node demo.mjs [资料目录，默认 fixtures] [承诺时点，默认 0]

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readInput } from './input.mjs';
import { buildCommitment, formatCommitment } from './lib/commitment.mjs';
import { stateForCommitment, replay } from './lib/events.mjs';
import { deliverySummary, reconcileMeters } from './lib/reconcile.mjs';
import { deliveredForCall, outstandingCommitments, departureReservations } from './lib/queries.mjs';

async function readWire(folder) {
  try {
    return JSON.parse(await readFile(join(folder, 'wire.json'), 'utf8'));
  } catch {
    return null;
  }
}

export async function runDemo(folder = 'fixtures', at = 0) {
  const { records } = await readInput(folder);
  const wire = await readWire(folder);
  const extra = wire
    ? (await import('./lib/wire.mjs')).recordsFromWire(wire).filter(e => !records.events?.some(x => JSON.stringify(x) === JSON.stringify({ ...e, _channel: undefined, _session: undefined })))
    : [];
  const replayResult = replay(records, extra);

  // 承诺基于截至 at 的门控状态与已发生实测：短放后只按真实剩余能力报价。
  const cars = stateForCommitment(records, at, extra);
  const commitment = buildCommitment(cars, records.bids, at);
  const summary = deliverySummary(replayResult);
  const meters = reconcileMeters(replayResult);
  const outstanding = outstandingCommitments(commitment, replayResult, replayResult.horizonEnd);
  const reservations = departureReservations(replayResult, records);

  return { records, commitment, replayResult, summary, meters, outstanding, reservations };
}

if (process.argv[1] && new URL(`file://${process.argv[1]}`).href === import.meta.url) {
  const folder = process.argv[2] ?? 'fixtures';
  const at = Number(process.argv[3] ?? 0);
  const r = await runDemo(folder, at);

  console.log('== 双向备用承诺 ==');
  console.log(formatCommitment(r.commitment));

  console.log('\n== 调用交付（计划补能已排除）==');
  r.summary.rows.forEach((row, i) => {
    console.log(`调用#${i} ${row.call.direction} [${row.call.span}) 备用交付=${row.deliveredReserve} 计划能量(排除)=${row.baselineEnergy}`);
    for (const c of row.perCar) console.log(`  ${c.device}: actual=${c.actual} base=${c.baseline} 响应=${c.response}`);
  });

  if (r.meters.length) {
    console.log('\n== 站表对照 ==');
    for (const m of r.meters) {
      console.log(`[${m.span}) 站表=${m.stationReading} 车端净值=${m.carSideNet} 差异=${m.difference} ${m.ok ? 'OK' : '不符'}`);
    }
  }

  console.log('\n== 逐笔调用查询 ==');
  r.summary.rows.forEach((_, i) => console.log(JSON.stringify(deliveredForCall(r.replayResult, i))));

  console.log('\n== 未用承诺占用 ==');
  for (const o of r.outstanding) {
    console.log(`窗 [${o.window}) 状态=${o.state} 承诺=${JSON.stringify(o.committed)} 已交=${JSON.stringify(o.delivered)} 未用=${JSON.stringify(o.unused)} 锁定能量=${o.lockedEnergy} 已释放未用=${o.releasedUnusedEnergy}`);
  }

  console.log('\n== 离台保留 ==');
  for (const d of r.reservations) {
    console.log(`${d.car} 原离台=${d.originalDeparture} 现离台=${d.departure}${d.movedEarlier ? '（提早）' : ''} 须保留=${d.retainEnergy} 可证电量=${d.certifiedEnergy} 还可放=${d.additionalDischargeAvailable}`);
  }
}
