import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createImageScheduler } from './scheduler.js';
import { bind } from './dom.js';
import { installDom, flush } from './fakes.js';

let dom;
let images;

beforeEach(() => {
	dom = installDom();
	images = createImageScheduler();
});

afterEach(() => {
	images.destroy();
	dom.restore();
});

const marked = (attrs) => {
	const img = dom.loose();
	Object.keys(attrs).forEach((name) => img.setAttribute(name, attrs[name]));
	return img;
};
const requested = () => dom.network.requests.map((r) => [r.url, r.priority]);

test('bind() hands over every marked image under its root, and leaves the rest alone', async () => {
	const page = dom.tree();
	const a = marked({ 'data-img-src': '/a.jpg' });
	const b = marked({
		'data-img-srcset': '/b-400.jpg 400w, /b-800.jpg 800w',
		'data-img-sizes': '50vw'
	});
	const plain = marked({ src: '/plain.jpg' });
	page.append(a, b, plain);
	await flush();
	bind(images, page);
	assert.equal(a.getAttribute('data-img'), 'pending');
	assert.equal(b.getAttribute('data-img'), 'pending');
	assert.equal(plain.getAttribute('data-img'), null);
	dom.report(a, true);
	dom.report(b, true);
	await flush();
	assert.equal(b.getAttribute('sizes'), '50vw');
	assert.equal(b.getAttribute('srcset'), '/b-400.jpg 400w, /b-800.jpg 800w');
	assert.equal(images.stats().images, 2);
});

test('images added later are handed over too, and a priority in the markup needs no observer', async () => {
	const page = dom.tree();
	bind(images, page);
	const late = marked({ 'data-img-src': '/late.jpg', 'data-img-priority': 'high' });
	page.append(late);
	await flush();
	await flush();
	assert.deepEqual(requested(), [['/late.jpg', 'high']]);
});

test('changing the markup hands the element over again; a new priority alone just moves it', async () => {
	const page = dom.tree();
	const img = marked({ 'data-img-src': '/first.jpg' });
	page.append(img);
	bind(images, page);
	dom.report(img, false);
	await flush();
	assert.deepEqual(requested(), [['/first.jpg', 'low']]);
	img.setAttribute('data-img-src', '/second.jpg');
	await flush();
	dom.report(img, false);
	await flush();
	assert.deepEqual(
		requested().map((r) => r[0]),
		['/first.jpg', '/second.jpg']
	);
	const before = images.stats().images;
	img.setAttribute('data-img-priority', 'idle');
	await flush();
	assert.equal(images.stats().images, before, 'the same element, not a new one');
});

test('an element taken out is released, and release() lets go of the rest and stops watching', async () => {
	const page = dom.tree();
	const a = marked({ 'data-img-src': '/a.jpg' });
	const b = marked({ 'data-img-src': '/b.jpg' });
	page.append(a, b);
	const bound = bind(images, page);
	assert.equal(images.stats().images, 2);
	page.remove(a);
	await flush();
	assert.equal(images.stats().images, 1);
	bound.release();
	assert.equal(images.stats().images, 0);
	page.append(marked({ 'data-img-src': '/after.jpg' }));
	await flush();
	assert.equal(images.stats().images, 0, 'no longer watching');
});

test('bind() swaps when asked: an element keeps its placeholder until its image is whole', async () => {
	const page = dom.tree();
	const placeholder = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
	const img = marked({ src: placeholder, 'data-img-src': '/whole.jpg' });
	page.append(img);
	await flush();
	bind(images, page, { mode: 'swap' });
	dom.report(img, true);
	await flush();
	assert.equal(img.getAttribute('src'), placeholder);
});
