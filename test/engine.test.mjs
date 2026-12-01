import test from 'node:test';
import assert from 'node:assert/strict';
import { makeCar, step } from '../lib/car.mjs';
import { carOffers, feasible, directionScenarios } from '../lib/engine.mjs';

const bids = [
  { window: [2, 4], up: 3, down: 3, duration: 1 },
  { window: [4, 6], up: 3, down: 3, duration: 1 },
];

test('情景枚举覆盖每窗空闲/放电/充电及块的左右邻接位置', () => {
  // 窗长 2、duration=1：每方向块可贴起点或终点 -> 1+2+2=5 选项，两窗共 25 组合
  const scenarios = directionScenarios(bids);
  assert.equal(scenarios.length, 25);
  const long = [{ window: [0, 3], up: 2, down: 2, duration: 2 }];
  // duration<窗长 时每方向两个位置 -> 1+2+2=5
  assert.equal(directionScenarios(long).length, 5);
  const single = [{ window: [0, 1], up: 2, down: 2, duration: 1 }];
  // 单时隙窗左右块重合 -> 1+1+1=3
  assert.equal(directionScenarios(single).length, 3);
});

test('鲁棒分配：两个窗都给出的份额必须在任意连续调度情景下可行', () => {
  // 可证电量 6、离站余量 2：最多放 4。两窗各承诺 up=2，最坏情景两窗都调用 -> 4，可行；
  // 各承诺 up=3 -> 最坏 6，击穿余量，不可行。
  const car = makeCar('X', {
    energy: [6, 6], capacity: 14, departure: 7, minimum: 2, power: 3, switchWait: 0,
  });
  const alloc2 = bids.map(b => ({ window: [...b.window], up: 2, down: 0 }));
  assert.equal(feasible(car, bids, alloc2).ok, true);
  const alloc3 = bids.map(b => ({ window: [...b.window], up: 3, down: 0 }));
  assert.equal(feasible(car, bids, alloc3).ok, false);
});

test('carOffers 跨窗按最坏情景削减，不会把同一份电量重复承诺', () => {
  const car = makeCar('X', {
    energy: [6, 6], capacity: 14, departure: 7, minimum: 2, power: 3, switchWait: 0,
  });
  const offers = carOffers(car, bids);
  const totalUp = offers.reduce((a, o) => a + o.up, 0);
  assert.ok(totalUp <= 4, `两窗放电承诺总和 ${totalUp} 超过可证余量 4`);
});

test('一次短放完成后，剩余车状态不再支持原先完整的双向容量', () => {
  // 初始可证 6、余量 2。短放 2 后剩余可证 4，新引擎基于推进后的状态只能再承诺 2。
  let car = makeCar('X', {
    energy: [6, 6], capacity: 14, departure: 7, minimum: 2, power: 3, switchWait: 0,
  });
  const before = carOffers(car, [{ window: [1, 2], up: 3, down: 3, duration: 1 }]);
  assert.equal(before[0].up, 3);
  car = step(car, 0, 2).car;
  const after = carOffers(car, [{ window: [1, 2], up: 3, down: 3, duration: 1 }]);
  assert.equal(after[0].up, 2);
  assert.ok(after[0].up < before[0].up);
});

test('跨窗反转受转换间隔约束', () => {
  // switchWait=2：窗1 在末端放电后，窗2 起点立即充电应不可行。
  const car = makeCar('X', {
    energy: [10, 10], capacity: 20, departure: 8, minimum: 2, power: 3, switchWait: 2,
  });
  const cross = [
    { window: [2, 4], up: 3, down: 0, duration: 2 },
    { window: [4, 6], up: 0, down: 3, duration: 2 },
  ];
  const offers = carOffers(car, cross);
  // 第二窗充电必须被削到 0（最坏情景：窗1末端放电接窗2起点充电）
  assert.equal(offers[1].down, 0);
});

test('计划补能（base）参与物理可行性但由调用方与备用量区分', () => {
  // 容量 10、当前 9，base 在 t=1 计划充电 -2；再承诺充电会顶满容量。
  const car = makeCar('X', {
    energy: [9, 9], capacity: 10, departure: 5, minimum: 1, power: 3,
    baseline: [{ span: [1, 2], power: -2 }],
  });
  const r = feasible(car, [{ window: [1, 2], up: 0, down: 2, duration: 1 }],
    [{ window: [1, 2], up: 0, down: 2 }]);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'capacity-full');
});
