// Server-side rendering imports a page's modules with no browser to hand. Nothing here may touch
// window, document, IntersectionObserver or Image at import, or on making a scheduler.
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('every entry imports, and a scheduler is made and destroyed, with no DOM at all', async () => {
	assert.equal(typeof globalThis.document, 'undefined');
	assert.equal(typeof globalThis.IntersectionObserver, 'undefined');
	const { createImageScheduler } = await import('../src/index.js');
	await import('../src/dom.js');
	await import('../src/svelte.js');
	await import('../src/gl.js');
	await import('../src/placeholders.js');
	const images = createImageScheduler();
	assert.deepEqual(images.stats(), {
		queued: 0,
		loading: 0,
		background: 4,
		paused: false,
		images: 0
	});
	await images.idle();
	images.destroy();
});
