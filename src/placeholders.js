const SELECTOR = 'img[data-img-src], img[data-img-srcset]';

/**
 * The key a placeholder is filed under in a map: its URL's path, without the query or the
 * hash, its percent-encoding undone. `viewlines placeholders` files them so, and
 * `placeholders()` looks them up so. A relative URL is read against `base`, the document's
 * by default. Null for something that isn't a URL.
 */
export function keyOf(url, base) {
	let path;
	try {
		path = new URL(
			url,
			base || (typeof document !== 'undefined' && document.baseURI) || 'http://localhost/'
		).pathname;
	} catch {
		return null;
	}
	try {
		return decodeURIComponent(path);
	} catch {
		return path;
	}
}

const loads = new Map();

/**
 * Fetches a placeholder map that `viewlines placeholders` wrote, once per URL for the page's
 * life. Resolves with its entries, or with null: on Save-Data or a 2G link, where the bytes
 * belong to the images themselves; when it can't be had; and once `options.timeout` ms (300 by
 * default, `Infinity` to wait) have passed, as a placeholder that comes after its image is worse
 * than none. A request that runs out of time carries on, so a later call (the next page's) can
 * have it.
 */
export function loadPlaceholders(url, options) {
	const timeout = options && options.timeout != null ? options.timeout : 300;
	const link = typeof navigator !== 'undefined' ? navigator.connection : null;
	if (link && (link.saveData || /2g/.test(link.effectiveType || ''))) return Promise.resolve(null);
	let load = loads.get(url);
	if (!load) {
		load = fetch(url, { priority: 'high' })
			.then((response) => (response.ok ? response.json() : null))
			.then((json) =>
				json && json.v === 1 && json.m && typeof json.m === 'object' ? json.m : null
			)
			.catch(() => null);
		loads.set(url, load);
	}
	if (!(timeout < Infinity)) return load;
	return Promise.race([load, new Promise((resolve) => setTimeout(resolve, timeout, null))]);
}

/**
 * Gives each `<img>` under `root` that has a `data-img-src` or a `data-img-srcset` its
 * placeholder from `map`, as its `src`. A placeholder is a `data:` URL, so `add()`'s `'auto'`
 * mode swaps the image in over it once the image is whole. The mode is decided as an element
 * is added, so call this before `bind()` or `add()` takes the element.
 *
 * An image is filed under its `data-img-src`, or else the first URL of its `data-img-srcset`.
 * It's left as it is when it has a `src` already, when it is marked
 * `data-img-placeholder="none"`, when the map has nothing for it, or when `options.images` (the
 * scheduler) holds its image already, which shows at once. `options.key` files a URL as the map
 * was written: `keyOf()` by default.
 *
 * Returns how many it gave a placeholder.
 */
export function placeholders(root, map, options) {
	if (!root || !map) return 0;
	const key = (options && options.key) || keyOf;
	const images = options && options.images;
	let given = 0;
	for (const img of root.querySelectorAll(SELECTOR)) {
		if (img.hasAttribute('src') || img.getAttribute('data-img-placeholder') === 'none') continue;
		const src = img.getAttribute('data-img-src') || '';
		const srcset = img.getAttribute('data-img-srcset') || '';
		// A srcset's first URL runs to whitespace (it can hold commas), less a comma ending it.
		const url = src || srcset.trim().split(/\s+/)[0].replace(/,+$/, '');
		if (!url) continue;
		const uri = map[key(url)];
		if (typeof uri !== 'string' || uri.slice(0, 5) !== 'data:') continue;
		if (images && images.isLoaded({ src, srcset, sizes: img.getAttribute('data-img-sizes') || '' }))
			continue;
		img.setAttribute('src', uri);
		given++;
	}
	return given;
}
