// A React hook over viewlines: one scheduler for the page, made in the browser, and a ref for each
// <img>. A falsy source holds the image pending until one arrives.
//
//   const ref = useViewline(ready ? { src, srcset, sizes: '33vw' } : null);
//   return <img ref={ref} width={800} height={600} alt="" />;
import { useEffect, useRef } from 'react';
import { createImageScheduler } from '@webflow/viewlines';

let scheduler = null;
const images = () => scheduler || (scheduler = createImageScheduler());

export function useViewline(source, options) {
	const ref = useRef(null);
	const s = source && typeof source === 'object' ? source : null;
	const key = s ? [s.src, s.srcset, s.sizes, s.crossOrigin].join('|') : source || '';
	const priority = (options && options.priority) || 'auto';
	useEffect(() => {
		if (!ref.current) return undefined;
		const handle = images().add(ref.current, source || null, { priority });
		return () => handle.release();
		// The source is compared by what it says, not by the object a render made.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [key, priority]);
	return ref;
}
