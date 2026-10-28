import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createImageScheduler } from './scheduler.js';
import { createAction } from './svelte.js';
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

const requested = () => dom.network.requests.map((r) => [r.url, r.priority]);

test('the action hands its element over, and shows it once it is in', async () => {
	const viewline = createAction(images);
	const img = dom.element();
	viewline(img, '/a.jpg');
	assert.equal(img.getAttribute('data-img'), 'pending');
	dom.report(img, true);
	await flush();
	assert.deepEqual(requested(), [['/a.jpg', 'high']]);
	dom.network.respond('/a.jpg');
	await new Promise((resolve) => setTimeout(resolve, 0));
	await flush();
	assert.equal(img.getAttribute('data-img'), 'ready');
});

test('a falsy source holds the element pending until one arrives', async () => {
	const viewline = createAction(images);
	const img = dom.element();
	const action = viewline(img, null);
	await flush();
	assert.equal(img.getAttribute('data-img'), 'pending');
	assert.deepEqual(requested(), []);
	action.update('/later.jpg');
	dom.report(img, false);
	await flush();
	assert.deepEqual(requested(), [['/later.jpg', 'low']]);
});

test('an update with the same source does nothing, and one with a new priority only moves it', async () => {
	const viewline = createAction(images);
	const img = dom.element();
	const action = viewline(img, { src: '/p.jpg' });
	action.update({ src: '/p.jpg' });
	await flush();
	assert.equal(images.stats().images, 1);
	assert.deepEqual(requested(), [], 'still waiting for the observer');
	action.update({ src: '/p.jpg', priority: 'high' });
	await flush();
	assert.deepEqual(requested(), [['/p.jpg', 'high']], 'raised without waiting for the observer');
});

test('a new source replaces the old one, and destroy() releases the element', async () => {
	const viewline = createAction(images);
	const img = dom.element();
	const action = viewline(img, '/one.jpg');
	action.update('/two.jpg');
	dom.report(img, false);
	await flush();
	assert.deepEqual(requested(), [['/two.jpg', 'low']]);
	action.destroy();
	assert.equal(images.stats().images, 0);
});

test('with a scheduler made later, the action waits for it', async () => {
	let made = null;
	const viewline = createAction(() => made);
	const img = dom.element();
	const action = viewline(img, '/wait.jpg');
	assert.equal(img.getAttribute('data-img'), null, 'nothing yet');
	made = images;
	action.update('/wait.jpg');
	assert.equal(img.getAttribute('data-img'), 'pending');
});
