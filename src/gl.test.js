import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createImageScheduler } from './scheduler.js';
import { bitmapOf, onePerFrame, loadBitmap } from './gl.js';
import { installDom, flush } from './fakes.js';

let dom;
let made;
let frames;
let ignoreResize;

beforeEach(() => {
	dom = installDom();
	made = [];
	frames = [];
	ignoreResize = false;
	globalThis.createImageBitmap = async (source, init) => {
		const resized = !ignoreResize && init && init.resizeWidth;
		const bitmap = {
			source: source,
			init: init,
			width: resized ? init.resizeWidth : source.naturalWidth || source.width,
			height: resized ? init.resizeHeight : source.naturalHeight || source.height,
			closed: false,
			close() {
				bitmap.closed = true;
			}
		};
		made.push(bitmap);
		return bitmap;
	};
	globalThis.requestAnimationFrame = (fn) => frames.push(fn);
	globalThis.OffscreenCanvas = class {
		constructor(width, height) {
			this.width = width;
			this.height = height;
			this.drawn = [];
		}
		getContext() {
			return { drawImage: (...args) => this.drawn.push(args) };
		}
	};
});

afterEach(() => {
	delete globalThis.createImageBitmap;
	delete globalThis.requestAnimationFrame;
	delete globalThis.OffscreenCanvas;
	dom.restore();
});

const image = (width, height) => ({ naturalWidth: width, naturalHeight: height });
const frame = async () => {
	await flush();
	frames.splice(0).forEach((fn) => fn(0));
	await flush();
};

test('bitmapOf() premultiplies, keeps the orientation and scales down to the width asked for', async () => {
	const big = await bitmapOf(image(2400, 1600), { width: 1200 });
	assert.deepEqual(big.init, {
		premultiplyAlpha: 'premultiply',
		imageOrientation: 'from-image',
		resizeWidth: 1200,
		resizeHeight: 800,
		resizeQuality: 'high'
	});
	const small = await bitmapOf(image(600, 400), { width: 1200, premultiply: false, flipY: true });
	assert.deepEqual(
		small.init,
		{ premultiplyAlpha: 'none', imageOrientation: 'flipY' },
		'never scaled up'
	);
});

test('where the resize is ignored, bitmapOf() draws the image down itself', async () => {
	ignoreResize = true;
	const bitmap = await bitmapOf(image(2400, 1600), { width: 1200 });
	assert.equal(made.length, 2);
	assert.equal(made[0].closed, true, 'the full-size bitmap is let go');
	assert.equal(bitmap.width, 1200);
	assert.equal(bitmap.height, 800);
	assert.equal(bitmap.source.drawn.length, 1);
});

test('onePerFrame() runs its tasks one frame each, in order', async () => {
	const schedule = onePerFrame();
	const ran = [];
	const a = schedule(() => ran.push('a'));
	const b = schedule(() => {
		ran.push('b');
		return 'b done';
	});
	await flush();
	assert.deepEqual(ran, []);
	await frame();
	assert.deepEqual(ran, ['a']);
	await frame();
	assert.deepEqual(ran, ['a', 'b']);
	assert.equal(await a, 1);
	assert.equal(await b, 'b done');
});

test('a failed task does not hold up the next', async () => {
	const schedule = onePerFrame();
	const failing = schedule(() => {
		throw new Error('lost context');
	});
	const next = schedule(() => 'next');
	await frame();
	await assert.rejects(failing, /lost context/);
	await frame();
	assert.equal(await next, 'next');
});

test('loadBitmap() loads through the scheduler, in its CORS mode, then lets go of its copy', async () => {
	const images = createImageScheduler({ crossOrigin: 'anonymous' });
	const texture = loadBitmap(images, '/texture.jpg', { width: 64 });
	await flush();
	assert.deepEqual(
		dom.network.requests.map((r) => [r.url, r.mode, r.priority]),
		[['/texture.jpg', 'anonymous', 'high']]
	);
	dom.network.respond('/texture.jpg');
	const bitmap = await texture.ready;
	assert.equal(bitmap.width, 64);
	await flush();
	assert.equal(images.isLoaded('/texture.jpg'), true);
	images.destroy();
});

test('loadBitmap() can be paced, one bitmap a frame', async () => {
	const images = createImageScheduler();
	const pace = onePerFrame();
	const texture = loadBitmap(images, '/paced.jpg', { pace: pace });
	await flush();
	dom.network.respond('/paced.jpg');
	await flush();
	assert.equal(made.length, 0, 'waiting for its frame');
	await frame();
	await texture.ready;
	assert.equal(made.length, 1);
	images.destroy();
});
