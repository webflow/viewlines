import type { ImageScheduler, Mode, ReleaseOptions } from './index.js';

export interface BindOptions {
	/** `add()`'s `mode` for every element: `'swap'` keeps a placeholder `src` until the image is whole. */
	mode?: Mode;
}

export interface Binding {
	/** Stops watching, and releases every element it handed over. */
	release(options?: ReleaseOptions): void;
}

/**
 * Hands every `<img>` under `root` (the document by default) that has a
 * `data-img-src` or a `data-img-srcset` to `scheduler`, and every one added
 * under it later, until `release()`. The source is `data-img-src`,
 * `data-img-srcset` and `data-img-sizes`; the element's own `crossorigin` and
 * `referrerpolicy` count as its source's. `data-img-priority` (`high`, `low` or
 * `idle`) overrides the observer for an image whose place the layout knows.
 * Changing one of these attributes hands the element over again, and an
 * element taken out of `root` is released.
 */
export function bind(
	scheduler: ImageScheduler,
	root?: Element | Document | null,
	options?: BindOptions
): Binding;
