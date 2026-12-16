import assert from 'node:assert/strict';
import test from 'node:test';
import { ang, ap, mul, R, S, T, wrap } from '../src/math.js';

test('affine transforms compose and transform points', () => {
  assert.deepEqual(ap(mul(T(10, 20), S(2, 3)), [1, 1]), [12, 23]);
});

test('rotation and angle helpers use degrees', () => {
  const rotated = ap(R(90), [1, 0]);

  assert.ok(Math.abs(rotated[0]) < 1e-10);
  assert.equal(rotated[1], 1);
  assert.equal(ang([0, 0], [0, 1]), 90);
});

test('angle wrapping stays in the range from -180 to 180', () => {
  assert.equal(wrap(190), -170);
  assert.equal(wrap(-190), 170);
});
