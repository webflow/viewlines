/**
 * An `ImageBitmap` of a loaded image, ready to go up as a WebGL texture.
 *
 * Made from the image element itself, so from the browser's own copy of the file:
 * never `fetch()` it again for its bytes. A `fetch()` sends an `Accept` that takes
 * anything, and a host that picks the format by `Accept` (`Vary: Accept`) then answers
 * with another file, often the original JPEG at several times the size, downloaded a
 * second time. The image must have loaded in CORS mode (`crossorigin`), or WebGL
 * refuses the bitmap.
 *
 * `options`:
 * - `width`: the widest the bitmap may be, in px; a wider image is scaled down, height
 *   in proportion. It is never scaled up. Default: the image's own width.
 * - `premultiply: true`: alpha premultiplied, as it is stored. WebGL ignores its
 *   `UNPACK_` flags for an `ImageBitmap`, so this is the only place to choose.
 * - `flipY: false`: rows bottom-up, for a texture sampled with y up.
 *
 * Decoding an image element for a bitmap runs on the main thread (milliseconds per
 * image), so make one bitmap per frame: see `onePerFrame()`.
 */
export async function bitmapOf(img, options) {
	const o = options || {};
	const natural = img.naturalWidth || img.width;
	const tall = img.naturalHeight || img.height;
	const width = o.width && natural > o.width ? Math.round(o.width) : 0;
	const init = {
		premultiplyAlpha: o.premultiply === false ? 'none' : 'premultiply',
		imageOrientation: o.flipY ? 'flipY' : 'from-image'
	};
	if (width) {
		init.resizeWidth = width;
		init.resizeHeight = Math.max(1, Math.round((tall * width) / natural));
		init.resizeQuality = 'high';
	}
	const bitmap = await createImageBitmap(img, init);
	if (!width || bitmap.width <= width) return bitmap;
	// Older Safari ignores the resize hints: draw it down by hand rather than put the
	// full-size image in video memory.
	const canvas = canvasOf(init.resizeWidth, init.resizeHeight);
	canvas.getContext('2d').drawImage(bitmap, 0, 0, init.resizeWidth, init.resizeHeight);
	bitmap.close();
	return createImageBitmap(canvas, { premultiplyAlpha: init.premultiplyAlpha });
}

/**
 * Returns `schedule(task)`: each task runs in an animation frame of its own, in the
 * order given, and `schedule` returns a promise for its result. For uploads that decode
 * on the main thread, so that a screenful of textures out of the cache never lands in
 * one frame.
 */
export function onePerFrame() {
	let chain = Promise.resolve();
	return (task) => {
		const run = chain.then(nextFrame).then(task);
		chain = run.then(
			() => {},
			() => {}
		);
		return run;
	};
}

/**
 * Loads `source` through `scheduler` and makes a bitmap of it: `scheduler.load()`, then
 * `bitmapOf()`, then the scheduler lets go of its copy. The request is the one an
 * `<img>` of the same source makes, in the same CORS mode, so the two share one file.
 *
 * `options`: `priority` (`'high'` by default, `'soon'` or `'idle'`), `crossOrigin` and
 * `referrerPolicy` (the scheduler's rules by default), `bitmapOf()`'s options, and
 * `pace`, a `schedule` from `onePerFrame()` to make the bitmap in a frame of its own.
 *
 * Returns `{ ready, release }`: `ready` is a promise for the bitmap, which the caller
 * closes once it is uploaded; `release()` drops the request if it hasn't finished.
 */
export function loadBitmap(scheduler, source, options) {
	const o = options || {};
	const batch = scheduler.load(source, {
		priority: o.priority || 'high',
		crossOrigin: o.crossOrigin,
		referrerPolicy: o.referrerPolicy
	});
	const make = (value) => bitmapOf(value.img, o);
	const ready = batch.items[0].then((value) => (o.pace ? o.pace(() => make(value)) : make(value)));
	ready.then(batch.release, batch.release);
	return { ready: ready, release: batch.release };
}

function nextFrame() {
	return new Promise((resolve) => {
		if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
		else setTimeout(resolve, 16);
	});
}

function canvasOf(width, height) {
	if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(width, height);
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	return canvas;
}
