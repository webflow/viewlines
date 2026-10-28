// pnpm build: dist/ from src/. tsdown bundles each entry, and the IIFE for a <script> tag; the
// hand-written declarations are copied beside them, as written.
import { cpSync, readdirSync, rmSync } from 'node:fs';
import { build } from 'tsdown';

const root = new URL('..', import.meta.url);
const dist = new URL('dist/', root);

rmSync(dist, { recursive: true, force: true });
await build({ config: new URL('tsdown.config.js', root).pathname });
for (const file of readdirSync(new URL('src/', root))) {
	if (file.endsWith('.d.ts')) cpSync(new URL(`src/${file}`, root), new URL(file, dist));
}
console.log(readdirSync(dist).sort().join('\n'));
