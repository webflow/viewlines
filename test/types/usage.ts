// Compiled by `pnpm check` against the package's own exports, as a user's code imports them.
import { createImageScheduler } from '@webflow/viewlines';
import type { ImageHandle, ImageScheduler, Settled, State } from '@webflow/viewlines';
import { bind } from '@webflow/viewlines/dom';
import { createAction } from '@webflow/viewlines/svelte';
import { bitmapOf, loadBitmap, onePerFrame } from '@webflow/viewlines/gl';
import { keyOf, loadPlaceholders, placeholders } from '@webflow/viewlines/placeholders';
import type { PlaceholderMap } from '@webflow/viewlines/placeholders';
import { imagesIn, placeholderOf, placeholdersFor } from '@webflow/viewlines/placeholders/node';
import type { PlaceholderImage } from '@webflow/viewlines/placeholders/node';

const images: ImageScheduler = createImageScheduler({
	background: 'auto',
	crossOrigin: (url) =>
		new URL(url, 'https://example.com').host === 'cdn.example.com' ? 'anonymous' : null,
	retries: 2,
	onState(img: HTMLImageElement, state: State) {
		img.classList.toggle('is-loaded', state === 'ready');
	}
});

declare const img: HTMLImageElement;
declare const view: HTMLElement;

const handle: ImageHandle = images.add(img, {
	src: '/a.jpg',
	srcset: '/a-800.jpg 800w',
	sizes: '50vw'
});
handle.setPriority('high');
handle.ready.then((el: HTMLImageElement) => el.decode());
handle.release({ abort: true });
images.add(img, null);
images.showing(view);
images.release(view, { abort: true });
const prefetched = images.prefetch(['/b.jpg', '/c.jpg'], { priority: 'idle' });
prefetched.release();
const batch = images.load('/d.jpg', { decode: true });
batch.all.then((results: Settled[]) =>
	results.forEach((r) => (r.ok ? r.img.width : r.error.message))
);
images.idle('soon').then(() => images.stats().queued);
const resume: () => void = images.pause();
resume();
images
	.setSource(img, '/poster.jpg', { crossOrigin: 'anonymous' })
	.then((el: HTMLImageElement) => el.naturalWidth);

const binding = bind(images, document.body, { mode: 'swap' });
binding.release();

const viewline = createAction(() => images);
const action = viewline(img, { src: '/e.jpg', priority: 'low' });
action.update(null);
action.destroy();

const pace = onePerFrame();
const texture = loadBitmap(images, '/f.jpg', { width: 1024, pace });
texture.ready.then((bitmap: ImageBitmap) => bitmap.close());
bitmapOf(img, { width: 512, flipY: true }).then((bitmap) => bitmap.width);

// @ts-expect-error: a priority is one of four words
images.add(img, '/g.jpg', { priority: 'urgent' });

loadPlaceholders('/placeholders.json', { timeout: 300 }).then((map: PlaceholderMap | null) => {
	const given: number = placeholders(document, map, { images, key: (url) => keyOf(url) });
	return given;
});

imagesIn(['public', 'https://example.com/sitemap.xml'], {
	root: 'public',
	onSkip: (url: string, reason: string) => console.warn(url, reason)
})
	.then((found: PlaceholderImage[]) =>
		placeholdersFor(found, { width: 24, flatQuality: 'lossless', previous: null })
	)
	.then(({ map, made, kept, failed }) => made + kept + failed.length + Object.keys(map).length);
placeholderOf(new Uint8Array(0), { quality: 68 }).then((placeholder) => placeholder.uri);

// @ts-expect-error: a flat image's quality is a number, or lossless
placeholderOf('photo.jpg', { flatQuality: 'high' });
