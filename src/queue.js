/** Priority levels, most urgent first. */
export const HIGH = 0;
export const SOON = 1;
export const IDLE = 2;

/**
 * A queue of keyed requests that does no loading of its own: `start(key, signal,
 * priority)` does the work and returns a promise, and `done(key, outcome)` hears how
 * it ended, `outcome` being `{ ok: true, result }` or `{ ok: false, error }`.
 *
 * Nothing starts in the task that asked for it: everything asked for in one task is
 * weighed together a microtask later, so the most urgent of it goes first whatever
 * order it was asked in. Then a HIGH request starts at once, up to `visible` in flight
 * (no limit by default). Anything else starts only while fewer than `background()`
 * requests of any kind are in flight, so off-screen work never competes with a first
 * screen for long. Among waiting requests the most urgent goes first, then the oldest.
 * A request still running after `timeout` ms is aborted through its signal, whose
 * reason is the error it ends with: a `TimeoutError`.
 *
 * `rank`, if given, is called each time the queue looks for work, and returns a function
 * of a key: a number, lower first, or null. Within one priority, a request with no rank
 * goes first, then the lowest rank, then the oldest.
 *
 * `background` is a number, or a function called with `{ high }`, the number of HIGH
 * requests in flight, each time a background slot is considered.
 */
export function createQueue(options) {
	const start = options.start;
	const done = options.done;
	const visible = options.visible || Infinity;
	const timeout = options.timeout || 30000;
	const background =
		typeof options.background === 'function' ? options.background : () => options.background || 4;
	const onChange = options.onChange || (() => {});
	const rank = options.rank || null;

	const queued = new Map();
	const running = new Map();
	let seq = 0;
	let high = 0;
	let pending = false;

	const next = (rankOf) => {
		let best = null;
		let bestRank = null;
		queued.forEach((job) => {
			const r = rankOf ? rankOf(job.key) : null;
			if (!best || before(job, r, best, bestRank)) {
				best = job;
				bestRank = r;
			}
		});
		return best;
	};

	const before = (a, ra, b, rb) => {
		if (a.priority !== b.priority) return a.priority < b.priority;
		if (ra !== rb) return ra === null || (rb !== null && ra < rb);
		return a.seq < b.seq;
	};

	const finish = (key, run, outcome) => {
		if (running.get(key) !== run) return;
		running.delete(key);
		if (run.started === HIGH) high--;
		clearTimeout(run.timer);
		done(key, outcome);
		later();
	};

	const begin = (job) => {
		queued.delete(job.key);
		const controller = typeof AbortController === 'function' ? new AbortController() : null;
		const run = {
			priority: job.priority,
			started: job.priority,
			controller: controller,
			timer: 0
		};
		running.set(job.key, run);
		if (run.started === HIGH) high++;
		run.timer = setTimeout(() => {
			const error = new Error('timeout');
			error.name = 'TimeoutError';
			if (controller) controller.abort(error);
			finish(job.key, run, { ok: false, error: error });
		}, timeout);
		Promise.resolve()
			.then(() => start(job.key, controller ? controller.signal : null, job.priority))
			.then(
				(result) => finish(job.key, run, { ok: true, result: result }),
				(error) => finish(job.key, run, { ok: false, error: error })
			);
	};

	const pump = () => {
		pending = false;
		const rankOf = rank ? rank() : null;
		for (;;) {
			const job = next(rankOf);
			if (!job) break;
			const limit = job.priority === HIGH ? visible : background({ high: high });
			if (running.size >= limit) break;
			begin(job);
		}
		onChange();
	};

	const later = () => {
		if (pending) return;
		pending = true;
		Promise.resolve().then(pump);
	};

	return {
		/** Asks for `key`, or raises the priority of a request already asked for. Never lowers. */
		want(key, priority) {
			const run = running.get(key);
			if (run) {
				run.priority = Math.min(run.priority, priority);
				return;
			}
			const job = queued.get(key);
			if (job) job.priority = Math.min(job.priority, priority);
			else queued.set(key, { key: key, priority: priority, seq: seq++ });
			later();
		},
		/** Moves a request that hasn't started yet, in either direction. */
		setPriority(key, priority) {
			const job = queued.get(key);
			if (!job || job.priority === priority) return;
			job.priority = priority;
			later();
		},
		/** Forgets a waiting request. One already running finishes unless `abort` is set. */
		drop(key, abort) {
			if (queued.delete(key)) {
				onChange();
				return;
			}
			const run = running.get(key);
			if (!run || !abort) return;
			if (run.controller) run.controller.abort();
			finish(key, run, { ok: false, error: new Error('aborted') });
		},
		/** True while anything at `priority` or more urgent is waiting or running. */
		busy(priority) {
			let found = false;
			queued.forEach((job) => {
				if (job.priority <= priority) found = true;
			});
			running.forEach((run) => {
				if (run.priority <= priority) found = true;
			});
			return found;
		},
		/** Starts whatever the current limits allow, a microtask later; call after a limit has changed. */
		pump: later,
		/** Forgets every waiting request and aborts every running one. */
		clear() {
			queued.clear();
			running.forEach((run, key) => {
				if (run.controller) run.controller.abort();
				finish(key, run, { ok: false, error: new Error('aborted') });
			});
		},
		has(key) {
			return queued.has(key) || running.has(key);
		},
		isRunning(key) {
			return running.has(key);
		},
		get queuedCount() {
			return queued.size;
		},
		get runningCount() {
			return running.size;
		}
	};
}
