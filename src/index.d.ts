/**
 * viewlines: images in the order they are seen. What is on screen is requested
 * first, at `fetchpriority="high"`; everything else waits its turn in a small
 * queue at `low`. Each image shows only once it has loaded and, if on screen,
 * been decoded, through a state attribute the page's CSS styles.
 *
 *   import { createImageScheduler } from '@webflow/viewlines';
 *   const images = createImageScheduler();
 *   images.add(img, { src, srcset, sizes });
 *
 * The browser does the loading: the HTTP cache, `srcset` and `sizes`, and
 * priority hints all keep working, and nothing reads an image's bytes.
 */

/** A CORS mode, as the `crossorigin` attribute takes it. */
export type CrossOrigin = 'anonymous' | 'use-credentials';

/**
 * A setting that is the same for every URL, or a rule asked per URL: the
 * source's `src`, or without one its first srcset candidate.
 */
export type PerUrl<T> = T | null | ((url: string) => T | null | undefined);

/** An image to load: its `src`, or a responsive source. */
export type Source = string | ResponsiveSource;

export interface ResponsiveSource {
	src?: string;
	srcset?: string;
	/** Kept only with a `srcset`. */
	sizes?: string;
	/** This source's own CORS mode, ahead of every default. `null` for none. */
	crossOrigin?: CrossOrigin | null;
	/** This source's own referrer policy, ahead of every default. */
	referrerPolicy?: ReferrerPolicy | null;
}

/**
 * An element's priority. `'auto'`: from the IntersectionObserver, on screen
 * first. `'high'`: at once, as if on screen. `'low'`: in the background queue,
 * with the off-screen images. `'idle'`: behind the background queue, with the
 * prefetches. Give one only where the layout knows the image's place.
 */
export type Priority = 'auto' | 'high' | 'low' | 'idle';

/** A priority for `prefetch()`, `load()` and `idle()`. `'low'` means `'soon'`. */
export type LoadPriority = 'high' | 'soon' | 'low' | 'idle';

/**
 * An element's state, as the state attribute and `onState` report it.
 * `pending`: waiting for its turn, or for a source. `loading`: its request is
 * in flight. `ready`: loaded, decoded if on screen, and the element's source.
 * `error`: it failed.
 */
export type State = 'pending' | 'loading' | 'ready' | 'error';

/**
 * How an element gets its source. `'in-place'` loads into the element itself,
 * which paints whatever has arrived unless the page's CSS hides it while
 * `loading`. `'swap'` loads a detached copy and gives the element its source
 * once the copy is whole and decoded; the element keeps showing what it had
 * until then. `'auto'` swaps when the element has a `data:` placeholder.
 */
export type Mode = 'auto' | 'in-place' | 'swap';

export interface SchedulerOptions {
	/**
	 * How many requests may be in flight before an off-screen one waits. A
	 * number, or `'auto'`: 4, raised up to 16 while finished requests spend
	 * longer waiting for their first byte than receiving their body, and 4 again
	 * while an on-screen request is in flight. Default `'auto'`.
	 */
	background?: number | 'auto';
	/** On-screen requests in flight at most. Default `Infinity`. */
	visible?: number;
	/** Sets `fetchpriority` (`high` on screen, `low` otherwise) as each request starts. Default true. */
	hints?: boolean;
	/**
	 * Decodes an image that is about to be seen before it is shown, so it never
	 * appears a frame late. One in view under a hidden parent isn't, unless
	 * `showing()` named it. Default true.
	 */
	decode?: boolean;
	/** The longest a decode may hold an image back, in ms; past it, it shows anyway. Default 150. */
	decodeTimeout?: number;
	/** The state attribute, or null for none. Default `'data-img'`. */
	attribute?: string | null;
	/** Default `'auto'`. */
	mode?: Mode;
	/**
	 * The IntersectionObserver root that decides what is on screen, or a
	 * function giving it for an image: the scrolling element, when images
	 * scroll inside one. Default null, the viewport.
	 */
	root?: Element | Document | null | ((img: HTMLImageElement) => Element | Document | null);
	/**
	 * With an IntersectionObserver `rootMargin` (or px), only images within it
	 * are queued; the rest wait until they come within it. Default null: every
	 * image waits in the background queue until it loads.
	 */
	lookahead?: string | number | null;
	/**
	 * The CORS mode of every request, unless a source, a call or the element's
	 * own `crossorigin` sets its own. Every load of one URL must use one mode:
	 * the browser keeps one copy per URL and mode. Default null.
	 */
	crossOrigin?: PerUrl<CrossOrigin>;
	/** The referrer policy of every request, with the same precedence. Default null. */
	referrerPolicy?: PerUrl<ReferrerPolicy>;
	/**
	 * After this many ms a request gives up its slot. One an element waits for
	 * carries on out of the queue, and the element shows once its file is in;
	 * one only `load()` or `prefetch()` wants is cancelled, and rejects. Default 30000.
	 */
	timeout?: number;
	/**
	 * How many times a failed request is tried again, after 1 s and then 3 s, its
	 * elements `pending` meanwhile. Not when the server's answer says it won't
	 * change (a 4xx, or a file that came and isn't an image, where Resource Timing
	 * shows the status); while offline it waits to be online, without counting.
	 * Default 2.
	 */
	retries?: number;
	/** Called on each state change, after the attribute is set. */
	onState?: ((img: HTMLImageElement, state: State) => void) | null;
}

export interface AddOptions {
	/** Default `'auto'`. */
	priority?: Priority;
	mode?: Mode;
	root?: Element | Document | null;
	/** Ahead of the element's own `crossorigin` and the scheduler's default. */
	crossOrigin?: CrossOrigin | null;
	referrerPolicy?: ReferrerPolicy | null;
}

export interface SetSourceOptions {
	/** Ahead of the element's own `crossorigin` and the scheduler's rule. */
	crossOrigin?: CrossOrigin | null;
	referrerPolicy?: ReferrerPolicy | null;
}

export interface ReleaseOptions {
	/**
	 * Cancels a running request that nothing else (an element, `load()`,
	 * `prefetch()`) still wants, losing what had arrived. Without it the
	 * request finishes, into the browser's cache.
	 */
	abort?: boolean;
}

/** What `add()` returns, for one element. */
export interface ImageHandle {
	readonly img: HTMLImageElement;
	/**
	 * Resolves with the element once its state is `ready`; rejects on `error` or
	 * a release. For an element left alone, resolves once it loads.
	 */
	readonly ready: Promise<HTMLImageElement>;
	/** The element's state, or null for an element left alone. */
	readonly state: State | null;
	/** Changes the element's priority; `'auto'` hands it back to the observer. */
	setPriority(priority: Priority): void;
	/** Lets go of the element, as `release()` does. */
	release(options?: ReleaseOptions): void;
}

export interface PrefetchOptions {
	/** Default `'idle'`. */
	priority?: LoadPriority;
	crossOrigin?: CrossOrigin | null;
	referrerPolicy?: ReferrerPolicy | null;
}

export interface LoadOptions {
	/** Default `'high'`. */
	priority?: LoadPriority;
	/** Waits for `decode()` too, bounded by `decodeTimeout`. Default false. */
	decode?: boolean;
	crossOrigin?: CrossOrigin | null;
	referrerPolicy?: ReferrerPolicy | null;
}

/** One loaded source from `load()`. */
export interface Loaded {
	/** The address the browser chose: `currentSrc`. */
	url: string;
	/** A loaded image, alive until `release()`. */
	img: HTMLImageElement;
}

export type Settled = ({ ok: true } & Loaded) | { ok: false; error: Error };

export interface Batch {
	/** A promise per source, in the caller's order. */
	items: Promise<Loaded>[];
	/** Every source, settled, in the caller's order. */
	all: Promise<Settled[]>;
	/** Drops what is still queued and lets go of the images. */
	release(): void;
}

export interface Stats {
	queued: number;
	loading: number;
	/** The current background limit. */
	background: number;
	paused: boolean;
	images: number;
}

export interface ImageScheduler {
	/**
	 * Manages `img`: decides when it gets `source`, and keeps its state
	 * attribute. An element with a source of its own (a real `src`, or a
	 * `srcset`) is left alone: that is how a server-rendered first screen and
	 * the LCP image opt out. A null or empty source holds the element `pending`
	 * until it is added again with one. A `data:` or `blob:` source goes on the
	 * element at once and shows once decoded. Adding an element again replaces
	 * its earlier source.
	 */
	add(img: HTMLImageElement, source: Source | null | undefined, options?: AddOptions): ImageHandle;
	/**
	 * Releases `target`, or every managed image inside it. A queued request
	 * nobody else wants is dropped; a running one finishes unless `abort` is set.
	 */
	release(target: Element | Document, options?: ReleaseOptions): void;
	/**
	 * Says `container` is being shown (a page arriving, a modal opening): its
	 * images on screen are requested at once, even while it is still hidden or
	 * transparent. A call before the observer has measured them is remembered
	 * until it does. It reaches the images already added; call it again for
	 * ones added later.
	 */
	showing(container: Element | Document): void;
	/**
	 * Loads sources ahead of need through the same queue, so later elements
	 * load them from the cache or join the request. Does nothing when the
	 * visitor asked to save data. Cheap to call again with the same sources.
	 */
	prefetch(sources: Source | Source[], options?: PrefetchOptions): { release(): void };
	/**
	 * Loads sources the caller needs in hand: for a canvas, a texture or an
	 * effect that sets `src` itself. Below `'high'`, rejects when the visitor
	 * asked to save data.
	 */
	load(sources: Source | Source[], options?: LoadOptions): Batch;
	/**
	 * Resolves once nothing at `priority` (`'soon'` by default) or above is
	 * queued or loading. An image the observer hasn't measured yet counts at
	 * every priority. Work added after the call counts too, until it resolves.
	 */
	idle(priority?: LoadPriority): Promise<void>;
	/**
	 * The same for the images inside `container` alone: a page arriving, a
	 * modal, a section. Prefetches and loads belong to no container, and don't
	 * count. An image added to it later counts too, until it resolves.
	 */
	idle(container: Element | Document, priority?: LoadPriority): Promise<void>;
	/**
	 * Puts `source` on `img` now, outside the queue, with the scheduler's
	 * `crossOrigin` and `referrerPolicy` rules and the element's own attributes:
	 * for a `src` the page sets itself, so every load of a URL keeps one CORS
	 * mode. Lets go of the element first if the scheduler has it, and removes
	 * its state attribute. Resolves to the element once it has loaded.
	 */
	setSource(
		img: HTMLImageElement,
		source: Source | null | undefined,
		options?: SetSourceOptions
	): Promise<HTMLImageElement>;
	/** True once `source` has loaded through this scheduler. */
	isLoaded(source: Source): boolean;
	/** Queue counts and the current background limit, for diagnostics. */
	stats(): Stats;
	/**
	 * Holds back every request below `'high'` until the function it returns is
	 * called: what is loading finishes, and images on screen still start. For a
	 * stretch when the page needs the link for something else. Pauses nest.
	 */
	pause(): () => void;
	/** Releases everything and stops observing. The scheduler can't be used after. */
	destroy(): void;
}

/** Makes a scheduler. Importing this module touches nothing; the observers are made on first use. */
export function createImageScheduler(options?: SchedulerOptions): ImageScheduler;
