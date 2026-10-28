import { HIGH, SOON, IDLE, createQueue } from './queue.js';
import { createConcurrency } from './concurrency.js';
import {
	toSource,
	keyOf,
	isPlaceholder,
	isInMemory,
	hasOwnSource,
	applySource,
	clearSource
} from './source.js';

const LEVELS = { high: HIGH, low: SOON, soon: SOON, idle: IDLE };
const SHOWN_CHECK_MS = 250;
// The pause before a failed request is tried again: 1 s, then three times longer each time.
const RETRY_MS = 1000;
const noop = () => {};

const DEFAULTS = {
	background: 'auto',
	visible: Infinity,
	hints: true,
	decode: true,
	decodeTimeout: 150,
	attribute: 'data-img',
	mode: 'auto',
	root: null,
	lookahead: null,
	crossOrigin: null,
	referrerPolicy: null,
	timeout: 30000,
	retries: 2,
	onState: null
};

/**
 * Creates a scheduler that decides when each `<img>` gets its real source, and
 * reports where each one is through an attribute. It never sets `style` or
 * opacity: what an image looks like in each state is the page's CSS.
 *
 * Options, with their defaults:
 *
 * - `background: 'auto'`: how many requests may be in flight before an off-screen
 *   one waits. A number, or `'auto'`: 4, raised up to 16 while finished requests
 *   spend longer waiting for their first byte than receiving their body, and 4
 *   again whenever an on-screen request is in flight.
 * - `visible: Infinity`: on-screen requests in flight at most.
 * - `hints: true`: sets `fetchpriority` (`high` on screen, `low` otherwise) before
 *   each request starts.
 * - `decode: true`: an image on screen is decoded before it is shown, so it never
 *   appears a frame late. One in view under a hidden parent (a closed modal) isn't,
 *   unless `showing()` named it. `decodeTimeout: 150` (ms) bounds that wait: past it the
 *   image is shown anyway.
 * - `attribute: 'data-img'`: the state attribute, or null for none. Its values are
 *   `pending` (waiting for its turn), `loading` (its request is in flight), `ready`
 *   (loaded, decoded if on screen, and the element's source) and `error`.
 * - `mode: 'auto'`: `'in-place'` loads into the element itself, which then paints
 *   whatever has arrived so far unless the page's CSS hides it while `loading`.
 *   `'swap'` loads a detached copy and gives the element its source only once the
 *   copy is whole and decoded, so the element keeps showing what it had (a
 *   placeholder `src`, or nothing) until then. `'auto'` swaps when the element has
 *   a `data:` placeholder and loads in place otherwise.
 * - `root: null`: the IntersectionObserver root that decides what is on screen, or a
 *   function returning it for a given image. Use the scrolling element when images
 *   scroll inside one.
 * - `lookahead: null`: without it, every image waits in the background queue until
 *   it loads. With an IntersectionObserver `rootMargin` (or a number of px), only
 *   images within that margin of the root are queued; the rest wait until they come
 *   within it.
 * - `crossOrigin: null`, `referrerPolicy: null`: applied to every request, unless a
 *   source, the call or the element's own `crossorigin`/`referrerpolicy` attribute
 *   sets its own. Either may be a function of the URL. Every load of one URL must use
 *   the same CORS mode: the browser keeps one copy per mode.
 * - `timeout: 30000` (ms): a request still running then gives up its slot. One an
 *   element is waiting for carries on, out of the queue, and the element is shown once
 *   its file is in, in place or swapped, so a slow link loses nothing. One only `load()`
 *   or `prefetch()` wants is cancelled, and rejects.
 * - `retries: 2`: a request that fails is tried again, after 1 s and then 3 s, while its
 *   elements stay `pending`, unless the server's answer says trying again won't change it:
 *   a 4xx, or a file that came and isn't an image, where Resource Timing shows the status.
 *   While the browser is offline it waits until it's back, and that try doesn't count.
 * - `onState(img, state)`: called on each state change, after the attribute is set.
 *
 * Off-screen requests go nearest the screen first: within a priority, the image whose
 * place (as the observer last reported it) is nearest what its root shows now, as it is
 * scrolled, goes next. A page opened scrolled gets the images just below and above its
 * screen before those far from it.
 *
 * Importing this module touches nothing; the observers are created on first use.
 */
export function createImageScheduler(options) {
	const opts = Object.assign({}, DEFAULTS, options);
	const lookahead = typeof opts.lookahead === 'number' ? `${opts.lookahead}px` : opts.lookahead;
	const control = opts.background === 'auto' ? createConcurrency({ min: 4, max: 16 }) : null;

	const entries = new Map();
	const failed = new Set();
	const bindings = new Map();
	const ours = new WeakSet();
	const markups = new WeakMap();
	const observers = new Map();
	const hiddenInView = new Set();
	const carrying = new Set();
	const waiters = [];
	let shownTimer = 0;
	let timings = undefined;
	let idleCheck = false;
	let pauses = 0;
	let destroyed = false;
	let onlineListener = null;

	const queue = createQueue({
		start: startEntry,
		done: endEntry,
		visible: opts.visible,
		timeout: opts.timeout,
		background: (state) => {
			if (pauses) return 0;
			if (control) return state.high > 0 ? control.min : control.value;
			return opts.background;
		},
		onChange: checkIdle,
		rank: rankFor
	});

	/* --- Entries: one per source, shared by every element and load that wants it --- */

	function entryFor(source) {
		const key = keyOf(source);
		let entry = entries.get(key);
		if (!entry) {
			entry = {
				key: key,
				source: source,
				state: 'idle',
				bindings: new Set(),
				holds: new Set(),
				loader: null,
				wanted: null,
				startedAt: null,
				startTime: 0,
				url: '',
				decoding: null,
				orphaned: false,
				attempts: 0,
				retry: 0,
				offline: false,
				failedUrl: ''
			};
			entries.set(key, entry);
		}
		return entry;
	}

	function entryPriority(entry) {
		let best = null;
		entry.bindings.forEach((b) => {
			const p = bindingPriority(b);
			if (p !== null && (best === null || p < best)) best = p;
		});
		entry.holds.forEach((h) => {
			if (!h.settled && (best === null || h.priority < best)) best = h.priority;
		});
		return best;
	}

	function schedule(entry) {
		if (entry.state === 'loaded') return;
		const p = entryPriority(entry);
		// Waiting to be tried again: it goes back in the queue then, at whatever it's wanted at.
		if (entry.state === 'retrying') {
			if (p === null) stopRetry(entry);
			return;
		}
		if (entry.state === 'loading') {
			if (p !== null) queue.want(entry.key, p);
			return;
		}
		if (p === null) {
			if (entry.state === 'queued') queue.drop(entry.key);
			entry.state = 'idle';
			entry.wanted = null;
			forgetIfUnused(entry);
			return;
		}
		if (entry.state !== 'queued') {
			entry.state = 'queued';
			entry.wanted = p;
			queue.want(entry.key, p);
			return;
		}
		if (p < entry.wanted) queue.want(entry.key, p);
		else if (p > entry.wanted) queue.setPriority(entry.key, p);
		entry.wanted = p;
	}

	function forgetIfUnused(entry) {
		if (entry.bindings.size || entry.holds.size) return;
		if (entry.state === 'idle' || entry.state === 'failed') entries.delete(entry.key);
	}

	function startEntry(key, signal, priority) {
		const entry = entries.get(key);
		if (!entry) return Promise.reject(new Error('released'));
		if (timings === undefined) watchTimings();
		entry.state = 'loading';
		entry.startedAt = priority;
		entry.startTime = now();
		let loader = null;
		entry.bindings.forEach((b) => {
			if (!loader && !b.settled && b.mode === 'in-place') loader = b.img;
		});
		const inPlace = !!loader;
		if (!loader) loader = new Image();
		else ours.add(loader);
		entry.loader = loader;
		entry.bindings.forEach((b) => {
			if (!b.settled) setState(b, 'loading');
		});
		applySource(loader, entry.source, opts.hints ? (priority === HIGH ? 'high' : 'low') : null);
		// Kept through a timeout, in place or not: endEntry() decides who carries on with it.
		return whenLoaded(loader, signal, true);
	}

	function endEntry(key, outcome) {
		const entry = entries.get(key);
		if (!entry) return;
		const loader = entry.loader;
		entry.loader = null;
		if (entry.orphaned) {
			entry.orphaned = false;
			entry.state = 'idle';
			entry.wanted = null;
			return;
		}
		if (!outcome.ok) {
			const timedOut = isTimeout(outcome.error);
			if (!timedOut && retryLater(entry, loader)) return;
			fail(entry, outcome.error, loader, timedOut);
			return;
		}
		failed.delete(key);
		entry.attempts = 0;
		entry.state = 'loaded';
		entry.url = loader.currentSrc || loader.src || entry.source.src;
		sampleTiming(entry);
		entry.bindings.forEach((b) => deliver(b, loader));
		entry.holds.forEach((h) => deliverHold(h));
	}

	function fail(entry, error, loader, timedOut) {
		failed.add(entry.key);
		entry.state = 'failed';
		entry.attempts = 0;
		let carried = false;
		entry.bindings.forEach((b) => {
			if (timedOut && !b.settled) {
				carried = true;
				carryOn(b, loader);
			} else settle(b, 'error', error);
		});
		// A detached copy that timed out with no element waiting for it is cancelled.
		if (timedOut && !carried && loader && !loader.isConnected) clearSource(loader);
		entry.holds.forEach((h) => settleHold(h, error));
		forgetIfUnused(entry);
	}

	// A request that failed for a reason that may pass is tried again, if anyone still wants
	// it: while the browser is offline, once it's back, which doesn't count as a try;
	// otherwise after a pause, `retries` times, unless the server's answer says it won't
	// change. Its elements wait `pending`, and one that was loading in place lets go of the
	// failed request, so the next try is a new one.
	function retryLater(entry, loader) {
		if (!wanted(entry)) return false;
		const offline =
			typeof navigator !== 'undefined' &&
			navigator.onLine === false &&
			typeof addEventListener === 'function';
		const url = urlOf(loader) || entry.source.src;
		if (!offline && (entry.attempts >= opts.retries || refused(url, entry.startTime))) return false;
		if (!offline) entry.attempts++;
		entry.state = 'retrying';
		entry.failedUrl = url;
		entry.bindings.forEach((b) => {
			if (b.settled) return;
			if (b.img === loader) clearSource(b.img);
			setState(b, 'pending');
		});
		if (offline) {
			entry.offline = true;
			waitOnline();
		} else {
			entry.retry = setTimeout(() => retryNow(entry), RETRY_MS * Math.pow(3, entry.attempts - 1));
		}
		return true;
	}

	// The pause is over, or the browser is back online: into the queue again, unless the
	// server's answer has come in since, and says not to.
	function retryNow(entry) {
		entry.retry = 0;
		entry.offline = false;
		if (entry.state !== 'retrying') return;
		if (refused(entry.failedUrl, entry.startTime)) {
			fail(entry, new Error('error'), null, false);
			return;
		}
		entry.state = 'idle';
		entry.wanted = null;
		schedule(entry);
	}

	// Nobody wants it any more.
	function stopRetry(entry) {
		clearTimeout(entry.retry);
		entry.retry = 0;
		entry.offline = false;
		entry.attempts = 0;
		entry.state = 'idle';
		entry.wanted = null;
		forgetIfUnused(entry);
	}

	function waitOnline() {
		if (onlineListener) return;
		onlineListener = () => {
			removeEventListener('online', onlineListener);
			onlineListener = null;
			entries.forEach((entry) => {
				if (entry.state === 'retrying' && entry.offline) retryNow(entry);
			});
		};
		addEventListener('online', onlineListener);
	}

	// The server answered, and asking again won't change it: a 4xx, or a file that came
	// (2xx, 3xx) and still failed, as one that isn't an image does. From Resource Timing,
	// which shows the status of a same-origin or CORS response; any other's is 0, unknown,
	// as is a request that got no answer at all. Only an entry from this try counts.
	function refused(url, since) {
		const t = timingOf(url, since);
		const status = t ? t.responseStatus : undefined;
		return typeof status === 'number' && status > 0 && status < 500;
	}

	function timingOf(url, since) {
		if (!url) return null;
		let t = timings && timings.seen.get(url);
		if (
			!t &&
			typeof performance !== 'undefined' &&
			typeof performance.getEntriesByName === 'function'
		) {
			const list = performance.getEntriesByName(url, 'resource');
			t = list[list.length - 1];
		}
		return t && t.startTime >= since - 1 ? t : null;
	}

	// Nearest the screen first, within a priority: each element's place, as its last report
	// had it, against what its root shows now, as it's scrolled. What the roots show is read
	// once each time the queue looks for work. A request with no element placed (a prefetch,
	// a load, an image with a priority of its own and no report yet) has no rank, and keeps
	// the order it was asked in, ahead of the rest.
	function rankFor() {
		const views = new Map();
		return (key) => {
			const entry = entries.get(key);
			if (!entry) return null;
			let best = null;
			entry.bindings.forEach((b) => {
				if (b.settled || !b.box) return;
				let view = views.get(b.root);
				if (view === undefined) {
					view = viewOf(b.root);
					views.set(b.root, view);
				}
				const d = distance(b.box, view);
				if (best === null || d < best) best = d;
			});
			return best;
		};
	}

	// The 'auto' background limit learns from finished requests' Resource Timing. Read from
	// a PerformanceObserver where there is one: the performance buffer holds 250 entries a
	// document, and a site that never reloads fills it, after which the buffer has nothing
	// new and the limit would stay wherever it was. An entry can reach the observer before
	// or after its image's load event, so whichever comes second takes the sample.
	function watchTimings() {
		timings = null;
		if (!control || typeof PerformanceObserver !== 'function') return;
		const types = PerformanceObserver.supportedEntryTypes;
		if (types && types.indexOf('resource') < 0) return;
		try {
			const observer = new PerformanceObserver((list) => list.getEntries().forEach(onTiming));
			observer.observe({ type: 'resource' });
			timings = { observer: observer, seen: new Map(), awaiting: new Map() };
		} catch (e) {
			timings = null;
		}
	}

	function onTiming(t) {
		if (!timings) return;
		const startTime = timings.awaiting.get(t.name);
		if (startTime === undefined) {
			remember(timings.seen, t.name, t);
			return;
		}
		timings.awaiting.delete(t.name);
		takeSample(t, startTime);
	}

	function sampleTiming(entry) {
		if (!control || entry.startedAt === HIGH) return;
		if (timings) {
			const t = timings.seen.get(entry.url);
			if (t && t.startTime >= entry.startTime - 1) {
				timings.seen.delete(entry.url);
				takeSample(t, entry.startTime);
			} else {
				remember(timings.awaiting, entry.url, entry.startTime);
			}
			return;
		}
		if (typeof performance === 'undefined' || typeof performance.getEntriesByName !== 'function')
			return;
		const list = performance.getEntriesByName(entry.url, 'resource');
		takeSample(list[list.length - 1], entry.startTime);
	}

	function takeSample(t, startTime) {
		if (!t || !t.responseStart || t.startTime < startTime - 1) return;
		const sent = t.requestStart || t.startTime;
		if (control.sample(t.responseStart - sent, t.responseEnd - t.responseStart)) queue.pump();
	}

	function decodeEntry(entry, loader) {
		if (!entry.decoding) {
			let img = loader && loader.tagName === 'IMG' && !loader.isConnected ? loader : null;
			if (!img) {
				img = new Image();
				applySource(img, entry.source, null);
			}
			entry.decoding = whenLoaded(img, null)
				.then(() => timebox(img))
				.then(noop, noop)
				.then(() => {
					entry.decoding = null;
				});
		}
		return entry.decoding;
	}

	/* --- Bindings: one per element --- */

	function bindingPriority(b) {
		if (b.settled) return null;
		if (b.override === 'high') return HIGH;
		if (b.override === 'low') return SOON;
		if (b.override === 'idle') return IDLE;
		if (!b.measured) return null;
		if (b.visible) return b.bumped || b.shown ? HIGH : SOON;
		// Not rendered (display: none on it or above it: a breakpoint's hidden column, a closed
		// <dialog>): not asked for until it is. The observer reports it again as it comes to
		// intersect. As background, a phone downloaded the desktop layout's images too.
		if (!b.rendered) return null;
		if (lookahead && !b.near) return null;
		return SOON;
	}

	function update(b) {
		if (b.settled) return;
		b.shown = b.measured && b.visible ? isShown(b.img) : false;
		const hidden = b.measured && b.visible && !b.shown && !b.bumped && b.override === 'auto';
		if (hidden) {
			hiddenInView.add(b);
			if (!shownTimer) shownTimer = setInterval(recheckHidden, SHOWN_CHECK_MS);
		} else {
			hiddenInView.delete(b);
		}
		if (b.entry.state === 'loaded') deliver(b, null);
		else schedule(b.entry);
	}

	function recheckHidden() {
		hiddenInView.forEach((b) => {
			if (isShown(b.img)) update(b);
		});
		if (!hiddenInView.size) {
			clearInterval(shownTimer);
			shownTimer = 0;
		}
	}

	function deliver(b, loader) {
		if (b.settled || b.delivering) return;
		if (b.override === 'auto' && !b.measured) return;
		b.delivering = true;
		const entry = b.entry;
		const decode = shouldDecode(b);
		let steps;
		if (b.mode === 'swap') {
			steps = (decode ? decodeEntry(entry, loader) : Promise.resolve()).then(() => intoElement(b));
		} else if (loader && loader === b.img) {
			steps = decode ? timebox(b.img) : Promise.resolve();
		} else {
			steps = intoElement(b).then(() => (decode ? timebox(b.img) : null));
		}
		steps.then(
			() => settle(b, 'ready'),
			(error) => settle(b, 'error', error)
		);
	}

	// Only what is about to be seen: on screen and shown, or bumped by showing().
	function shouldDecode(b) {
		return opts.decode && (b.override === 'high' || (b.visible && (b.bumped || isShown(b.img))));
	}

	// A request an element waits for outlived the timeout. It no longer holds a slot, but
	// what has arrived isn't thrown away: it carries on loading, out of the queue, and the
	// element shows once the rest is in, as it would have. A swap element keeps showing
	// what it had until the copy is whole, as it always does.
	function carryOn(b, loader) {
		const level = bindingPriority(b);
		b.carryLevel = level === null ? SOON : level;
		carrying.add(b);
		b.entry.bindings.delete(b);
		b.delivering = true;
		let loading;
		if (b.mode === 'swap' && b.img !== loader) {
			loading = whenLoaded(loader, null)
				.then(() => (shouldDecode(b) ? timebox(loader) : null))
				.then(() => intoElement(b));
		} else {
			loading = (b.img === loader ? whenLoaded(b.img, null) : intoElement(b)).then(() =>
				shouldDecode(b) ? timebox(b.img) : null
			);
		}
		loading.then(
			() => {
				markLoaded(b.entry.source, b.img);
				settle(b, 'ready');
			},
			(error) => settle(b, 'error', error)
		);
	}

	// A file carried on past its timeout is in: its source counts as loaded, as if it had
	// come through the queue, unless it has been asked for again in the meantime.
	function markLoaded(source, img) {
		const entry = entryFor(source);
		failed.delete(entry.key);
		if (entry.state !== 'idle') return;
		entry.state = 'loaded';
		entry.url = img.currentSrc || img.src || source.src;
	}

	function intoElement(b) {
		if (b.settled) return Promise.resolve();
		ours.add(b.img);
		applySource(b.img, b.entry.source, null);
		return whenLoaded(b.img, null);
	}

	function settle(b, state, error) {
		if (b.settled) return;
		b.settled = true;
		b.delivering = false;
		hiddenInView.delete(b);
		carrying.delete(b);
		checkIdleLater();
		unobserve(b);
		b.entry.bindings.delete(b);
		if (bindings.get(b.img) === b) bindings.delete(b.img);
		if (!b.released) setState(b, state);
		if (state === 'ready') b.resolve(b.img);
		else b.reject(error || new Error(state));
	}

	function setState(b, state) {
		if (b.state === state) return;
		b.state = state;
		if (opts.attribute) b.img.setAttribute(opts.attribute, state);
		if (opts.onState) opts.onState(b.img, state);
	}

	function release(b, abort) {
		if (b.lone) {
			b.released = true;
			b.end('released');
			return;
		}
		if (b.released) return;
		b.released = true;
		if (bindings.get(b.img) === b) bindings.delete(b.img);
		b.entry.bindings.delete(b);
		settle(b, 'released', new Error('released'));
		if (b.entry.state === 'loading' && (b.entry.loader === b.img || (abort && !wanted(b.entry)))) {
			// The element was loading the source itself. The browser cancels that request,
			// with no event, as soon as the element is given another source or none, so
			// stop it here; anyone else who wants the source has it started again. Or the
			// caller asked for what nobody wants any more to stop: a page being left, whose
			// downloads would otherwise share the link with the next page's.
			b.entry.orphaned = true;
			queue.drop(b.entry.key, true);
		}
		schedule(b.entry);
		checkIdleLater();
	}

	function wanted(entry) {
		if (entry.bindings.size) return true;
		let held = false;
		entry.holds.forEach((h) => {
			if (!h.settled) held = true;
		});
		return held;
	}

	/* --- Observation: two observers per root, created on first use --- */

	function observe(b) {
		if (typeof IntersectionObserver !== 'function') {
			b.measured = true;
			b.visible = true;
			b.near = true;
			return;
		}
		let o = observers.get(b.root);
		if (!o) {
			const init = { root: b.root || null };
			o = {
				count: 0,
				visible: new IntersectionObserver(onVisible, init),
				near: lookahead
					? new IntersectionObserver(onNear, { root: init.root, rootMargin: lookahead })
					: null
			};
			observers.set(b.root, o);
		}
		o.count++;
		o.visible.observe(b.img);
		if (o.near) o.near.observe(b.img);
		b.observed = true;
	}

	function unobserve(b) {
		if (!b.observed) return;
		b.observed = false;
		const o = observers.get(b.root);
		if (!o) return;
		o.visible.unobserve(b.img);
		if (o.near) o.near.unobserve(b.img);
		if (--o.count === 0) {
			o.visible.disconnect();
			if (o.near) o.near.disconnect();
			observers.delete(b.root);
		}
	}

	function onVisible(records) {
		records.forEach((r) => {
			const b = bindings.get(r.target);
			if (!b || b.settled) return;
			b.measured = true;
			b.visible = r.isIntersecting;
			b.rendered = r.isIntersecting || !unrendered(r.boundingClientRect);
			b.box = b.rendered ? boxOf(r, b.root) : null;
			if (b.visible && b.urgent) b.bumped = true;
			if (!b.visible) b.bumped = false;
			b.urgent = false;
			update(b);
		});
		checkIdleLater();
	}

	function onNear(records) {
		records.forEach((r) => {
			const b = bindings.get(r.target);
			if (!b || b.settled) return;
			b.near = r.isIntersecting;
			update(b);
		});
	}

	/* --- Loads: a source wanted for its own sake, with no element of the caller's --- */

	function hold(input, o, priority, keep) {
		const h = {
			entry: null,
			source: toSource(input, defaultsFor(o)),
			priority: priority,
			decode: !!o.decode,
			keep: keep,
			refs: 1,
			settled: false,
			delivering: false,
			released: false,
			image: null
		};
		h.promise = new Promise((resolve, reject) => {
			h.resolve = resolve;
			h.reject = reject;
		});
		h.promise.catch(noop);
		if (!h.source) {
			settleHold(h, new Error('no source'));
			return h;
		}
		if (priority !== HIGH && saveData()) {
			settleHold(h, new Error('save-data'));
			return h;
		}
		h.entry = entryFor(h.source);
		h.entry.holds.add(h);
		if (h.entry.state === 'loaded') deliverHold(h);
		else schedule(h.entry);
		return h;
	}

	function deliverHold(h) {
		if (h.settled || h.delivering) return;
		h.delivering = true;
		if (!h.keep) {
			finishHold(h, { url: h.entry.url, img: null });
			return;
		}
		const img = new Image();
		applySource(img, h.entry.source, null);
		whenLoaded(img, null)
			.then(() => (h.decode ? timebox(img) : null))
			.then(
				() => {
					if (h.released) return;
					h.image = img;
					finishHold(h, { url: img.currentSrc || h.entry.url, img: img });
				},
				(error) => settleHold(h, error)
			);
	}

	function finishHold(h, value) {
		if (h.settled) return;
		h.settled = true;
		if (h.entry) h.entry.holds.delete(h);
		h.resolve(value);
	}

	function settleHold(h, error) {
		if (h.settled) return;
		h.settled = true;
		h.image = null;
		if (h.entry) {
			h.entry.holds.delete(h);
			schedule(h.entry);
		}
		h.reject(error);
	}

	function releaseHold(h) {
		h.released = true;
		h.image = null;
		settleHold(h, new Error('released'));
	}

	/* --- Helpers --- */

	function defaultsFor(o) {
		return {
			crossOrigin: o && o.crossOrigin !== undefined ? o.crossOrigin : opts.crossOrigin,
			referrerPolicy: o && o.referrerPolicy !== undefined ? o.referrerPolicy : opts.referrerPolicy
		};
	}

	// An element's own crossorigin and referrerpolicy come before the scheduler's options:
	// markup that asks for CORS (an image that becomes a texture) keeps it. The call's
	// options, and the source's own settings, still come first.
	function elementDefaults(img, o) {
		const d = defaultsFor(o);
		const own = markupOf(img);
		if (!(o && o.crossOrigin !== undefined) && own.crossOrigin) d.crossOrigin = own.crossOrigin;
		if (!(o && o.referrerPolicy !== undefined) && own.referrerPolicy)
			d.referrerPolicy = own.referrerPolicy;
		return d;
	}

	// Read the first time the element is seen, before anything here has set an attribute.
	function markupOf(img) {
		let m = markups.get(img);
		if (!m) {
			const cors = img.getAttribute('crossorigin');
			m = {
				crossOrigin:
					cors === null
						? null
						: cors.toLowerCase() === 'use-credentials'
							? 'use-credentials'
							: 'anonymous',
				referrerPolicy: img.getAttribute('referrerpolicy') || null,
				fetchPriority: img.getAttribute('fetchpriority') || null
			};
			markups.set(img, m);
		}
		return m;
	}

	function timebox(img) {
		const decoding =
			typeof img.decode === 'function' ? img.decode().catch(noop) : Promise.resolve();
		return Promise.race([
			decoding,
			new Promise((resolve) => setTimeout(resolve, opts.decodeTimeout))
		]);
	}

	function busy(level) {
		return (
			queue.busy(level) ||
			anyHeld() ||
			anyCarried(level) ||
			anyDelivering(level) ||
			anyRetrying(level)
		);
	}

	// A request waiting to be tried again is work still to do, unless it waits for the
	// browser to be online, which may be never.
	function anyRetrying(level) {
		let found = false;
		entries.forEach((entry) => {
			if (found || entry.state !== 'retrying' || entry.offline) return;
			const p = entryPriority(entry);
			if (p !== null && p <= level) found = true;
		});
		return found;
	}

	// An element whose file is in but which isn't shown yet (being decoded, or taking its
	// source from a copy) is still loading, as its state says.
	function anyDelivering(level) {
		let found = false;
		bindings.forEach((b) => {
			if (found || !b.delivering || b.settled) return;
			const p = bindingPriority(b);
			if ((p === null ? SOON : p) <= level) found = true;
		});
		return found;
	}

	// A request carried on past its timeout is out of the queue, but still loading.
	function anyCarried(level) {
		let found = false;
		carrying.forEach((b) => {
			if (b.carryLevel <= level) found = true;
		});
		return found;
	}

	// An image the observer hasn't measured yet has no request, but will have one at a
	// priority nobody knows yet, unless its source has already loaded.
	function anyHeld() {
		let found = false;
		bindings.forEach((b) => {
			if (
				!found &&
				!b.settled &&
				!b.measured &&
				b.override === 'auto' &&
				b.entry.state !== 'loaded'
			)
				found = true;
		});
		return found;
	}

	function checkIdle() {
		for (let i = waiters.length - 1; i >= 0; i--) {
			const w = waiters[i];
			if (!(w.container ? busyIn(w.container, w.level) : busy(w.level))) {
				w.resolve();
				waiters.splice(i, 1);
			}
		}
	}

	// busy() for the images inside one container alone, element by element: one not measured
	// yet (at every priority, unless its source is in), one carried on past its timeout, one
	// whose file is in but isn't shown yet, and one wanted at `level` or above whose request is
	// queued, running or waiting to be tried again (not for the browser to be online).
	function busyIn(container, level) {
		let found = false;
		bindings.forEach((b) => {
			if (found || b.lone || b.settled || !inside(container, b.img)) return;
			if (!b.measured && b.override === 'auto') {
				found = b.entry.state !== 'loaded';
				return;
			}
			if (carrying.has(b)) {
				found = b.carryLevel <= level;
				return;
			}
			const p = bindingPriority(b);
			if (b.delivering) {
				found = (p === null ? SOON : p) <= level;
				return;
			}
			if (p === null || p > level) return;
			const state = b.entry.state;
			found =
				state === 'queued' || state === 'loading' || (state === 'retrying' && !b.entry.offline);
		});
		return found;
	}

	// For changes that don't go through the queue: a held image measured or released.
	function checkIdleLater() {
		if (idleCheck || !waiters.length) return;
		idleCheck = true;
		Promise.resolve().then(() => {
			idleCheck = false;
			checkIdle();
		});
	}

	function inside(container, img) {
		return (
			container === img ||
			(!!container && typeof container.contains === 'function' && container.contains(img))
		);
	}

	function guard() {
		if (destroyed) throw new Error('This image scheduler has been destroyed.');
	}

	// No source yet (a reactive caller's `ready ? url : null`): the element waits, pending,
	// with nothing requested and nothing observed, until it is added again with one. What
	// this scheduler had put on it goes, so it doesn't go on showing an earlier picture.
	function heldEmpty(img) {
		if (ours.has(img)) clearSource(img);
		return lone(img, (b) => setState(b, 'pending'));
	}

	// A data: or blob: source is already in memory: no request, nothing to order. It goes on
	// the element at once, and shows once decoded.
	function direct(img, source) {
		ours.add(img);
		return lone(img, (b, finish) => {
			setState(b, 'loading');
			applySource(img, source, null);
			const decoding = typeof img.decode === 'function' ? img.decode() : Promise.resolve();
			decoding.then(
				() => finish('ready'),
				(error) => finish('error', error)
			);
		});
	}

	// A handle for an element the queue has no part in: held empty, or shown directly. Adding
	// the element again, or releasing it, ends it.
	function lone(img, begin) {
		const b = { img: img, state: null, lone: true, released: false, settled: false };
		b.ready = new Promise((resolve, reject) => {
			b.resolve = resolve;
			b.reject = reject;
		});
		b.ready.catch(noop);
		const end = (state, error) => {
			if (b.settled) return;
			b.settled = true;
			if (bindings.get(img) === b) bindings.delete(img);
			if (state !== 'released') setState(b, state);
			if (state === 'ready') b.resolve(img);
			else b.reject(error || new Error(state));
		};
		b.end = end;
		bindings.set(img, b);
		begin(b, end);
		return {
			img: img,
			ready: b.ready,
			get state() {
				return b.state;
			},
			setPriority: noop,
			release() {
				b.released = true;
				end('released');
			}
		};
	}

	/* --- Public --- */

	return {
		/**
		 * Manages `img`: decides when it gets `source` (a URL, or `{ src, srcset, sizes }`
		 * with optional `crossOrigin` and `referrerPolicy`) and keeps its state attribute.
		 *
		 * An element that already has a source of its own (a `src` that is not a `data:`
		 * placeholder, or a `srcset`) is left alone: no request, no attribute. That is
		 * the way to opt a server-rendered first screen and the LCP image out.
		 *
		 * A `source` of null or `''` holds the element `pending`, with nothing requested,
		 * until it is added again with one: `ready ? url : null` from a reactive caller. A
		 * `data:` or `blob:` source is already in memory, so it goes on the element at once
		 * and shows once decoded, outside the queue.
		 *
		 * `options`: `priority` (`'auto'`, from the observer; `'high'`; `'low'`, which
		 * waits in the background queue; or `'idle'`, which waits behind it, with
		 * prefetches), `mode`, `root`, `crossOrigin`, `referrerPolicy`. Adding an
		 * element again replaces its earlier source.
		 *
		 * The element's own `crossorigin` and `referrerpolicy` attributes, as its markup
		 * had them, count ahead of the scheduler's options: a `crossorigin` in a template
		 * survives a rule that says nothing for its host. `options` and the source's own
		 * settings come first.
		 *
		 * Returns a handle: `ready` (a promise for the element, once its state is
		 * `ready`; it rejects on `error` or release), `state`, `setPriority(priority)`
		 * and `release(options)`, which lets go of the element as `release()` below does,
		 * `abort` included.
		 */
		add(img, source, options) {
			guard();
			const o = options || {};
			const previous = bindings.get(img);
			if (previous) release(previous);
			const resolved = toSource(source, elementDefaults(img, o));
			if (!ours.has(img) && hasOwnSource(img)) return leftAlone(img);
			if (!resolved) return heldEmpty(img);
			if (isInMemory(resolved)) return direct(img, resolved);
			const b = {
				img: img,
				entry: null,
				mode: o.mode || opts.mode,
				override: overrideOf(o.priority),
				root:
					o.root !== undefined
						? o.root
						: typeof opts.root === 'function'
							? opts.root(img)
							: opts.root,
				measured: false,
				visible: false,
				rendered: true,
				box: null,
				near: false,
				shown: false,
				urgent: false,
				bumped: false,
				observed: false,
				settled: false,
				delivering: false,
				released: false,
				state: null
			};
			if (b.mode === 'auto') b.mode = isPlaceholder(img.getAttribute('src')) ? 'swap' : 'in-place';
			b.root = b.root || null;
			b.ready = new Promise((resolve, reject) => {
				b.resolve = resolve;
				b.reject = reject;
			});
			b.ready.catch(noop);
			const handle = {
				img: img,
				ready: b.ready,
				get state() {
					return b.state;
				},
				setPriority(priority) {
					if (b.settled) return;
					b.override = overrideOf(priority);
					update(b);
				},
				release(options) {
					release(b, !!(options && options.abort));
				}
			};
			b.entry = entryFor(resolved);
			b.entry.bindings.add(b);
			bindings.set(img, b);
			setState(b, b.entry.state === 'loading' ? 'loading' : 'pending');
			observe(b);
			update(b);
			return handle;
		},

		/**
		 * Releases `target`, or every managed image inside it. A queued request nobody else
		 * wants is dropped. One already running finishes, into the browser's cache, unless
		 * `options.abort` is set: then it's cancelled too, and what had arrived is lost.
		 */
		release(target, options) {
			const abort = !!(options && options.abort);
			bindings.forEach((b) => {
				if (inside(target, b.img)) release(b, abort);
			});
		},

		/**
		 * Says `container` is being shown (a page arriving, a modal opening): its
		 * images on screen are requested at once, even while it is still hidden or
		 * transparent. A call made before the observer has measured them is remembered
		 * until it does.
		 */
		showing(container) {
			bindings.forEach((b) => {
				if (b.settled || b.lone || !inside(container, b.img)) return;
				// Its last report had it unrendered (a closed <dialog>, display: none). Being
				// shown, it's observed afresh, which always brings a report, and held until then,
				// as when it was first added: idle() waits for it, and it starts at its priority.
				if (b.measured && !b.rendered) {
					b.measured = false;
					unobserve(b);
					observe(b);
				}
				if (!b.measured) {
					b.urgent = true;
					return;
				}
				if (b.visible) {
					b.bumped = true;
					update(b);
				}
			});
		},

		/**
		 * Loads sources ahead of need, through the same queue. `priority`: `'idle'`
		 * (default), `'soon'` or `'high'`. Does nothing when the visitor has asked to
		 * save data. Later elements with the same sources then load from the browser's
		 * cache, or join the request if it is still running.
		 *
		 * Cheap to call again with the same sources, as a reactive caller does: a source
		 * already loaded, or already prefetched at the same priority or a more urgent one,
		 * adds nothing, and one that failed isn't tried again (an element showing it
		 * still is).
		 *
		 * Returns `{ release }`: `release()` drops the sources this call asked for that
		 * haven't started, unless another prefetch, load or element still wants them.
		 */
		prefetch(sources, options) {
			guard();
			const o = options || {};
			const mine = [];
			if (!saveData()) {
				const priority = LEVELS[o.priority] !== undefined ? LEVELS[o.priority] : IDLE;
				listOf(sources).forEach((input) => {
					const source = toSource(input, defaultsFor(o));
					if (!source) return;
					const key = keyOf(source);
					const entry = entries.get(key);
					if (failed.has(key) || (entry && entry.state === 'loaded')) return;
					let h = null;
					if (entry) {
						entry.holds.forEach((other) => {
							if (!h && !other.keep && !other.settled && other.priority <= priority) h = other;
						});
					}
					if (h) h.refs++;
					else h = hold(source, o, priority, false);
					mine.push(h);
				});
			}
			let released = false;
			return {
				release() {
					if (released) return;
					released = true;
					mine.forEach((h) => {
						if (!h.settled && --h.refs === 0) releaseHold(h);
					});
				}
			};
		},

		/**
		 * Loads sources the caller needs in hand, for a canvas, a texture or an effect
		 * that sets `src` itself. `options`: `priority` (`'high'` by default, `'soon'` or
		 * `'idle'`), `decode` (wait for `decode()` too, bounded by `decodeTimeout`),
		 * `crossOrigin`, `referrerPolicy`.
		 *
		 * Returns `{ items, all, release }`. `items[i]` is a promise for the i-th source:
		 * `{ url, img }`, where `url` is the address the browser chose and `img` a loaded
		 * `HTMLImageElement` that stays alive until `release()`. It rejects if that
		 * source fails, or, below `'high'`, when the visitor has asked to save data.
		 * `all` resolves, in the caller's order, to `{ ok: true, url, img }` or
		 * `{ ok: false, error }` for every source. `release()` drops what is still
		 * queued and lets go of the images.
		 */
		load(sources, options) {
			guard();
			const o = options || {};
			const priority = LEVELS[o.priority] !== undefined ? LEVELS[o.priority] : HIGH;
			const holds = listOf(sources).map((s) => hold(s, o, priority, true));
			return {
				items: holds.map((h) => h.promise),
				all: Promise.all(
					holds.map((h) =>
						h.promise.then(
							(value) => ({ ok: true, url: value.url, img: value.img }),
							(error) => ({ ok: false, error: error })
						)
					)
				),
				release() {
					holds.forEach(releaseHold);
				}
			};
		},

		/**
		 * Resolves once nothing at `priority` (`'soon'` by default) or above is queued or
		 * loading: an image whose file is in but which is still being decoded, a request
		 * carried on past its timeout, and one waiting to be tried again included. An image
		 * the observer hasn't measured yet counts at every priority, since it may turn out to
		 * be on screen, unless its source has already loaded. Work added after the call
		 * counts too, until the promise resolves.
		 *
		 * `idle(container, priority)` waits for the images inside `container` alone (a page
		 * arriving, a modal, a section), however busy the rest is: prefetches and loads,
		 * which belong to no container, don't count. One added to it later counts too.
		 */
		idle(target, priority) {
			const container = target && typeof target === 'object' ? target : null;
			const p = container ? priority : target;
			const level = LEVELS[p] !== undefined ? LEVELS[p] : SOON;
			if (!(container ? busyIn(container, level) : busy(level))) return Promise.resolve();
			return new Promise((resolve) =>
				waiters.push({ level: level, container: container, resolve: resolve })
			);
		},

		/**
		 * Puts `source` on `img` now, outside the queue, as the scheduler would: with its
		 * `crossOrigin` and `referrerPolicy` rules, and the element's own attributes as
		 * `add()` reads them. For a `src` the page sets itself (a picture already in hand, a
		 * poster, a sprite), so that every load of a URL keeps one CORS mode: another mode is
		 * a second download and decode, and over WebGL an image that can't be a texture. If
		 * the scheduler has the element, it lets go of it first, and its state attribute goes.
		 *
		 * `options`: `crossOrigin`, `referrerPolicy`. Returns a promise for the element once
		 * it has loaded (decoded, for a `data:` or `blob:` source); it rejects if that fails.
		 */
		setSource(img, source, options) {
			guard();
			const o = options || {};
			const own = markupOf(img);
			const previous = bindings.get(img);
			if (previous) release(previous);
			const resolved = toSource(source, elementDefaults(img, o));
			if (opts.attribute) img.removeAttribute(opts.attribute);
			ours.add(img);
			let loaded;
			if (!resolved) {
				clearSource(img);
				loaded = Promise.reject(new Error('no source'));
			} else {
				if (own.fetchPriority) img.setAttribute('fetchpriority', own.fetchPriority);
				else if (img.hasAttribute('fetchpriority')) img.removeAttribute('fetchpriority');
				applySource(img, resolved, null);
				loaded = isInMemory(resolved)
					? (typeof img.decode === 'function' ? img.decode() : Promise.resolve()).then(() => img)
					: whenLoaded(img, null).then(() => {
							markLoaded(resolved, img);
							return img;
						});
			}
			loaded.catch(noop);
			return loaded;
		},

		/** True once `source` has loaded through this scheduler. */
		isLoaded(source) {
			const resolved = toSource(source, defaultsFor(null));
			const entry = resolved && entries.get(keyOf(resolved));
			return !!entry && entry.state === 'loaded';
		},

		/** Queue counts and the current background limit, for diagnostics. */
		stats() {
			return {
				queued: queue.queuedCount,
				loading: queue.runningCount,
				background: control ? control.value : opts.background,
				paused: pauses > 0,
				images: bindings.size
			};
		},

		/**
		 * Holds back every request below `'high'` until the function it returns is called:
		 * what is already loading finishes, and images on screen still start. For a stretch
		 * when the page needs the link for something else, such as a scene or a route
		 * loading. Pauses nest: work resumes once each has been resumed.
		 */
		pause() {
			guard();
			pauses++;
			let resumed = false;
			return () => {
				if (resumed) return;
				resumed = true;
				pauses--;
				if (!pauses && !destroyed) queue.pump();
			};
		},

		/** Releases everything and stops observing. The scheduler can't be used after. */
		destroy() {
			if (destroyed) return;
			bindings.forEach(release);
			entries.forEach((entry) => entry.holds.forEach(releaseHold));
			observers.forEach((o) => {
				o.visible.disconnect();
				if (o.near) o.near.disconnect();
			});
			observers.clear();
			if (timings) timings.observer.disconnect();
			timings = null;
			queue.clear();
			entries.forEach((entry) => clearTimeout(entry.retry));
			if (onlineListener) removeEventListener('online', onlineListener);
			onlineListener = null;
			clearInterval(shownTimer);
			shownTimer = 0;
			destroyed = true;
		}
	};
}

function overrideOf(priority) {
	return priority === 'high' || priority === 'low' || priority === 'idle' ? priority : 'auto';
}

function leftAlone(img) {
	const ready = whenLoaded(img, null);
	ready.catch(noop);
	return {
		img: img,
		ready: ready,
		state: null,
		setPriority: noop,
		release: noop
	};
}

// An element the page doesn't render reports a box with no size and no place at all; one that is
// only unsized (an <img> with nothing in it yet and no CSS size) still has a place. A report without
// a box counts as rendered.
function unrendered(rect) {
	return !!rect && rect.width === 0 && rect.height === 0 && rect.top === 0 && rect.left === 0;
}

// Where an element is in what its root scrolls, from an observer's record: its box against
// the viewport, moved by how far the root was scrolled then. Null when the record has no box,
// or no bounds for its root.
function boxOf(record, root) {
	const rect = record.boundingClientRect;
	if (!rect) return null;
	let x;
	let y;
	if (root) {
		const bounds = record.rootBounds;
		if (!bounds) return null;
		x = (root.scrollLeft || 0) - bounds.left;
		y = (root.scrollTop || 0) - bounds.top;
	} else {
		x = globalThis.scrollX || 0;
		y = globalThis.scrollY || 0;
	}
	const left = rect.left + x;
	const top = rect.top + y;
	return {
		left: left,
		top: top,
		right: left + (rect.width || 0),
		bottom: top + (rect.height || 0)
	};
}

// What a root shows now, in the same terms: the viewport, as the page is scrolled, or an
// element's own scroll.
function viewOf(root) {
	if (root) {
		const left = root.scrollLeft || 0;
		const top = root.scrollTop || 0;
		return {
			left: left,
			top: top,
			right: left + (root.clientWidth || 0),
			bottom: top + (root.clientHeight || 0)
		};
	}
	const left = globalThis.scrollX || 0;
	const top = globalThis.scrollY || 0;
	return {
		left: left,
		top: top,
		right: left + (globalThis.innerWidth || 0),
		bottom: top + (globalThis.innerHeight || 0)
	};
}

// How far a box is from a view: 0 inside it, else the straight line to its nearest edge.
function distance(box, view) {
	const dx =
		box.left > view.right
			? box.left - view.right
			: view.left > box.right
				? view.left - box.right
				: 0;
	const dy =
		box.top > view.bottom
			? box.top - view.bottom
			: view.top > box.bottom
				? view.top - box.bottom
				: 0;
	return Math.sqrt(dx * dx + dy * dy);
}

// The address an element went to, or would: the browser's pick, else its attributes.
function urlOf(img) {
	if (!img) return '';
	return img.currentSrc || img.getAttribute('src') || '';
}

function listOf(sources) {
	return Array.isArray(sources) ? sources : [sources];
}

function isShown(img) {
	const parent = img.parentElement;
	if (!parent) return false;
	if (typeof parent.checkVisibility !== 'function') return true;
	return parent.checkVisibility({
		opacityProperty: true,
		visibilityProperty: true,
		checkOpacity: true,
		checkVisibilityCSS: true
	});
}

function saveData() {
	return (
		typeof navigator !== 'undefined' &&
		!!navigator.connection &&
		navigator.connection.saveData === true
	);
}

function now() {
	return typeof performance !== 'undefined' && typeof performance.now === 'function'
		? performance.now()
		: Date.now();
}

function isTimeout(error) {
	return !!error && error.name === 'TimeoutError';
}

// Keeps the most recent 64: an entry nobody claims (another resource, a memory-cache hit
// that never makes one) ages out.
function remember(map, key, value) {
	map.delete(key);
	map.set(key, value);
	if (map.size > 64) map.delete(map.keys().next().value);
}

/**
 * Resolves when `img` has finished loading a real source, ignoring a `data:`
 * placeholder's own load; rejects on error, or when `signal` aborts (which also
 * stops the request, unless it timed out and `keepOnTimeout` is set: then the caller
 * decides whether to stop it).
 */
function whenLoaded(img, signal, keepOnTimeout) {
	return new Promise((resolve, reject) => {
		let finished = false;
		const real = () => !isPlaceholder(img.currentSrc || img.getAttribute('src') || '');
		const finish = (ok, error) => {
			if (finished) return;
			finished = true;
			img.removeEventListener('load', onLoad);
			img.removeEventListener('error', onError);
			if (signal) signal.removeEventListener('abort', onAbort);
			if (ok) resolve(img);
			else reject(error);
		};
		const onLoad = () => {
			if (real()) finish(true);
		};
		const onError = () => {
			if (real()) finish(false, new Error('error'));
		};
		const onAbort = () => {
			if (keepOnTimeout && isTimeout(signal.reason)) {
				finish(false, signal.reason);
				return;
			}
			clearSource(img);
			finish(false, new Error('aborted'));
		};
		img.addEventListener('load', onLoad);
		img.addEventListener('error', onError);
		if (signal) {
			if (signal.aborted) {
				onAbort();
				return;
			}
			signal.addEventListener('abort', onAbort);
		}
		Promise.resolve().then(() => {
			if (img.complete && img.naturalWidth > 0 && real()) finish(true);
		});
	});
}
