import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createImageScheduler } from './scheduler.js';
import { bind } from './dom.js';
import { keyOf, loadPlaceholders, placeholders } from './placeholders.js';
import { installDom, flush } from './fakes.js';

const A = 'data:image/webp;base64,AAAA';
const B = 'data:image/webp;base64,BBBB';

test('keyOf() files a URL under its path, without its query or hash, decoded', () => {
	assert.equal(keyOf('/photos/a%20b.jpg?w=800#top'), '/photos/a b.jpg');
	assert.equal(keyOf('https://cdn.example.com/site/a.jpg?width=100'), '/site/a.jpg');
	assert.equal(keyOf('img/a.jpg', 'https://example.com/blog/post'), '/blog/img/a.jpg');
	assert.equal(keyOf('/a%E0%A4.jpg'), '/a%E0%A4.jpg', 'encoding it can’t undo is kept');
	assert.equal(keyOf('http://[nope'), null);
});

/** A bare element, as placeholders() reads one. */
function img(attributes) {
	const attrs = new Map(Object.entries(attributes));
	return {
		getAttribute: (name) => (attrs.has(name) ? attrs.get(name) : null),
		hasAttribute: (name) => attrs.has(name),
		setAttribute: (name, value) => attrs.set(name, String(value)),
		matches: (selector) =>
			selector.split(',').some((part) => attrs.has(/\[([\w-]+)\]/.exec(part)[1]))
	};
}
const root = (...imgs) => ({
	querySelectorAll: (selector) => imgs.filter((i) => i.matches(selector))
});

test('placeholders() gives each managed image without a src its placeholder', () => {
	const plain = img({ 'data-img-src': '/a.jpg?w=800' });
	const responsive = img({ 'data-img-srcset': '/b-400.jpg 400w, /b-800.jpg 800w' });
	assert.equal(placeholders(root(plain, responsive), { '/a.jpg': A, '/b-400.jpg': B }), 2);
	assert.equal(plain.getAttribute('src'), A);
	assert.equal(responsive.getAttribute('src'), B, 'filed under the srcset’s first URL');
});

test('a srcset’s first URL can hold commas, and one ending it means no descriptor', () => {
	const commas = img({
		'data-img-srcset':
			'https://res.example.com/w_400,h_300/a.jpg 400w, https://res.example.com/w_800,h_600/a.jpg 800w'
	});
	const bare = img({ 'data-img-srcset': '/c.jpg, /c-2x.jpg 2x' });
	placeholders(root(commas, bare), { '/w_400,h_300/a.jpg': A, '/c.jpg': B });
	assert.equal(commas.getAttribute('src'), A);
	assert.equal(bare.getAttribute('src'), B);
});

test('an image is left as it is: a src of its own, opted out, not in the map, or not a data: URL', () => {
	const own = img({ 'data-img-src': '/a.jpg', src: '/hero.jpg' });
	const out = img({ 'data-img-src': '/a.jpg', 'data-img-placeholder': 'none' });
	const missing = img({ 'data-img-src': '/z.jpg' });
	const remote = img({ 'data-img-src': '/r.jpg' });
	const page = root(own, out, missing, remote);
	assert.equal(placeholders(page, { '/a.jpg': A, '/r.jpg': 'https://example.com/r.jpg' }), 0);
	assert.equal(own.getAttribute('src'), '/hero.jpg');
	assert.equal(out.hasAttribute('src'), false);
	assert.equal(missing.hasAttribute('src'), false);
	assert.equal(remote.hasAttribute('src'), false);
	assert.equal(placeholders(page, null), 0);
	assert.equal(placeholders(null, { '/a.jpg': A }), 0);
});

test('an image the scheduler holds already gets none, and a key of the site’s own files it', () => {
	const held = img({ 'data-img-src': '/held.jpg' });
	const named = img({ 'data-img-src': 'https://cdn.example.com/x/y/name.jpg' });
	const images = { isLoaded: (source) => source.src === '/held.jpg' };
	const key = (url) => url.split('/').pop();
	assert.equal(
		placeholders(root(held, named), { 'held.jpg': A, 'name.jpg': B }, { images, key }),
		1
	);
	assert.equal(held.hasAttribute('src'), false);
	assert.equal(named.getAttribute('src'), B);
});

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

test('given before bind(), a placeholder stays on its image until the image is whole', async () => {
	const page = dom.tree();
	const one = dom.loose();
	one.setAttribute('data-img-src', '/a.jpg');
	page.append(one);
	await flush();
	assert.equal(placeholders(page, { '/a.jpg': A }), 1);
	bind(images, page);
	dom.report(one, true);
	await flush();
	assert.equal(one.getAttribute('data-img'), 'loading');
	assert.equal(one.getAttribute('src'), A, 'swapped, not loaded in place');
	dom.network.respond('/a.jpg');
	await flush();
	await flush();
	assert.equal(one.getAttribute('src'), '/a.jpg');
	assert.equal(one.getAttribute('data-img'), 'ready');
});

/** fetch, answering each URL from `routes`, and counting the calls. */
function serve(routes) {
	const saved = globalThis.fetch;
	const calls = [];
	globalThis.fetch = async (url, init) => {
		calls.push([url, init && init.priority]);
		const route = routes[url];
		if (route instanceof Error) throw route;
		if (typeof route === 'function') return route();
		return route === undefined ? new Response('', { status: 404 }) : Response.json(route);
	};
	return { calls, restore: () => (globalThis.fetch = saved) };
}

test('loadPlaceholders() fetches a map once, at high priority, and resolves with its entries', async () => {
	const server = serve({ '/one.json': { v: 1, m: { '/a.jpg': A } } });
	assert.deepEqual(await loadPlaceholders('/one.json'), { '/a.jpg': A });
	assert.deepEqual(await loadPlaceholders('/one.json'), { '/a.jpg': A });
	assert.deepEqual(server.calls, [['/one.json', 'high']]);
	server.restore();
});

test('loadPlaceholders() resolves with null for a map it can’t have, or of another version', async () => {
	const server = serve({ '/old.json': { v: 2, m: {} }, '/down.json': new TypeError('offline') });
	assert.equal(await loadPlaceholders('/old.json'), null);
	assert.equal(await loadPlaceholders('/gone.json'), null);
	assert.equal(await loadPlaceholders('/down.json'), null);
	server.restore();
});

test('a map that comes late resolves with null, and a later call has it', async () => {
	let arrive;
	const server = serve({
		'/late.json': () =>
			new Promise(
				(resolve) => (arrive = () => resolve(Response.json({ v: 1, m: { '/a.jpg': A } })))
			)
	});
	assert.equal(await loadPlaceholders('/late.json', { timeout: 5 }), null);
	const later = loadPlaceholders('/late.json', { timeout: Infinity });
	arrive();
	assert.deepEqual(await later, { '/a.jpg': A });
	assert.equal(server.calls.length, 1);
	server.restore();
});

test('on Save-Data or a 2G link, loadPlaceholders() asks for nothing', async () => {
	const server = serve({ '/saving.json': { v: 1, m: { '/a.jpg': A } } });
	for (const connection of [{ saveData: true }, { effectiveType: 'slow-2g' }]) {
		Object.defineProperty(globalThis.navigator, 'connection', {
			value: connection,
			configurable: true
		});
		assert.equal(await loadPlaceholders('/saving.json'), null);
	}
	delete globalThis.navigator.connection;
	assert.deepEqual(server.calls, []);
	server.restore();
});
