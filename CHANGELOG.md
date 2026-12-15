# Changelog

## [Unreleased]

### Fixed

- The prompts name the package to install, `@webflow/viewlines`, where they said "install it", and
  `viewlines placeholders --help` names `@webflow/viewlines/placeholders`. The library isn't on npm
  by its short name, which anyone can publish.

## [0.2.1] - 2026-12-14

### Changed

- The package's `homepage` is its GitHub README until the docs site launches.

## [0.2.0] - 2026-11-20

The first release is 0.2.0, published as `@webflow/viewlines`: npm has the unscoped name
`viewlines` from someone else's package, published and unpublished in 2024, and never takes a
version that was published once (0.0.5 to 0.1.0).

### Added

- `createImageScheduler()`:
  on-screen images requested first at `fetchpriority="high"`, the rest through a background queue
  at `low` whose limit adapts to the link, nothing started before the observer has measured it,
  a whole observer report weighed together, hidden parents counted as off-screen, an image shown
  only once loaded and, about to be seen, decoded, in place or swapped. Also `prefetch()`,
  `load()`, `showing()`, `idle()`, `pause()`, `release(…, { abort })` and one request per source
  and CORS mode.
- An image the page doesn't render (`display: none` on it or above it) waits until a report puts it
  on screen, where it loaded as background, so a phone no longer downloads a desktop column it never
  shows.
- Off-screen requests go nearest the screen first, from where each image was last reported against
  what its root shows now, worked out again as each slot frees: in DOM order, a page opened scrolled
  would load its top images first.
- `retries: 2`: a failed request is tried again after 1 s and 3 s, its elements `pending`
  meanwhile, unless Resource Timing shows the server refused it (a 4xx, or a file that isn't an
  image); while offline it waits to be online, and that try doesn't count.
- `idle(container, priority)`: waits for the images inside one container alone. And `showing()`
  observes afresh an image its last report had unrendered, such as a `<dialog>` just opened, so
  `idle()` waits for it and it starts at its priority.
- `setSource(img, source)`: a `src` the page sets itself, at once, by the scheduler's CORS and
  referrer rules, so every load of a URL keeps one mode.
- `add()` holds an element with no source yet `pending`, and shows a `data:` or `blob:` source at
  once, outside the queue.
- `viewlines/dom`: `bind()`, for markup with `data-img-src`, `-srcset` and `-sizes`, now and later.
- `viewlines/svelte`: `createAction()`, `use:viewline` for Svelte 4 and 5.
- `viewlines/gl`: `bitmapOf()`, `onePerFrame()` and `loadBitmap()`, textures from the browser's own
  copy of an image.
- `viewlines/placeholders`: `loadPlaceholders()`, `placeholders()` and `keyOf()`, a picture of each
  image while it loads, put on before `bind()` so it's swapped in over. Opt-in: the core is no
  bigger.
- The `viewlines placeholders` command, and `viewlines/placeholders/node`: a placeholder map from
  image files and folders, image URLs, built pages, page URLs, sitemaps or a list. Real pixels, 24 px,
  encoded by what each shows. It needs sharp, an optional peer.
- A build for a `<script>` tag, `dist/viewlines.global.js`, defining `Viewlines`.
- The agent guide, `skills/viewlines/`, shipped in the package.

### Fixed, against the sites' copies of the core

- A timeout no longer costs a swap element its picture: the copy carries on outside the queue.
- `idle()` and `isLoaded()` follow a request carried on past its timeout.
- A `crossOrigin` rule is asked with a URL, not a whole srcset.
- An element's own `crossorigin` survives a rule that says nothing for its host.
- The `'auto'` background limit reads Resource Timing from a `PerformanceObserver`, so a long visit
  no longer freezes it.
- `handle.release()` takes `{ abort: true }`.
