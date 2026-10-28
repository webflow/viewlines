// Launches Google Chrome, headless, and connects to it over the DevTools protocol. CHROME points it
// at another binary.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CDP } from './cdp.mjs';

const CANDIDATES = [
	'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
	'/usr/bin/google-chrome',
	'/usr/bin/google-chrome-stable',
	'/usr/bin/chromium',
	'/usr/bin/chromium-browser'
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launchChrome() {
	const binary = process.env.CHROME || CANDIDATES.find((path) => existsSync(path));
	if (!binary) throw new Error('No Chrome found: set CHROME to its binary.');
	const profile = mkdtempSync(join(tmpdir(), 'viewlines-chrome-'));
	const proc = spawn(
		binary,
		[
			'--headless=new',
			'--remote-debugging-port=0',
			`--user-data-dir=${profile}`,
			'--no-first-run',
			'--no-default-browser-check',
			'--disable-extensions',
			'--disable-component-update',
			'--disable-background-networking',
			'--disable-sync',
			'--mute-audio',
			'--password-store=basic',
			'--use-mock-keychain',
			// WebGL in a headless browser runs on SwiftShader, which Chrome only allows when asked.
			'--enable-unsafe-swiftshader',
			'--window-size=1280,800',
			// On CI, Chrome's own log, so a start that fails says why.
			...(process.env.CI ? ['--enable-logging=stderr'] : []),
			'about:blank'
		],
		{ stdio: ['ignore', 'ignore', 'pipe'] }
	);
	let stderr = '';
	let exited = null;
	proc.stderr.on('data', (d) => (stderr += d));
	proc.on('exit', (code, signal) => (exited = code ?? signal));
	const portFile = join(profile, 'DevToolsActivePort');
	// Up to 30 s: a first start on a fresh CI machine is slow.
	for (let i = 0; i < 600 && !existsSync(portFile) && exited === null; i++) await sleep(50);
	if (!existsSync(portFile)) {
		throw new Error(
			`Chrome (${binary}) did not start: ${exited === null ? 'no DevTools port in 30 s' : `it exited (${exited})`}\n${stderr.slice(-3000)}`
		);
	}
	await sleep(50);
	const [port, path] = readFileSync(portFile, 'utf8').trim().split('\n');
	const cdp = await CDP.connect(`ws://127.0.0.1:${port}${path}`);
	const version = await cdp.send('Browser.getVersion');
	return {
		cdp,
		version,
		async close() {
			try {
				await cdp.send('Browser.close');
			} catch {}
			cdp.close();
			await sleep(200);
			try {
				proc.kill('SIGKILL');
			} catch {}
			rmSync(profile, { recursive: true, force: true });
		}
	};
}

/** A fresh browser context and page, with Network and Runtime on. Returns { sessionId, close }. */
export async function openPage(cdp, { width = 1280, height = 800, dpr = 1 } = {}) {
	const { browserContextId } = await cdp.send('Target.createBrowserContext');
	const { targetId } = await cdp.send('Target.createTarget', {
		url: 'about:blank',
		browserContextId
	});
	const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
	await cdp.send('Network.enable', {}, sessionId);
	await cdp.send('Runtime.enable', {}, sessionId);
	await cdp.send('Page.enable', {}, sessionId);
	await cdp.send(
		'Emulation.setDeviceMetricsOverride',
		{ width, height, deviceScaleFactor: dpr, mobile: false },
		sessionId
	);
	return {
		sessionId,
		async close() {
			await cdp.send('Target.closeTarget', { targetId }).catch(() => {});
			await cdp.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
		}
	};
}
