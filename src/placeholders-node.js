import { readFile, readdir, stat } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { keyOf } from './placeholders.js';

const IMAGE = /\.(avif|gif|jpe?g|png|tiff?|webp)$/i;

// A border is flat when this share of it is within this much, per channel, of its median:
// a subject may run off an edge (a model's shoulder, a crop) and leave the rest one colour.
const FLAT_SHARE = 0.9;
const FLAT_TOLERANCE = 6;

// No placeholder needs to be longer than this, in base64. A flat encode that is goes the
// photograph's way instead: something on a plain field that isn't, mostly.
const LONGEST = 3000;

const settings = (options = {}) => ({
	width: options.width ?? 24,
	quality: options.quality ?? 68,
	flatQuality: options.flatQuality ?? 88,
	scale: options.scale ?? 8,
	concurrency: options.concurrency ?? 8
});

let sharpModule = null;

async function loadSharp() {
	try {
		sharpModule ??= (await import('sharp')).default;
		return sharpModule;
	} catch {
		throw new Error(
			'viewlines encodes placeholders with sharp: install it beside viewlines (npm install --save-dev sharp)'
		);
	}
}

/**
 * One placeholder: `input` (a file's path, or its bytes) turned the right way up, scaled down to
 * `options.width` px (24) with Mitchell's kernel, never up, and encoded as WebP by what it
 * shows. An image on a flat background, its border all but one colour (a product shot on white),
 * is encoded at `options.flatQuality` (88, or `'lossless'`): lower, WebP blotches the plain
 * field. Anything else, a photograph, is encoded at `options.quality` (68). Resolves with
 * `{ uri, flat, bytes }`: the `data:` URL, whether it was taken for flat, and its size. Needs
 * sharp.
 */
export async function placeholderOf(input, options) {
	const o = settings(options);
	const sharp = await loadSharp();
	const source = typeof input === 'string' ? await readFile(input) : input;
	// Mitchell, as Lanczos rings a bright halo round a dark subject at these ratios.
	const small = sharp(source)
		.rotate()
		.resize({ width: o.width, kernel: 'mitchell', withoutEnlargement: true });
	const { data, info } = await small.clone().raw().toBuffer({ resolveWithObject: true });
	const flat = isFlat(data, info);
	const webp = (settings) =>
		small
			.clone()
			.webp({ effort: 6, ...settings })
			.toBuffer();
	const plain = { quality: o.quality };
	let encoded = await webp(
		!flat ? plain : o.flatQuality === 'lossless' ? { lossless: true } : { quality: o.flatQuality }
	);
	if (flat && Math.ceil(encoded.length / 3) * 4 > LONGEST) encoded = await webp(plain);
	return {
		uri: `data:image/webp;base64,${encoded.toString('base64')}`,
		flat,
		bytes: encoded.length
	};
}

/** Whether the ring of pixels round the edge is, all but a few, one colour. */
function isFlat(data, { width, height, channels }) {
	const colors = channels >= 3 ? 3 : 1;
	const ring = [];
	const at = (x, y) => (y * width + x) * channels;
	for (let x = 0; x < width; x++) ring.push(at(x, 0), at(x, height - 1));
	for (let y = 1; y < height - 1; y++) ring.push(at(0, y), at(width - 1, y));
	if (!ring.length) return false;
	// The median, not the mean, which a subject running off one edge pulls away from the rest.
	const median = [];
	for (let c = 0; c < colors; c++) {
		const values = ring.map((i) => data[i + c]).sort((a, b) => a - b);
		median.push(values[values.length >> 1]);
	}
	let near = 0;
	for (const i of ring) {
		let within = true;
		for (let c = 0; c < colors; c++) within &&= Math.abs(data[i + c] - median[c]) <= FLAT_TOLERANCE;
		if (within) near++;
	}
	return near / ring.length >= FLAT_SHARE;
}

/**
 * The images to make placeholders for, from `inputs`, each `{ key, src }`: `src` the URL or the
 * file's path to read it from, and `key` what `placeholders()` will look it up by. An input is:
 *
 * - an image file, or a folder of them, each filed under its path from `options.root` (the
 *   folder itself, or the working directory for a file), as the site serves it: `public` with
 *   `photos/1.jpg` in it gives `/photos/1.jpg`;
 * - an image's URL, filed under its path;
 * - a page, a built `.html` file or a URL, whose managed images (those with a `data-img-src` or
 *   a `data-img-srcset`) it reads, each filed under the URL `placeholders()` looks it up by, and
 *   read from its smallest `srcset` candidate at least `options.scale` (8) times
 *   `options.width` (24) wide, or else its `src`. A built page's root-relative URLs are files
 *   under `options.root` (the page's folder by default);
 * - a sitemap, a URL or a file ending `.xml`, whose pages it reads, `options.concurrency` (8) at
 *   a time;
 * - a `.json` file listing URLs, or `{ key, src }`.
 *
 * An image named twice is listed once. A page it can't read is left out, and handed to
 * `options.onSkip(url, reason)`.
 */
export async function imagesIn(inputs, options) {
	const o = { ...settings(options), root: options?.root ?? null };
	const found = new Map();
	const list = (key, src) => key && src && !found.has(key) && found.set(key, { key, src });
	const pages = [];

	for (const input of [].concat(inputs)) {
		if (/^https?:\/\//i.test(input)) {
			const { pathname } = new URL(input);
			if (/\.xml$/i.test(pathname)) pages.push(...(await sitemap(await text(input))));
			else if (IMAGE.test(pathname)) list(keyOf(input), input);
			else pages.push(input);
			continue;
		}
		const path = resolve(input);
		const info = await stat(path);
		if (info.isDirectory()) {
			const root = o.root ? resolve(o.root) : path;
			for (const file of await filesIn(path)) if (IMAGE.test(file)) list(fileKey(root, file), file);
		} else if (/\.html?$/i.test(path)) {
			for (const image of imagesOfPage(await readFile(path, 'utf8'), localPage(path, o), o))
				list(image.key, image.src);
		} else if (/\.xml$/i.test(path)) {
			pages.push(...(await sitemap(await readFile(path, 'utf8'))));
		} else if (/\.json$/i.test(path)) {
			for (const item of JSON.parse(await readFile(path, 'utf8'))) {
				if (typeof item === 'string') list(keyOf(item), item);
				else if (item?.key && item.src)
					list(
						item.key,
						/^https?:\/\//i.test(item.src) ? item.src : resolve(dirname(path), item.src)
					);
			}
		} else if (IMAGE.test(path)) {
			list(fileKey(o.root ? resolve(o.root) : process.cwd(), path), path);
		}
	}

	const read = await pool(pages, o.concurrency, async (url) => {
		try {
			return imagesOfPage(await text(url), remotePage(url), o);
		} catch (error) {
			options?.onSkip?.(url, error.message);
			return [];
		}
	});
	for (const images of read) for (const image of images) list(image.key, image.src);
	return [...found.values()];
}

const fileKey = (root, file) => `/${relative(root, file).split(sep).join('/')}`;

/** A built page: its URL as the site serves it, and where its root-relative URLs are. */
function localPage(path, o) {
	const root = o.root ? resolve(o.root) : dirname(path);
	const base = new URL(relative(root, path).split(sep).join('/'), 'http://localhost/');
	return {
		base,
		source: (url) => {
			const at = new URL(url, base);
			return at.origin === base.origin ? join(root, decodeURIComponent(at.pathname)) : at.href;
		}
	};
}

function remotePage(url) {
	const base = new URL(url);
	return { base, source: (src) => new URL(src, base).href };
}

/** A page's managed images, each filed as `placeholders()` will look it up. */
function imagesOfPage(html, page, o) {
	const images = [];
	for (const [tag] of html.matchAll(/<img\b[^>]*>/gi)) {
		const a = attributesOf(tag);
		const src = a['data-img-src'] || '';
		const candidates = parseSrcset(a['data-img-srcset'] || '');
		const url = src || candidates[0]?.url;
		if (!url) continue;
		const wanted = o.width * o.scale;
		const sized = candidates.filter((c) => c.width).sort((x, y) => x.width - y.width);
		const best = sized.find((c) => c.width >= wanted) || sized.at(-1);
		images.push({ key: keyOf(url, page.base.href), src: page.source(best ? best.url : url) });
	}
	return images;
}

function attributesOf(tag) {
	const attributes = {};
	const pairs = tag
		.slice(4)
		.matchAll(/([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g);
	for (const [, name, double, single, bare] of pairs)
		attributes[name.toLowerCase()] = unescape(double ?? single ?? bare ?? '');
	return attributes;
}

const ENTITIES = { amp: '&', quot: '"', '#39': "'", apos: "'", lt: '<', gt: '>' };
const unescape = (value) =>
	value.replace(/&(amp|quot|#39|apos|lt|gt);/g, (_, name) => ENTITIES[name]);

/**
 * A srcset's candidates, as a browser reads them: a URL runs to whitespace (it can hold commas,
 * as a Cloudinary one does), a comma ending it means no descriptor, and descriptors run to the
 * next comma.
 */
function parseSrcset(srcset) {
	const candidates = [];
	let i = 0;
	while (i < srcset.length) {
		while (i < srcset.length && /[\s,]/.test(srcset[i])) i++;
		let start = i;
		while (i < srcset.length && !/\s/.test(srcset[i])) i++;
		let url = srcset.slice(start, i);
		let descriptor = '';
		if (url.endsWith(',')) url = url.replace(/,+$/, '');
		else {
			start = i;
			while (i < srcset.length && srcset[i] !== ',') i++;
			descriptor = srcset.slice(start, i).trim();
		}
		if (url)
			candidates.push({ url, width: /^\d+w$/.test(descriptor) ? parseInt(descriptor, 10) : 0 });
	}
	return candidates;
}

/** A sitemap's pages, and those of the sitemaps an index lists. */
async function sitemap(xml) {
	const locations = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map(([, url]) =>
		unescape(url)
	);
	if (!/<sitemapindex\b/.test(xml)) return locations;
	const nested = await Promise.all(locations.map(async (url) => sitemap(await text(url))));
	return nested.flat();
}

async function text(url) {
	const response = await fetch(url);
	if (!response.ok) throw new Error(`${url} answered ${response.status}`);
	return response.text();
}

async function filesIn(folder) {
	const files = [];
	for (const entry of await readdir(folder, { withFileTypes: true })) {
		if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
		const path = join(folder, entry.name);
		if (entry.isDirectory()) files.push(...(await filesIn(path)));
		else files.push(path);
	}
	return files.sort();
}

/**
 * Makes a placeholder for each of `images` (as `imagesIn()` gives them), `options.concurrency`
 * (8) at a time, with `placeholderOf()`'s options. One whose key is in `options.previous` (a map
 * made before) is kept as it was. Resolves with `{ map, made, kept, failed }`: the map, its keys
 * in order; how many were made and kept; and each image that got none, with why. An image that
 * gets none shows as it would with no map at all.
 */
export async function placeholdersFor(images, options) {
	const o = settings(options);
	const previous = options?.previous ?? {};
	const entries = new Map();
	const failed = [];
	let made = 0;
	let kept = 0;
	await pool(images, o.concurrency, async ({ key, src }) => {
		if (typeof previous[key] === 'string') {
			entries.set(key, previous[key]);
			kept++;
			return;
		}
		try {
			const bytes = /^https?:\/\//i.test(src) ? await download(src) : await readFile(src);
			entries.set(key, (await placeholderOf(bytes, options)).uri);
			made++;
		} catch (error) {
			failed.push({ key, src, reason: error.message });
		}
	});
	const map = {};
	for (const key of [...entries.keys()].sort()) map[key] = entries.get(key);
	failed.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
	return { map, made, kept, failed };
}

async function download(url) {
	const response = await fetch(url, { headers: { accept: 'image/avif,image/webp,image/*,*/*' } });
	if (!response.ok) throw new Error(`answered ${response.status}`);
	const type = response.headers.get('content-type') || '';
	if (type && !type.startsWith('image/')) throw new Error(`is ${type.split(';')[0]}, not an image`);
	return Buffer.from(await response.arrayBuffer());
}

/** Runs `work` over `items`, `limit` at a time, and resolves with the results in order. */
async function pool(items, limit, work) {
	const results = new Array(items.length);
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const index = next++;
			results[index] = await work(items[index], index);
		}
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
	return results;
}
