const SELECTOR = 'img[data-img-src], img[data-img-srcset]';
const WATCHED = ['data-img-src', 'data-img-srcset', 'data-img-sizes', 'data-img-priority'];

/**
 * Hands every `<img>` under `root` (the document by default) that has a
 * `data-img-src` or a `data-img-srcset` to `scheduler`, and every one added under it
 * later, until `release()`. For pages written by hand, by a CMS or by a site builder:
 * no script per image.
 *
 * The source is `data-img-src`, `data-img-srcset` and `data-img-sizes`; the element's
 * own `crossorigin` and `referrerpolicy` count as its source's. `data-img-priority`
 * (`high`, `low` or `idle`) overrides the observer for an image whose place is known
 * from the layout; leave it off otherwise. Changing one of these attributes hands the
 * element over again, and an element taken out of `root` is released.
 *
 * `options.mode` is `add()`'s `mode` for every element: `'swap'` keeps whatever `src`
 * an element has (a placeholder) until its image is whole.
 *
 * Returns `{ release(options) }`, which stops watching and releases every element it
 * handed over, with `release()`'s `abort`.
 */
export function bind(scheduler, root, options) {
	const within = root || document;
	const mode = options && options.mode;
	const bound = new Map();

	const take = (img) => {
		const source = sourceOf(img);
		const priority = img.getAttribute('data-img-priority') || 'auto';
		const was = bound.get(img);
		if (was && sameSource(was.source, source)) {
			if (was.priority !== priority) was.handle.setPriority(priority);
			was.priority = priority;
			return;
		}
		const handle = scheduler.add(img, source, { priority: priority, mode: mode });
		bound.set(img, { handle: handle, source: source, priority: priority });
	};

	const scan = (node) => {
		if (typeof node.matches === 'function' && node.matches(SELECTOR)) take(node);
		if (typeof node.querySelectorAll === 'function') node.querySelectorAll(SELECTOR).forEach(take);
	};

	const sweep = () => {
		bound.forEach((was, img) => {
			if (within.contains(img)) return;
			was.handle.release();
			bound.delete(img);
		});
	};

	scan(within);

	const observer =
		typeof MutationObserver === 'function'
			? new MutationObserver((records) => {
					let removed = false;
					records.forEach((r) => {
						if (r.type === 'attributes') {
							if (r.target.matches(SELECTOR)) take(r.target);
							return;
						}
						r.addedNodes.forEach(scan);
						if (r.removedNodes.length) removed = true;
					});
					if (removed) sweep();
				})
			: null;
	if (observer) {
		observer.observe(within, {
			childList: true,
			subtree: true,
			attributes: true,
			attributeFilter: WATCHED
		});
	}

	return {
		release(options) {
			if (observer) observer.disconnect();
			bound.forEach((was) => was.handle.release(options));
			bound.clear();
		}
	};
}

function sourceOf(img) {
	return {
		src: img.getAttribute('data-img-src') || '',
		srcset: img.getAttribute('data-img-srcset') || '',
		sizes: img.getAttribute('data-img-sizes') || ''
	};
}

function sameSource(a, b) {
	return a.src === b.src && a.srcset === b.srcset && a.sizes === b.sizes;
}
