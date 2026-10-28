import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toSource, keyOf } from './source.js';

test('a crossOrigin function is asked with the src when there is one', () => {
	const seen = [];
	const rule = (url) => {
		seen.push(url);
		return 'anonymous';
	};
	const source = toSource(
		{ src: 'https://cdn.example/a.jpg', srcset: 'https://cdn.example/a-2x.jpg 2x' },
		{ crossOrigin: rule }
	);
	assert.deepEqual(seen, ['https://cdn.example/a.jpg']);
	assert.equal(source.crossOrigin, 'anonymous');
});

test('without a src, a crossOrigin function is asked with the first srcset candidate, not the whole list', () => {
	const seen = [];
	const rule = (url) => {
		seen.push(url);
		return url.indexOf('//cdn.') > -1 ? 'anonymous' : null;
	};
	toSource(
		{ srcset: 'https://cdn.example/a-400.jpg 400w, https://cdn.example/a-800.jpg 800w' },
		{ crossOrigin: rule }
	);
	toSource({ srcset: '  /b.jpg, /b-2x.jpg 2x' }, { crossOrigin: rule });
	// A comma inside a URL is part of it, as in the browser's own srcset parser.
	toSource({ srcset: 'https://res.example/w_400,h_300/c.jpg 400w' }, { crossOrigin: rule });
	assert.deepEqual(seen, [
		'https://cdn.example/a-400.jpg',
		'/b.jpg',
		'https://res.example/w_400,h_300/c.jpg'
	]);
});

test('crossOrigin and referrerPolicy set on a source beat the defaults, and are part of its key', () => {
	const own = toSource(
		{ src: '/k.jpg', crossOrigin: 'use-credentials' },
		{ crossOrigin: 'anonymous', referrerPolicy: 'no-referrer' }
	);
	assert.equal(own.crossOrigin, 'use-credentials');
	assert.equal(own.referrerPolicy, 'no-referrer');
	assert.notEqual(keyOf(own), keyOf(toSource('/k.jpg', null)));
});

test('nothing to load is no source', () => {
	assert.equal(toSource('', null), null);
	assert.equal(toSource({ sizes: '50vw' }, null), null);
	assert.equal(toSource(null, null), null);
});
