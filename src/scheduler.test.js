import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createImageScheduler } from './scheduler.js';
import { installDom, shownParent, flush } from './fakes.js';

let dom;
let made = [];

beforeEach(() => {
	dom = installDom();
});

afterEach(() => {
	made.forEach((s) => s.destroy());
	made = [];
	dom.restore();
});

const make = (options) => {
	const s = createImageScheduler(options);
	made.push(s);
	return s;
};
const requested = () => dom.network.requests.map((r) => r.url);
const requestedWith = () => dom.network.requests.map((r) => [r.url, r.priority]);

/* --- Ordering and measurement --- */

test('holds every request until the observer has measured it, then sends on-screen ones at once', async () => {
	const images = make({ background: 2 });
	const imgs = [0, 1, 2, 3, 4, 5].map(() => dom.element());
	imgs.forEach((img, i) => images.add(img, `/img/${i}.jpg`));
	await flush();
	assert.deepEqual(requested(), []);
	imgs.forEach((img, i) => dom.report(img, i < 3));
	await flush();
	assert.deepEqual(requestedWith(), [
		['/img/0.jpg', 'high'],
		['/img/1.jpg', 'high'],
		['/img/2.jpg', 'high']
	]);
	dom.network.respond('/img/0.jpg');
	dom.network.respond('/img/1.jpg');
	await flush();
	assert.deepEqual(requestedWith().slice(3), [['/img/3.jpg', 'low']]);
});

test('a whole first report is read before anything starts: on-screen images last in the DOM still go first', async () => {
	// A restored scroll position (Back or Forward): the report lists every image in DOM
	// order, and the four on screen come last.
	const images = make({ background: 4 });
	const imgs = Array.from({ length: 12 }, () => dom.element());
	imgs.forEach((img, i) => images.add(img, `/dom/${i}.jpg`));
	dom.reportAll(imgs.map((img, i) => [img, i >= 8]));
	await flush();
	assert.deepEqual(requestedWith(), [
		['/dom/8.jpg', 'high'],
		['/dom/9.jpg', 'high'],
		['/dom/10.jpg', 'high'],
		['/dom/11.jpg', 'high']
	]);
});

test('with background slots to spare, off-screen images still start after the on-screen ones', async () => {
	const images = make({ background: 4 });
	const imgs = Array.from({ length: 8 }, () => dom.element());
	imgs.forEach((img, i) => images.add(img, `/late/${i}.jpg`));
	dom.reportAll(imgs.map((img, i) => [img, i >= 6]));
	await flush();
	assert.deepEqual(requestedWith(), [
		['/late/6.jpg', 'high'],
		['/late/7.jpg', 'high'],
		['/late/0.jpg', 'low'],
		['/late/1.jpg', 'low']
	]);
});

test('off-screen images all load in the background, in the order they were added', async () => {
	const images = make({ background: 1 });
	const imgs = [0, 1, 2].map(() => dom.element());
	imgs.forEach((img, i) => images.add(img, `/bg/${i}.jpg`));
	imgs.forEach((img) => dom.report(img, false));
	for (let i = 0; i < 3; i++) {
		await flush();
		dom.network.respond(`/bg/${i}.jpg`);
	}
	await flush();
	assert.deepEqual(requested(), ['/bg/0.jpg', '/bg/1.jpg', '/bg/2.jpg']);
	assert.ok(imgs.every((img) => img.getAttribute('data-img') === 'ready'));
});

test('a bump before the first report is remembered, and outranks a hidden parent', async () => {
	const images = make({ background: 1 });
	const hidden = shownParent(false);
	const imgs = [dom.element(null, hidden), dom.element(null, hidden)];
	imgs.forEach((img, i) => images.add(img, `/b/${i}.jpg`));
	images.showing(dom.container(imgs));
	imgs.forEach((img) => dom.report(img, true));
	await flush();
	assert.deepEqual(requestedWith(), [
		['/b/0.jpg', 'high'],
		['/b/1.jpg', 'high']
	]);
});

test('without a bump, an on-screen image under a hidden parent waits as background until shown', async (t) => {
	t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
	const images = make({ background: 1 });
	const parent = shownParent(false);
	const imgs = [dom.element(null, parent), dom.element(null, parent)];
	imgs.forEach((img, i) => images.add(img, `/h/${i}.jpg`));
	imgs.forEach((img) => dom.report(img, true));
	await flush();
	assert.deepEqual(requestedWith(), [['/h/0.jpg', 'low']]);
	parent.shown = true;
	t.mock.timers.tick(250);
	await flush();
	assert.deepEqual(requestedWith(), [
		['/h/0.jpg', 'low'],
		['/h/1.jpg', 'high']
	]);
});

test('showing() after the first report raises what is on screen', async () => {
	const images = make({ background: 1 });
	const hidden = shownParent(false);
	const busy = dom.element();
	const imgs = [dom.element(null, hidden), dom.element(null, hidden)];
	images.add(busy, '/busy.jpg');
	dom.report(busy, false);
	imgs.forEach((img, i) => images.add(img, `/s/${i}.jpg`));
	dom.report(imgs[0], true);
	dom.report(imgs[1], false);
	await flush();
	assert.deepEqual(requested(), ['/busy.jpg']);
	images.showing(dom.container(imgs));
	await flush();
	assert.deepEqual(requestedWith(), [
		['/busy.jpg', 'low'],
		['/s/0.jpg', 'high']
	]);
});

test('an explicit priority needs no measurement; setPriority() can hand it back to the observer', async () => {
	const images = make({ background: 1 });
	const a = dom.element();
	const b = dom.element();
	images.add(a, '/x/a.jpg', { priority: 'high' });
	const hb = images.add(b, '/x/b.jpg', { priority: 'low' });
	await flush();
	assert.deepEqual(requestedWith(), [['/x/a.jpg', 'high']]);
	hb.setPriority('auto');
	await flush();
	assert.deepEqual(requested(), ['/x/a.jpg'], 'auto waits for a report');
	dom.report(b, true);
	await flush();
	assert.deepEqual(requestedWith(), [
		['/x/a.jpg', 'high'],
		['/x/b.jpg', 'high']
	]);
});

test('an idle element waits behind the background queue, whatever the observer says, until raised', async () => {
	// Pictures a page may want later (a screensaver's, the discs of a closed player), added
	// once the page has settled: the page's own off-screen images still go first.
	const images = make({ background: 1 });
	const idle = dom.element();
	const later = dom.element();
	const handle = images.add(idle, '/i/idle.jpg', { priority: 'idle' });
	images.add(later, '/i/later.jpg');
	dom.report(idle, true);
	dom.report(later, false);
	await flush();
	assert.deepEqual(requestedWith(), [['/i/later.jpg', 'low']]);
	dom.network.respond('/i/later.jpg');
	await flush();
	assert.deepEqual(requestedWith(), [
		['/i/later.jpg', 'low'],
		['/i/idle.jpg', 'low']
	]);
	dom.network.respond('/i/idle.jpg');
	await flush();
	assert.equal(handle.state, 'ready');

	const busy = dom.element();
	const raised = dom.element();
	images.add(busy, '/i/busy.jpg', { priority: 'low' });
	const h = images.add(raised, '/i/raised.jpg', { priority: 'idle' });
	await flush();
	assert.deepEqual(requested().slice(2), ['/i/busy.jpg']);
	h.setPriority('high');
	await flush();
	assert.deepEqual(requestedWith().slice(2), [
		['/i/busy.jpg', 'low'],
		['/i/raised.jpg', 'high']
	]);
});

test('with a lookahead, an image beyond it waits until the margin reaches it', async () => {
	const images = make({ lookahead: '200% 0px' });
	const near = dom.element();
	const far = dom.element();
	images.add(near, '/near.jpg');
	images.add(far, '/far.jpg');
	[near, far].forEach((img) => dom.report(img, false));
	dom.reportNear(near, true);
	dom.reportNear(far, false);
	await flush();
	assert.deepEqual(requested(), ['/near.jpg']);
	dom.reportNear(far, true);
	await flush();
	assert.deepEqual(requested(), ['/near.jpg', '/far.jpg']);
	assert.ok(dom.observers.some((o) => o.rootMargin === '200% 0px'));
});

test('an image the page does not render waits until it is reported on screen; an unsized one does not', async () => {
	// A slider whose desktop column is display: none on a phone used to download every
	// slide's image in the background anyway.
	const images = make({ background: 4 });
	const hidden = dom.element();
	const unsized = dom.element();
	const pinned = dom.element();
	images.add(hidden, '/hidden.jpg');
	images.add(unsized, '/unsized.jpg');
	images.add(pinned, '/pinned.jpg', { priority: 'low' });
	dom.reportUnrendered(hidden);
	dom.reportOffscreen(unsized, 0, 0);
	dom.reportUnrendered(pinned);
	await flush();
	// The pinned one needed no report to be queued; the order isn't the point here.
	assert.deepEqual(requested().slice().sort(), ['/pinned.jpg', '/unsized.jpg']);
	dom.report(hidden, true);
	await flush();
	assert.deepEqual(requestedWith().slice(2), [['/hidden.jpg', 'high']]);
});

/* --- Nearest the screen first --- */

test('off-screen requests go nearest the screen first, not in document order', async () => {
	// Opened scrolled, as Back does: the screen is 2000 to 2800 down the page.
	dom.view({ scrollX: 0, scrollY: 2000, innerWidth: 1000, innerHeight: 800 });
	const images = make({ background: 1 });
	const screen = dom.element();
	const far = dom.element();
	const above = dom.element();
	const below = dom.element();
	images.add(screen, '/screen.jpg');
	images.add(far, '/far.jpg');
	images.add(above, '/above.jpg');
	images.add(below, '/below.jpg');
	dom.reportBox(screen, true, { top: 100 });
	dom.reportBox(far, false, { top: 5000 });
	dom.reportBox(above, false, { top: -600 });
	dom.reportBox(below, false, { top: 900 });
	await flush();
	assert.deepEqual(requested(), ['/screen.jpg']);
	dom.network.respond('/screen.jpg');
	await flush();
	dom.network.respond('/below.jpg');
	await flush();
	dom.network.respond('/above.jpg');
	await flush();
	// 100 px below the screen, then 400 above it, then 4200 below.
	assert.deepEqual(requested(), ['/screen.jpg', '/below.jpg', '/above.jpg', '/far.jpg']);
});

test('the order follows the scroll: what is nearest is worked out again as each slot frees', async () => {
	dom.view({ scrollX: 0, scrollY: 2000, innerWidth: 1000, innerHeight: 800 });
	const images = make({ background: 1 });
	const [near, above, far] = [dom.element(), dom.element(), dom.element()];
	images.add(near, '/near.jpg');
	images.add(above, '/above.jpg');
	images.add(far, '/far.jpg');
	dom.reportBox(near, false, { top: 900 });
	dom.reportBox(above, false, { top: -600 });
	dom.reportBox(far, false, { top: 5000 });
	await flush();
	assert.deepEqual(requested(), ['/near.jpg']);
	// The visitor scrolls down to 5000: the far one is now 1200 away, the one above 3400.
	dom.view({ scrollY: 5000 });
	dom.network.respond('/near.jpg');
	await flush();
	assert.deepEqual(requested(), ['/near.jpg', '/far.jpg']);
});

test('in a root that scrolls, distance is measured in its own scroll', async () => {
	// A carousel 500 wide, scrolled to 1000, its box 100 from the viewport's left edge.
	const root = { scrollLeft: 1000, scrollTop: 0, clientWidth: 500, clientHeight: 300 };
	const bounds = { left: 100, top: 50, width: 500, height: 300 };
	const images = make({ background: 1, root: root });
	const [blocker, a, b, c] = [dom.element(), dom.element(), dom.element(), dom.element()];
	const at = (x) => ({ left: x - root.scrollLeft + bounds.left, top: 50, width: 200 });
	images.add(blocker, '/blocker.jpg', { priority: 'high' });
	images.add(a, '/a.jpg');
	images.add(b, '/b.jpg');
	images.add(c, '/c.jpg');
	dom.reportBox(a, false, at(400), bounds);
	dom.reportBox(b, false, at(1700), bounds);
	dom.reportBox(c, false, at(3000), bounds);
	await flush();
	dom.network.respond('/blocker.jpg');
	await flush();
	dom.network.respond('/b.jpg');
	await flush();
	dom.network.respond('/a.jpg');
	await flush();
	// 200 to the right of the view, then 400 to its left, then 1500 to its right.
	assert.deepEqual(requested(), ['/blocker.jpg', '/b.jpg', '/a.jpg', '/c.jpg']);
});

test('a request with no place (a prefetch) keeps the order it was asked in, ahead of placed images', async () => {
	dom.view({ scrollX: 0, scrollY: 0, innerWidth: 1000, innerHeight: 800 });
	const images = make({ background: 1 });
	const [blocker, img] = [dom.element(), dom.element()];
	images.add(blocker, '/blocker.jpg', { priority: 'high' });
	images.add(img, '/below.jpg');
	dom.reportBox(img, false, { top: 900 });
	images.prefetch(['/next-page.jpg'], { priority: 'soon' });
	await flush();
	dom.network.respond('/blocker.jpg');
	await flush();
	assert.deepEqual(requested(), ['/blocker.jpg', '/next-page.jpg']);
});

test('one observer pair per root, disconnected when its last image goes', async () => {
	const rootA = { name: 'a' };
	const rootB = { name: 'b' };
	const images = make({ root: (img) => img.root, lookahead: 100 });
	const a = dom.element();
	const b = dom.element();
	a.root = rootA;
	b.root = rootB;
	images.add(a, '/ra.jpg');
	images.add(b, '/rb.jpg');
	const live = () => dom.observers.filter((o) => !o.disconnected);
	assert.deepEqual(
		live().map((o) => [o.root.name, o.rootMargin]),
		[
			['a', '0px'],
			['a', '100px'],
			['b', '0px'],
			['b', '100px']
		]
	);
	images.release(a);
	assert.deepEqual(
		live().map((o) => o.root.name),
		['b', 'b']
	);
});

test('stops observing an image once it is delivered', async () => {
	const images = make();
	const img = dom.element();
	images.add(img, '/u.jpg');
	dom.report(img, true);
	await flush();
	assert.equal(dom.observing(img), true);
	dom.network.respond('/u.jpg');
	await flush();
	assert.equal(img.getAttribute('data-img'), 'ready');
	assert.equal(dom.observing(img), false);
});

/* --- Delivery and reveal --- */

test('in place: the element loads its own source, and reports pending, loading, ready', async () => {
	const states = [];
	const images = make({ onState: (img, state) => states.push(state) });
	const img = dom.element();
	const handle = images.add(img, '/p.jpg');
	assert.equal(img.getAttribute('data-img'), 'pending');
	dom.report(img, true);
	await flush();
	assert.equal(img.getAttribute('data-img'), 'loading');
	assert.equal(img.getAttribute('src'), '/p.jpg');
	dom.network.respond('/p.jpg');
	assert.equal(await handle.ready, img);
	assert.deepEqual(states, ['pending', 'loading', 'ready']);
	assert.equal(img.decodeCalls, 1, 'decoded before ready, being on screen');
});

test('an off-screen image is not decoded before it is ready', async () => {
	const images = make();
	const img = dom.element();
	const handle = images.add(img, '/off.jpg');
	dom.report(img, false);
	await flush();
	dom.network.respond('/off.jpg');
	await handle.ready;
	assert.equal(img.decodeCalls, 0);
});

test('an image in view under a hidden parent is not decoded before it is ready, unless it was bumped', async () => {
	// A closed modal's pictures sit in the viewport for the life of the page: decoding them
	// would hold every one of them decoded in memory for nothing.
	const images = make();
	const closed = shownParent(false);
	const opening = shownParent(false);
	const idle = dom.element(null, closed);
	const bumped = dom.element(null, opening);
	const hi = images.add(idle, '/closed.jpg');
	const hb = images.add(bumped, '/opening.jpg');
	images.showing(dom.container([bumped]));
	dom.report(idle, true);
	dom.report(bumped, true);
	await flush();
	dom.network.respond('/closed.jpg');
	dom.network.respond('/opening.jpg');
	await Promise.all([hi.ready, hb.ready]);
	assert.equal(idle.decodeCalls, 0);
	assert.equal(bumped.decodeCalls, 1);
});

test('an image in view whose parent has been shown by the time it arrives is decoded', async () => {
	const images = make();
	const parent = shownParent(false);
	const img = dom.element(null, parent);
	const handle = images.add(img, '/shown.jpg');
	dom.report(img, true);
	await flush();
	parent.shown = true;
	dom.network.respond('/shown.jpg');
	await handle.ready;
	assert.equal(img.decodeCalls, 1);
});

test('swap: the element keeps its placeholder until a detached copy is whole and decoded', async () => {
	const images = make();
	const placeholder = 'data:image/webp;base64,AAAA';
	const img = dom.element(placeholder);
	await flush();
	const handle = images.add(img, '/swap.jpg');
	dom.report(img, true);
	await flush();
	assert.equal(img.getAttribute('src'), placeholder);
	assert.equal(img.getAttribute('data-img'), 'loading');
	assert.deepEqual(requestedWith(), [['/swap.jpg', 'high']]);
	dom.network.respond('/swap.jpg');
	await handle.ready;
	assert.equal(img.getAttribute('src'), '/swap.jpg');
	assert.equal(img.getAttribute('data-img'), 'ready');
	assert.equal(dom.network.requests.length, 1, 'the element takes the copy from the cache');
});

test('swap is chosen for a placeholder in auto mode, and can be asked for without one', async () => {
	const images = make();
	const bare = dom.element();
	images.add(bare, '/bare.jpg', { mode: 'swap' });
	dom.report(bare, true);
	await flush();
	assert.equal(bare.getAttribute('src'), null, 'nothing on the element while it loads');
	dom.network.respond('/bare.jpg');
	await flush();
	assert.equal(bare.getAttribute('src'), '/bare.jpg');
});

test('an element with a real source of its own is left alone', async () => {
	const images = make();
	const img = dom.element('/hero.jpg');
	await flush();
	const handle = images.add(img, '/other.jpg');
	dom.report(img, true);
	await flush();
	assert.equal(img.getAttribute('data-img'), null);
	assert.equal(img.getAttribute('src'), '/hero.jpg');
	assert.deepEqual(requested(), ['/hero.jpg']);
	dom.network.respond('/hero.jpg');
	assert.equal(await handle.ready, img);
});

test('CORS and fetchpriority go on before the source, then sizes, srcset, src', async () => {
	const images = make({ crossOrigin: 'anonymous' });
	const img = dom.element();
	images.add(img, { src: '/o.jpg', srcset: '/o-400.jpg 400w, /o-800.jpg 800w', sizes: '50vw' });
	dom.report(img, true);
	await flush();
	assert.deepEqual(
		img.log.filter((name) => name !== 'data-img'),
		['crossorigin', 'fetchpriority', 'sizes', 'srcset', 'src']
	);
	assert.equal(img.getAttribute('sizes'), '50vw');
});

test('a crossOrigin function is asked per URL', async () => {
	const images = make({ crossOrigin: (url) => (url.indexOf('//cdn.') > -1 ? 'anonymous' : null) });
	const a = dom.element();
	const b = dom.element();
	images.add(a, 'https://cdn.example/a.jpg');
	images.add(b, '/b.jpg');
	dom.report(a, true);
	dom.report(b, true);
	await flush();
	assert.deepEqual(
		dom.network.requests.map((r) => [r.url, r.mode]),
		[
			['https://cdn.example/a.jpg', 'anonymous'],
			['/b.jpg', 'no-cors']
		]
	);
});

test('the crossorigin an element carries in its markup is kept when the rule says nothing', async () => {
	// Tiles that become textures carry crossorigin="anonymous" in their markup. A rule that
	// returned null for their host would have stripped it.
	const images = make({ crossOrigin: () => null });
	const tile = dom.element();
	tile.setAttribute('crossorigin', 'anonymous');
	images.add(tile, 'https://cdn.example/tile.jpg');
	dom.report(tile, true);
	await flush();
	assert.deepEqual(
		dom.network.requests.map((r) => [r.url, r.mode]),
		[['https://cdn.example/tile.jpg', 'anonymous']]
	);
	assert.equal(tile.getAttribute('crossorigin'), 'anonymous');
});

test('a call that sets crossOrigin beats the markup, and an element added again is read as its markup had it', async () => {
	const images = make({ crossOrigin: (url) => (url.indexOf('//cdn.') > -1 ? 'anonymous' : null) });
	const marked = dom.element();
	marked.setAttribute('crossorigin', '');
	images.add(marked, '/plain.jpg', { crossOrigin: null });
	const reused = dom.element();
	const first = images.add(reused, 'https://cdn.example/first.jpg');
	dom.report(marked, true);
	dom.report(reused, true);
	await flush();
	dom.network.respond('https://cdn.example/first.jpg');
	await first.ready;
	assert.equal(reused.getAttribute('crossorigin'), 'anonymous', 'the rule put it on');
	images.add(reused, '/second.jpg');
	dom.report(reused, true);
	await flush();
	assert.deepEqual(
		dom.network.requests.map((r) => [r.url, r.mode]),
		[
			['/plain.jpg', 'no-cors'],
			['https://cdn.example/first.jpg', 'anonymous'],
			['/second.jpg', 'no-cors']
		]
	);
	assert.equal(marked.getAttribute('crossorigin'), null);
	assert.equal(reused.getAttribute('crossorigin'), null);
});

test('elements with one source share one request', async () => {
	const images = make();
	const a = dom.element();
	const b = dom.element();
	const ha = images.add(a, '/same.jpg');
	const hb = images.add(b, '/same.jpg');
	dom.report(a, true);
	dom.report(b, true);
	await flush();
	assert.deepEqual(requested(), ['/same.jpg']);
	dom.network.respond('/same.jpg');
	await Promise.all([ha.ready, hb.ready]);
	assert.equal(b.getAttribute('src'), '/same.jpg');
});

test('one URL in two CORS modes is two requests, as it is in the browser', async () => {
	const images = make();
	const a = dom.element();
	const b = dom.element();
	images.add(a, '/c.jpg');
	images.add(b, { src: '/c.jpg', crossOrigin: 'anonymous' });
	dom.report(a, true);
	dom.report(b, true);
	await flush();
	assert.deepEqual(
		dom.network.requests.map((r) => [r.url, r.mode]),
		[
			['/c.jpg', 'no-cors'],
			['/c.jpg', 'anonymous']
		]
	);
});

test('an image added after its source has loaded is delivered from the cache, once measured', async () => {
	const images = make();
	const first = dom.element();
	images.add(first, '/again.jpg');
	dom.report(first, true);
	await flush();
	dom.network.respond('/again.jpg');
	await flush();
	assert.equal(images.isLoaded('/again.jpg'), true);
	const second = dom.element();
	const handle = images.add(second, '/again.jpg');
	await flush();
	assert.equal(second.getAttribute('data-img'), 'pending');
	dom.report(second, true);
	await handle.ready;
	assert.equal(dom.network.requests.length, 1);
});

test('a decode that never settles is cut off after decodeTimeout', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	dom.network.decodeMode = 'hang';
	const images = make({ decodeTimeout: 150 });
	const img = dom.element();
	images.add(img, '/d.jpg');
	dom.report(img, true);
	await flush();
	dom.network.respond('/d.jpg');
	await flush();
	assert.equal(img.getAttribute('data-img'), 'loading');
	t.mock.timers.tick(150);
	await flush();
	assert.equal(img.getAttribute('data-img'), 'ready');
});

test('with retries off, a failed request leaves the element in error and rejects ready', async () => {
	const images = make({ retries: 0 });
	const img = dom.element();
	const handle = images.add(img, '/missing.jpg');
	dom.report(img, true);
	await flush();
	dom.network.respond('/missing.jpg', false);
	await assert.rejects(handle.ready);
	assert.equal(img.getAttribute('data-img'), 'error');
});

/* --- idle(container) --- */

test('idle(container) waits for the images inside it alone', async () => {
	const images = make();
	const [a1, a2, b1] = [dom.element(), dom.element(), dom.element()];
	const section = dom.container([a1, a2]);
	images.add(a1, '/a1.jpg');
	images.add(a2, '/a2.jpg');
	images.add(b1, '/b1.jpg');
	[a1, a2, b1].forEach((img) => dom.report(img, true));
	await flush();
	let mine = false;
	let all = false;
	images.idle(section).then(() => (mine = true));
	images.idle().then(() => (all = true));
	dom.network.respond('/a1.jpg');
	dom.network.respond('/a2.jpg');
	await flush();
	await flush();
	assert.equal(mine, true, 'its own two are in');
	assert.equal(all, false, 'the image outside it is still loading');
	dom.network.respond('/b1.jpg');
	await flush();
	await flush();
	assert.equal(all, true);
});

test("idle(container, 'high') waits for what is on screen in it, not for its background", async () => {
	const images = make();
	const [screen, below] = [dom.element(), dom.element()];
	const view = dom.container([screen, below]);
	images.add(screen, '/screen.jpg');
	images.add(below, '/below.jpg');
	dom.report(screen, true);
	dom.report(below, false);
	await flush();
	let first = false;
	let whole = false;
	images.idle(view, 'high').then(() => (first = true));
	images.idle(view).then(() => (whole = true));
	dom.network.respond('/screen.jpg');
	await flush();
	await flush();
	assert.equal(first, true);
	assert.equal(whole, false);
	dom.network.respond('/below.jpg');
	await flush();
	await flush();
	assert.equal(whole, true);
});

test('idle(container) counts an image not measured yet, and one added after the call', async () => {
	const images = make();
	const [held, later] = [dom.element(), dom.element()];
	const modal = dom.container([held, later]);
	images.add(held, '/held.jpg');
	let done = false;
	images.idle(modal, 'high').then(() => (done = true));
	await flush();
	assert.equal(done, false, 'held until the observer reports');
	images.add(later, '/later.jpg');
	dom.report(held, true);
	dom.report(later, true);
	await flush();
	dom.network.respond('/held.jpg');
	await flush();
	await flush();
	assert.equal(done, false, 'the one added later is still loading');
	dom.network.respond('/later.jpg');
	await flush();
	await flush();
	assert.equal(done, true);
});

test('idle(container) resolves at once for a container with nothing loading, and ignores prefetches', async () => {
	const images = make();
	images.prefetch(['/elsewhere.jpg'], { priority: 'soon' });
	await flush();
	let done = false;
	images.idle(dom.container([]), 'idle').then(() => (done = true));
	await flush();
	assert.equal(done, true);
});

test('showing() observes afresh an image last reported unrendered, and idle(container) waits for its report', async () => {
	const images = make();
	const img = dom.element();
	const dialog = dom.container([img]);
	images.add(img, '/dialog.jpg');
	dom.reportUnrendered(img);
	await flush();
	assert.deepEqual(requested(), []);
	const before = dom.observers.filter((o) => o.targets.has(img)).length;
	images.showing(dialog);
	assert.ok(dom.observing(img));
	assert.equal(before, dom.observers.filter((o) => !o.disconnected && o.targets.has(img)).length);
	let done = false;
	images.idle(dialog, 'high').then(() => (done = true));
	await flush();
	assert.equal(done, false, 'held until the fresh report');
	dom.report(img, true);
	await flush();
	assert.deepEqual(requestedWith(), [['/dialog.jpg', 'high']]);
	dom.network.respond('/dialog.jpg');
	await flush();
	await flush();
	assert.equal(done, true);
});

/* --- Retries --- */

test('a failed request is tried again after 1 s and then 3 s, its element pending meanwhile, then error', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const images = make();
	const img = dom.element();
	const handle = images.add(img, '/flaky.jpg');
	dom.report(img, true);
	await flush();
	dom.network.respond('/flaky.jpg', false);
	await flush();
	assert.equal(img.getAttribute('data-img'), 'pending');
	t.mock.timers.tick(999);
	await flush();
	assert.equal(requested().length, 1, 'not before 1 s');
	t.mock.timers.tick(1);
	await flush();
	assert.equal(requested().length, 2);
	assert.equal(img.getAttribute('data-img'), 'loading');
	dom.network.respond('/flaky.jpg', false);
	await flush();
	t.mock.timers.tick(2999);
	await flush();
	assert.equal(requested().length, 2, 'not before 3 s more');
	t.mock.timers.tick(1);
	await flush();
	assert.equal(requested().length, 3);
	dom.network.respond('/flaky.jpg', false);
	await assert.rejects(handle.ready);
	assert.equal(img.getAttribute('data-img'), 'error');
});

test('a request tried again that then loads shows as usual', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const images = make();
	const img = dom.element();
	const handle = images.add(img, '/blip.jpg');
	dom.report(img, true);
	await flush();
	dom.network.respond('/blip.jpg', false);
	await flush();
	t.mock.timers.tick(1000);
	await flush();
	dom.network.respond('/blip.jpg');
	assert.equal(await handle.ready, img);
	assert.equal(img.getAttribute('data-img'), 'ready');
});

test('a source the server refused (a 4xx, in Resource Timing) is not tried again', async () => {
	const images = make();
	const img = dom.element();
	const handle = images.add(img, '/gone.jpg');
	dom.report(img, true);
	await flush();
	dom.timing('/gone.jpg', { responseStatus: 404 });
	dom.network.respond('/gone.jpg', false);
	await assert.rejects(handle.ready);
	assert.equal(img.getAttribute('data-img'), 'error');
	assert.equal(requested().length, 1);
});

test('a 5xx is tried again, and a 4xx that comes in during the pause stops it', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const images = make();
	const [busy, late] = [dom.element(), dom.element()];
	const first = images.add(busy, '/busy.jpg');
	const second = images.add(late, '/late.jpg');
	dom.report(busy, true);
	dom.report(late, true);
	await flush();
	dom.timing('/busy.jpg', { responseStatus: 503 });
	dom.network.respond('/busy.jpg', false);
	dom.network.respond('/late.jpg', false);
	await flush();
	// The answer for /late.jpg comes in after its error, as a PerformanceObserver's can.
	dom.timing('/late.jpg', { responseStatus: 410 });
	t.mock.timers.tick(1000);
	await flush();
	assert.deepEqual(requested(), ['/busy.jpg', '/late.jpg', '/busy.jpg']);
	await assert.rejects(second.ready);
	dom.network.respond('/busy.jpg');
	await first.ready;
});

test('offline, a failed request waits for the browser to be back, and that try does not count', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const images = make({ retries: 1 });
	const img = dom.element();
	const handle = images.add(img, '/train.jpg');
	dom.report(img, true);
	await flush();
	dom.online(false);
	dom.network.respond('/train.jpg', false);
	await flush();
	t.mock.timers.tick(60000);
	await flush();
	assert.equal(requested().length, 1, 'no timed retry while offline');
	let idle = false;
	images.idle('high').then(() => (idle = true));
	await flush();
	assert.ok(idle, 'waiting to be online is not work in progress');
	dom.online(true);
	await flush();
	assert.equal(requested().length, 2);
	dom.network.respond('/train.jpg', false);
	await flush();
	t.mock.timers.tick(1000);
	await flush();
	assert.equal(requested().length, 3, 'its one retry is still there');
	dom.network.respond('/train.jpg');
	await handle.ready;
});

test('idle() waits for a request that is to be tried again', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const images = make();
	const img = dom.element();
	images.add(img, '/again.jpg');
	dom.report(img, true);
	await flush();
	dom.network.respond('/again.jpg', false);
	let idle = false;
	images.idle('high').then(() => (idle = true));
	await flush();
	assert.equal(idle, false);
	t.mock.timers.tick(1000);
	await flush();
	dom.network.respond('/again.jpg');
	await flush();
	await flush();
	assert.equal(idle, true);
});

test('releasing an element whose request waits to be tried again stops it', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const images = make();
	const img = dom.element();
	const handle = images.add(img, '/left.jpg');
	dom.report(img, true);
	await flush();
	dom.network.respond('/left.jpg', false);
	await flush();
	handle.release();
	t.mock.timers.tick(5000);
	await flush();
	assert.equal(requested().length, 1);
});

test('load() is tried again too', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const images = make();
	const batch = images.load('/texture.jpg');
	await flush();
	dom.network.respond('/texture.jpg', false);
	await flush();
	t.mock.timers.tick(1000);
	await flush();
	dom.network.respond('/texture.jpg');
	const loaded = await batch.items[0];
	assert.equal(loaded.url, '/texture.jpg');
	batch.release();
});

test('a request that times out with only load() waiting on it is cancelled, and the item rejects', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const images = make({ timeout: 5000 });
	const batch = images.load('/slow.jpg');
	await flush();
	t.mock.timers.tick(5000);
	await assert.rejects(batch.items[0], /timeout/);
	const request = dom.network.requests.find((r) => r.url === '/slow.jpg');
	assert.equal(request.imgs.size, 0, 'nothing is loading it any more');
});

// A swap element shows its placeholder until the copy is whole. Past the timeout that holds
// too: the copy leaves the queue but carries on, and the element takes it once it is in.
test('a request that times out on a swap element frees its slot, and the element shows once its copy is in', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const images = make({ timeout: 5000, background: 1 });
	const placeholder = 'data:image/webp;base64,AAAA';
	const slow = dom.element(placeholder);
	const next = dom.element();
	await flush();
	const handle = images.add(slow, '/slow.jpg');
	images.add(next, '/next.jpg', { mode: 'swap' });
	dom.report(slow, true);
	dom.report(next, false);
	await flush();
	assert.deepEqual(requested(), ['/slow.jpg']);
	t.mock.timers.tick(5000);
	await flush();
	assert.deepEqual(requested(), ['/slow.jpg', '/next.jpg'], 'its slot is free');
	assert.equal(slow.getAttribute('src'), placeholder, 'the element keeps its placeholder');
	assert.equal(slow.getAttribute('data-img'), 'loading');
	dom.network.respond('/slow.jpg');
	await flush();
	t.mock.timers.tick(150);
	assert.equal(await handle.ready, slow);
	assert.equal(slow.getAttribute('src'), '/slow.jpg');
	assert.equal(slow.getAttribute('data-img'), 'ready');
	assert.equal(
		requested().filter((url) => url === '/slow.jpg').length,
		1,
		'one request, carried on'
	);
});

// On a slow link a whole first screen can take longer than the timeout. Cutting an element's
// own request off would throw away what has arrived and leave the picture hidden for good.
test('a request that times out while an element loads it in place frees its slot, and the element still shows', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const images = make({ timeout: 5000, background: 1 });
	const slow = dom.element();
	const next = dom.element();
	const handle = images.add(slow, '/slow.jpg');
	images.add(next, '/next.jpg');
	dom.report(slow, true);
	dom.report(next, false);
	await flush();
	assert.deepEqual(requested(), ['/slow.jpg']);
	t.mock.timers.tick(5000);
	await flush();
	assert.deepEqual(requested(), ['/slow.jpg', '/next.jpg'], 'its slot is free');
	assert.equal(slow.getAttribute('src'), '/slow.jpg', 'its request carries on');
	assert.equal(slow.getAttribute('data-img'), 'loading');
	dom.network.respond('/slow.jpg');
	await flush();
	t.mock.timers.tick(150);
	assert.equal(await handle.ready, slow);
	assert.equal(slow.getAttribute('data-img'), 'ready');
	assert.equal(slow.decodeCalls, 1, 'still decoded before it shows');
});

test('idle() waits for an image carried on past its timeout, and its source counts as loaded once it is in', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const images = make({ timeout: 5000 });
	const slow = dom.element();
	const handle = images.add(slow, '/carry.jpg');
	dom.report(slow, true);
	await flush();
	t.mock.timers.tick(5000);
	await flush();
	let idle = false;
	images.idle('high').then(() => {
		idle = true;
	});
	await flush();
	assert.equal(idle, false, 'it is still downloading');
	dom.network.respond('/carry.jpg');
	await flush();
	t.mock.timers.tick(150);
	await handle.ready;
	await flush();
	assert.equal(idle, true);
	assert.equal(images.isLoaded('/carry.jpg'), true);
	images.prefetch('/carry.jpg');
	await flush();
	assert.equal(
		requested().filter((url) => url === '/carry.jpg').length,
		1,
		'a prefetch finds it loaded'
	);
});

test('idle() lets go of an image carried on past its timeout once it fails', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const images = make({ timeout: 5000 });
	const slow = dom.element();
	const handle = images.add(slow, '/carry-fails.jpg');
	dom.report(slow, true);
	await flush();
	t.mock.timers.tick(5000);
	await flush();
	let idle = false;
	images.idle('high').then(() => {
		idle = true;
	});
	dom.network.respond('/carry-fails.jpg', false);
	await assert.rejects(handle.ready);
	await flush();
	assert.equal(idle, true);
	assert.equal(images.isLoaded('/carry-fails.jpg'), false);
});

/* --- Release --- */

test('releasing an image drops its queued request when nothing else wants it', async () => {
	const images = make({ background: 1 });
	const busy = dom.element();
	const waiting = dom.element();
	images.add(busy, '/busy.jpg');
	const handle = images.add(waiting, '/waiting.jpg');
	dom.report(busy, false);
	dom.report(waiting, false);
	await flush();
	assert.deepEqual(requested(), ['/busy.jpg']);
	images.release(dom.container([waiting]));
	dom.network.respond('/busy.jpg');
	await flush();
	assert.deepEqual(requested(), ['/busy.jpg']);
	assert.equal(images.stats().queued, 0);
	await assert.rejects(handle.ready, /released/);
});

test('release(target, { abort: true }) cancels a running request nothing else wants, and only that', async () => {
	// A page being left: what's still downloading for it shares the link with the next page.
	const images = make({ background: 4, mode: 'swap' });
	const page = [dom.element(), dom.element()];
	const other = dom.element();
	images.add(page[0], '/r/only.jpg');
	images.add(page[1], '/r/shared.jpg');
	images.add(other, '/r/shared.jpg');
	page.forEach((img) => dom.report(img, true));
	dom.report(other, false);
	await flush();
	assert.equal(images.stats().loading, 2);
	images.release(dom.container(page), { abort: true });
	await flush();
	assert.equal(images.stats().loading, 1, 'the shared request runs on');
	const only = dom.network.requests.find((r) => r.url === '/r/only.jpg');
	assert.equal(only.imgs.size, 0, 'nothing is loading the cancelled source any more');
	dom.network.respond('/r/shared.jpg');
	await flush();
	assert.equal(other.getAttribute('data-img'), 'ready');
});

test('handle.release({ abort: true }) cancels a running request nothing else wants, and only that', async () => {
	// An action or a component lets go of its element through the handle, not a container.
	const images = make({ mode: 'swap', background: 4 });
	const only = dom.element();
	const sharing = dom.element();
	const staying = dom.element();
	const a = images.add(only, '/h/only.jpg');
	const b = images.add(sharing, '/h/shared.jpg');
	images.add(staying, '/h/shared.jpg');
	dom.report(only, true);
	dom.report(sharing, true);
	dom.report(staying, false);
	await flush();
	assert.equal(images.stats().loading, 2);
	a.release({ abort: true });
	b.release({ abort: true });
	await flush();
	assert.equal(dom.network.requests.find((r) => r.url === '/h/only.jpg').imgs.size, 0, 'cancelled');
	assert.equal(images.stats().loading, 1, 'the shared request runs on');
	dom.network.respond('/h/shared.jpg');
	await flush();
	assert.equal(staying.getAttribute('data-img'), 'ready');
});

test('handle.release() without abort lets a running request finish', async () => {
	const images = make({ mode: 'swap' });
	const img = dom.element();
	const handle = images.add(img, '/h/runs.jpg');
	dom.report(img, true);
	await flush();
	handle.release();
	await flush();
	assert.equal(images.stats().loading, 1);
	assert.equal(dom.network.requests.find((r) => r.url === '/h/runs.jpg').imgs.size, 1);
});

test('release(target) without abort lets a running request finish', async () => {
	const images = make({ background: 4, mode: 'swap' });
	const img = dom.element();
	images.add(img, '/r/runs.jpg');
	dom.report(img, true);
	await flush();
	images.release(dom.container([img]));
	await flush();
	assert.equal(images.stats().loading, 1);
	assert.equal(dom.network.requests.find((r) => r.url === '/r/runs.jpg').imgs.size, 1);
});

test('a queued request another element still wants survives a release', async () => {
	const images = make({ background: 1 });
	const busy = dom.element();
	const a = dom.element();
	const b = dom.element();
	images.add(busy, '/busy.jpg');
	images.add(a, '/kept.jpg');
	images.add(b, '/kept.jpg');
	[busy, a, b].forEach((img) => dom.report(img, false));
	await flush();
	images.release(a);
	dom.network.respond('/busy.jpg');
	await flush();
	assert.deepEqual(requested(), ['/busy.jpg', '/kept.jpg']);
});

test('with no source yet, add() holds the element pending: nothing requested, nothing observed', async () => {
	// A reactive caller's `ready ? url : null`.
	const images = make();
	const img = dom.element();
	const held = images.add(img, null);
	await flush();
	assert.equal(held.state, 'pending');
	assert.equal(img.getAttribute('data-img'), 'pending');
	assert.equal(dom.observing(img), false);
	assert.deepEqual(requested(), []);
	await images.idle('idle');
	const later = images.add(img, '/later.jpg');
	dom.report(img, true);
	await flush();
	dom.network.respond('/later.jpg');
	assert.equal(await later.ready, img);
	await assert.rejects(held.ready, /released/);
});

test('an element given no source after one lets the old request go, and is pending again', async () => {
	const images = make();
	const img = dom.element();
	images.add(img, '/old.jpg');
	dom.report(img, true);
	await flush();
	assert.equal(img.getAttribute('src'), '/old.jpg');
	images.add(img, '');
	await flush();
	assert.equal(img.getAttribute('src'), null, 'its own request is stopped');
	assert.equal(img.getAttribute('data-img'), 'pending');
	assert.equal(images.stats().loading, 0);
});

test('a data: or blob: source goes straight on the element, and shows once decoded', async () => {
	const images = make({ mode: 'swap' });
	const a = dom.element();
	const b = dom.element('data:image/gif;base64,R0lGODlhAQABAAAAACw=');
	const pixel = 'data:image/png;base64,iVBORw0KGgo=';
	const first = images.add(a, pixel);
	const second = images.add(b, 'blob:https://example.com/2f1c');
	assert.equal(await first.ready, a);
	assert.equal(await second.ready, b);
	assert.equal(a.getAttribute('src'), pixel);
	assert.equal(b.getAttribute('src'), 'blob:https://example.com/2f1c');
	assert.equal(a.getAttribute('data-img'), 'ready');
	assert.ok(a.decodeCalls >= 1);
	assert.equal(images.stats().queued + images.stats().loading, 0, 'nothing went through the queue');
	assert.equal(a.getAttribute('fetchpriority'), null);
	assert.equal(dom.observing(a), false);
});

test('adding an element again replaces its source', async () => {
	const images = make();
	const img = dom.element();
	images.add(img, '/first.jpg');
	images.add(img, '/second.jpg');
	dom.report(img, true);
	await flush();
	assert.deepEqual(requested(), ['/second.jpg']);
});

// A browser cancels an element's request without an event when its src changes or goes, so
// the scheduler can't leave a request it counts in flight running on an element it let go of.
test('an element given a new source while loading its old one in place lets the old request go', async () => {
	const images = make({ background: 1 });
	const img = dom.element();
	const other = dom.element();
	images.add(img, '/old.jpg');
	images.add(other, '/waiting.jpg');
	dom.report(img, false);
	dom.report(other, false);
	await flush();
	assert.deepEqual(requested(), ['/old.jpg']);
	const handle = images.add(img, '/new.jpg');
	dom.report(img, false);
	await flush();
	assert.deepEqual(
		requested(),
		['/old.jpg', '/waiting.jpg'],
		'the slot is free at once, not after the timeout'
	);
	dom.network.respond('/waiting.jpg');
	await flush();
	assert.equal(img.getAttribute('src'), '/new.jpg');
	dom.network.respond('/new.jpg');
	await handle.ready;
	assert.equal(img.getAttribute('data-img'), 'ready');
	assert.equal(images.isLoaded('/old.jpg'), false);
});

test('releasing an element loading in place frees its slot, and clears what it had started', async () => {
	const images = make({ background: 1 });
	const img = dom.element();
	const other = dom.element();
	images.add(img, '/a.jpg');
	images.add(other, '/b.jpg');
	dom.report(img, false);
	dom.report(other, false);
	await flush();
	images.release(img);
	await flush();
	assert.deepEqual(requested(), ['/a.jpg', '/b.jpg']);
	assert.equal(img.getAttribute('src'), null);
	assert.equal(images.stats().loading, 1);
});

test('a source another caller still wants carries on loading when the element loading it in place is released', async () => {
	const images = make({ background: 1 });
	const img = dom.element();
	images.add(img, '/shared.jpg');
	dom.report(img, true);
	await flush();
	const batch = images.load('/shared.jpg', { priority: 'soon' });
	images.release(img);
	await flush();
	assert.equal(images.stats().loading, 1, 'started again, on a copy of its own');
	dom.network.respond('/shared.jpg');
	const value = await batch.items[0];
	assert.equal(value.url, '/shared.jpg');
	assert.equal(images.isLoaded('/shared.jpg'), true);
	batch.release();
});

/* --- Pausing --- */

test('pause() holds back everything below high until resumed; on-screen images still start', async () => {
	const images = make({ background: 4 });
	const resume = images.pause();
	const off = [0, 1, 2].map(() => dom.element());
	const on = dom.element();
	off.forEach((img, i) => images.add(img, `/p/${i}.jpg`));
	images.add(on, '/p/on.jpg');
	images.prefetch(['/p/next.jpg']);
	off.forEach((img) => dom.report(img, false));
	dom.report(on, true);
	await flush();
	assert.deepEqual(requestedWith(), [['/p/on.jpg', 'high']]);
	assert.equal(images.stats().paused, true);
	resume();
	await flush();
	assert.deepEqual(requested(), ['/p/on.jpg', '/p/0.jpg', '/p/1.jpg', '/p/2.jpg']);
	assert.equal(images.stats().paused, false);
});

test('pauses nest, let what is running finish, and resuming twice does nothing more', async () => {
	const images = make({ background: 1 });
	const a = dom.element();
	const b = dom.element();
	images.add(a, '/n/a.jpg');
	images.add(b, '/n/b.jpg');
	dom.report(a, false);
	dom.report(b, false);
	await flush();
	const first = images.pause();
	const second = images.pause();
	dom.network.respond('/n/a.jpg');
	await flush();
	assert.equal(a.getAttribute('data-img'), 'ready', 'what was running finishes');
	assert.deepEqual(requested(), ['/n/a.jpg']);
	first();
	first();
	await flush();
	assert.deepEqual(requested(), ['/n/a.jpg'], 'still held by the second pause');
	second();
	await flush();
	assert.deepEqual(requested(), ['/n/a.jpg', '/n/b.jpg']);
});

test('idle() waits through a pause for the work it holds back', async () => {
	const images = make();
	const resume = images.pause();
	const img = dom.element();
	images.add(img, '/w.jpg');
	dom.report(img, false);
	const watch = watchIdle(images, 'soon');
	await flush();
	assert.equal(watch.done, false);
	resume();
	await flush();
	dom.network.respond('/w.jpg');
	await flush();
	assert.equal(watch.done, true);
});

/* --- Background concurrency --- */

test('background concurrency widens while requests wait longer for a first byte than they take to arrive', async () => {
	const images = make();
	const imgs = Array.from({ length: 12 }, () => dom.element());
	imgs.forEach((img, i) => images.add(img, `/w/${i}.jpg`));
	imgs.forEach((img) => dom.report(img, false));
	await flush();
	assert.equal(dom.network.inFlight().length, 4);
	for (let i = 0; i < 3; i++) {
		const url = `/w/${i}.jpg`;
		const at = Date.now();
		dom.timing(url, {
			startTime: at,
			requestStart: at,
			responseStart: at + 150,
			responseEnd: at + 170
		});
		dom.network.respond(url);
		await flush();
	}
	assert.equal(images.stats().background, 6);
	assert.equal(dom.network.inFlight().length, 6);
});

test('while an on-screen request is in flight, background work falls back to the minimum', async () => {
	const images = make();
	const imgs = Array.from({ length: 12 }, () => dom.element());
	imgs.forEach((img, i) => images.add(img, `/m/${i}.jpg`));
	imgs.forEach((img) => dom.report(img, false));
	await flush();
	for (let i = 0; i < 3; i++) {
		const url = `/m/${i}.jpg`;
		const at = Date.now();
		dom.timing(url, {
			startTime: at,
			requestStart: at,
			responseStart: at + 150,
			responseEnd: at + 170
		});
		dom.network.respond(url);
		await flush();
	}
	assert.equal(dom.network.inFlight().length, 6);
	const onScreen = dom.element();
	images.add(onScreen, '/m/visible.jpg');
	dom.report(onScreen, true);
	await flush();
	assert.equal(dom.network.inFlight().length, 7, 'the on-screen one starts at once');
	dom.network.respond('/m/3.jpg');
	await flush();
	assert.equal(dom.network.inFlight().length, 6, 'no background request replaces it');
});

// The buffer holds 250 entries a document, and a site that never reloads fills it: after
// that getEntriesByName() finds nothing, and the limit would hold wherever it was.
test('with a PerformanceObserver, the background limit still adapts once the timing buffer is full', async () => {
	dom.restore();
	dom = installDom({ performanceObserver: true, bufferFull: true });
	const images = make();
	const imgs = Array.from({ length: 12 }, () => dom.element());
	imgs.forEach((img, i) => images.add(img, `/po/${i}.jpg`));
	imgs.forEach((img) => dom.report(img, false));
	await flush();
	assert.equal(dom.network.inFlight().length, 4);
	for (let i = 0; i < 3; i++) {
		const url = `/po/${i}.jpg`;
		const at = Date.now();
		dom.timing(url, {
			startTime: at,
			requestStart: at,
			responseStart: at + 150,
			responseEnd: at + 170
		});
		await flush();
		dom.network.respond(url);
		await flush();
	}
	assert.equal(images.stats().background, 6);
	assert.equal(dom.network.inFlight().length, 6);
});

test('a timing the observer reports only after its image has loaded still counts', async () => {
	dom.restore();
	dom = installDom({ performanceObserver: true, bufferFull: true });
	const images = make();
	const imgs = Array.from({ length: 12 }, () => dom.element());
	imgs.forEach((img, i) => images.add(img, `/late-po/${i}.jpg`));
	imgs.forEach((img) => dom.report(img, false));
	await flush();
	for (let i = 0; i < 3; i++) {
		const url = `/late-po/${i}.jpg`;
		const at = Date.now();
		dom.network.respond(url);
		await flush();
		dom.timing(url, {
			startTime: at,
			requestStart: at,
			responseStart: at + 150,
			responseEnd: at + 170
		});
		await flush();
	}
	assert.equal(images.stats().background, 6);
});

test('the PerformanceObserver is made on first use, and let go by destroy()', async () => {
	dom.restore();
	dom = installDom({ performanceObserver: true });
	const images = createImageScheduler();
	assert.equal(dom.performanceObservers.length, 0, 'nothing at creation');
	const img = dom.element();
	images.add(img, '/first.jpg');
	dom.report(img, false);
	await flush();
	assert.equal(dom.performanceObservers.length, 1);
	assert.deepEqual(dom.performanceObservers[0].types, ['resource']);
	images.destroy();
	assert.deepEqual(dom.performanceObservers[0].types, [], 'disconnected');
});

/* --- setSource() --- */

test('setSource() puts a source on the element at once, by the CORS rule, and takes it from a binding', async () => {
	const images = make({ crossOrigin: () => 'anonymous' });
	const img = dom.element();
	const handle = images.add(img, '/managed.jpg');
	const loaded = images.setSource(img, '/in-hand.jpg');
	await flush();
	assert.equal(img.getAttribute('crossorigin'), 'anonymous');
	assert.equal(img.getAttribute('src'), '/in-hand.jpg');
	assert.equal(img.getAttribute('data-img'), null, 'no state attribute: the page has it');
	assert.deepEqual(requested(), ['/in-hand.jpg'], 'the binding it replaced never asked');
	await assert.rejects(handle.ready);
	dom.network.respond('/in-hand.jpg');
	assert.equal(await loaded, img);
	assert.equal(images.isLoaded('/in-hand.jpg'), true);
});

test("setSource() keeps the element's own crossorigin and fetchpriority, as its markup had them", async () => {
	const images = make({ crossOrigin: null });
	const img = dom.element();
	img.setAttribute('crossorigin', 'use-credentials');
	img.setAttribute('fetchpriority', 'high');
	const handle = images.add(img, '/first.jpg');
	dom.report(img, false);
	await flush();
	assert.equal(img.getAttribute('fetchpriority'), 'low', 'the scheduler set its own hint');
	images.setSource(img, '/second.jpg');
	await flush();
	assert.equal(img.getAttribute('crossorigin'), 'use-credentials');
	assert.equal(img.getAttribute('fetchpriority'), 'high');
	await assert.rejects(handle.ready);
});

/* --- load() and prefetch() --- */

test('load() answers per image and in the caller order, and keeps each image until release', async () => {
	const images = make({ background: 4, retries: 0 });
	const batch = images.load(['/1.jpg', '/2.jpg', '/3.jpg'], { priority: 'soon', decode: true });
	await flush();
	assert.deepEqual(requestedWith(), [
		['/1.jpg', 'low'],
		['/2.jpg', 'low'],
		['/3.jpg', 'low']
	]);
	dom.network.respond('/3.jpg');
	const third = await batch.items[2];
	assert.equal(third.url, '/3.jpg');
	assert.equal(third.img.complete, true);
	assert.ok(third.img.decodeCalls >= 1);
	dom.network.respond('/2.jpg', false);
	await assert.rejects(batch.items[1]);
	dom.network.respond('/1.jpg');
	const all = await batch.all;
	assert.deepEqual(
		all.map((r) => [r.ok, r.url]),
		[
			[true, '/1.jpg'],
			[false, undefined],
			[true, '/3.jpg']
		]
	);
	batch.release();
});

test('load() defaults to high, and resolves at once for a source already loaded', async () => {
	const images = make();
	const first = images.load('/now.jpg');
	await flush();
	assert.deepEqual(requestedWith(), [['/now.jpg', 'high']]);
	dom.network.respond('/now.jpg');
	await first.items[0];
	const again = images.load('/now.jpg');
	const value = await again.items[0];
	assert.equal(value.url, '/now.jpg');
	assert.equal(dom.network.requests.length, 1);
});

test('load() shares a request with elements, and release() drops what is still queued', async () => {
	const images = make({ background: 1 });
	const img = dom.element();
	images.add(img, '/shared.jpg');
	dom.report(img, true);
	await flush();
	const batch = images.load(['/shared.jpg', '/queued.jpg'], { priority: 'idle' });
	await flush();
	assert.deepEqual(requested(), ['/shared.jpg']);
	batch.release();
	dom.network.respond('/shared.jpg');
	await flush();
	assert.deepEqual(requested(), ['/shared.jpg']);
	assert.equal(img.getAttribute('data-img'), 'ready');
	await assert.rejects(batch.items[1], /released/);
});

test('load() passes crossOrigin to its request', async () => {
	const images = make();
	images.load('/texture.jpg', { crossOrigin: 'anonymous' });
	await flush();
	assert.equal(dom.network.requests[0].mode, 'anonymous');
});

test('under Save-Data, prefetch() does nothing and only high-priority loads go ahead', async () => {
	dom.connection.saveData = true;
	const images = make();
	images.prefetch(['/p1.jpg']);
	const low = images.load(['/l1.jpg'], { priority: 'soon' });
	const high = images.load(['/h1.jpg']);
	await flush();
	assert.deepEqual(requested(), ['/h1.jpg']);
	await assert.rejects(low.items[0], /save-data/);
	dom.network.respond('/h1.jpg');
	assert.equal((await high.items[0]).url, '/h1.jpg');
});

test('prefetch() goes through the background queue, and later elements load from the cache', async () => {
	const images = make({ background: 1 });
	images.prefetch(['/pf/1.jpg', '/pf/2.jpg']);
	await flush();
	assert.deepEqual(requestedWith(), [['/pf/1.jpg', 'low']]);
	dom.network.respond('/pf/1.jpg');
	await flush();
	dom.network.respond('/pf/2.jpg');
	await flush();
	const img = dom.element();
	const handle = images.add(img, '/pf/2.jpg');
	dom.report(img, true);
	await handle.ready;
	assert.equal(dom.network.requests.length, 2);
});

test('an element for a source a prefetch is still loading joins that request', async () => {
	const images = make();
	images.prefetch(['/join.jpg']);
	await flush();
	const img = dom.element();
	const handle = images.add(img, '/join.jpg');
	dom.report(img, true);
	await flush();
	dom.network.respond('/join.jpg');
	await handle.ready;
	assert.equal(dom.network.requests.length, 1);
	assert.equal(img.getAttribute('src'), '/join.jpg');
});

test('an element on screen raises a prefetch still waiting its turn', async () => {
	const images = make({ background: 1 });
	const busy = dom.element();
	images.add(busy, '/busy.jpg');
	dom.report(busy, false);
	images.prefetch(['/raise.jpg']);
	await flush();
	const img = dom.element();
	images.add(img, '/raise.jpg');
	dom.report(img, true);
	await flush();
	assert.deepEqual(requestedWith(), [
		['/busy.jpg', 'low'],
		['/raise.jpg', 'high']
	]);
});

test('prefetching the same sources again and again makes one request each', async () => {
	// A reactive caller (a Svelte $: block, an effect) asks again on every change.
	const images = make({ background: 1 });
	for (let i = 0; i < 20; i++) images.prefetch(['/again/1.jpg', '/again/2.jpg']);
	await flush();
	dom.network.respond('/again/1.jpg');
	await flush();
	for (let i = 0; i < 20; i++) images.prefetch(['/again/1.jpg', '/again/2.jpg']);
	await flush();
	dom.network.respond('/again/2.jpg');
	await flush();
	assert.deepEqual(requested(), ['/again/1.jpg', '/again/2.jpg']);
	assert.equal(images.stats().queued, 0);
});

test('prefetch() skips a source that failed, while an element still tries it', async () => {
	const images = make({ retries: 0 });
	images.prefetch(['/gone.jpg']);
	await flush();
	dom.network.respond('/gone.jpg', false);
	await flush();
	images.prefetch(['/gone.jpg']);
	await flush();
	assert.equal(dom.network.requests.length, 1, 'not prefetched again');
	const img = dom.element();
	images.add(img, '/gone.jpg');
	dom.report(img, true);
	await flush();
	assert.equal(dom.network.requests.length, 2, 'an element asks again');
});

test('prefetch() returns a handle whose release drops what has not started, unless something else wants it', async () => {
	const images = make({ background: 1 });
	const busy = dom.element();
	images.add(busy, '/busy.jpg');
	dom.report(busy, false);
	const first = images.prefetch(['/r/x.jpg', '/r/y.jpg']);
	const second = images.prefetch(['/r/y.jpg']);
	await flush();
	first.release();
	dom.network.respond('/busy.jpg');
	await flush();
	assert.deepEqual(requested(), ['/busy.jpg', '/r/y.jpg']);
	second.release();
	second.release();
	assert.equal(images.stats().loading, 1, 'one already loading carries on');
});

test('under Save-Data, prefetch() still returns a handle', () => {
	dom.connection.saveData = true;
	const images = make();
	const handle = images.prefetch(['/s.jpg']);
	handle.release();
	assert.deepEqual(requested(), []);
});

test('idle() resolves once nothing at that priority or above is left', async () => {
	const images = make();
	const img = dom.element();
	images.add(img, '/i.jpg');
	dom.report(img, false);
	await flush();
	let done = false;
	images.idle('soon').then(() => {
		done = true;
	});
	await flush();
	assert.equal(done, false);
	dom.network.respond('/i.jpg');
	await flush();
	assert.equal(done, true);
});

const watchIdle = (images, priority) => {
	const watch = { done: false };
	images.idle(priority).then(() => {
		watch.done = true;
	});
	return watch;
};

test('idle() waits for an image still being decoded before it shows: it is loading until then', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	dom.network.decodeMode = 'hang';
	const images = make({ decodeTimeout: 150 });
	const img = dom.element();
	images.add(img, '/decoding.jpg');
	dom.report(img, true);
	await flush();
	const watch = watchIdle(images, 'high');
	dom.network.respond('/decoding.jpg');
	await flush();
	assert.equal(img.getAttribute('data-img'), 'loading');
	assert.equal(watch.done, false, 'its file is in, but it is not shown yet');
	t.mock.timers.tick(150);
	await flush();
	await flush();
	assert.equal(img.getAttribute('data-img'), 'ready');
	assert.equal(watch.done, true);
});

test('idle() waits for images the observer has not measured yet, whatever their priority turns out to be', async () => {
	const images = make();
	const img = dom.element();
	images.add(img, '/held.jpg');
	const soon = watchIdle(images, 'soon');
	const high = watchIdle(images, 'high');
	await flush();
	assert.equal(soon.done, false, 'held, not idle');
	assert.equal(high.done, false, 'it may turn out to be on screen');
	dom.report(img, false);
	await flush();
	assert.equal(high.done, true, 'measured off screen: nothing at high');
	assert.equal(soon.done, false);
	dom.network.respond('/held.jpg');
	await flush();
	assert.equal(soon.done, true);
});

test('idle() lets go once a held image needs nothing more: released, or delivered from what is already loaded', async () => {
	const images = make();
	const first = dom.element();
	images.add(first, '/loaded.jpg');
	dom.report(first, true);
	await flush();
	dom.network.respond('/loaded.jpg');
	await flush();
	const cached = dom.element();
	images.add(cached, '/loaded.jpg');
	const released = dom.element();
	const handle = images.add(released, '/never.jpg');
	const watch = watchIdle(images, 'soon');
	await flush();
	assert.equal(watch.done, false);
	handle.release();
	await flush();
	assert.equal(watch.done, true, 'an image whose source is already loaded is not waited for');
	assert.deepEqual(requested(), ['/loaded.jpg']);
});

test('idle() counts what is added after it was called, held or queued, until it resolves', async () => {
	const images = make({ background: 1 });
	const a = dom.element();
	images.add(a, '/a.jpg');
	dom.report(a, false);
	await flush();
	const watch = watchIdle(images, 'idle');
	const late = dom.element();
	images.add(late, '/late.jpg');
	images.prefetch(['/later.jpg']);
	dom.network.respond('/a.jpg');
	await flush();
	dom.network.respond('/later.jpg');
	await flush();
	assert.equal(watch.done, false, 'the late image is still held');
	dom.report(late, false);
	await flush();
	assert.equal(watch.done, false, 'and now queued');
	dom.network.respond('/late.jpg');
	await flush();
	assert.equal(watch.done, true);
});

test('destroy() releases everything and refuses further use', async () => {
	const images = make();
	const img = dom.element();
	const handle = images.add(img, '/gone.jpg');
	dom.report(img, true);
	await flush();
	images.destroy();
	await assert.rejects(handle.ready);
	assert.equal(
		dom.observers.every((o) => o.disconnected),
		true
	);
	assert.throws(() => images.add(dom.element(), '/after.jpg'), /destroyed/);
});
