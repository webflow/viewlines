import type { ImageScheduler } from './index.js';

/** A placeholder map's entries: a `data:` URL for each key. */
export type PlaceholderMap = Record<string, string>;

/**
 * The key a placeholder is filed under: its URL's path, without the query or the
 * hash, its percent-encoding undone. A relative URL is read against `base`, the
 * document's by default. Null for something that isn't a URL.
 */
export function keyOf(url: string, base?: string): string | null;

export interface LoadPlaceholdersOptions {
	/** ms to wait before resolving with null; the request carries on. 300 by default, `Infinity` to wait. */
	timeout?: number;
}

/**
 * Fetches a map that `viewlines placeholders` wrote, once per URL. Resolves with
 * its entries, or with null: on Save-Data or a 2G link, when it can't be had, and
 * once `options.timeout` ms have passed.
 */
export function loadPlaceholders(
	url: string,
	options?: LoadPlaceholdersOptions
): Promise<PlaceholderMap | null>;

export interface PlaceholdersOptions {
	/** Files a URL as the map was written: `keyOf()` by default. */
	key?: (url: string) => string | null;
	/** The scheduler: an image it holds already is left without one, as it shows at once. */
	images?: ImageScheduler;
}

/**
 * Gives each `<img>` under `root` that has a `data-img-src` or a `data-img-srcset`
 * its placeholder from `map`, as its `src`, so `add()`'s `'auto'` mode swaps the
 * image in over it. Call it before `bind()` or `add()` takes the element. An image
 * is filed under its `data-img-src`, or else its `data-img-srcset`'s first URL. One
 * with a `src` already, or marked `data-img-placeholder="none"`, is left as it is.
 * Returns how many it gave a placeholder.
 */
export function placeholders(
	root: ParentNode | null | undefined,
	map: PlaceholderMap | null | undefined,
	options?: PlaceholdersOptions
): number;
