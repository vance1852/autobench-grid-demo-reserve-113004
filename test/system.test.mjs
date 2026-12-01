import test from 'node:test';
import assert from 'node:assert/strict';
import { readInput } from '../input.mjs';
import { stateForCommitment, replay } from '../lib/events.mjs';
import { buildCommitment } from '../lib/commitment.mjs';
import { settleCalls, reconcileMeters, deliverySummary } from '../lib/reconcile.mjs';
import { deliveredForCall, outstandingCommitments, departureReservations } from '../lib/queries.mjs';
import { decodeSessions, recordsFromWire } from '../lib/wire.mjs';
import { readFile } from 'node:fs/promises';

// ---- 第一套班次（fixtures，含 TCP 报文）----

test('fixtures: 未实插时只有近邻量，没有 firm 承诺', async () => {
  const { records } = await readInput('fixtures');
  const cars = stateForCommitment(records, 0);
  const report = buildCommitment(cars, records.bids, 0);
  assert.equal(report.windows[0].firm.up, 0);
  assert.ok(report.windows[0].nearPair.up > 0);
  assert.equal(report.windows[0].commit.up, 0);
});

test('fixtures: V1 实插且双向批准后给出 firm，V2 仍只差实读', async () => {
  const { records } = await readInput('fixtures');
  const cars = stateForCommitment(records, 4);
  const report = buildCommitment(cars, records.bids, 4);
  const w1 = report.windows[0];
  assert.equal(w1.commit.up, 3);
  assert.equal(w1.commit.down, 3);
  const v2 = w1.detail.find(d => d.car === 'V2');
  assert.equal(v2.status, 'near-pair');
  assert.ok(v2.missing.includes('pair'));
});

test('fixtures: V2 实插但仅批准 down，up 侧标 near-enable', async () => {
  const { records } = await readInput('fixtures');
  const cars = stateForCommitment(records, 7);
  const report = buildCommitment(cars, records.bids, 7);
  const w2 = report.windows[1];
  const v2 = w2.detail.find(d => d.car === 'V2');
  assert.equal(v2.status, 'near-enable');
  assert.ok(v2.missing.includes('up:enable'));
});

test('fixtures: 已离台车不再进入承诺', async () => {
  const { records } = await readInput('fixtures');
  const cars = stateForCommitment(records, 6);
  const report = buildCommitment(cars, records.bids, 6);
  assert.ok(!report.windows[1].detail.some(d => d.car === 'V1'));
});

test('fixtures: 上调调用的实际响应扣除计划补能，base 不计入备用', async () => {
  const { records } = await readInput('fixtures');
  const rep = replay(records);
  const q = deliveredForCall(rep, 0);
  assert.equal(q.deliveredReserve, 3);
  assert.equal(q.baselineExcluded, -1);
  assert.equal(q.perCar[0].response, 3);
  const summary = deliverySummary(rep);
  assert.equal(summary.totalUpReserve, 3);
  assert.equal(summary.excludedBaselineEnergy, -1);
});

test('fixtures: 提早离台后必须保留离站余量', async () => {
  const { records } = await readInput('fixtures');
  const rep = replay(records);
  const res = departureReservations(rep, records);
  const v1 = res.find(r => r.car === 'V1');
  assert.equal(v1.movedEarlier, true);
  assert.equal(v1.departure, 6);
  assert.equal(v1.retainEnergy, 6);
  assert.ok(v1.additionalDischargeAvailable <= v1.certifiedEnergy - v1.retainEnergy);
});

test('fixtures: 未用承诺在窗内锁定、过窗后转已释放留痕', async () => {
  const { records } = await readInput('fixtures');
  const cars = stateForCommitment(records, 4);
  const report = buildCommitment(cars, records.bids, 4);
  const rep = replay(records);
  const mid = outstandingCommitments(report, rep, 5);
  assert.equal(mid[0].state, 'active');
  assert.ok(mid[0].lockedEnergy > 0);
  const end = outstandingCommitments(report, rep, 8);
  assert.equal(end[0].state, 'passed');
  assert.equal(end[0].lockedEnergy, 0);
  assert.ok(end[0].releasedUnusedEnergy > 0);
});

test('fixtures: 短放后重新承诺基于真实剩余电量与离台约束', async () => {
  const { records } = await readInput('fixtures');
  const advanced = stateForCommitment(records, 5);
  const v1 = advanced.V1;
  // t=4 以 actual=2 放电 1 时隙：可证电量 9-2=7，模式/持续计数已更新
  assert.equal(v1.energyLo, 7);
  assert.equal(v1.mode, 'up');
  // 离台已提前到 6：第二窗 [6,8) 在离台之后，V1 不得再出现在该窗
  const report = buildCommitment(advanced, records.bids, 5);
  assert.ok(!report.windows[1].detail.some(d => d.car === 'V1'));
  // 若在离台前还有一个时隙窗 [5,6)，剩余可放受离站余量 6 约束：最多 1
  const report2 = buildCommitment(advanced, [{ window: [5, 6], up: 3, down: 3, duration: 1 }], 5);
  assert.equal(report2.windows[0].detail.find(d => d.car === 'V1').up, 1);
});

test('wire: 分片重组还原全部 JSON 记录且与事件原件一致', async () => {
  const sessions = JSON.parse(await readFile('fixtures/wire.json', 'utf8'));
  const decoded = decodeSessions(sessions);
  assert.equal(decoded.length, 2);
  assert.equal(decoded.flat().length, 8);
  const wired = recordsFromWire(sessions).map(({ _channel, _session, ...e }) => e);
  const { records } = await readInput('fixtures');
  for (const ev of records.events) {
    assert.ok(wired.some(w => JSON.stringify(w) === JSON.stringify(ev)), `报文缺失事件 ${JSON.stringify(ev)}`);
  }
});

test('wire: 跨分片的不完整 UTF-8 字节可正确拼接', () => {
  // “充”字 UTF-8 三字节拆到两个分片
  const sessions = [[Buffer.from('{"x":"充').toString('hex'), Buffer.from('电"}\n').toString('hex')]];
  assert.deepEqual(decodeSessions(sessions), [[{ x: '充电' }]]);
});

// ---- 第二套班次（fixtures2）----

test('fixtures2: 持续上限使整窗连续放电不可承诺', async () => {
  const { records } = await readInput('fixtures2');
  const cars = stateForCommitment(records, 2);
  const report = buildCommitment(cars, records.bids, 2);
  const a = report.windows[0].detail.find(d => d.car === 'A');
  assert.equal(a.up, 1); // duration=1 的块只能放 1 时隙
});

test('fixtures2: 跨窗鲁棒分配使 B 的第二窗在第一窗取满后被削减', async () => {
  const { records } = await readInput('fixtures2');
  const cars = stateForCommitment(records, 2);
  const report = buildCommitment(cars, records.bids, 2);
  const b = report.windows[1].detail.find(d => d.car === 'B');
  // B 第一窗已取满，第二窗在任意连续调度的联合情景下被削至不超过 2（或归零/不出现）。
  if (b) assert.ok(b.up <= 2 && b.down <= 2);
  // 第一窗 B 确实取满，证明削减来自跨窗联合而非单车物理上限。
  const b1 = report.windows[0].detail.find(d => d.car === 'B');
  assert.equal(b1.up, 3);
});

test('fixtures2: 跨窗转换间隔与提早离台使 B 第三窗无任何可承诺量', async () => {
  const { records } = await readInput('fixtures2');
  const cars = stateForCommitment(records, 5);
  const report = buildCommitment(cars, records.bids, 5);
  // B 在第三窗要么不出现，要么双向均为 0。
  const b = report.windows[2].detail.find(d => d.car === 'B');
  if (b) {
    assert.equal(b.up, 0);
    assert.equal(b.down, 0);
  }
});

test('fixtures2: 站表反向计量与车端净值对照，差异被标出', async () => {
  const { records } = await readInput('fixtures2');
  const rep = replay(records);
  const findings = reconcileMeters(rep);
  assert.equal(findings.length, 3);
  assert.ok(findings[0].ok && findings[1].ok);
  assert.equal(findings[2].ok, false);
  assert.equal(findings[2].difference, 1);
});

test('fixtures2: 下调调用的备用量为负响应，计划充电 -1 被排除', async () => {
  const { records } = await readInput('fixtures2');
  const rep = replay(records);
  const q = deliveredForCall(rep, 1);
  assert.equal(q.deliveredReserve, -2);
  assert.equal(q.baselineExcluded, -1);
});

test('fixtures2: 无车响应的上调调用交付为 0', async () => {
  const { records } = await readInput('fixtures2');
  const rep = replay(records);
  const q = deliveredForCall(rep, 2);
  assert.equal(q.deliveredReserve, 0);
  assert.deepEqual(q.perCar, []);
});

test('fixtures2: B 的提早离台保留电量可查询', async () => {
  const { records } = await readInput('fixtures2');
  const rep = replay(records);
  const res = departureReservations(rep, records);
  const b = res.find(r => r.car === 'B');
  assert.equal(b.movedEarlier, true);
  assert.equal(b.departure, 8);
  assert.equal(b.retainEnergy, 3);
});

test('非法事件被拒绝', async () => {
  const { records } = await readInput('fixtures2');
  const bad = JSON.parse(JSON.stringify(records));
  bad.events.push({ device: 'grid', kind: 'call', direction: 'sideways', span: [1, 2] });
  assert.throws(() => replay(bad), /调用方向非法/);
  const bad2 = JSON.parse(JSON.stringify(records));
  bad2.events.push({ device: 'A', kind: 'earlier-departure', at: 5, newTime: 4 });
  assert.throws(() => replay(bad2), /提早离台/);
});
