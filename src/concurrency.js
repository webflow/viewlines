const WINDOW = 6;
const MIN_SAMPLES = 3;

/**
 * Background concurrency that adapts to what finished requests looked like. Each
 * sample is one request's `wait` (request sent to first byte, ms) and `transfer`
 * (first byte to last, ms).
 *
 * When the typical request spends longer waiting for its first byte than receiving
 * its body, the link is idle between requests, so the limit rises by 2. When it
 * spends more than twice as long receiving as waiting, the requests are sharing
 * bandwidth, so the limit falls by 1. It stays between `min` and `max`.
 */
export function createConcurrency(options) {
	const min = (options && options.min) || 4;
	const max = Math.max(min, (options && options.max) || 16);
	const samples = [];
	let value = min;

	return {
		get value() {
			return value;
		},
		min: min,
		max: max,
		/** Records one finished request. Returns true when the limit changed. */
		sample(wait, transfer) {
			if (!(wait >= 0) || !(transfer >= 0) || wait + transfer <= 0) return false;
			samples.push(wait / Math.max(transfer, 1));
			if (samples.length > WINDOW) samples.shift();
			if (samples.length < MIN_SAMPLES) return false;
			const ratio = median(samples);
			const before = value;
			if (ratio > 1) value = Math.min(max, value + 2);
			else if (ratio < 0.5) value = Math.max(min, value - 1);
			return value !== before;
		}
	};
}

function median(list) {
	const sorted = list.slice().sort((a, b) => a - b);
	const mid = sorted.length >> 1;
	return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
