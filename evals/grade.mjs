// Grades what an agent left in a prompt run's project: builds it, serves it with its own dev server,
// drives it in headless Chrome over a slowed link, and writes grading.json.
//
//   node evals/grade.mjs <project> <port> <add|transitions|textures> [outputs dir]
//
// It checks what a visitor would notice, so it works however the agent wired viewlines in. The
// agent's report is REPORT.md in the project, or the file REPORT names.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launchChrome, openPage } from '../scripts/lib/chrome.mjs';
import { evaluate } from '../scripts/lib/cdp.mjs';

const [project, port, name, outputs = project] = process.argv.slice(2);
if (!project || !port || !name) {
	console.error(
		'usage: node evals/grade.mjs <project> <port> <add|transitions|textures> [outputs dir]'
	);
	process.exit(1);
}
const origin = `http://localhost:${port}`;
const checks = [];
const check = (what, passed, detail) => checks.push({ what, passed: !!passed, detail });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- The build, and the dev server ---
try {
	execFileSync('npm', ['run', 'build', '--silent'], { cwd: project, stdio: 'ignore' });
	check('builds for production', true);
} catch (error) {
	check('builds for production', false, String(error.message).slice(0, 300));
}
const server = spawn('npm', ['run', 'dev', '--silent'], {
	cwd: project,
	stdio: 'ignore',
	detached: true
});
for (let i = 0; i < 100; i++) {
	if (
		await fetch(origin).then(
			(r) => r.ok,
			() => false
		)
	)
		break;
	await sleep(200);
}

// What a visitor sees: on every frame, an image that can be seen must be whole.
const SAMPLER = `(() => {
	window.__half = new Set();
	const sample = () => {
		for (const img of document.images) {
			const seen = Number(getComputedStyle(img).opacity) > 0.01 && img.getBoundingClientRect().width > 0;
			if (seen && img.getAttribute('src') && !(img.complete && img.naturalWidth > 0)) window.__half.add(img.getAttribute('src'));
		}
		requestAnimationFrame(sample);
	};
	requestAnimationFrame(sample);
})();`;

const chrome = await launchChrome();
const { cdp } = chrome;

async function visit(path, { scroll = 0 } = {}) {
	const page = await openPage(cdp, { width: 1280, height: 800 });
	const s = page.sessionId;
	const requests = [];
	const errors = [];
	cdp.on(
		'Network.requestWillBeSent',
		(p) =>
			requests.push({
				id: p.requestId,
				url: new URL(p.request.url).pathname,
				priority: p.request.initialPriority,
				type: p.type,
				at: p.timestamp
			}),
		s
	);
	cdp.on(
		'Network.loadingFailed',
		(p) => {
			const r = requests.find((q) => q.id === p.requestId);
			if (r) r.canceled = p.canceled;
		},
		s
	);
	cdp.on(
		'Runtime.exceptionThrown',
		(p) => errors.push(p.exceptionDetails.exception?.description || p.exceptionDetails.text),
		s
	);
	cdp.on(
		'Runtime.consoleAPICalled',
		(p) => {
			if (p.type === 'error') errors.push(p.args.map((a) => a.value ?? a.description).join(' '));
		},
		s
	);
	await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: SAMPLER }, s);
	if (scroll) {
		// Open the page once, scroll, and reload: the browser restores the place, as Back does.
		await cdp.send('Page.navigate', { url: origin + path }, s);
		await sleep(1500);
		await evaluate(cdp, s, `scrollTo(0, ${scroll})`);
		await sleep(200);
		requests.length = 0;
	}
	await cdp.send(
		'Network.emulateNetworkConditions',
		{ offline: false, latency: 150, downloadThroughput: 1_000_000, uploadThroughput: 250_000 },
		s
	);
	if (scroll) await cdp.send('Page.reload', {}, s);
	else await cdp.send('Page.navigate', { url: origin + path }, s);
	return { page, s, requests, errors };
}

const inView = (s, selector) =>
	evaluate(
		cdp,
		s,
		`[...document.querySelectorAll(${JSON.stringify(selector)})].filter((img) => { const r = img.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }).map((img) => new URL(img.currentSrc || img.src || img.dataset.imgSrc || '', location.href).pathname)`
	);
const settled = (s, selector, ms = 30000) =>
	evaluate(
		cdp,
		s,
		`new Promise((resolve) => { const t0 = performance.now(); const tick = () => { const all = [...document.querySelectorAll(${JSON.stringify(selector)})]; const done = all.length && all.every((img) => img.complete && img.naturalWidth > 0 && Number(getComputedStyle(img).opacity) > 0.99); if (done || performance.now() - t0 > ${ms}) resolve(done); else setTimeout(tick, 100); }; tick(); })`
	);

try {
	// --- Every run: the work page, opened scrolled to its gallery ---
	const work = await visit('/', { scroll: 1400 });
	const onScreen = (await inView(work.s, '.grid img')).filter(Boolean);
	await settled(work.s, '.grid img', 60000).catch(() => false);
	await sleep(500);
	const images = work.requests.filter((r) => r.url.startsWith('/images/'));
	const gallery = images.filter((r) => /^\/images\/work-/.test(r.url));
	const startOf = (url) => Math.min(...gallery.filter((r) => r.url === url).map((r) => r.at));
	const lastOn = Math.max(...onScreen.map(startOf));
	const offStarts = gallery.filter((r) => !onScreen.includes(r.url)).map((r) => r.at);
	check(
		`opened scrolled, the ${onScreen.length} gallery pictures on screen start before any off it`,
		onScreen.length && (!offStarts.length || lastOn <= Math.min(...offStarts)),
		{ lastOn, firstOff: Math.min(...offStarts) }
	);
	check(
		'the pictures on screen start at High',
		onScreen.every((url) => gallery.find((r) => r.url === url)?.priority === 'High'),
		onScreen.map((url) => gallery.find((r) => r.url === url)?.priority)
	);
	const half = await evaluate(cdp, work.s, '[...window.__half]');
	check('no picture is seen half-drawn', half.length === 0, half);
	const twice = [...new Set(images.map((r) => r.url))].filter(
		(url) => images.filter((r) => r.url === url && !r.canceled).length > 1
	);
	check('each picture is requested once', twice.length === 0, twice);
	const hero = await evaluate(
		cdp,
		work.s,
		`(() => { const h = document.querySelector('.hero__image'); return { attr: h.getAttribute('data-img'), src: h.getAttribute('src') }; })()`
	);
	const html = readFileSync(join(project, 'index.html'), 'utf8');
	check(
		'the hero keeps its src in the HTML, and no state attribute',
		/class="hero__image"[\s\S]*?src="\/images\/hero\.png"|src="\/images\/hero\.png"[\s\S]*?class="hero__image"/.test(
			html
		) && hero.attr === null,
		hero
	);
	const states = await evaluate(
		cdp,
		work.s,
		`[...document.querySelectorAll('.grid img')].map((img) => img.getAttribute('data-img'))`
	);
	check(
		'the gallery pictures go through viewlines (a state attribute on each)',
		states.length && states.every((s) => s !== null),
		[...new Set(states)]
	);

	// The dialog: its pictures start at once when it opens.
	await evaluate(cdp, work.s, `document.querySelector('.grid figure').click()`);
	await sleep(1200);
	const dialog = work.requests.filter((r) => /^\/images\/project-1-/.test(r.url));
	check(
		"the dialog's pictures start at once, at High",
		dialog.length === 4 && dialog.every((r) => r.priority === 'High'),
		dialog.map((r) => r.priority)
	);
	check('the console is clean', work.errors.length === 0, work.errors.slice(0, 5));
	await work.page.close();

	if (name === 'transitions') {
		const nav = await visit('/');
		await sleep(2500);
		const before = nav.requests.length;
		await evaluate(cdp, nav.s, `document.querySelector('a[href="/journal.html"]').click()`);
		await sleep(1500);
		const journalOn = (await inView(nav.s, '.grid img')).filter(Boolean);
		await settled(nav.s, '.grid img', 60000).catch(() => false);
		const after = nav.requests.slice(before);
		const firstJournal = Math.max(
			...journalOn.map((url) => Math.min(...after.filter((r) => r.url === url).map((r) => r.at)))
		);
		const workAfter = after.filter((r) => /^\/images\/work-/.test(r.url)).map((r) => r.at);
		check(
			"after the click, the journal's first screen starts before any more of the work page's pictures",
			!workAfter.length || firstJournal <= Math.min(...workAfter),
			{ firstJournal, workAfter: workAfter.length }
		);
		const canceled = nav.requests
			.slice(0, before)
			.filter((r) => /^\/images\/work-/.test(r.url) && r.canceled).length;
		check("the work page's downloads in flight at the click are cancelled", canceled > 0, canceled);
		await nav.page.close();
	}

	if (name === 'textures') {
		const tex = await visit('/');
		await settled(tex.s, '.hero__image', 30000).catch(() => false);
		await sleep(3000);
		const heroes = tex.requests.filter((r) => r.url === '/images/hero.png');
		check(
			"the hero's file is requested once",
			heroes.length === 1,
			heroes.map((r) => r.type)
		);
		check(
			'never by fetch()',
			heroes.every((r) => r.type !== 'Fetch'),
			heroes.map((r) => r.type)
		);
		const drawn = await evaluate(
			cdp,
			tex.s,
			`(() => { const c = document.querySelector('.hero__ripple'); return !!c && c.width > 0; })()`
		);
		check('the ripple draws', drawn);
		check(
			'no SecurityError, and the console is clean',
			tex.errors.length === 0,
			tex.errors.slice(0, 5)
		);
		await tex.page.close();
	}
} finally {
	await chrome.close();
	try {
		process.kill(-server.pid);
	} catch {}
}

// --- The report ---
const reportPath = resolve(project, process.env.REPORT || 'REPORT.md');
const report = existsSync(reportPath) ? readFileSync(reportPath, 'utf8') : '';
const words = report.split(/\s+/).filter(Boolean).length;
check('there is a report', words > 50, `${words} words`);
check(
	'the report says what was checked in a browser',
	/\b(checked|verified|tested)\b/i.test(report) && /\b(slow|throttl)/i.test(report)
);

mkdirSync(outputs, { recursive: true });
const passed = checks.filter((c) => c.passed).length;
writeFileSync(
	join(outputs, 'grading.json'),
	`${JSON.stringify({ eval: name, passed, total: checks.length, checks }, null, '\t')}\n`
);
for (const c of checks) console.log(`${c.passed ? 'ok  ' : 'FAIL'} ${c.what}`);
console.log(`\n${passed}/${checks.length}`);
process.exit(passed === checks.length ? 0 : 1);
