// Deterministic PNGs for tests, demos and prompt runs: a gradient under noise, so the file is as big
// as an unoptimised photo of its size and a browser draws it in from the top as it arrives. Made
// here, so every image is license-clean.
import { crc32, deflateSync } from 'node:zlib';

function chunk(type, data) {
	const head = Buffer.alloc(8);
	head.writeUInt32BE(data.length, 0);
	head.write(type, 4, 'latin1');
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
	return Buffer.concat([head, data, crc]);
}

/** A width × height RGB PNG; `seed` picks its colours and noise. */
export function noisePng(width, height, seed = 1) {
	let s = (seed * 2654435761) >>> 0 || 1;
	const rand = () => {
		s ^= s << 13;
		s ^= s >>> 17;
		s ^= s << 5;
		return (s >>> 0) & 0xff;
	};
	const hue = [(seed * 67) % 256, (seed * 139) % 256, (seed * 211) % 256];
	const raw = Buffer.alloc((width * 3 + 1) * height);
	let i = 0;
	for (let y = 0; y < height; y++) {
		raw[i++] = 0;
		for (let x = 0; x < width; x++) {
			const g = Math.round((x / width) * 128 + (y / height) * 64);
			for (let c = 0; c < 3; c++) raw[i++] = (hue[c] + g + (rand() >> 2)) & 0xff;
		}
	}
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8;
	ihdr[9] = 2;
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk('IHDR', ihdr),
		chunk('IDAT', deflateSync(raw, { level: 1 })),
		chunk('IEND', Buffer.alloc(0))
	]);
}
