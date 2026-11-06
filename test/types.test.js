// The hand-written declarations against the code: every export and every method is declared,
// and dist/ carries the declarations as written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as core from '../src/index.js';
import * as dom from '../src/dom.js';
import * as svelte from '../src/svelte.js';
import * as gl from '../src/gl.js';
import * as placeholders from '../src/placeholders.js';
import * as placeholdersNode from '../src/placeholders-node.js';
import { installDom } from '../src/fakes.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const built = existsSync(new URL('../dist/index.js', import.meta.url));
const modules = {
	index: core,
	dom: dom,
	svelte: svelte,
	gl: gl,
	placeholders: placeholders,
	'placeholders-node': placeholdersNode
};

test('each module declares exactly the functions it exports', () => {
	for (const [name, mod] of Object.entries(modules)) {
		const declared = [...read(`../src/${name}.d.ts`).matchAll(/^export function (\w+)/gm)].map(
			(m) => m[1]
		);
		assert.deepEqual(declared.sort(), Object.keys(mod).sort(), name);
	}
});

test('every method of a scheduler, and of the handle add() returns, is declared', () => {
	const dom = installDom();
	const declared = read('../src/index.d.ts');
	const block = (name) =>
		declared.slice(declared.indexOf(`export interface ${name}`)).split('\n}\n')[0];
	const images = core.createImageScheduler();
	for (const key of Object.keys(images))
		assert.match(block('ImageScheduler'), new RegExp(`\\b${key}\\(`), key);
	const handle = images.add(dom.element(), '/a.jpg');
	for (const key of Object.keys(handle))
		assert.match(block('ImageHandle'), new RegExp(`\\b${key}\\b`), key);
	images.destroy();
	dom.restore();
});

test('dist has every declaration as written in src', { skip: !built && 'run pnpm build' }, () => {
	for (const name of Object.keys(modules)) {
		assert.equal(read(`../dist/${name}.d.ts`), read(`../src/${name}.d.ts`), name);
	}
});

test(
	'the script-tag build defines Viewlines, with everything but the action',
	{ skip: !built && 'run pnpm build' },
	() => {
		const context = {};
		vm.createContext(context);
		vm.runInContext(read('../dist/viewlines.global.js'), context);
		assert.deepEqual(Object.keys(context.Viewlines).sort(), [
			'bind',
			'bitmapOf',
			'createImageScheduler',
			'loadBitmap',
			'onePerFrame'
		]);
	}
);
