# AGENTS.md

Guidance for coding agents (and people) working on this repository. `CLAUDE.md` imports this file,
so there is one copy.

If you are here to _use_ viewlines in a site, this is the wrong file: read
`skills/viewlines/SKILL.md`.

## Project overview

viewlines decides when each `<img>` gets its source, and when it shows: what is on screen first, at
`fetchpriority="high"`, the rest through a small queue at `low`, and each image shown only once it
has loaded and, on screen, decoded. The browser does the loading; nothing reads an image's bytes. A
worker that loads images as blobs was measured too: the scheduling did the work, and the worker cost
more than it gave.

## Commands

```bash
pnpm install
pnpm build    # scripts/build.mjs: tsdown -> dist/ (not committed), plus the declarations
pnpm test     # node --test: src/*.test.js against DOM fakes, test/*.test.js (types, guide, SSR)
pnpm check    # tsc over test/types/usage.ts, then publint and attw (ESM only)
pnpm e2e      # scripts/e2e.mjs: the built package in headless Chrome over the DevTools protocol
pnpm lint     # prettier --check .
pnpm format   # prettier --write .
node scripts/release.mjs x.y.z [--otp=…]   # from a clean main: verify, bump, publish, commit, tag
```

Node 22.12 or later, pnpm 11. `pnpm test`'s type and script-tag checks skip until `pnpm build` has
run; CI builds first. `pnpm e2e` builds first too, and needs Google Chrome (`CHROME` points it at
another binary).

The placeholders' tests encode real images, with sharp, a dev dependency here and an optional peer
for users. It installs a prebuilt binary, so `pnpm-workspace.yaml` leaves its build script off.
`test/e2e/placeholders.json` was made by `placeholderOf()` from the e2e server's own images
(`noisePng(1200, 800, seed)`). Make it again if the encoder changes.

The docs and demo site lives in [webflow/library-docs](https://github.com/webflow/library-docs),
which vendors `dist/` from this checkout (`npm run sync:viewlines` at that repo's root).

## Where things are

|                            |                                                                                                        |
| -------------------------- | ------------------------------------------------------------------------------------------------------ |
| `src/index.js`             | The `viewlines` entry: `createImageScheduler`. Nothing touches the DOM at import time.                 |
| `src/scheduler.js`         | Entries (one per source), bindings (one per element), observation, delivery, loads, the API.           |
| `src/queue.js`             | The two pools and their order. Pure: no DOM, no loading of its own.                                    |
| `src/concurrency.js`       | The `'auto'` background limit, from finished requests' timings.                                        |
| `src/source.js`            | Sources: normalising, keys, attribute order, placeholders.                                             |
| `src/dom.js`               | `@webflow/viewlines/dom`: `bind()`.                                                                    |
| `src/svelte.js`            | `@webflow/viewlines/svelte`: `createAction()`.                                                         |
| `src/gl.js`                | `@webflow/viewlines/gl`: `bitmapOf()`, `onePerFrame()`, `loadBitmap()`.                                |
| `src/placeholders.js`      | `@webflow/viewlines/placeholders`: `keyOf()`, `loadPlaceholders()`, `placeholders()`. No core.         |
| `src/placeholders-node.js` | `@webflow/viewlines/placeholders/node`, in Node: `imagesIn()`, `placeholdersFor()`, `placeholderOf()`. |
| `src/cli.js`               | The `viewlines` command: `placeholders`, over `@webflow/viewlines/placeholders/node`.                  |
| `src/global.js`            | The script-tag build's entry.                                                                          |
| `src/*.d.ts`               | The declarations, written by hand and copied into `dist/` as they are.                                 |
| `src/fakes.js`             | The browser, as far as the scheduler sees it, for `node --test`.                                       |
| `test/`                    | The declarations against the code, the guide against the code, and an import with no DOM.              |
| `skills/viewlines/`        | The guide an integrating agent reads, shipped in the package.                                          |
| `scripts/`                 | The build, the browser run and the release.                                                            |
| `evals/`                   | Prompt runs: a plain site, a setup script and a grader (`evals/README.md`).                            |

## How it works

The README's "How it decides" is where the reasoning lives: the two pools, why nothing starts before
it is measured or in the task that asked, hidden parents, what is decoded and when, the background
limit, one request per source and CORS mode, releasing, and timeouts. Read it before changing the
scheduler. Each rule there is pinned by a test in `src/scheduler.test.js` or `src/queue.test.js`.

## Conventions

- **Every change starts on a new branch off `main` and is finished as a pull request into `main`.**
  Nothing is committed to `main` itself. Make the branch before the first edit, from `main` as
  GitHub has it (fetch first).
- **A doc comment on an exported symbol is for someone using the library.** It states the contract:
  what it does, its unit and default, what the caller must or mustn't do. Plain prose, no `@param`
  tags. The build isn't minified, so it reads as the source. History and design reasoning go in the
  README and in commit messages, not in comments.
- **The README is the reference**, and ships with the package. When behaviour changes, change it,
  the doc comments, the declarations and `skills/viewlines/` together. `test/types.test.js` holds
  the declarations to the code; `test/guide.test.js` holds the guide to it: every export, option,
  path and link it names has to exist.
- **A prompt in `skills/viewlines/assets/prompts.json` gets its `proven` date only after it has
  been run** by a fresh agent that has only the published package, and passed. `evals/` is how.
- **A test first, for every change to the scheduler**, failing before the change. The fakes model
  only what the scheduler relies on; extend them as a browser behaves, not as the code wants.
- Tabs, single quotes, 100 columns: `pnpm format`.
- `main` stays free of `dist/`. Releases publish to npm.

## Before a release

- The family's rule: nothing goes to npm, and no repository goes public, until the docs
  sites can launch (library-docs `CLAUDE.md`, "Project Overview").

## Gotchas

- `checkVisibility()` is asked of an image's parent, not the image: a page that hides images with
  `visibility: hidden` on the image itself (a canvas drawing them instead) still counts them as
  shown, which is what it should do.
- A hidden or background tab pauses `requestAnimationFrame`, so `onePerFrame()` waits there.
- The fakes' network picks a srcset's first candidate; whether the browser picks the same file for a
  copy and its element is only checked in `pnpm e2e`.
