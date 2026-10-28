// A ripple over the hero, drawn in WebGL from the hero's picture.
export async function startRipple(canvas, hero) {
	const gl = canvas.getContext('webgl');
	if (!gl) return;
	const response = await fetch(hero.src);
	const bitmap = await createImageBitmap(await response.blob());
	const texture = gl.createTexture();
	gl.bindTexture(gl.TEXTURE_2D, texture);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
	gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
	bitmap.close();
	const program = gl.createProgram();
	const shader = (type, source) => {
		const s = gl.createShader(type);
		gl.shaderSource(s, source);
		gl.compileShader(s);
		gl.attachShader(program, s);
	};
	shader(
		gl.VERTEX_SHADER,
		'attribute vec2 p; varying vec2 uv; void main() { uv = p * 0.5 + 0.5; uv.y = 1.0 - uv.y; gl_Position = vec4(p, 0, 1); }'
	);
	shader(
		gl.FRAGMENT_SHADER,
		'precision mediump float; varying vec2 uv; uniform sampler2D img; uniform float t; void main() { vec2 d = uv - 0.5; float r = length(d); vec2 q = uv + d / max(r, 0.001) * 0.004 * sin(r * 40.0 - t * 2.0); gl_FragColor = texture2D(img, q); }'
	);
	gl.linkProgram(program);
	gl.useProgram(program);
	const buffer = gl.createBuffer();
	gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
	gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
	const p = gl.getAttribLocation(program, 'p');
	gl.enableVertexAttribArray(p);
	gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);
	const t = gl.getUniformLocation(program, 't');
	const frame = (now) => {
		if (!canvas.isConnected) return;
		canvas.width = canvas.clientWidth * devicePixelRatio;
		canvas.height = canvas.clientHeight * devicePixelRatio;
		gl.viewport(0, 0, canvas.width, canvas.height);
		gl.uniform1f(t, now / 1000);
		gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
		requestAnimationFrame(frame);
	};
	requestAnimationFrame(frame);
}
