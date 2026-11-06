import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { imagesIn, placeholderOf, placeholdersFor } from './placeholders-node.js';

let site;

/** A product shot: a dark shape on a white field. */
const product = (width = 480, height = 320) =>
	sharp({ create: { width, height, channels: 3, background: '#ffffff' } })
		.composite([
			{
				input: {
					create: {
						width: width >> 1,
						height: height >> 1,
						channels: 3,
						background: '#202830'
					}
				},
				left: width >> 2,
				top: height >> 2
			}
		])
		.png()
		.toBuffer();

/** Pixels that differ from their neighbours: they don't survive being made small. */
const noise = (width, height) => {
	const pixels = Buffer.alloc(width * height * 3);
	for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 7919 + (i >> 5) * 104729) % 256;
	return pixels;
};

/** A photograph, as far as the border test sees: light across it and down it, and grain. */
const photo = (width = 480, height = 320) => {
	const pixels = noise(width, height);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const i = (y * width + x) * 3;
			pixels[i] = (pixels[i] >> 3) + Math.round((x / width) * 220);
			pixels[i + 1] = (pixels[i + 1] >> 3) + Math.round((y / height) * 220);
			pixels[i + 2] = (pixels[i + 2] >> 3) + 100;
		}
	return sharp(pixels, { raw: { width, height, channels: 3 } })
		.jpeg()
		.toBuffer();
};

const decode = (uri) => Buffer.from(uri.slice(uri.indexOf(',') + 1), 'base64');

before(async () => {
	site = mkdtempSync(join(tmpdir(), 'viewlines-placeholders-'));
	mkdirSync(join(site, 'photos'));
	mkdirSync(join(site, 'blog', 'img'), { recursive: true });
	mkdirSync(join(site, '.cache'));
	writeFileSync(join(site, 'photos', '1.jpg'), await photo());
	writeFileSync(join(site, 'logo.png'), await product());
	writeFileSync(join(site, 'blog', 'img', '2.png'), await product(200, 200));
	writeFileSync(join(site, 'notes.txt'), 'not an image');
	writeFileSync(join(site, '.cache', 'skip.png'), await product());
});

after(() => rmSync(site, { recursive: true, force: true }));

test('placeholderOf() takes a product shot on a flat field for flat, a photograph not', async () => {
	const flat = await placeholderOf(await product());
	const rough = await placeholderOf(await photo());
	assert.equal(flat.flat, true);
	assert.equal(rough.flat, false);
	for (const made of [flat, rough]) {
		assert.match(made.uri, /^data:image\/webp;base64,/);
		const meta = await sharp(decode(made.uri)).metadata();
		assert.equal(meta.format, 'webp');
		assert.equal(meta.width, 24);
		assert.equal(made.bytes, decode(made.uri).length);
	}
});

test('placeholderOf() reads a file, never makes an image bigger, and keeps a flat one short', async () => {
	const small = await placeholderOf(join(site, 'blog', 'img', '2.png'), { width: 400 });
	assert.equal((await sharp(decode(small.uri)).metadata()).width, 200);
	// A flat border round a busy middle: losslessly, longer than any placeholder may be, so it
	// goes the photograph's way.
	const busy = await sharp(noise(240, 160), { raw: { width: 240, height: 160, channels: 3 } })
		.extend({ top: 40, bottom: 40, left: 60, right: 60, background: '#ffffff' })
		.png()
		.toBuffer();
	const lossless = await sharp(busy)
		.resize({ width: 96, kernel: 'mitchell' })
		.webp({ lossless: true, effort: 6 })
		.toBuffer();
	assert.ok(Math.ceil(lossless.length / 3) * 4 > 3000, 'losslessly, it is too long');
	const capped = await placeholderOf(busy, { width: 96, flatQuality: 'lossless' });
	assert.equal(capped.flat, true);
	assert.ok(capped.bytes < lossless.length);
	assert.ok(capped.uri.length - 'data:image/webp;base64,'.length <= 3000, capped.uri.length);
});

test('imagesIn() files a folder’s images under their paths, from the folder or a root', async () => {
	assert.deepEqual(
		(await imagesIn([site])).map((image) => [image.key, image.src]),
		[
			['/blog/img/2.png', join(site, 'blog', 'img', '2.png')],
			['/logo.png', join(site, 'logo.png')],
			['/photos/1.jpg', join(site, 'photos', '1.jpg')]
		]
	);
	assert.deepEqual(
		(await imagesIn([join(site, 'photos')], { root: site })).map((image) => image.key),
		['/photos/1.jpg']
	);
});

test('imagesIn() reads a built page’s managed images, as placeholders() will look them up', async () => {
	const page = join(site, 'blog', 'post.html');
	writeFileSync(
		page,
		`<main>
			<img data-img-src="/photos/1.jpg" alt="">
			<img data-img-src="img/2.png" alt="">
			<img data-img-src="https://res.example.com/a.jpg" data-img-srcset="https://res.example.com/w_400,h_300/a.jpg 400w, https://res.example.com/w_800,h_600/a.jpg 800w">
			<img data-img-srcset='/s-100.jpg 100w, /s-150.jpg 150w'>
			<img data-img-src="/q.jpg?a=1&amp;b=2">
			<img src="/plain.jpg" alt="not managed">
			<img data-img-src="/photos/1.jpg" alt="again">
		</main>`
	);
	assert.deepEqual(
		(await imagesIn([page], { root: site })).map((image) => [image.key, image.src]),
		[
			['/photos/1.jpg', join(site, 'photos', '1.jpg')],
			['/blog/img/2.png', join(site, 'blog', 'img', '2.png')],
			['/a.jpg', 'https://res.example.com/w_400,h_300/a.jpg'],
			['/s-100.jpg', join(site, 's-150.jpg')],
			['/q.jpg', join(site, 'q.jpg')]
		]
	);
});

/** fetch, answering each URL from `routes`. */
function serve(routes) {
	const saved = globalThis.fetch;
	globalThis.fetch = async (url) => {
		const route = routes[url];
		if (route === undefined) return new Response('', { status: 404 });
		if (route instanceof Uint8Array)
			return new Response(route, { headers: { 'content-type': 'image/png' } });
		return new Response(route, { headers: { 'content-type': 'text/html' } });
	};
	return () => (globalThis.fetch = saved);
}

test('imagesIn() reads a sitemap’s pages, and leaves out one it can’t read', async () => {
	const restore = serve({
		'https://example.com/sitemap.xml':
			'<sitemapindex><sitemap><loc>https://example.com/pages.xml</loc></sitemap></sitemapindex>',
		'https://example.com/pages.xml':
			'<urlset><url><loc>https://example.com/</loc></url><url><loc>https://example.com/gone</loc></url></urlset>',
		'https://example.com/':
			'<img data-img-src="/hero.jpg"><img data-img-src="https://cdn.example.com/x.jpg">'
	});
	const skipped = [];
	const images = await imagesIn(['https://example.com/sitemap.xml'], {
		onSkip: (url, reason) => skipped.push([url, reason])
	});
	restore();
	assert.deepEqual(
		images.map((image) => [image.key, image.src]),
		[
			['/hero.jpg', 'https://example.com/hero.jpg'],
			['/x.jpg', 'https://cdn.example.com/x.jpg']
		]
	);
	assert.deepEqual(skipped, [
		['https://example.com/gone', 'https://example.com/gone answered 404']
	]);
});

test('imagesIn() takes a .json list of URLs, and of keys of the site’s own', async () => {
	const list = join(site, 'list.json');
	writeFileSync(
		list,
		JSON.stringify([
			'https://cdn.example.com/x.jpg',
			{ key: 'poster:abc', src: 'https://image.example.com/abc/thumbnail.png' },
			{ key: 'logo', src: 'logo.png' },
			{ key: 'no source' }
		])
	);
	assert.deepEqual(
		(await imagesIn([list])).map((image) => [image.key, image.src]),
		[
			['/x.jpg', 'https://cdn.example.com/x.jpg'],
			['poster:abc', 'https://image.example.com/abc/thumbnail.png'],
			['logo', join(site, 'logo.png')]
		]
	);
});

test('placeholdersFor() makes each, keeps what a map had, and says which got none', async () => {
	const restore = serve({
		'https://example.com/remote.png': new Uint8Array(await product()),
		'https://example.com/page': '<html></html>'
	});
	const { map, made, kept, failed } = await placeholdersFor(
		[
			{ key: '/photos/1.jpg', src: join(site, 'photos', '1.jpg') },
			{ key: '/kept.jpg', src: join(site, 'not-there.jpg') },
			{ key: '/remote.png', src: 'https://example.com/remote.png' },
			{ key: '/missing.jpg', src: join(site, 'missing.jpg') },
			{ key: '/page', src: 'https://example.com/page' }
		],
		{ previous: { '/kept.jpg': 'data:image/webp;base64,KEPT' } }
	);
	restore();
	assert.deepEqual(Object.keys(map), ['/kept.jpg', '/photos/1.jpg', '/remote.png']);
	assert.equal(map['/kept.jpg'], 'data:image/webp;base64,KEPT');
	assert.equal(made, 2);
	assert.equal(kept, 1);
	assert.deepEqual(
		failed.map((f) => [f.key, f.reason.startsWith('ENOENT') ? 'ENOENT' : f.reason]),
		[
			['/missing.jpg', 'ENOENT'],
			['/page', 'is text/html, not an image']
		]
	);
});

const cli = (...args) =>
	spawnSync(process.execPath, [new URL('./cli.js', import.meta.url).pathname, ...args], {
		encoding: 'utf8'
	});

test('`viewlines placeholders` writes a map, an entry a line, and keeps it on the next run', () => {
	const out = join(site, 'out.json');
	const first = cli('placeholders', site, '--out', out);
	assert.equal(first.status, 0, first.stderr);
	assert.match(first.stdout, /3 placeholders \(3 made, 0 kept\)/);
	const text = readFileSync(out, 'utf8');
	assert.deepEqual(Object.keys(JSON.parse(text).m), [
		'/blog/img/2.png',
		'/logo.png',
		'/photos/1.jpg'
	]);
	assert.equal(JSON.parse(text).v, 1);
	assert.equal(text.split('\n').filter((line) => line.startsWith('"/')).length, 3);
	const second = cli('placeholders', site, '--out', out);
	assert.match(second.stdout, /3 placeholders \(0 made, 3 kept\)/);
	const fresh = cli('placeholders', site, '--out', out, '--fresh');
	assert.match(fresh.stdout, /\(3 made, 0 kept\)/);
});

test('`viewlines placeholders --dry-run` lists the images, and writes nothing', () => {
	const out = join(site, 'dry.json');
	const run = cli('placeholders', join(site, 'photos'), '--root', site, '--out', out, '--dry-run');
	assert.equal(run.status, 0, run.stderr);
	assert.match(run.stdout, /^\/photos\/1\.jpg {2}<- {2}.+1\.jpg\n1 image\n$/);
	assert.equal(existsSync(out), false);
});

test('`viewlines` says how to use it, and refuses what it doesn’t take', () => {
	assert.equal(cli('--help').status, 0);
	assert.match(cli('placeholders', '--help').stdout, /^Usage: viewlines placeholders/);
	for (const args of [
		[],
		['nope'],
		['placeholders'],
		['placeholders', site, '--width', '0'],
		['placeholders', site, '--nope']
	]) {
		const run = cli(...args);
		assert.equal(run.status, 2, args.join(' '));
		assert.match(run.stderr, /Usage: viewlines placeholders/);
	}
});
