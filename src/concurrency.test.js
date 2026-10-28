import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createConcurrency } from './concurrency.js';

test('starts at min, and rises by 2 to max while requests are latency-bound', () => {
	const c = createConcurrency({ min: 4, max: 10 });
	assert.equal(c.value, 4);
	c.sample(150, 20);
	c.sample(150, 20);
	assert.equal(c.value, 4, 'needs three samples before it moves');
	assert.equal(c.sample(150, 20), true);
	assert.equal(c.value, 6);
	for (let i = 0; i < 10; i++) c.sample(150, 20);
	assert.equal(c.value, 10);
});

test('falls by 1 at a time to min once requests share bandwidth', () => {
	const c = createConcurrency({ min: 4, max: 16 });
	for (let i = 0; i < 6; i++) c.sample(150, 20);
	const peak = c.value;
	assert.equal(peak, 12);
	c.sample(150, 2000);
	assert.ok(c.value >= peak, 'one slow transfer does not outvote the window');
	let last = c.value;
	for (let i = 0; i < 30; i++) {
		c.sample(150, 2000);
		assert.ok(last - c.value <= 1, 'never drops by more than 1');
		last = c.value;
	}
	assert.equal(c.value, 4);
});

test('holds steady in between, and ignores samples that say nothing', () => {
	const c = createConcurrency({ min: 4, max: 16 });
	for (let i = 0; i < 6; i++) c.sample(150, 200);
	assert.equal(c.value, 4);
	assert.equal(c.sample(NaN, 10), false);
	assert.equal(c.sample(-1, 10), false);
	assert.equal(c.sample(0, 0), false);
	assert.equal(c.value, 4);
});
