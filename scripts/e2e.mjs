// pnpm e2e: the built package in headless Chrome, over the DevTools protocol. Pages in test/e2e are
// served with their images over one shaped link that shares its bandwidth evenly (scripts/lib/
// server.mjs), so the order requests start in decides what arrives first, as on most CDNs.
// --no-build uses dist/ as it is.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launchChrome, openPage } from './lib/chrome.mjs';
import { evaluate } from './lib/cdp.mjs';
import { startServer } from './lib/server.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
if (!process.argv.includes('--no-build'))
	execFileSync('node', ['scripts/build.mjs'], { cwd: root, stdio: 'ignore' });

const pages = await startServer({ root, rate: 2_000_000 });
const other = await startServer({ root, rate: 0, cors: true });
const chrome = await launchChrome();
console.log(`${chrome.version.product}, ${process.platform} ${process.arch}`);

let failures = 0;
const check = (ok, what, detail) => {
	if (!ok) failures++;
	console.log(
		`${ok ? 'ok  ' : 'FAIL'} ${what}${!ok && detail !== undefined ? `\n     ${JSON.stringify(detail)}` : ''}`
	);
};

/** Opens `path` in a fresh context, waits for its `window.__result`, and returns it with the requests seen. */
async function run(path, { dpr = 1, reducedMotion = false } = {}) {
	const { cdp } = chrome;
	const page = await openPage(cdp, { dpr });
	const priorities = new Map();
	const errors = [];
	const offRequest = cdp.on(
		'Network.requestWillBeSent',
		(p) => priorities.set(new URL(p.request.url).pathname, p.request.initialPriority),
		page.sessionId
	);
	const offConsole = cdp.on(
		'Runtime.exceptionThrown',
		(p) => errors.push(p.exceptionDetails.exception?.description || p.exceptionDetails.text),
		page.sessionId
	);
	if (reducedMotion) {
		await cdp.send(
			'Emulation.setEmulatedMedia',
			{ features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] },
			page.sessionId
		);
	}
	pages.reset();
	other.reset();
	await cdp.send('Page.navigate', { url: `${pages.origin}${path}` }, page.sessionId);
	for (let i = 0; i < 200; i++) {
		if (
			await evaluate(cdp, page.sessionId, 'typeof window.__result !== "undefined"').catch(
				() => false
			)
		)
			break;
		await new Promise((r) => setTimeout(r, 50));
	}
	const result = await evaluate(cdp, page.sessionId, 'window.__result');
	offRequest();
	offConsole();
	await page.close();
	return { result, priorities, errors, log: [...pages.log], otherLog: [...other.log] };
}

const startOf = (log, url) => log.find((e) => e.path === url)?.start;

try {
	// Plain <img> first: the check below has to be able to see a half-drawn image.
	{
		const { result } = await run('/test/e2e/reveal.html?mode=plain');
		check(
			result.halfDrawn.length > 0,
			'plain <img> over the shaped link draws images in half-arrived (the check can see it)',
			result.halfDrawn.length
		);
	}
	{
		const { result, priorities, errors, log } = await run('/test/e2e/reveal.html?scrolled=900');
		check(result.halfDrawn.length === 0, 'no image is ever seen half-arrived', result.halfDrawn);
		check(
			result.states.every((s) => s === 'ready'),
			'every image ends ready',
			result.states
		);
		const off = result.all.filter((url) => !result.onScreen.includes(url));
		const lastOn = Math.max(...result.onScreen.map((url) => startOf(log, url)));
		const firstOff = Math.min(...off.map((url) => startOf(log, url)));
		check(
			result.onScreen.length > 0 && lastOn < firstOff,
			`opened scrolled, the ${result.onScreen.length} images on screen start before any of the ${off.length} off it`,
			{ lastOn, firstOff }
		);
		check(
			result.onScreen.every((url) => priorities.get(url) === 'High'),
			'on screen, at High priority',
			result.onScreen.map((url) => priorities.get(url))
		);
		check(
			off.every((url) => priorities.get(url) !== 'High' && priorities.get(url) !== 'VeryHigh'),
			'off screen, below High',
			off.map((url) => priorities.get(url))
		);
		check(result.transition === '0.2s', 'the states fade in, as the CSS says', result.transition);
		check(errors.length === 0, 'no errors', errors);
	}
	{
		const { result } = await run('/test/e2e/reveal.html', { reducedMotion: true });
		check(result.transition === '0s', 'with reduced motion, no fade', result.transition);
	}
	{
		const { result } = await run('/test/e2e/srcset.html', { dpr: 2 });
		check(
			result.plain.endsWith('/600.png') &&
				result.swap === result.plain &&
				result.inplace === result.plain,
			'srcset: swapped and in place pick the candidate a plain <img> picks (600w at 2x for 300px)',
			result
		);
	}
	{
		const { result, errors } = await run('/test/e2e/placeholders.html');
		const one = '/img/1200x800/1.png';
		const two = '/img/1200x800/2.png';
		check(
			errors.length === 0 &&
				result.given === 2 &&
				result.placeholder.one.startsWith('data:image/webp;base64,') &&
				result.placeholder.none === null &&
				result.decodes.one === 24 &&
				result.decodes.two === 24 &&
				result.whileLoading.one === result.placeholder.one &&
				result.whileLoading.two === result.placeholder.two &&
				result.whileLoading.none === '/img/1200x800/3.png' &&
				result.after.one === one &&
				result.after.two === two,
			"placeholders: a map's, given before bind(), decode and stay on until each image is whole",
			{ ...result, errors }
		);
	}
	{
		const { result, log } = await run('/test/e2e/error.html');
		check(
			result.outcome === 'error' && result.state === 'error' && result.opacity === '0',
			'an image that fails is error, hidden, and its ready rejects',
			result
		);
		const asked = log.filter((e) => e.path === '/missing/gone.png').length;
		check(asked === 1, 'a 404 is not tried again', asked);
	}
	{
		const { result, log } = await run('/test/e2e/retry.html');
		const asked = log.filter((e) => e.path === '/flaky/300x200/42.png');
		check(
			result.outcome === 'ready' &&
				result.state === 'ready' &&
				asked.length === 2 &&
				asked[1].start - asked[0].start >= 950,
			'a 503 is tried again a second later, and the image shows',
			{ result, gap: asked.length === 2 ? Math.round(asked[1].start - asked[0].start) : null }
		);
	}
	{
		const { result, log } = await run('/test/e2e/order.html');
		const off = result.opened.filter((o) => o.distance > 0);
		const started = off
			.map((o) => ({ ...o, start: startOf(log, o.url) }))
			.sort((a, b) => a.start - b.start);
		const inOrder = started.every((o, i) => i === 0 || o.distance >= started[i - 1].distance);
		check(
			inOrder && result.states.every((s) => s === 'ready'),
			`opened 3000 px down, the ${off.length} images off the screen start nearest first, above and below`,
			started.map((o) => `${o.url.split('/').pop()}:${o.distance}`)
		);
	}
	{
		const { result, log } = await run('/test/e2e/hero.html');
		check(
			result.heroState === null,
			'a server-rendered hero is left alone: no state attribute',
			result.heroState
		);
		check(result.lcp === 'hero', 'the hero is the LCP element', result.lcp);
		check(
			log.find((e) => e.path.startsWith('/img/'))?.path === '/img/1280x640/99.png',
			"the hero's request starts first"
		);
	}
	{
		const page = `/test/e2e/gl.html?images=${encodeURIComponent(other.origin)}`;
		const { result, otherLog } = await run(page);
		if (!result.gl) {
			check(true, 'textures: skipped, no WebGL in this browser');
		} else {
			check(result.mode === 'anonymous', "the <img> took the scheduler's CORS rule", result.mode);
			check(
				result.cors === 'uploaded',
				'a bitmap of an image loaded with CORS goes up as a texture',
				result.cors
			);
			check(result.noCors === 'SecurityError', 'one loaded without CORS is refused', result.noCors);
			const asked = otherLog.filter((e) => e.path === '/img/320x213/501.png').length;
			check(asked === 1, 'the shown image and its texture are one request', asked);
		}
	}
	{
		const { result, priorities } = await run('/test/e2e/hidden.html');
		check(
			result.closed.includes('/img/300x200/11.png') &&
				result.closed.includes('/img/300x200/14.png') &&
				!result.closed.includes('/img/300x200/12.png') &&
				!result.closed.includes('/img/300x200/13.png'),
			"an image the page doesn't render (display: none, a closed dialog) is not requested; one below the screen is",
			result.closed
		);
		check(
			result.inside === 'ready' && priorities.get('/img/300x200/13.png') === 'High',
			"a closed dialog's image starts at High as it opens, and shows",
			{ state: result.inside, priority: priorities.get('/img/300x200/13.png') }
		);
		check(
			!result.open.includes('/img/300x200/12.png') && result.hidden === 'pending',
			'the hidden column stays pending, never requested',
			result
		);
	}
	{
		const { result } = await run('/test/e2e/global.html');
		check(
			result.every((s) => s === 'ready'),
			'the script-tag build binds and shows its images',
			result
		);
	}
} finally {
	await chrome.close();
	await pages.close();
	await other.close();
}

console.log(failures ? `\n${failures} failed` : '\nAll good.');
process.exit(failures ? 1 : 0);
