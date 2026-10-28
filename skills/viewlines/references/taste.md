# House rules

How images are ordered, shown and handed to WebGL here, and why. The reasons matter more than the
rules: when a site doesn't fit a rule, keep the reason.

These are the rules the viewlines docs site follows. A rule marked _(proposed)_ isn't written down
there yet; treat it as a sensible default.

## Order

1. **The LCP image isn't the queue's.** It keeps a real `src` and `fetchpriority="high"` in the HTML,
   where the browser's preload scanner finds it before any script runs, and the scheduler leaves it
   alone. Through a queue it waits for the observer, then fades in, and the LCP lands at the end of
   the fade.
2. **No priority unless the layout knows.** The observer knows what is on screen once the page is
   laid out. A tag written with the markup is a guess, and a wrong guess costs more than none: on a
   host that acts on priorities, nine wrong `high` tags were slower than none, and every image
   `high` was slowest of all.
3. **A page opened at its top may send its marked first screen at `high` at once.** That is the one
   guess that is never wrong: a link lands at the top, where the markup's first screen is. It
   doesn't hold for a page restored by Back or Forward, which opens where it was left.
4. **Prefetch at `'idle'`; at `'soon'` only what is next for sure.** A prefetch shares the link with
   the screen the visitor is looking at, behind it in the queue. A `'soon'` prefetch competes with
   the page's own off-screen images.
5. **What is outside every page waits behind it, at `'idle'`.** A screensaver's pictures, a
   player's covers or a menu's thumbnails are added once the first page has settled, so they never
   get ahead of a page's own images.

## The reveal

6. **Every managed image keeps its box.** `width` and `height` on the element, or an `aspect-ratio`
   in CSS. A picture that waits until it is whole must not move the page when it arrives.
7. **Hidden until whole, then a short fade, and none under reduced motion.** `opacity: 0` while
   `pending`, `loading` or `error`; 0.2 s to `ready`, on `ready` alone, since a transition on the
   hidden states fades a picture out as it starts arriving, half-drawn; none for a visitor who
   prefers reduced motion. The rules stay at no specificity (`:where()`), so a component's own
   entrance wins.
8. **Swap where an entrance animates the image itself.** An inline `opacity` beats any rule on the
   state attribute, so an image loading in place would paint half-arrived under it. In swap mode the
   element gets its file only once the copy is whole.
9. **An image that failed keeps its box, hidden.** Give it a fallback in CSS if the design has one;
   a broken-image icon is not a design.

## CORS and textures

10. **One CORS mode per host, for every load of its URLs.** The browser keeps one copy of an image per
    URL and mode, so an image loaded plainly and again with `crossorigin` is downloaded and decoded
    twice. Choose the mode by host, in one rule (`crossOrigin` as a function of the URL), and use it
    everywhere a `src` is set, the scheduler's or not.
11. **A host whose images become textures is loaded with CORS.** WebGL refuses an image that came
    from another origin without CORS. With `crossOrigin: 'anonymous'` for that host, and its
    `Access-Control-Allow-Origin` checked, every picture of it can be drawn either way.
12. **A texture comes from an `<img>`, never from `fetch()`.** A `fetch()` asks for any format, and a
    host that picks the format by `Accept` answers it with a second, larger file. Take the image the
    page already has: `loadBitmap()`, or `bitmapOf()` of a loaded element.
13. **One bitmap a frame.** A bitmap made from an element decodes on the main thread, a few
    milliseconds per large image. Pace them with `onePerFrame()`, so a screenful out of the cache
    never lands in one frame.

## Pages and modals

14. **A page being left lets go with `abort`.** On a slow link, what the old page is still
    downloading shares the link with the next page's first screen. Anything else that wants a file,
    such as the next page itself, keeps it.
15. **A container being shown says so, and says it again after adding to it.** A modal opening or a
    page arriving sits in the viewport hidden at first, and its images would wait as background.
    `showing()` reaches only the images already added.
16. **The link goes to what the page needs most.** Where the page needs the link for something bigger
    for a while, such as a game streaming a scene, `pause()` holds back everything below `'high'`
    until it is done. _(proposed)_
