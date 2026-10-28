// A test server: static files from `root`, generated images at /img/<w>x<h>/<seed>.png, a 404 at
// /missing/, and at /flaky/<w>x<h>/<seed>.png an image whose first request gets a 503. Image bodies go out over one shaped link that shares `rate` bytes a second evenly
// between every response in flight, as most CDNs share HTTP/2 bandwidth between requests of equal
// priority, so a page that asks for everything at once gets its first screen last.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { noisePng } from './png.mjs';

const TYPES = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json',
	'.png': 'image/png',
	'.svg': 'image/svg+xml'
};
const TICK_MS = 5;

export function startServer({ root, rate = 0, cors = false }) {
	const log = [];
	const images = new Map();
	const failedOnce = new Set();
	const streams = new Set();
	let timer = null;

	const pump = () => {
		if (!streams.size) {
			clearInterval(timer);
			timer = null;
			return;
		}
		const share = Math.max(1, Math.floor((rate * TICK_MS) / 1000 / streams.size));
		for (const s of [...streams]) {
			const piece = s.body.subarray(s.sent, s.sent + share);
			s.sent += piece.length;
			s.res.write(piece);
			if (s.sent >= s.body.length) {
				streams.delete(s);
				s.res.end();
				s.entry.end = performance.now();
			}
		}
	};

	const send = (req, res, entry, status, type, body) => {
		// An error isn't kept: a retry has to reach the server again.
		const headers = {
			'content-type': type,
			'cache-control': status === 200 ? 'max-age=3600' : 'no-store'
		};
		if (cors) {
			headers['access-control-allow-origin'] = '*';
			headers['timing-allow-origin'] = '*';
		}
		if (!rate || !type.startsWith('image/') || status !== 200) {
			res.writeHead(status, headers);
			res.end(body);
			entry.end = performance.now();
			return;
		}
		headers['content-length'] = body.length;
		res.writeHead(status, headers);
		const s = { res, body, sent: 0, entry };
		streams.add(s);
		res.on('close', () => streams.delete(s));
		if (!timer) timer = setInterval(pump, TICK_MS);
	};

	const server = createServer(async (req, res) => {
		const url = new URL(req.url, 'http://localhost');
		const entry = {
			path: url.pathname + url.search,
			start: performance.now(),
			end: 0,
			origin: req.headers.origin || null
		};
		log.push(entry);
		const m = /^\/img\/(\d+)x(\d+)\/(\d+)\.png$/.exec(url.pathname);
		if (m) {
			const key = m.slice(1).join('/');
			if (!images.has(key)) images.set(key, noisePng(Number(m[1]), Number(m[2]), Number(m[3])));
			return send(req, res, entry, 200, 'image/png', images.get(key));
		}
		const flaky = /^\/flaky\/(\d+)x(\d+)\/(\d+)\.png$/.exec(url.pathname);
		if (flaky) {
			if (!failedOnce.has(url.pathname)) {
				failedOnce.add(url.pathname);
				return send(req, res, entry, 503, 'text/plain', 'busy');
			}
			const key = flaky.slice(1).join('/');
			if (!images.has(key))
				images.set(key, noisePng(Number(flaky[1]), Number(flaky[2]), Number(flaky[3])));
			return send(req, res, entry, 200, 'image/png', images.get(key));
		}
		if (url.pathname.startsWith('/missing/'))
			return send(req, res, entry, 404, 'text/plain', 'missing');
		const path = normalize(join(root, decodeURIComponent(url.pathname)));
		if (!path.startsWith(root)) return send(req, res, entry, 403, 'text/plain', 'no');
		try {
			const body = await readFile(path);
			send(req, res, entry, 200, TYPES[extname(path)] || 'application/octet-stream', body);
		} catch {
			send(req, res, entry, 404, 'text/plain', 'not found');
		}
	});

	return new Promise((resolve) => {
		server.listen(0, '127.0.0.1', () => {
			const { port } = server.address();
			resolve({
				origin: `http://127.0.0.1:${port}`,
				log,
				reset() {
					log.length = 0;
					failedOnce.clear();
				},
				close: () => new Promise((done) => server.close(done))
			});
		});
	});
}
