// What the package tells an integrating agent has to stay true: the guide loads, every link, path,
// export and option it names is real, and no prompt is shown before it has been run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const skill = join(root, 'skills', 'viewlines');
const read = (...path) => readFileSync(join(...path), 'utf8');

const pkg = JSON.parse(read(root, 'package.json'));
const readme = read(root, 'README.md');
const prompts = JSON.parse(read(skill, 'assets', 'prompts.json')).prompts;
const snippet = read(skill, 'assets', 'agents-snippet.md');

const markdown = [
	'SKILL.md',
	...readdirSync(join(skill, 'references'))
		.filter((file) => file.endsWith('.md'))
		.map((file) => join('references', file)),
	join('assets', 'agents-snippet.md')
];
const recipes = readdirSync(join(skill, 'recipes')).map((file) => join('recipes', file));
const main = read(skill, 'SKILL.md');
const guide = [
	...markdown.map((file) => read(skill, file)),
	...recipes.map((file) => read(skill, file)),
	...prompts.map((p) => p.text)
].join('\n');

const [, frontmatter = '', body = ''] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(main) || [];
const field = (name) =>
	((new RegExp(`^\\s*${name}: (.*)$`, 'm').exec(frontmatter) || [])[1] || '').replace(
		/^(['"])(.*)\1$/,
		'$2'
	);

/** A heading's anchor, as GitHub and most renderers make it. */
const slug = (heading) =>
	heading
		.toLowerCase()
		.replace(/[^\w\s-]/g, '')
		.trim()
		.replace(/\s+/g, '-');
const anchors = (text) =>
	[...text.matchAll(/^#{1,6} (.+)$/gm)].map((m) => slug(m[1].replace(/`/g, '')));

/** Every file under a folder, as paths relative to the repository. */
const walk = (dir) =>
	readdirSync(join(root, dir)).flatMap((name) => {
		const path = join(dir, name);
		return statSync(join(root, path)).isDirectory() ? walk(path) : [path];
	});

/** The source behind a package entry: `@webflow/viewlines/dom` is `src/dom.js`. */
const load = (specifier) =>
	import(
		join(root, 'src', `${specifier === '@webflow/viewlines' ? 'index' : specifier.slice(19)}.js`)
	);

/** The fields of an interface in the declarations, by name. */
function fieldsOf(name) {
	const declared = ['index', 'dom', 'gl']
		.map((file) => read(root, 'src', `${file}.d.ts`))
		.join('\n');
	const [, , members = ''] =
		new RegExp(`interface ${name}(?: extends (\\w+))? \\{([\\s\\S]*?)\\n\\}`).exec(declared) || [];
	const own = [...members.matchAll(/^\t(\w+)\??:/gm)].map((m) => m[1]);
	const parent = new RegExp(`interface ${name} extends (\\w+)`).exec(declared);
	const fields = parent ? own.concat(fieldsOf(parent[1])) : own;
	assert.ok(fields.length > 0, name);
	return fields;
}

/** The code in the fenced blocks of a Markdown file, for the languages given. */
const fences = (text, langs) =>
	[...text.matchAll(/^[ \t]*```(\w*)\n([\s\S]*?)^[ \t]*```$/gm)]
		.filter((m) => langs.includes(m[1]))
		.map((m) => m[2]);

/** At `i`, a string, a template literal or a comment starts. */
const opens = (code, i) =>
	code[i] === "'" ||
	code[i] === '"' ||
	code[i] === '`' ||
	(code[i] === '/' && (code[i + 1] === '/' || code[i + 1] === '*'));

/** From the start of a string, a template literal or a comment, the index of its last character. */
function skip(code, i) {
	if (code[i] === '/' && code[i + 1] === '/') {
		const end = code.indexOf('\n', i);
		return end === -1 ? code.length - 1 : end - 1;
	}
	if (code[i] === '/') return code.indexOf('*/', i + 2) + 1;
	for (let j = i + 1; j < code.length; j++) {
		if (code[j] === '\\') j++;
		else if (code[j] === code[i]) return j;
	}
	return code.length - 1;
}

/** From the index of an opening bracket, the index of the one that closes it, or -1. */
function close(code, open) {
	let depth = 0;
	for (let i = open; i < code.length; i++) {
		if (opens(code, i)) i = skip(code, i);
		else if ('({['.includes(code[i])) depth++;
		else if (')}]'.includes(code[i]) && --depth === 0) return i;
	}
	return -1;
}

/** The keys an object literal sets at its first level, from the index of its `{`. */
function keysAt(code, open) {
	const end = close(code, open);
	assert.ok(end > open, code.slice(open, open + 60));
	const keys = [];
	let start = open + 1;
	for (let i = open + 1; i <= end; i++) {
		if (i < end && opens(code, i)) i = skip(code, i);
		else if (i < end && '({['.includes(code[i])) i = close(code, i);
		else if (code[i] === ',' || i === end) {
			const part = code
				.slice(start, i)
				.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '')
				.trim();
			if (part) keys.push((/^(\.\.\.)?[\w$]+/.exec(part) || [part])[0]);
			start = i + 1;
		}
	}
	return keys;
}

/** The keys of each object literal handed straight to a call. */
function objectsIn(code, call) {
	const found = [];
	for (const m of code.matchAll(new RegExp(call.source, 'g'))) {
		const open = m.index + m[0].length - 1;
		const end = close(code, open);
		for (let i = open + 1; i < end; i++) {
			if (opens(code, i)) i = skip(code, i);
			else if (code[i] === '{') {
				found.push(keysAt(code, i));
				i = close(code, i);
			} else if ('(['.includes(code[i])) i = close(code, i);
		}
	}
	return found;
}

test('SKILL.md has frontmatter any YAML loader reads', () => {
	const lines = frontmatter.split('\n').filter((line) => line.trim());
	assert.ok(lines.length > 0);
	for (const line of lines) {
		assert.match(line, /^\s*[\w-]+:(?: .*)?$/);
		const [, value] = /^\s*[\w-]+:(?: (.*))?$/.exec(line) || [];
		// An unquoted value ends at ": " or " #", or fails to parse.
		if (value && !/^['"]/.test(value)) assert.doesNotMatch(value, /: | #|^[[{>|*&!%@`]/, line);
	}
});

test('SKILL.md has the fields the Agent Skills spec asks for, and the version it was written for', () => {
	assert.equal(field('name'), 'viewlines');
	assert.equal(field('name'), pkg.name.split('/').pop());
	assert.equal(skill.split(sep).at(-1), field('name'));
	assert.ok(field('description').length > 0);
	assert.ok(field('description').length <= 1024);
	assert.equal(field('library'), pkg.name);
	assert.equal(field('library-version'), pkg.version);
});

test('SKILL.md stays short enough to be read whole, and ships in the package', () => {
	assert.ok(body.split('\n').length < 500);
	assert.ok(pkg.files.includes('skills'));
});

test('the guide links to files and sections that exist, inside the guide', () => {
	for (const file of markdown) {
		const text = read(skill, file);
		const links = [...text.matchAll(/\]\(([^)\s]+)\)/g)]
			.map((m) => m[1])
			.filter((href) => !/^[a-z]+:/.test(href));
		for (const href of links) {
			const [path = '', anchor] = href.split('#');
			const target = path ? resolve(skill, dirname(file), path) : join(skill, file);
			assert.equal(relative(skill, target).startsWith('..'), false, `${file} links out: ${href}`);
			assert.ok(existsSync(target), `${file} links to ${href}`);
			if (anchor)
				assert.ok(anchors(readFileSync(target, 'utf8')).includes(anchor), `${file}: ${href}`);
		}
	}
});

test('the guide and the README name only files the package ships', () => {
	const built = new Set(
		Object.values(pkg.exports).flatMap((entry) =>
			typeof entry === 'string' ? [entry] : Object.values(entry)
		)
	);
	const paths = new Set(
		[...`${guide}\n${readme}`.matchAll(/node_modules\/@webflow\/viewlines\/([\w./-]*[\w/])/g)].map(
			(m) => m[1]
		)
	);
	assert.ok(paths.size > 0);
	for (const path of paths) {
		const shipped =
			path === 'README.md' ||
			pkg.files.some(
				(entry) =>
					entry === path ||
					path.startsWith(`${entry}/`) ||
					(path.endsWith('/') && entry.startsWith(path))
			);
		assert.ok(shipped, `${path} is in package.json "files"`);
		if (path.startsWith('dist/')) assert.ok(built.has(`./${path}`), path);
		else assert.ok(existsSync(join(root, path)), path);
	}
	// The entries' declarations, named in the guide as dist/<entry>.d.ts.
	for (const [, name] of guide.matchAll(/`dist\/(\w+)\.d\.ts`/g))
		assert.ok(built.has(`./dist/${name}.d.ts`), name);
});

test('the guide and the README import only what the entries export', async () => {
	const imports = [
		...`${guide}\n${readme}`.matchAll(
			/import \{([^}]+)\} from '(@webflow\/viewlines(?:\/[a-z]+)?)'/g
		)
	];
	assert.ok(imports.length > 0);
	for (const [, names, specifier] of imports) {
		const entry = await load(specifier);
		for (const name of names.split(',').map((n) => n.trim()))
			assert.ok(name in entry, `${name} from ${specifier}`);
	}
});

test('the guide and the README give only the options the types have', () => {
	const code = [...markdown.map((file) => read(skill, file)), readme]
		.flatMap((text) => fences(text, ['js', 'ts', 'svelte']))
		.concat(recipes.map((file) => read(skill, file)))
		.join('\n');
	const checks = [
		[/createImageScheduler\(/, fieldsOf('SchedulerOptions'), 'SchedulerOptions'],
		[/\.add\(/, [...fieldsOf('AddOptions'), ...fieldsOf('ResponsiveSource')], 'AddOptions'],
		[/\.prefetch\(/, fieldsOf('PrefetchOptions'), 'PrefetchOptions'],
		[/\bimages\.load\(/, fieldsOf('LoadOptions'), 'LoadOptions'],
		[/\.release\(/, fieldsOf('ReleaseOptions'), 'ReleaseOptions'],
		[/\bbind\(/, fieldsOf('BindOptions'), 'BindOptions'],
		[/\bloadBitmap\(/, fieldsOf('LoadBitmapOptions'), 'LoadBitmapOptions'],
		[/\bbitmapOf\(/, fieldsOf('BitmapOptions'), 'BitmapOptions']
	];
	for (const [call, fields, type] of checks) {
		for (const keys of objectsIn(code, call))
			for (const key of keys) assert.ok(fields.includes(key), `${key} in ${type}`);
	}
});

test('the guide names no GSAP, and no prerelease but its own', () => {
	const files = [...walk(join('skills', 'viewlines')), 'README.md', 'AGENTS.md'];
	for (const file of files) {
		const text = read(root, file);
		assert.doesNotMatch(text, /gsap/i, file);
		for (const [named] of text.matchAll(/\b\d+\.\d+\.\d+-[0-9a-z][\w.-]*/gi))
			assert.equal(named, pkg.version, `${file}: ${named}`);
	}
});

// npm has the family's packages under @webflow/ only, and anyone can publish the short names: an
// agent sent to one could install someone else's. The messages and doc comments in src/ ship too.
test('what ships names the packages under their scope', () => {
	const short = '(?:pjax-max|scrubreel|runway-scroll|viewlines|gridstone)';
	const unscoped = new RegExp(
		[
			`\\b(?:from|import|require)\\s*\\(?\\s*['"\`]${short}(?=['"\`/])`,
			`\\b(?:npm|pnpm|yarn|bun) (?:i|install|add)\\b[^\\n\`;,]*?\\s${short}(?![\\w/-])`,
			`(?:unpkg\\.com|jsdelivr\\.net/npm|esm\\.sh|node_modules)/${short}(?![\\w-])`,
			`(?<![\\w/@.-])${short}/\\w+`
		].join('|'),
		'g'
	);
	const files = [
		...walk(join('skills', 'viewlines')),
		...walk('src').filter((file) => !file.endsWith('.test.js')),
		'README.md',
		'AGENTS.md'
	];
	for (const file of files)
		for (const [named] of read(root, file).matchAll(unscoped)) assert.fail(`${file}: ${named}`);
});

test('prompts.json has an id, a title and a text for each prompt, dated only once run', () => {
	assert.ok(prompts.length > 0);
	assert.equal(new Set(prompts.map((p) => p.id)).size, prompts.length);
	for (const prompt of prompts) {
		assert.match(prompt.id, /^[a-z0-9]+(-[a-z0-9]+)*$/);
		assert.ok(prompt.title.length > 0);
		assert.ok(prompt.text.length > 0);
		// The docs site's origin is the one thing a prompt may leave open.
		for (const placeholder of prompt.text.match(/\{[^}]*\}/g) || [])
			assert.equal(placeholder, '{docs}');
		if (prompt.proven !== null) assert.match(prompt.proven, /^\d{4}-\d{2}-\d{2}$/, prompt.id);
		assert.ok(prompt.text.includes('node_modules/@webflow/viewlines/skills/viewlines/'), prompt.id);
		assert.ok(prompt.text.includes(`isn't installed, install ${pkg.name}.`), prompt.id);
	}
});

test('prompts.json is what evals/evals.json runs, word for word around what the person fills in', () => {
	const { evals } = JSON.parse(read(root, 'evals', 'evals.json'));
	assert.ok(evals.length > 0);
	for (const run of evals) {
		const shipped = prompts.find((p) => p.id === run.prompt_id);
		assert.ok(shipped, `${run.name} runs a prompt that ships`);
		let from = 0;
		for (const part of shipped.text.split(/\[[^\]]*\]/)) {
			const at = run.prompt.indexOf(part, from);
			assert.ok(at >= from, `${run.name}: "${part.slice(0, 60)}…"`);
			from = at + part.length;
		}
		assert.doesNotMatch(run.prompt, /\[[^\]]*\]/, run.name);
		assert.ok(existsSync(join(root, 'evals', run.site, 'index.html')), run.site);
	}
	for (const prompt of prompts)
		assert.ok(
			evals.some((run) => run.prompt_id === prompt.id),
			prompt.id
		);
});

test('the README shows only prompts that have been run, points at the guide, and shows the snippet', () => {
	const shown = [...readme.matchAll(/^> (.+)$/gm)].map((m) => m[1]);
	const proven = prompts.filter((p) => p.proven !== null).map((p) => p.text);
	for (const text of shown) assert.ok(proven.includes(text), 'a proven prompt in the README');
	for (const prompt of prompts.filter((p) => p.proven === null)) {
		const opening = prompt.text.split(/(?<=[.:]) /)[0];
		assert.ok(!readme.includes(opening), prompt.id);
	}
	assert.ok(readme.includes('node_modules/@webflow/viewlines/skills/viewlines/'));
	assert.ok(readme.includes('skills/viewlines/assets/prompts.json'));
	assert.ok(fences(readme, ['md']).includes(snippet));
});
