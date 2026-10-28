# Prompt runs

The prompts in [`skills/viewlines/assets/prompts.json`](../skills/viewlines/assets/prompts.json) are
what the docs site and the README hand to people. A prompt is shown only once it has been run: given
to a fresh agent, in a plain site with nothing but the published package, and graded in a real
browser.

- [`site/`](site) is that plain site: a photography studio's work page with a hero (its LCP image)
  under a WebGL ripple that `fetch()`es the hero's file again, a gallery of 24 pictures, a dialog of
  four more per project, and a journal page that its own small router swaps in. Every picture has its
  `src` in the markup or set at once, `loading="lazy"`. Nothing in it knows about viewlines. Its
  pictures are made by `prepare.mjs`, so they are license-clean.
- [`evals.json`](evals.json) lists the runs. Each has the prompt as shipped, with what the person
  fills in filled in, and a baseline prompt that asks for the same thing without naming the guide.
  `test/guide.test.js` holds each prompt to the shipped text, word for word around the brackets.
- [`prepare.mjs`](prepare.mjs) packs the library as npm would, packs it again without its guide (the
  baseline), makes the pictures once, and lays out a project per run, outside this repo, so the agent
  can't read the source. The site's own dependencies (Vite, and `playwright-core`) are installed
  there, never here.
- [`grade.mjs`](grade.mjs) builds a run's project, starts its dev server, drives it in headless
  Chrome over a slowed link (1 MB/s, 150 ms), and writes `grading.json`. It checks what a visitor
  would notice:
  - **Every run:** the site builds. Opened scrolled to the gallery, the pictures on screen start
    first, at High. No picture is seen half-drawn. Each is requested once. The hero keeps its `src`
    in the HTML and has no state attribute. The gallery's pictures each have one. The dialog's
    pictures start at once, at High, as it opens. The console is clean. The report says what was
    checked, on a slowed link.
  - **`transitions`:** after a click to the journal mid-load, its first screen starts before any more
    of the work page's pictures, and the work page's downloads in flight are cancelled.
  - **`textures`:** the hero's file is requested once, never by `fetch()`, the ripple still draws,
    and there is no `SecurityError`.

```bash
pnpm build
node evals/prepare.mjs /tmp/viewlines-evals 1
```

Then give each project to an agent with its prompt from `evals.json`, telling it only where the
project is, and grade what it leaves:

```bash
node evals/grade.mjs /tmp/viewlines-evals/iteration-1/add/with_skill/project 5601 add /tmp/viewlines-evals/iteration-1/add/with_skill/outputs
```

When a with-skill run passes, set that prompt's `proven` date in `prompts.json`, and show it in the
README's "Hand it to an agent" word for word. The grader needs Chrome installed (`CHROME` points it
at another binary).

No prompt has been run yet: every `proven` is `null`. The grader has been run against no agent's
work, and the transitions and textures checks are a first version: read a failing check against
the project before trusting it.
