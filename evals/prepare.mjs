// Sets up the projects a prompt run works in, outside the repo so the agent can't find the source:
//
//   pnpm build && node evals/prepare.mjs <workspace dir> [iteration]
//
// <workspace>/packages/     the package as `npm pack` makes it, and the same without its guide
// <workspace>/images/       the site's pictures, made once (scripts/lib/png.mjs), shared by every run
// <workspace>/templates/    the site with its dependencies, once per package
// <workspace>/iteration-N/<eval>/<with_skill|without_skill>/project/   a copy for each run, on its own port
//
// The site's own dependencies (vite, and playwright-core for the grader) are installed there, never
// in this repository.
import { execFileSync } from 'node:child_process';
import {
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { noisePng } from '../scripts/lib/png.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (!process.argv[2]) {
	console.error('usage: node evals/prepare.mjs <workspace dir> [iteration]');
	process.exit(1);
}
const workspace = resolve(process.argv[2]);
const iteration = `iteration-${process.argv[3] ?? 1}`;
const { evals } = JSON.parse(readFileSync(join(repo, 'evals', 'evals.json'), 'utf8'));
const run = (cmd, args, cwd) =>
	execFileSync(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'] })
		.toString()
		.trim();
const install = (dir, ...what) =>
	run('npm', ['install', '--silent', '--no-audit', '--no-fund', ...what], dir);

if (!existsSync(join(repo, 'dist', 'index.js'))) throw new Error('run `pnpm build` first');

const packages = join(workspace, 'packages');
mkdirSync(packages, { recursive: true });
const tarball = join(
	packages,
	run('npm', ['pack', '--silent', '--pack-destination', packages], repo).split('\n').at(-1)
);

// The baseline: the same package, without skills/.
const bare = join(packages, 'without-skill');
rmSync(bare, { recursive: true, force: true });
mkdirSync(bare);
run('tar', ['-xzf', tarball, '-C', bare]);
rmSync(join(bare, 'package', 'skills'), { recursive: true, force: true });
const manifest = JSON.parse(readFileSync(join(bare, 'package', 'package.json'), 'utf8'));
manifest.files = manifest.files.filter((f) => f !== 'skills');
writeFileSync(join(bare, 'package', 'package.json'), `${JSON.stringify(manifest, null, '\t')}\n`);
const bareTarball = join(
	packages,
	run('npm', ['pack', '--silent', '--pack-destination', packages], join(bare, 'package'))
		.split('\n')
		.at(-1)
);
const templates = {
	with_skill: tarball,
	without_skill: bareTarball.replace(/\.tgz$/, '') + '.tgz'
};

// The pictures: a hero, the work grid, the journal and six projects' dialogs.
const images = join(workspace, 'images');
if (!existsSync(join(images, 'hero.png'))) {
	mkdirSync(images, { recursive: true });
	writeFileSync(join(images, 'hero.png'), noisePng(1280, 720, 1));
	for (let i = 1; i <= 24; i++)
		writeFileSync(join(images, `work-${i}.png`), noisePng(480, 320, 100 + i));
	for (let i = 1; i <= 18; i++)
		writeFileSync(join(images, `journal-${i}.png`), noisePng(480, 320, 200 + i));
	for (let i = 1; i <= 24; i++)
		for (let n = 1; n <= 4; n++)
			writeFileSync(join(images, `project-${i}-${n}.png`), noisePng(480, 320, 1000 + i * 10 + n));
}

for (const [config, pkg] of Object.entries(templates)) {
	const dir = join(workspace, 'templates', config, 'site');
	rmSync(dir, { recursive: true, force: true });
	cpSync(join(repo, 'evals', 'site'), dir, { recursive: true });
	install(dir);
	install(dir, pkg);
}

let port = 5601;
for (const { name, site } of evals) {
	for (const config of Object.keys(templates)) {
		const project = join(workspace, iteration, name, config, 'project');
		const template = join(workspace, 'templates', config, site);
		rmSync(project, { recursive: true, force: true });
		mkdirSync(dirname(project), { recursive: true });
		cpSync(template, project, { recursive: true, verbatimSymlinks: true });
		mkdirSync(join(project, 'public'), { recursive: true });
		symlinkSync(images, join(project, 'public', 'images'));
		const pkgFile = join(project, 'package.json');
		writeFileSync(pkgFile, readFileSync(pkgFile, 'utf8').replaceAll('5600', String(port)));
		// npm records the tarball by a path relative to the template; keep it true here.
		for (const file of [pkgFile, join(project, 'package-lock.json')]) {
			writeFileSync(
				file,
				readFileSync(file, 'utf8').replaceAll(
					`file:${relative(template, packages)}/`,
					`file:${relative(project, packages)}/`
				)
			);
		}
		console.log(`${name} ${config}: ${project} (port ${port})`);
		port += 1;
	}
}
