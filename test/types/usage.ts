// Compiled by `pnpm check` against the package's own exports, as a user's code imports them.
import { createImageScheduler } from 'viewlines';
import type { ImageHandle, ImageScheduler, Settled, State } from 'viewlines';
import { bind } from 'viewlines/dom';
import { createAction } from 'viewlines/svelte';
import { bitmapOf, loadBitmap, onePerFrame } from 'viewlines/gl';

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
