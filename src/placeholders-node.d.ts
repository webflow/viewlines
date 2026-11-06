export interface PlaceholderOptions {
	/** Each placeholder's width, in px. 24 by default. */
	width?: number;
	/** A photograph's WebP quality, 0 to 100. 68 by default. */
	quality?: number;
	/** The quality for an image on a flat background, or `'lossless'`. 88 by default. */
	flatQuality?: number | 'lossless';
}

export interface Placeholder {
	/** The placeholder, as a `data:` URL. */
	uri: string;
	/** Whether it was taken for an image on a flat background. */
	flat: boolean;
	/** Its encoded size, in bytes. */
	bytes: number;
}

/**
 * One placeholder: `input` (a file's path, or its bytes) turned the right way up,
 * scaled down to `options.width`, never up, and encoded as WebP by what it shows.
 * An image on a flat background takes `options.flatQuality`, anything else
 * `options.quality`. Needs sharp.
 */
export function placeholderOf(
	input: string | Uint8Array,
	options?: PlaceholderOptions
): Promise<Placeholder>;

/** An image to make a placeholder for. */
export interface PlaceholderImage {
	/** What `placeholders()` will look it up by. */
	key: string;
	/** The URL, or the file's path, to read it from. */
	src: string;
}

export interface ImagesInOptions {
	/** The folder a site's paths start from: for a folder, itself; for a page, its own folder. */
	root?: string;
	/** The placeholders' width, for choosing a page's `srcset` candidate. 24 by default. */
	width?: number;
	/** How many times `width` that candidate must be, at least. 8 by default. */
	scale?: number;
	/** Pages read at once. 8 by default. */
	concurrency?: number;
	/** Hears of each page left out because it couldn't be read. */
	onSkip?: (url: string, reason: string) => void;
}

/**
 * The images to make placeholders for, from image files and folders, image URLs,
 * pages (built `.html` files or URLs, whose managed images it reads), sitemaps
 * (`.xml`) and `.json` lists of URLs or of `{ key, src }`. An image named twice is
 * listed once.
 */
export function imagesIn(
	inputs: string | string[],
	options?: ImagesInOptions
): Promise<PlaceholderImage[]>;

export interface PlaceholdersForOptions extends PlaceholderOptions {
	/** Images made at once. 8 by default. */
	concurrency?: number;
	/** A map made before: an image whose key is in it is kept as it was. */
	previous?: Record<string, string> | null;
}

export interface PlaceholdersMade {
	/** The map's entries, their keys in order. */
	map: Record<string, string>;
	made: number;
	kept: number;
	/** Each image that got no placeholder, and why. */
	failed: { key: string; src: string; reason: string }[];
}

/** Makes a placeholder for each of `images`, keeping those `options.previous` has. */
export function placeholdersFor(
	images: PlaceholderImage[],
	options?: PlaceholdersForOptions
): Promise<PlaceholdersMade>;
