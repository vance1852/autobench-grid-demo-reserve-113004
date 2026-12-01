import test from 'node:test';
import assert from 'node:assert/strict';
import { makeCar, step, applyGateEvent, readiness, UP, DOWN } from '../lib/car.mjs';

function spec(over = {}) {
  return {
    energy: [8, 9],
    capacity: 14,
    departure: 8,
    minimum: 4,
    power: 3,
    switchWait: 1,
    ...over,
  };
}

test('放电不得击穿可证电量，离站余量为任何时隙的硬下限', () => {
  let car = makeCar('X', spec({ energy: [5, 5], minimum: 0, departure: 3 }));
  const r1 = step(car, 0, 3);
  assert.equal(r1.ok, true);
  car = r1.car;
  const r2 = step(car, 1, 3);
  assert.equal(r2.ok, false);
  assert.equal(r2.reason, 'energy-empty');

  const c2 = makeCar('Y', spec({ energy: [4, 4], minimum: 4, departure: 2 }));
  const r3 = step(c2, 0, 1);
  assert.equal(r3.ok, false);
  assert.equal(r3.reason, 'below-departure-minimum');
});

test('充电受容量上限约束', () => {
  const car = makeCar('X', spec({ energy: [12, 12], capacity: 14, power: 3, minimum: 0 }));
  const r = step(car, 0, -2);
  assert.equal(r.ok, true);
  assert.equal(r.car.energyLo, 14);
  assert.equal(step(car, 0, -3).ok, false);
  assert.equal(step(car, 0, -3).reason, 'capacity-full');
});

test('充放转换必须满足转换间隔', () => {
  let car = makeCar('X', spec({ switchWait: 2, energy: [10, 10], capacity: 20 }));
  car = step(car, 0, 2).car;
  // 仅隔 1 个空闲时隙，不满足 wait=2
  assert.equal(step(car, 2, -2).ok, false);
  assert.equal(step(car, 2, -2).reason, 'switch-wait');
  car = step(car, 1, 0).car;
  car = step(car, 2, 0).car;
  assert.equal(step(car, 3, -2).ok, true);
});

test('最大持续时长限制同方向连续时隙', () => {
  let car = makeCar('X', spec({ maxDuration: 2, energy: [12, 12] }));
  car = step(car, 0, 2).car;
  car = step(car, 1, 2).car;
  assert.equal(step(car, 2, 2).ok, false);
  assert.equal(step(car, 2, 2).reason, 'max-duration');
  car = step(car, 2, 0).car;
  assert.equal(step(car, 3, 2).ok, true);
});

test('门控事件正确区分未实插、已实插未批准、已批准', () => {
  let car = makeCar('X', spec());
  assert.deepEqual(readiness(car, 0), { pair: true, up: 'pair', down: 'pair' });
  car = applyGateEvent(car, { device: 'X', kind: 'paired', at: 2 });
  assert.deepEqual(readiness(car, 2), { up: 'enable', down: 'enable' });
  car = applyGateEvent(car, { device: 'X', kind: 'enabled', at: 3, direction: 'up' });
  const r = readiness(car, 3);
  assert.equal(r.up, undefined);
  assert.equal(r.down, 'enable');
  car = applyGateEvent(car, { device: 'X', kind: 'enabled', at: 3, direction: 'both' });
  assert.deepEqual(readiness(car, 3), {});
});

test('提早离台只能提前不能推后', () => {
  let car = makeCar('X', spec({ departure: 10 }));
  car = applyGateEvent(car, { device: 'X', kind: 'earlier-departure', at: 4, newTime: 6 });
  assert.equal(car.departure, 6);
  car = applyGateEvent(car, { device: 'X', kind: 'earlier-departure', at: 5, newTime: 9 });
  assert.equal(car.departure, 6);
});

test('功率不得超过车端上限', () => {
  const car = makeCar('X', spec({ power: 2 }));
  assert.equal(step(car, 0, 3).ok, false);
  assert.equal(step(car, 0, 3).reason, 'power-limit');
});
