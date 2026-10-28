/**
 * What `add()`, `load()` and `prefetch()` accept as a source: a URL string, or
 * `{ src, srcset, sizes }`, optionally with `crossOrigin` and `referrerPolicy`.
 * Returns the normalised record, or null when there is nothing to load. A
 * `crossOrigin` or `referrerPolicy` default that is a function is asked with the
 * source's URL: its `src`, or without one its first srcset candidate.
 */
export function toSource(input, defaults) {
	const raw = typeof input === 'string' ? { src: input } : input || {};
	const source = {
		src: raw.src || '',
		srcset: raw.srcset || '',
		sizes: raw.srcset ? raw.sizes || '' : '',
		crossOrigin: pick(raw.crossOrigin, defaults && defaults.crossOrigin, raw),
		referrerPolicy: pick(raw.referrerPolicy, defaults && defaults.referrerPolicy, raw)
	};
	if (!source.src && !source.srcset) return null;
	return source;
}

function pick(own, fallback, raw) {
	if (own !== undefined) return own || null;
	if (typeof fallback === 'function')
		return fallback(raw.src || firstCandidate(raw.srcset)) || null;
	return fallback || null;
}

/**
 * The URL of a srcset's first candidate, read as the browser reads it: the first run of
 * characters up to whitespace, less any commas it ends with. A comma inside a URL is
 * part of it.
 */
function firstCandidate(srcset) {
	const url = (srcset || '').trim().split(/\s+/)[0] || '';
	return url.replace(/,+$/, '');
}

/**
 * The identity of a source. Two sources with the same key are one request: the
 * browser's own image cache is keyed by URL and CORS mode, so the key is too.
 */
export function keyOf(source) {
	const url = source.srcset ? `${source.srcset}|${source.sizes}` : source.src;
	return `${source.crossOrigin || ''}|${source.referrerPolicy || ''}|${url}`;
}

/** A `data:` URL on an element is a placeholder: never the image it waits for. */
export function isPlaceholder(url) {
	return typeof url === 'string' && url.slice(0, 5) === 'data:';
}

/** A source whose URL is `data:` or `blob:` is already in memory: there is no request to order. */
export function isInMemory(source) {
	const url = source.src || source.srcset;
	return url.slice(0, 5) === 'data:' || url.slice(0, 5) === 'blob:';
}

/** True when the element already has a source of its own that is not a placeholder. */
export function hasOwnSource(img) {
	const src = img.getAttribute('src');
	return !!img.getAttribute('srcset') || (!!src && !isPlaceholder(src));
}

/**
 * Points `img` at `source`. Everything that shapes the request goes on before the
 * attribute that starts it: CORS mode, referrer policy and fetch priority first,
 * then `sizes` before `srcset` before `src`.
 */
export function applySource(img, source, priority) {
	setOrRemove(img, 'crossorigin', source.crossOrigin);
	setOrRemove(img, 'referrerpolicy', source.referrerPolicy);
	if (priority) img.setAttribute('fetchpriority', priority);
	if (source.srcset) {
		setOrRemove(img, 'sizes', source.sizes);
		img.setAttribute('srcset', source.srcset);
	}
	if (source.src) img.setAttribute('src', source.src);
}

function setOrRemove(img, name, value) {
	if (value) img.setAttribute(name, value);
	else if (img.hasAttribute(name)) img.removeAttribute(name);
}

/** Stops a request started by `applySource()`. */
export function clearSource(img) {
	img.removeAttribute('srcset');
	img.removeAttribute('src');
}
