import type { AddOptions, ImageScheduler, Source } from './index.js';

/** What `use:viewline` takes: a source, with `add()`'s options in the same object if wanted. */
export type ViewlineParameter =
	| Source
	| (Exclude<Source, string> & Pick<AddOptions, 'priority' | 'mode' | 'root'>)
	| null
	| undefined
	| false
	| '';

export interface ViewlineAction {
	(
		node: HTMLImageElement,
		parameter?: ViewlineParameter
	): {
		update(parameter?: ViewlineParameter): void;
		destroy(): void;
	};
}

/**
 * Makes a Svelte action that hands an `<img>` to `scheduler`:
 * `use:viewline={source}`, for Svelte 4 and 5. A falsy source holds the
 * element `pending` until one arrives. A new source replaces the old one; a
 * change of `priority` alone raises or lowers the element. Unmounting releases
 * it. `scheduler` may be a function that returns it, so that it is made in the
 * browser only; while it returns nothing, the action does nothing.
 */
export function createAction(
	scheduler: ImageScheduler | (() => ImageScheduler | null | undefined)
): ViewlineAction;
