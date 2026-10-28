import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { HIGH, SOON, IDLE, createQueue } from './queue.js';
import { flush } from './fakes.js';

// Each queue still holding requests when its test ends is cleared, so that their timeout timers don't keep the
// process alive for 30 s.
const queues = [];
afterEach(() => {
	queues.splice(0).forEach((queue) => queue.clear());
});

function harness(options) {
	const started = [];
	const finished = [];
	const pending = new Map();
	const queue = createQueue(
		Object.assign(
			{
				background: 2,
				start: (key, signal, priority) =>
					new Promise((resolve, reject) => {
						started.push({ key: key, priority: priority });
						pending.set(key, { resolve: resolve, reject: reject, signal: signal });
					}),
				done: (key, outcome) => finished.push({ key: key, ok: outcome.ok, error: outcome.error })
			},
			options
		)
	);
	const settle = async (key, ok) => {
		const p = pending.get(key);
		pending.delete(key);
		if (ok === false) p.reject(new Error('failed'));
		else p.resolve();
		await flush();
	};
	queues.push(queue);
	return { queue: queue, started: started, finished: finished, pending: pending, settle: settle };
}

test('on-screen requests all start at once, past the background limit', async () => {
	const h = harness();
	['a', 'b', 'c', 'd', 'e'].forEach((key) => h.queue.want(key, HIGH));
	await flush();
	assert.deepEqual(
		h.started.map((s) => s.key),
		['a', 'b', 'c', 'd', 'e']
	);
});

test('background requests start only while fewer than the limit are in flight, of any kind', async () => {
	const h = harness();
	h.queue.want('hi', HIGH);
	h.queue.want('x', SOON);
	h.queue.want('y', SOON);
	await flush();
	assert.deepEqual(
		h.started.map((s) => s.key),
		['hi', 'x']
	);
	await h.settle('hi');
	assert.deepEqual(
		h.started.map((s) => s.key),
		['hi', 'x', 'y']
	);
});

test('the most urgent waiting request goes first, then the oldest', async () => {
	const h = harness({ background: 1 });
	h.queue.want('first', SOON);
	await flush();
	h.queue.want('idle-1', IDLE);
	h.queue.want('soon-1', SOON);
	h.queue.want('idle-2', IDLE);
	h.queue.want('soon-2', SOON);
	for (const key of ['first', 'soon-1', 'soon-2', 'idle-1']) await h.settle(key);
	assert.deepEqual(
		h.started.map((s) => s.key),
		['first', 'soon-1', 'soon-2', 'idle-1', 'idle-2']
	);
});

test('everything asked for in one task is weighed together, so on-screen work goes first whatever the order', async () => {
	const h = harness({ background: 2 });
	['off-1', 'off-2', 'off-3', 'off-4'].forEach((key) => h.queue.want(key, SOON));
	['on-1', 'on-2'].forEach((key) => h.queue.want(key, HIGH));
	assert.deepEqual(h.started, [], 'nothing starts in the task that asked');
	await flush();
	assert.deepEqual(
		h.started.map((s) => s.key),
		['on-1', 'on-2']
	);
	await h.settle('on-1');
	assert.deepEqual(
		h.started.map((s) => s.key),
		['on-1', 'on-2', 'off-1']
	);
});

test('want() raises a waiting request and never lowers one', async () => {
	const h = harness({ background: 1 });
	h.queue.want('busy', SOON);
	await flush();
	h.queue.want('late', IDLE);
	h.queue.want('early', SOON);
	h.queue.want('late', HIGH);
	await flush();
	assert.deepEqual(
		h.started.map((s) => s.key),
		['busy', 'late']
	);
	h.queue.want('early', IDLE);
	await h.settle('busy');
	await h.settle('late');
	assert.equal(h.started[2].priority, SOON);
});

test('setPriority() moves a waiting request either way', async () => {
	const h = harness({ background: 1 });
	h.queue.want('busy', SOON);
	h.queue.want('a', SOON);
	h.queue.want('b', SOON);
	h.queue.setPriority('a', IDLE);
	await flush();
	await h.settle('busy');
	assert.equal(h.started[1].key, 'b');
	h.queue.setPriority('a', HIGH);
	await flush();
	assert.equal(h.started[2].key, 'a');
	assert.equal(h.started[2].priority, HIGH);
});

test('drop() forgets a waiting request and leaves a running one unless asked to abort', async () => {
	const h = harness({ background: 1 });
	h.queue.want('run', SOON);
	h.queue.want('wait', SOON);
	await flush();
	h.queue.drop('wait');
	h.queue.drop('run');
	assert.equal(h.pending.get('run').signal.aborted, false);
	await h.settle('run');
	assert.deepEqual(
		h.started.map((s) => s.key),
		['run']
	);

	h.queue.want('again', SOON);
	await flush();
	h.queue.drop('again', true);
	assert.equal(h.pending.get('again').signal.aborted, true);
	assert.equal(h.finished.at(-1).ok, false);
});

test('a request that outlives the timeout is aborted, ends as an error, and frees its slot', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const h = harness({ background: 1, timeout: 1000 });
	h.queue.want('slow', SOON);
	h.queue.want('next', SOON);
	await flush();
	t.mock.timers.tick(999);
	assert.equal(h.finished.length, 0);
	t.mock.timers.tick(1);
	await flush();
	assert.equal(h.pending.get('slow').signal.aborted, true);
	assert.equal(h.pending.get('slow').signal.reason, h.finished[0].error, 'the signal says why');
	assert.deepEqual(h.finished[0], { key: 'slow', ok: false, error: h.finished[0].error });
	assert.match(h.finished[0].error.message, /timeout/);
	assert.deepEqual(
		h.started.map((s) => s.key),
		['slow', 'next']
	);
});

test('busy() reports work at or above a priority, queued or running', async () => {
	const h = harness({ background: 1 });
	assert.equal(h.queue.busy(IDLE), false);
	h.queue.want('a', SOON);
	h.queue.want('b', IDLE);
	await flush();
	assert.equal(h.queue.busy(HIGH), false);
	assert.equal(h.queue.busy(SOON), true);
	await h.settle('a');
	assert.equal(h.queue.busy(SOON), false);
	assert.equal(h.queue.busy(IDLE), true);
});

test('the background limit is asked how many on-screen requests are in flight', async () => {
	const calls = [];
	const h = harness({
		background: (state) => {
			calls.push(state.high);
			return state.high ? 1 : 3;
		}
	});
	h.queue.want('hi', HIGH);
	h.queue.want('a', SOON);
	h.queue.want('b', SOON);
	await flush();
	assert.deepEqual(
		h.started.map((s) => s.key),
		['hi']
	);
	await h.settle('hi');
	assert.deepEqual(
		h.started.map((s) => s.key),
		['hi', 'a', 'b']
	);
	assert.ok(calls.includes(1) && calls.includes(0));
});

test('on-screen requests are capped by visible when it is set', async () => {
	const h = harness({ visible: 3 });
	['a', 'b', 'c', 'd', 'e'].forEach((key) => h.queue.want(key, HIGH));
	await flush();
	assert.deepEqual(
		h.started.map((s) => s.key),
		['a', 'b', 'c']
	);
	await h.settle('a');
	assert.deepEqual(
		h.started.map((s) => s.key),
		['a', 'b', 'c', 'd']
	);
});

test('a key asked for again, waiting or running, starts and finishes once', async () => {
	const h = harness();
	h.queue.want('a', SOON);
	h.queue.want('a', HIGH);
	await flush();
	h.queue.want('a', HIGH);
	h.queue.want('a', SOON);
	await h.settle('a');
	assert.deepEqual(
		h.started.map((s) => s.key),
		['a']
	);
	assert.equal(h.finished.length, 1);
});

test('an aborted request frees its slot at once', async () => {
	const h = harness({ background: 1 });
	h.queue.want('a', SOON);
	h.queue.want('b', SOON);
	await flush();
	h.queue.drop('a', true);
	await flush();
	assert.deepEqual(
		h.started.map((s) => s.key),
		['a', 'b']
	);
	assert.equal(h.queue.isRunning('a'), false);
});

test('a key can be asked for again after an abort, and runs again', async () => {
	const h = harness();
	h.queue.want('a', HIGH);
	await flush();
	h.queue.drop('a', true);
	h.queue.want('a', HIGH);
	await flush();
	assert.deepEqual(
		h.started.map((s) => s.key),
		['a', 'a']
	);
	await h.settle('a');
	assert.deepEqual(
		h.finished.map((f) => [f.key, f.ok]),
		[
			['a', false],
			['a', true]
		]
	);
});

test('a failed request is reported, and the next one starts', async () => {
	const h = harness({ background: 1 });
	h.queue.want('bad', SOON);
	h.queue.want('good', SOON);
	await flush();
	await h.settle('bad', false);
	assert.deepEqual(
		h.started.map((s) => s.key),
		['bad', 'good']
	);
	await h.settle('good');
	assert.deepEqual(
		h.finished.map((f) => [f.key, f.ok]),
		[
			['bad', false],
			['good', true]
		]
	);
});

test('a request that finishes in time never times out', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const h = harness({ timeout: 1000 });
	h.queue.want('a', HIGH);
	await flush();
	await h.settle('a');
	t.mock.timers.tick(5000);
	await flush();
	assert.deepEqual(
		h.finished.map((f) => [f.key, f.ok]),
		[['a', true]]
	);
});
