// viewlines with pjax-max: an arriving page's images start as early as they can. When a prefetch has
// the next page and it hasn't been visited yet, its first images go out as the navigation sets off,
// during the out transition, before its view is even in the document. A page visited before has its
// images already (in the browser's cache, and the scheduler's), so nothing starts early for it. Then
// each view's images are handed over as it arrives, and said to be shown, so those on its first
// screen start at once, while the transition still hides it.
//
// Images outside the views (a header, a footer) are bound once, on their own.
import { Core } from '@webflow/pjax-max';
import { createImageScheduler } from '@webflow/viewlines';
import { bind } from '@webflow/viewlines/dom';

export const images = createImageScheduler();

// A URL without its fragment: pjax-max's cache key.
const page = (href) => href.split('#')[0];

const views = new Map();
const visited = new Set([page(location.href)]);
let early = null;

function enter(view, href) {
	visited.add(page(href));
	views.set(view, bind(images, view));
	images.showing(view);
	// Its elements have what was asked for early now.
	if (early) early.release();
	early = null;
}

function leave({ from, location: to, trigger }) {
	const binding = views.get(from.view);
	if (binding) binding.release({ abort: true });
	views.delete(from.view);
	if (early) early.release();
	early = null;
	// Back and forward, and any page visited before: nothing early.
	if (trigger === 'popstate' || visited.has(page(to.href))) return;
	const next = core.cache.get(page(to.href));
	if (!next) return;
	const first = [...next.view.querySelectorAll('img[data-img-src]')].slice(0, 4);
	early = images.prefetch(
		first.map((img) => img.getAttribute('data-img-src')),
		{ priority: 'soon' }
	);
}

bind(images, document.querySelector('header'));
enter(document.querySelector('[data-router-view]'), location.href);

export const core = new Core({
	// transitions: { default: … },
	onLeave: [leave],
	onEnter: [({ to, location: at }) => enter(to.view, at.href)]
});
