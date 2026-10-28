# Verify

How to tell the images load in order and show whole, before saying they do. Check in a real browser,
with the cache off and the link slowed: on a fast link with a warm cache everything looks right.

## Slow the link, and watch the first screen

1. In Chrome's DevTools, open **Network**, tick **Disable cache**, and choose **Fast 4G**, or a custom
   profile of 1.6 Mbps down with 150 ms of latency.
2. Add the **Priority** column, which you get from a right-click on the column headers.
3. Reload. The images on screen start first, and at **High** when they start. The rest start after
   them, at **Low**, a few at a time. The LCP image is among the first.
4. Scroll halfway down and reload, so the page opens where it was. The images on screen still start
   first, wherever they are in the document.

A run of images that all start at once, at the same priority, means they never reached the
scheduler: look for a `src` left in the markup, or an element added outside `bind()` and `add()`.

## No picture drawn half-arrived

With the link slowed, watch each picture arrive. Each one appears whole, with a fade unless reduced
motion is on, and none draws in from the top. One that does is loading in place under a style that
shows it: an entrance's inline `opacity`, or no rule for `loading`. Use `mode: 'swap'`, or add the
rule.

## Nothing stuck, nothing twice

With the scheduler on `window` during development (`window.images = images`), once the page has
settled:

```js
await images.idle('idle');
[...document.querySelectorAll('img[data-img]')].filter((img) => img.dataset.img !== 'ready');
```

The list is empty, or holds only images that failed, which are `error`, or that have no source yet,
which are `pending`. Then filter the Network panel by an image's file name: each one is requested
once. Two requests for one URL mean two CORS modes, a `src` set by hand without the scheduler's rule.
Check one image of each host.

## The LCP image is the browser's

Record a reload in the **Performance** panel. The LCP element is the hero, with its own `src`, no
`data-img` attribute and no fade. Or read it from the page:

```js
new PerformanceObserver((list) => console.log(list.getEntries().at(-1).element)).observe({
	type: 'largest-contentful-paint',
	buffered: true
});
```

## Modals, pages and textures

- **Open a modal, or go to another page, while the first screen is still loading.** Its pictures on
  screen start at once, ahead of anything left behind.
- **Leave a page mid-load.** Its downloads stop, shown as canceled in the Network panel, unless the
  next page wants the same file.
- **Draw a texture.** The console shows no `SecurityError`, and the texture's file is requested once,
  by the `<img>` or by `loadBitmap()`, not by a `fetch()`.

## Reduced motion, and other browsers

- Turn on **Emulate CSS prefers-reduced-motion** in the Rendering panel. Pictures appear with no
  fade.
- Check Firefox and Safari where you can. Firefox sets an image's priority once, as its request
  starts (higher only for one it has already laid out on screen), and never raises it, so the order
  there is mostly the scheduler's.
- If you can't check one, say so in your report.

## When you're done

Take `window.images` out, or keep it to development and say so. Stop any server you started, and
delete what you wrote to check it.
