import { defineConfig } from 'tsdown';

const browser = {
	platform: 'browser',
	target: 'es2022',
	sourcemap: false,
	// scripts/build.mjs clears dist once; clean on parallel configs races.
	clean: false,
	dts: false
};

const node = {
	...browser,
	platform: 'node',
	target: 'node22',
	format: 'esm',
	fixedExtension: false,
	deps: { neverBundle: ['sharp'] }
};

export default defineConfig([
	{
		...browser,
		// Unminified, with its doc comments: a bundler minifies it, and it reads as the source.
		format: 'esm',
		entry: {
			index: 'src/index.js',
			dom: 'src/dom.js',
			svelte: 'src/svelte.js',
			gl: 'src/gl.js',
			placeholders: 'src/placeholders.js'
		}
	},
	// What runs in Node: the placeholders' maker, and the `viewlines` command, which imports it
	// from beside itself rather than bundling a copy. sharp is the user's to install.
	{ ...node, entry: { 'placeholders-node': 'src/placeholders-node.js' } },
	{
		...node,
		deps: { neverBundle: ['sharp', './placeholders-node.js'] },
		entry: { cli: 'src/cli.js' }
	},
	{
		...browser,
		// For a <script> tag, as is: minified.
		format: 'iife',
		globalName: 'Viewlines',
		minify: true,
		entry: { viewlines: 'src/global.js' },
		outputOptions: { entryFileNames: 'viewlines.global.js' }
	}
]);
