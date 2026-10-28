import type { CrossOrigin, ImageScheduler, LoadPriority, Source } from './index.js';

export interface BitmapOptions {
	/** The widest the bitmap may be, in px; a wider image is scaled down, height in proportion. Never scaled up. */
	width?: number;
	/** Alpha premultiplied. WebGL ignores its `UNPACK_` flags for an `ImageBitmap`, so this is where to choose. Default true. */
	premultiply?: boolean;
	/** Rows bottom-up, for a texture sampled with y up. Default false. */
	flipY?: boolean;
}

/**
 * An `ImageBitmap` of a loaded image, ready to go up as a WebGL texture, made
 * from the browser's own copy of the file: never `fetch()` it again for its
 * bytes. The image must have loaded in CORS mode, or WebGL refuses the bitmap.
 * Decoding an element for a bitmap runs on the main thread, so make one per
 * frame (`onePerFrame()`).
 */
export function bitmapOf(
	img: HTMLImageElement | ImageBitmap,
	options?: BitmapOptions
): Promise<ImageBitmap>;

/** Runs a task in an animation frame of its own; the promise is for its result. */
export type Schedule = <T>(task: () => T | Promise<T>) => Promise<T>;

/** Returns a `Schedule`: each task runs in a frame of its own, in the order given. */
export function onePerFrame(): Schedule;

export interface LoadBitmapOptions extends BitmapOptions {
	/** Default `'high'`. */
	priority?: LoadPriority;
	/** The scheduler's rule by default. WebGL needs CORS. */
	crossOrigin?: CrossOrigin | null;
	referrerPolicy?: ReferrerPolicy | null;
	/** A `Schedule` from `onePerFrame()`, to make the bitmap in a frame of its own. */
	pace?: Schedule;
}

/**
 * Loads `source` through `scheduler` (the request an `<img>` of it makes, in
 * the same CORS mode), makes a bitmap of it, then lets the scheduler's copy go.
 * `ready` is the bitmap, which the caller closes once uploaded; `release()`
 * drops the request if it hasn't finished.
 */
export function loadBitmap(
	scheduler: ImageScheduler,
	source: Source,
	options?: LoadBitmapOptions
): { ready: Promise<ImageBitmap>; release(): void };
