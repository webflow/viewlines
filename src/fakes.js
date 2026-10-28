// Hand-written stand-ins for the browser pieces the scheduler touches, for `node --test`.
// They model only what the scheduler relies on: attribute-driven requests, a memory cache
// keyed by URL and CORS mode, load/error events, decode(), IntersectionObserver reports,
// checkVisibility(), Save-Data and Resource Timing, from the buffer or, with
// `{ performanceObserver: true }`, from a PerformanceObserver (`bufferFull` leaves the
// buffer empty, as a long visit does).

export function installDom(options) {
	const withObserver = !!(options && options.performanceObserver);
	const bufferFull = !!(options && options.bufferFull);
	const saved = {
		IntersectionObserver: globalThis.IntersectionObserver,
		PerformanceObserver: Object.getOwnPropertyDescriptor(globalThis, 'PerformanceObserver'),
		MutationObserver: globalThis.MutationObserver,
		Image: globalThis.Image,
		navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
		performance: Object.getOwnPropertyDescriptor(globalThis, 'performance'),
		addEventListener: globalThis.addEventListener,
		removeEventListener: globalThis.removeEventListener,
		view: ['scrollX', 'scrollY', 'innerWidth', 'innerHeight'].map((name) => [
			name,
			Object.getOwnPropertyDescriptor(globalThis, name)
		])
	};
	const network = createNetwork();
	const observers = [];
	const timings = new Map();
	const performanceObservers = [];
	const connection = { saveData: false };
	const windowListeners = new Map();

	class FakeIntersectionObserver {
		constructor(callback, init) {
			this.callback = callback;
			this.root = (init && init.root) || null;
			this.rootMargin = (init && init.rootMargin) || '0px';
			this.targets = new Set();
			this.disconnected = false;
			observers.push(this);
		}
		observe(target) {
			this.targets.add(target);
		}
		unobserve(target) {
			this.targets.delete(target);
		}
		disconnect() {
			this.targets.clear();
			this.disconnected = true;
		}
	}

	class FakePerformanceObserver {
		constructor(callback) {
			this.callback = callback;
			this.types = [];
			performanceObservers.push(this);
		}
		observe(init) {
			this.types.push(init.type);
		}
		disconnect() {
			this.types = [];
		}
	}
	FakePerformanceObserver.supportedEntryTypes = ['resource'];

	class FakeMutationObserver {
		constructor(callback) {
			this.callback = callback;
			this.pending = [];
			this.trees = new Set();
		}
		observe(target, init) {
			this.init = init;
			if (!target.watchers) throw new Error('only a dom.tree() can be watched');
			target.watchers.add(this);
			this.trees.add(target);
		}
		disconnect() {
			this.trees.forEach((tree) => tree.watchers.delete(this));
			this.trees.clear();
			this.pending = [];
		}
		queue(record) {
			if (record.type === 'attributes') {
				const filter = this.init && this.init.attributeFilter;
				if (!this.init.attributes || (filter && filter.indexOf(record.attributeName) < 0)) return;
			}
			this.pending.push(record);
			if (this.pending.length > 1) return;
			queueMicrotask(() => {
				const records = this.pending.splice(0);
				if (records.length) this.callback(records, this);
			});
		}
	}

	globalThis.IntersectionObserver = FakeIntersectionObserver;
	globalThis.MutationObserver = FakeMutationObserver;
	if (withObserver) {
		Object.defineProperty(globalThis, 'PerformanceObserver', {
			value: FakePerformanceObserver,
			configurable: true,
			writable: true
		});
	} else {
		delete globalThis.PerformanceObserver;
	}
	globalThis.Image = function Image() {
		return new FakeImg(network, false);
	};
	const nav = { connection: connection, onLine: true };
	Object.defineProperty(globalThis, 'navigator', {
		value: nav,
		configurable: true
	});
	globalThis.addEventListener = (type, fn) => {
		if (!windowListeners.has(type)) windowListeners.set(type, new Set());
		windowListeners.get(type).add(fn);
	};
	globalThis.removeEventListener = (type, fn) => {
		if (windowListeners.has(type)) windowListeners.get(type).delete(fn);
	};
	Object.defineProperty(globalThis, 'performance', {
		value: {
			now: () => Date.now(),
			getEntriesByName: (name) => (timings.has(name) ? [timings.get(name)] : [])
		},
		configurable: true
	});

	const report = (img, isIntersecting, near, rect, rootBounds) => {
		observers.forEach((o) => {
			if (o.disconnected || !o.targets.has(img)) return;
			const isNear = o.rootMargin !== '0px';
			if (isNear !== !!near) return;
			const record = { target: img, isIntersecting: isIntersecting };
			if (rect) record.boundingClientRect = rect;
			if (rootBounds) record.rootBounds = rootBounds;
			o.callback([record], o);
		});
	};

	return {
		network: network,
		observers: observers,
		connection: connection,
		/**
		 * Records the Resource Timing entry for `url`: in the buffer (unless it is full), and,
		 * a microtask later, to every PerformanceObserver watching resources.
		 */
		timing(url, entry) {
			const t = Object.assign(
				{ name: url, entryType: 'resource', startTime: Date.now(), requestStart: 0 },
				entry
			);
			if (!bufferFull) timings.set(url, t);
			queueMicrotask(() => {
				performanceObservers.forEach((o) => {
					if (o.types.indexOf('resource') > -1) o.callback({ getEntries: () => [t] }, o);
				});
			});
		},
		performanceObservers: performanceObservers,
		/** Delivers an IntersectionObserver report for `img` from the on-screen observers. */
		report(img, isIntersecting) {
			report(img, isIntersecting, false);
		},
		/** Delivers a report from the lookahead observers. */
		reportNear(img, isIntersecting) {
			report(img, isIntersecting, true);
		},
		/**
		 * Delivers an on-screen observers' report for `img` with the box a browser gives an element
		 * it doesn't render (display: none on it or above): no size and no place.
		 */
		reportUnrendered(img) {
			report(img, false, false, { top: 0, left: 0, width: 0, height: 0 });
		},
		/**
		 * A report with the element's box against the viewport (`{ top, left, width, height }`,
		 * 300 x 200 unless given) and, for an element root, the root's bounds against it.
		 */
		reportBox(img, isIntersecting, box, rootBounds) {
			const rect = Object.assign({ left: 0, width: 300, height: 200 }, box);
			report(img, isIntersecting, false, rect, rootBounds);
		},
		/** Scrolls the fake window: `{ scrollX, scrollY, innerWidth, innerHeight }`. */
		view(values) {
			Object.assign(globalThis, values);
		},
		/** Takes the browser offline, or brings it back, firing `online` as a browser does. */
		online(on) {
			nav.onLine = on;
			if (on && windowListeners.has('online'))
				Array.from(windowListeners.get('online')).forEach((fn) => fn({ type: 'online' }));
		},
		/** An off-screen report with a box: placed below the screen, `width` x `height`. */
		reportOffscreen(img, width, height) {
			report(img, false, false, { top: 2000, left: 40, width: width, height: height });
		},
		/**
		 * Delivers one report covering many images, in the order given, as one callback per
		 * on-screen observer: what a first report looks like (records in DOM order).
		 */
		reportAll(pairs) {
			observers.forEach((o) => {
				if (o.disconnected || o.rootMargin !== '0px') return;
				const records = pairs
					.filter((pair) => o.targets.has(pair[0]))
					.map((pair) => ({ target: pair[0], isIntersecting: pair[1] }));
				if (records.length) o.callback(records, o);
			});
		},
		observing(img) {
			return observers.some((o) => !o.disconnected && o.targets.has(img));
		},
		/** An <img> in a shown parent, optionally with a starting src. */
		element(src, parent) {
			const img = new FakeImg(network, true);
			img.parentElement = parent || shownParent();
			if (src) img.setAttribute('src', src);
			return img;
		},
		container(children) {
			const set = new Set(children);
			return {
				contains: (el) => set.has(el)
			};
		},
		/**
		 * A shown container that `bind()` can walk and a MutationObserver can watch:
		 * `append(...imgs)` and `remove(img)` report child changes, and the attributes of the
		 * elements in it report their changes.
		 */
		tree() {
			const nodes = new Set();
			const tree = {
				tagName: 'DIV',
				watchers: new Set(),
				checkVisibility: () => true,
				contains: (node) => node === tree || nodes.has(node),
				matches: () => false,
				querySelectorAll: (selector) => Array.from(nodes).filter((n) => n.matches(selector)),
				append(...imgs) {
					imgs.forEach((img) => {
						img.parentElement = tree;
						img.tree = tree;
						img.isConnected = true;
						nodes.add(img);
					});
					tree.record({ type: 'childList', addedNodes: imgs, removedNodes: [] });
				},
				remove(img) {
					nodes.delete(img);
					img.tree = null;
					img.isConnected = false;
					tree.record({ type: 'childList', addedNodes: [], removedNodes: [img] });
				},
				record(r) {
					tree.watchers.forEach((w) => w.queue(r));
				}
			};
			return tree;
		},
		/** A connected <img> outside any tree, for one to append. */
		loose() {
			return new FakeImg(network, true);
		},
		restore() {
			globalThis.IntersectionObserver = saved.IntersectionObserver;
			globalThis.MutationObserver = saved.MutationObserver;
			if (saved.PerformanceObserver)
				Object.defineProperty(globalThis, 'PerformanceObserver', saved.PerformanceObserver);
			else delete globalThis.PerformanceObserver;
			globalThis.Image = saved.Image;
			if (saved.navigator) Object.defineProperty(globalThis, 'navigator', saved.navigator);
			else delete globalThis.navigator;
			if (saved.addEventListener) globalThis.addEventListener = saved.addEventListener;
			else delete globalThis.addEventListener;
			if (saved.removeEventListener) globalThis.removeEventListener = saved.removeEventListener;
			else delete globalThis.removeEventListener;
			saved.view.forEach(([name, descriptor]) => {
				if (descriptor) Object.defineProperty(globalThis, name, descriptor);
				else delete globalThis[name];
			});
			if (saved.performance) Object.defineProperty(globalThis, 'performance', saved.performance);
		}
	};
}

export function shownParent(shown) {
	const parent = { shown: shown !== false };
	parent.checkVisibility = () => parent.shown;
	return parent;
}

/** Lets every pending promise and microtask run. */
export function flush() {
	return new Promise((resolve) => setImmediate(resolve));
}

class FakeImg {
	constructor(network, connected) {
		this.tagName = 'IMG';
		this.isConnected = connected;
		this.parentElement = null;
		this.attrs = new Map();
		this.log = [];
		this.listeners = { load: new Set(), error: new Set() };
		this.complete = true;
		this.naturalWidth = 0;
		this.currentSrc = '';
		this.network = network;
		this.generation = 0;
		this.decodeCalls = 0;
		this.tree = null;
	}
	matches(selector) {
		return selector.split(',').some((part) => {
			const m = /^\s*img\[([\w-]+)\]\s*$/.exec(part);
			return !!m && this.attrs.has(m[1]);
		});
	}
	getAttribute(name) {
		return this.attrs.has(name) ? this.attrs.get(name) : null;
	}
	hasAttribute(name) {
		return this.attrs.has(name);
	}
	setAttribute(name, value) {
		this.attrs.set(name, String(value));
		this.log.push(name);
		if (name === 'src' || name === 'srcset' || name === 'crossorigin') this.network.update(this);
		if (this.tree) this.tree.record({ type: 'attributes', target: this, attributeName: name });
	}
	removeAttribute(name) {
		this.attrs.delete(name);
		if (name === 'src' || name === 'srcset') this.network.update(this);
		if (this.tree) this.tree.record({ type: 'attributes', target: this, attributeName: name });
	}
	get src() {
		return this.attrs.get('src') || '';
	}
	addEventListener(type, fn) {
		this.listeners[type].add(fn);
	}
	removeEventListener(type, fn) {
		this.listeners[type].delete(fn);
	}
	dispatch(type) {
		this.listeners[type].forEach((fn) => fn({ type: type, target: this }));
	}
	decode() {
		this.decodeCalls++;
		return this.network.decode(this);
	}
}

function createNetwork() {
	const requests = [];
	const cache = new Set();
	let decodeMode = 'resolve';

	const urlOf = (img) => {
		const srcset = img.getAttribute('srcset');
		if (srcset) return srcset.split(',')[0].trim().split(/\s+/)[0];
		return img.getAttribute('src') || '';
	};
	const modeOf = (img) => img.getAttribute('crossorigin') || 'no-cors';

	const finish = (img, url, ok) => {
		img.complete = true;
		img.currentSrc = url;
		img.naturalWidth = ok ? 100 : 0;
		img.naturalHeight = ok ? 100 : 0;
		img.dispatch(ok ? 'load' : 'error');
	};

	const start = (img, generation) => {
		if (generation !== img.generation) return;
		const url = urlOf(img);
		if (!url) {
			img.complete = true;
			img.currentSrc = '';
			return;
		}
		if (url.slice(0, 5) === 'data:') {
			finish(img, url, true);
			return;
		}
		const key = `${modeOf(img)}|${url}`;
		if (cache.has(key)) {
			finish(img, url, true);
			return;
		}
		let request = requests.find((r) => r.key === key && !r.done);
		if (!request) {
			request = {
				key: key,
				url: url,
				mode: modeOf(img),
				priority: img.getAttribute('fetchpriority') || 'auto',
				imgs: new Set(),
				done: false
			};
			requests.push(request);
		}
		request.imgs.add(img);
		img.pending = { request: request, generation: generation };
	};

	return {
		requests: requests,
		cache: cache,
		update(img) {
			const generation = ++img.generation;
			if (img.pending) {
				img.pending.request.imgs.delete(img);
				img.pending = null;
			}
			img.complete = !urlOf(img);
			queueMicrotask(() => start(img, generation));
		},
		/** Finishes the request for `url` (any CORS mode unless `mode` is given). */
		respond(url, ok, mode) {
			const done = requests.filter((r) => r.url === url && !r.done && (!mode || r.mode === mode));
			if (!done.length) throw new Error(`no request in flight for ${url}`);
			done.forEach((r) => {
				r.done = true;
				if (ok !== false) cache.add(r.key);
				r.imgs.forEach((img) => {
					if (!img.pending || img.pending.request !== r) return;
					img.pending = null;
					finish(img, r.url, ok !== false);
				});
			});
		},
		inFlight() {
			return requests.filter((r) => !r.done);
		},
		set decodeMode(mode) {
			decodeMode = mode;
		},
		decode() {
			if (decodeMode === 'hang') return new Promise(() => {});
			if (decodeMode === 'reject') return Promise.reject(new Error('decode'));
			return Promise.resolve();
		}
	};
}
