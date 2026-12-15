#!/usr/bin/env node
// The `viewlines` command. One so far: `placeholders`, which writes the map that
// @webflow/viewlines/placeholders puts on images. `viewlines placeholders --help` says how.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import { imagesIn, placeholdersFor } from './placeholders-node.js';

const USAGE = `Usage: viewlines placeholders <input>... [options]

Writes a placeholder for each image, a tiny WebP of it as a data: URL, filed under the path a
page names the image by. @webflow/viewlines/placeholders puts each on its image before the
image loads. Needs sharp: npm install --save-dev sharp.

An input is an image file or a folder of them, an image's URL, a page (a built .html file or a
URL) whose managed images it reads, a sitemap (.xml), or a .json list of URLs or of
{ "key", "src" }.

Options:
  --out <file>         where the map goes (placeholders.json)
  --root <folder>      the folder the site's paths start from (for a folder, itself; for a
                       page, its own folder)
  --width <px>         each placeholder's width (24)
  --quality <0-100>    a photograph's WebP quality (68)
  --flat-quality <q>   the quality for an image on a flat background, or lossless (88)
  --concurrency <n>    images made, or pages read, at once (8)
  --fresh              make every placeholder again, not only those the map hasn't got
  --dry-run            list the images, and make nothing
  --help               this
`;

function usage(message) {
	process.stderr.write(`${message}\n\n${USAGE}`);
	process.exit(2);
}

const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KB`;

const [command, ...rest] = process.argv.slice(2);
if (command === '--help' || command === '-h') {
	process.stdout.write(USAGE);
	process.exit(0);
}
if (command !== 'placeholders')
	usage(command ? `viewlines: there's no "${command}" command.` : 'viewlines: a command, please.');

let parsed;
try {
	parsed = parseArgs({
		args: rest,
		allowPositionals: true,
		options: {
			out: { type: 'string', default: 'placeholders.json' },
			root: { type: 'string' },
			width: { type: 'string' },
			quality: { type: 'string' },
			'flat-quality': { type: 'string' },
			concurrency: { type: 'string' },
			fresh: { type: 'boolean' },
			'dry-run': { type: 'boolean' },
			help: { type: 'boolean' }
		}
	});
} catch (error) {
	usage(`viewlines placeholders: ${error.message}`);
}

const { values, positionals } = parsed;
if (values.help) {
	process.stdout.write(USAGE);
	process.exit(0);
}
if (!positionals.length)
	usage('viewlines placeholders: which images? Name files, folders, pages or URLs.');

const number = (name, min, max) => {
	if (values[name] === undefined) return undefined;
	const value = Number(values[name]);
	if (!Number.isInteger(value) || value < min || value > max)
		usage(`viewlines placeholders: --${name} takes a whole number from ${min} to ${max}.`);
	return value;
};

const options = {
	root: values.root,
	width: number('width', 1, 512),
	quality: number('quality', 0, 100),
	flatQuality: values['flat-quality'] === 'lossless' ? 'lossless' : number('flat-quality', 0, 100),
	concurrency: number('concurrency', 1, 64),
	onSkip: (url, reason) => process.stderr.write(`  skipped ${url}: ${reason}\n`)
};

/** The entries of a map made before, if `file` is one. */
function previousIn(file) {
	try {
		const json = JSON.parse(readFileSync(file, 'utf8'));
		return json && json.v === 1 && json.m && typeof json.m === 'object' ? json.m : null;
	} catch {
		return null;
	}
}

try {
	const images = await imagesIn(positionals, options);

	if (values['dry-run']) {
		for (const { key, src } of images) process.stdout.write(`${key}  <-  ${src}\n`);
		process.stdout.write(`${images.length} image${images.length === 1 ? '' : 's'}\n`);
		process.exit(0);
	}

	try {
		await import('sharp');
	} catch {
		process.stderr.write(
			'viewlines placeholders: encoding them needs sharp. Install it beside viewlines: npm install --save-dev sharp\n'
		);
		process.exit(1);
	}

	const previous = values.fresh || !existsSync(values.out) ? null : previousIn(values.out);
	const { map, made, kept, failed } = await placeholdersFor(images, { ...options, previous });
	const keys = Object.keys(map);

	// One entry a line, so a map that's committed changes by a line for each image that did.
	const lines = keys.map((key) => `\n${JSON.stringify(key)}:${JSON.stringify(map[key])}`);
	const json = `{"v":1,"m":{${lines.join(',')}\n}}\n`;
	writeFileSync(values.out, json);

	process.stdout.write(
		`${values.out}: ${keys.length} placeholder${keys.length === 1 ? '' : 's'} (${made} made, ${kept} kept), ${kb(json.length)}, ${kb(gzipSync(json).length)} gzipped\n`
	);
	for (const { key, src, reason } of failed)
		process.stderr.write(`  none for ${key} (${src}): ${reason}\n`);
	if (images.length && !keys.length) process.exitCode = 1;
} catch (error) {
	process.stderr.write(`viewlines placeholders: ${error.message}\n`);
	process.exit(1);
}
