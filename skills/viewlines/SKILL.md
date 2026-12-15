---
name: viewlines
description: Images in the order they are seen, with viewlines. What is on screen loads first, the rest waits its turn, and no image is shown half-drawn. Use this whenever a project has viewlines installed, or the user asks to load a page's images in order, to stop images painting in top rows first, to prefetch the next screen's pictures, or to make WebGL textures from a page's images without downloading them twice.
license: MIT
metadata:
  library: '@webflow/viewlines'
  library-version: '0.2.1'
---

# viewlines

viewlines decides when each `<img>` gets its source, and when it is shown. What is on screen is
requested first, at `fetchpriority="high"`; everything else waits in a small queue at `low`. Each
image is shown only once it has loaded and, if it is on screen, been decoded, through a state
attribute (`data-img`) that the page's CSS styles. The browser still does the loading: nothing reads
an image's bytes from script.

Links below are relative to this file. A path that starts with `node_modules/` is from the project
root: with the package installed, this folder is `node_modules/@webflow/viewlines/skills/viewlines/`, and the
reference is `node_modules/@webflow/viewlines/README.md`.

## First

1. **Check the fit.** viewlines orders images where the browser and the image host don't. Find out
   who serves the images: `curl -sI` one, and read `server`, `via` and `alt-svc`. Then read
   `node_modules/@webflow/viewlines/README.md`, "When you don't need it", and tell the user plainly if the
   site is one of those cases (a content site, right-sized images on a host that honours Chrome's
   priorities, an HTTP/1.1 host). It does help with heavy images on a host that shares bandwidth
   evenly, grids and modals whose first screen isn't known when the markup is written, page
   transitions, hover swaps, HTTP/3, Firefox, and anything that must never paint half-arrived.
2. **Read the types** for exact signatures: `node_modules/@webflow/viewlines/dist/index.d.ts`, and
   `dist/dom.d.ts`, `dist/svelte.d.ts` and `dist/gl.d.ts` for the entries.
3. **Find everything that loads an image today.** That means plain `src`, `loading="lazy"`, a
   lazy-loading library, a framework's image component, or a worker or blob loader. It also means
   every place that sets a `src` by hand, draws an image to a canvas, or uploads one to WebGL. Those
   places decide the CORS rule in step 1 of the workflow.

## The workflow

1. **One scheduler for the page, made once, in the browser**, with a CORS rule per host:

   ```js
   import { createImageScheduler } from '@webflow/viewlines';

   const cdn = 'images.example-cdn.com';
   export const images = createImageScheduler({
   	crossOrigin: (url) => (new URL(url, location.href).host === cdn ? 'anonymous' : null)
   });
   ```

   Give a host `'anonymous'` if any image of it becomes a WebGL or canvas texture, and check that
   it answers with `Access-Control-Allow-Origin` (`curl -sI -H 'Origin: https://example.com' <url>`).
   Otherwise leave the rule out. Then every load of a URL is in one mode
   ([`references/taste.md`](references/taste.md), "CORS and textures").

2. **Take the source off `src`, and keep the box.** A managed image carries its source in
   `data-img-src` (and `data-img-srcset`, `data-img-sizes`), and has `width` and `height`, or an
   `aspect-ratio` in CSS, so the space is there while it waits. The LCP image, and a first screen the
   server renders, keep a real `src` and `fetchpriority="high"`: the scheduler leaves alone any
   element with a source of its own.

   ```html
   <img
   	data-img-src="/p/1.jpg"
   	data-img-srcset="/p/1-400.jpg 400w, /p/1-800.jpg 800w"
   	data-img-sizes="(min-width: 768px) 33vw, 100vw"
   	width="800"
   	height="600"
   	alt="…"
   />
   ```

3. **Hand the images over.** Markup goes through `bind()`, which watches for images added later too.
   A component calls `add()`. In Svelte, use the action:

   ```js
   import { bind } from '@webflow/viewlines/dom';
   import { createAction } from '@webflow/viewlines/svelte';

   bind(images);
   export const viewline = createAction(images);
   ```

4. **Say in CSS what each state looks like.** The library never sets a style. Copy the block in
   `node_modules/@webflow/viewlines/README.md`, "Quick start": hidden while `pending`, `loading` or `error`, a
   short fade to `ready` at no specificity, and no fade under reduced motion. Where an entrance
   animates an image's own `opacity`, add that image with `mode: 'swap'`, because inline style beats
   any rule on the attribute.
5. **Follow the page's life.** On a site with client-side navigation, release the page being left with
   `abort`, and say the arriving one is being shown, as soon as its images are added. Do the same
   with `showing()` for a modal, a sheet or a tab as it opens, and call it again after adding images
   to it. With pjax-max, [`recipes/pjax-max.js`](recipes/pjax-max.js) does both, and starts a
   prefetched page's first images during the out transition, if it hasn't been visited.
6. **Prefetch what comes next**, at `'idle'`, or at `'soon'` when it is next for sure: the next page's
   first screen on hover, the tabs of a modal, a gallery's next picture. Keep the handle, and
   `release()` it when the visitor has moved on.
7. **Images in hand go through the scheduler too.** A canvas, a WebGL texture, or an effect that sets
   a `src` itself takes its images from `load()` or `loadBitmap()` (`@webflow/viewlines/gl`), in the
   scheduler's CORS mode. Never `fetch()` an image for its bytes.
8. **Give a priority only where the layout knows it.** Use `'high'` for the first screen of a page
   opened at its top, known from the markup; `'idle'` for images outside every page, such as a
   screensaver; `'low'` for what can wait. Leave everything else to the observer.
9. **Verify it in a browser** against [`references/verify.md`](references/verify.md). Then stop any
   dev server you started for it, and delete any log, build output or other file you wrote to check
   it, inside the project or outside it.
10. **Tell the user**, in plain words, for someone who hasn't read this guide. Keep it under about 450
    words; put detail in a table only if they asked for it.
    - First, what a visitor will see change: the pictures on screen arrive first, and each one appears
      whole instead of drawing in from the top.
    - Then what it costs. A picture shows a moment later than its first bytes would have, since it
      waits until it is whole. Without script, a managed picture doesn't load at all (say which
      pictures have a `<noscript>` twin, if you gave them one). And the markup changed: `src` is now
      `data-img-src`.
    - Then what you checked and what you couldn't: a real slow link, Firefox and Safari, and how the
      host orders responses.
    - Quote any text you wrote that wasn't on the site, so they can replace it.

## What breaks it

- **One URL in two CORS modes.** A `src` set by hand, a `fetch()`, or a template's `crossorigin` that
  the scheduler's rule doesn't share. That means two downloads and two decodes, and over WebGL, a
  tainted image that throws on upload. Set a `src` by hand with `images.setSource(img, url)`, which
  applies the scheduler's rule.
- **The LCP image through the queue.** It waits for the observer, then fades in, and the LCP moves to
  the end of the fade. Give it a real `src` in the HTML.
- **Every image tagged `high`.** On a host that acts on priorities it is slower than no tags at all.
- **An image whose own `opacity` an entrance animates, loading in place.** The inline style beats the
  state's rule, so it paints half-arrived. Use `mode: 'swap'`.
- **A container in view but hidden (a modal, a page under its transition) without `showing()`.** Its
  images wait as background until it is shown.
- **A closed `<dialog>` expected to load in the background.** Nothing the page doesn't render
  (`display: none` on it or above it) is asked for until it is on screen. To have its pictures ready
  as it opens, `prefetch()` their sources.
- **Images that scroll inside a box, with no `root`.** They are measured against the viewport. Give
  `root` the scrolling element.
- **No box reserved.** The page jumps as each picture appears.
- **Two schedulers for the same images.** One element, two owners. Make one, and share it.
- **`showing()` called before the images are added.** It reaches only images already added.

## What to read when

| When                                                            | Read                                                                                 |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Fitting it to a site: markup, CSS, the CORS rule, the lifecycle | This file, and `node_modules/@webflow/viewlines/README.md`                           |
| How it should behave: order, the reveal, CORS, pages and modals | [`references/taste.md`](references/taste.md)                                         |
| Before saying it's done, and whenever it misbehaves             | [`references/verify.md`](references/verify.md)                                       |
| With pjax-max, or with React                                    | [`recipes/pjax-max.js`](recipes/pjax-max.js), [`recipes/react.js`](recipes/react.js) |
| Why it decides as it does                                       | `node_modules/@webflow/viewlines/README.md`, "How it decides"                        |
| A blurred picture of each image while it loads (placeholders)   | `node_modules/@webflow/viewlines/README.md`, "`@webflow/viewlines/placeholders`"     |
| An exact signature or default                                   | `node_modules/@webflow/viewlines/dist/index.d.ts`, and the entries' own              |
