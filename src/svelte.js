/**
 * Makes a Svelte action that hands an `<img>` to `scheduler`: `use:viewline={source}`.
 * It works with Svelte 4 and 5, and imports nothing from Svelte.
 *
 * `source` is what `add()` takes, a URL or `{ src, srcset, sizes }` with optional
 * `crossOrigin` and `referrerPolicy`, and the same object may carry `add()`'s own
 * options: `priority`, `mode` and `root`. A falsy source holds the element `pending`
 * until one arrives (`ready ? url : null`). A new source replaces the old one; a change
 * of `priority` alone raises or lowers the element instead. Unmounting releases it.
 *
 * `scheduler` may be a function that returns the scheduler, so that it is made in the
 * browser only; while it returns nothing, the action does nothing.
 */
export function createAction(scheduler) {
	const get = typeof scheduler === 'function' ? scheduler : () => scheduler;
	return function viewline(node, param) {
		let handle = null;
		let last = null;
		const set = (next) => {
			const images = get();
			if (!images) return;
			const now = describe(next);
			if (handle && last && sameSource(last, now)) {
				if (now.priority !== last.priority) handle.setPriority(now.priority);
				last = now;
				return;
			}
			last = now;
			handle = images.add(node, now.source, now.options);
		};
		set(param);
		return {
			update: set,
			destroy() {
				if (handle) handle.release();
				handle = null;
				last = null;
			}
		};
	};
}

function describe(param) {
	if (!param) return { source: null, priority: 'auto', options: {} };
	if (typeof param === 'string') return { source: param, priority: 'auto', options: {} };
	const priority = param.priority || 'auto';
	return {
		source: param,
		priority: priority,
		options: { priority: priority, mode: param.mode, root: param.root }
	};
}

function sameSource(a, b) {
	if (typeof a.source !== 'object' || typeof b.source !== 'object' || !a.source || !b.source) {
		return a.source === b.source;
	}
	return (
		a.source.src === b.source.src &&
		a.source.srcset === b.source.srcset &&
		a.source.sizes === b.source.sizes &&
		a.source.crossOrigin === b.source.crossOrigin &&
		a.source.referrerPolicy === b.source.referrerPolicy &&
		a.source.mode === b.source.mode &&
		a.source.root === b.source.root
	);
}
