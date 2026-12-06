// The scene's moving parts: the grass and bushes of the two near land layers
// and the figure's hair, loincloth and breathing. A worker (one per layer,
// handed a canvas by swayInWind in js/land.js) draws the layer's image with
// WebGL, shifting each pixel by its motion map's red (how far it sways
// sideways in the wind) and green (how much it rises with each breath).
// The maps were baked from the images (plant tips most, roots and rocks not
// at all; the figure's hair, cloth and chest). Gusts roll across from
// left to right; plants each flutter on their own and the cloth and hair
// ripple downward.
//
// The layer's colour grade and the time of day's light are CSS filters on the
// still image; here the same filters arrive as one colour matrix, applied in
// the shader, because a CSS filter on a canvas that changes every frame
// would be redone every frame.
//
// The far land layers and the clouds use it too, held still (no motion map):
// a change of light is then a new matrix and one redraw here. As CSS filters
// on those big layers Safari redrew them in full on every tick of the clock,
// and painted into 2D canvases with a canvas filter, Firefox recoloured the
// clouds on the CPU (stalls of over 100ms).

const vertexShader = `
attribute vec2 corner;
varying vec2 place;
void main() {
	place = corner * 0.5 + 0.5;
	place.y = 1.0 - place.y;
	gl_Position = vec4(corner, 0.0, 1.0);
}`;

const fragmentShader = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float; // the time grows large
#else
precision mediump float;
#endif
uniform sampler2D land;
uniform sampler2D sway;
uniform vec4 flutterFrequency; // across and down the image, for two waves
uniform float breathing; // 0 for none
uniform float breathCentre; // the body's middle, across the image
uniform vec2 canvasSize;
uniform vec4 placement; // the image's left, top, width and height
uniform bool tiled; // repeated across, like a repeat-x background
uniform float time;
uniform float wind;
uniform mat3 grade; // column by column
uniform vec3 gradeOffset;
varying vec2 place;
void main() {
	// The image is placed like the layer's CSS background.
	vec2 at = (place * canvasSize - placement.xy) / placement.zw;
	if (tiled) at.x = fract(at.x);
	if (at.y < 0.0 || at.y > 1.0) discard;
	float u = at.x;
	float v = at.y;
	vec4 motion = texture2D(sway, at);
	float gust = 0.6 + 0.4 * sin(u * 9.0 - time * 0.9) + 0.25 * sin(u * 23.0 - time * 1.7);
	float flutter = 0.5 * sin(dot(at, flutterFrequency.xy) + time * 2.6)
		+ 0.35 * sin(dot(at, flutterFrequency.zw) - time * 3.7);
	float shift = motion.r * wind * (0.024 * gust + 0.016 * flutter) * placement.w / placement.z;
	// A breath about every 5.5 seconds: in quickly, out slowly.
	float phase = fract(time / 5.5);
	float breath = phase < 0.4 ? smoothstep(0.0, 0.4, phase) : 1.0 - smoothstep(0.4, 1.0, phase);
	float lift = motion.g * breathing * breath;
	u = breathCentre + (u - breathCentre) * (1.0 - 0.012 * lift) - shift;
	v += 0.003 * lift;
	if (u < 0.0 || u > 1.0) discard;
	vec4 color = texture2D(land, vec2(u, v));
	if (color.a < 0.002) discard;
	vec3 graded = clamp(grade * (color.rgb / color.a) + gradeOffset, 0.0, 1.0);
	gl_FragColor = vec4(graded * color.a, color.a);
}`;

let gl = null;
let canvas = null;
let uniforms = {};
let imageAspect = 1;
let cssSize = [0, 0];
let tile = null; // [left, top, height] of a tiled image; otherwise full height, centred
let breaths = 0; // how deeply the figure breathes (0: not at all)
let breathingNow = 0;
let conditions = {
	wind: 1,
	grade: [1, 0, 0, 0, 1, 0, 0, 0, 1],
	gradeOffset: [0, 0, 0],
};
let wind = 0; // eases toward conditions.wind
let strength = 1; // how far this layer bends in the same wind
let maximumScale = 2; // canvas pixels per CSS pixel, at most
let paused = false;
let still = false; // no motion: draw only when something changes
let drawPending = false;
// The colour matrix drawn, gliding toward the conditions' (the clock changes
// the light in steps), and when it last moved.
let shown = null;
let lastGlide = 0;
let path = null; // a jump in time's colours, while it lasts (see glide)
let lastTime = performance.now();
let texturesReady = false;
let reportedFirstFrame = false;

const nextFrame = self.requestAnimationFrame
	? (frame) => self.requestAnimationFrame(frame)
	: (frame) => setTimeout(() => frame(performance.now()), 16);

async function readBitmap(url) {
	const blob = await fetch(url).then((response) => response.blob());
	return createImageBitmap(blob, { premultiplyAlpha: "premultiply" });
}

function uploadTexture(bitmap, unit) {
	const texture = gl.createTexture();
	gl.activeTexture(gl.TEXTURE0 + unit);
	gl.bindTexture(gl.TEXTURE_2D, texture);
	gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
	for (const wrap of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) {
		gl.texParameteri(gl.TEXTURE_2D, wrap, gl.CLAMP_TO_EDGE);
	}
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
	bitmap.close();
}

function compile(type, source) {
	const shader = gl.createShader(type);
	gl.shaderSource(shader, source);
	gl.compileShader(shader);
	if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
		throw new Error(gl.getShaderInfoLog(shader));
	return shader;
}

// A 1x1 texture of nothing, for a layer without a motion map.
function blankTexture(unit) {
	gl.activeTexture(gl.TEXTURE0 + unit);
	gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
	gl.texImage2D(
		gl.TEXTURE_2D,
		0,
		gl.RGBA,
		1,
		1,
		0,
		gl.RGBA,
		gl.UNSIGNED_BYTE,
		new Uint8Array(4),
	);
}

async function setup({
	image: landImage,
	sway,
	strength: layerStrength = 0,
	flutterFrequency = [0, 0, 0, 0],
	breathing = 0,
	breathCentre = 0.5,
	still: isStill = false,
}) {
	strength = layerStrength;
	still = isStill;
	breaths = breathing;
	gl = canvas.getContext("webgl", {
		premultipliedAlpha: true,
		antialias: false,
	});
	if (!gl) throw new Error("no WebGL");
	// Start fetching and decoding while the WebGL program is being prepared.
	const bitmaps = Promise.all([readBitmap(landImage), sway && readBitmap(sway)]);
	const program = gl.createProgram();
	gl.attachShader(program, compile(gl.VERTEX_SHADER, vertexShader));
	gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragmentShader));
	gl.linkProgram(program);
	gl.useProgram(program);

	gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
	gl.bufferData(
		gl.ARRAY_BUFFER,
		new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
		gl.STATIC_DRAW,
	);
	const corner = gl.getAttribLocation(program, "corner");
	gl.enableVertexAttribArray(corner);
	gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);

	for (const name of [
		"land",
		"sway",
		"canvasSize",
		"placement",
		"tiled",
		"time",
		"wind",
		"grade",
		"gradeOffset",
		"flutterFrequency",
		"breathing",
		"breathCentre",
	]) {
		uniforms[name] = gl.getUniformLocation(program, name);
	}
	gl.uniform4fv(uniforms.flutterFrequency, flutterFrequency);
	gl.uniform1f(uniforms.breathing, breathing);
	gl.uniform1f(uniforms.breathCentre, breathCentre);
	const [image, motionMap] = await bitmaps;
	imageAspect = image.width / image.height;
	uploadTexture(image, 0);
	if (motionMap) uploadTexture(motionMap, 1);
	else blankTexture(1);
	gl.uniform1i(uniforms.land, 0);
	gl.uniform1i(uniforms.sway, 1);
	texturesReady = true;
	if (still) requestDraw();
	else nextFrame(frame);
}

function frame(now) {
	nextFrame(frame);
	// At most about 60 a second: on 120Hz screens every other frame is
	// skipped. The motion is slow, so it looks the same for half the work.
	if (paused || !cssSize[0] || now - lastTime < 14) return;
	const elapsed = Math.min((now - lastTime) / 1000, 0.1);
	lastTime = now;
	const target = conditions.wind * strength;
	// Ease in from the still image, including when this layer starts late.
	wind += (target - wind) * Math.min(1, elapsed * 1.5);
	glide(now);
	// The breathing fades out over a few seconds when the page says it has
	// stopped (he has died), and back in if the time is turned back.
	if (breaths) {
		const target = conditions.alive === false ? 0 : breaths;
		breathingNow += (target - breathingNow) * Math.min(1, elapsed / 1.5);
		gl.uniform1f(uniforms.breathing, breathingNow);
	}
	draw(now);
}

// Eases the drawn colour toward the conditions' (about half a second to
// settle; the page sends a shorter time during a jump in time, which is
// already eased). Says whether it's still on its way.
function glide(now) {
	const target = [...conditions.grade, ...conditions.gradeOffset];
	const elapsed = lastGlide ? Math.min((now - lastGlide) / 1000, 0.25) : 0;
	lastGlide = now;
	// A jump in time: the colour all along it, given at once; followed frame
	// by frame, the same in every browser.
	if (path) {
		// (A frame can be stamped a moment before the path arrived.)
		const along = Math.min(
			1,
			Math.max(0, (now - path.start) / path.duration),
		);
		const place = along * (path.steps.length - 1);
		const i = Math.min(Math.floor(place), path.steps.length - 2);
		const [from, to] = [path.steps[i], path.steps[i + 1]];
		const a = [...from.grade, ...from.gradeOffset];
		const b = [...to.grade, ...to.gradeOffset];
		shown = a.map((value, j) => value + (b[j] - value) * (place - i));
		conditions = place - i < 0.5 ? from : to;
		if (along < 1) return true;
		conditions = path.steps.at(-1);
		shown = [...conditions.grade, ...conditions.gradeOffset];
		path = null;
		return false;
	}
	if (!shown || paused || !conditions.settle) {
		shown = target;
		return false;
	}
	const share = 1 - Math.exp(-elapsed / (conditions.settle ?? 0.5));
	let moving = false;
	shown = shown.map((value, i) => {
		if (Math.abs(target[i] - value) < 0.0005) return target[i];
		moving = true;
		return value + (target[i] - value) * share;
	});
	return moving;
}

// Still layers: a redraw on the next frame after a change, and then up to 30
// a second while the colour glides (during a jump in time, as many as the
// page asks for).
function requestDraw() {
	if (!still || !texturesReady || drawPending) return;
	drawPending = true;
	nextFrame(function step(now) {
		const gap = path ? 1000 / path.fps - 2 : 31;
		if (now - lastGlide < gap) return nextFrame(step);
		drawPending = false;
		const moving = glide(now);
		if (cssSize[0]) draw(now);
		if (moving) requestDraw();
	});
}

function draw(now) {
	gl.viewport(0, 0, canvas.width, canvas.height);
	gl.clearColor(0, 0, 0, 0);
	gl.clear(gl.COLOR_BUFFER_BIT);
	gl.uniform2f(uniforms.canvasSize, ...cssSize);
	const [left, top, height] = tile ?? [
		(cssSize[0] - cssSize[1] * imageAspect) / 2,
		0,
		cssSize[1],
	];
	gl.uniform4f(uniforms.placement, left, top, height * imageAspect, height);
	gl.uniform1i(uniforms.tiled, tile ? 1 : 0);
	gl.uniform1f(uniforms.time, now / 1000);
	gl.uniform1f(uniforms.wind, wind ?? 0);
	gl.uniformMatrix3fv(uniforms.grade, false, shown.slice(0, 9));
	gl.uniform3fv(uniforms.gradeOffset, shown.slice(9));
	gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
	if (!reportedFirstFrame) {
		reportedFirstFrame = true;
		self.postMessage("drawn");
	}
}

// The page sends the canvas and image urls first, then the canvas's CSS size
// (and a tiled image's place), the conditions and whether the tab is hidden
// whenever they change.
self.onmessage = ({ data }) => {
	if (data.canvas) canvas = data.canvas;
	if (data.maximumScale) maximumScale = data.maximumScale;
	if (data.conditions) conditions = data.conditions;
	if (data.path)
		path = {
			steps: data.path,
			start: performance.now(),
			duration: data.seconds * 1000,
			fps: data.fps,
		};
	if (data.tile) tile = data.tile;
	if ("hidden" in data) paused = data.hidden;
	if (data.size) {
		const [width, height, pixelRatio] = data.size;
		cssSize = [width, height];
		if (canvas) {
			const scale = Math.min(pixelRatio, maximumScale);
			canvas.width = Math.round(width * scale);
			canvas.height = Math.round(height * scale);
			// Resizing wipes the canvas: redraw it now, not next frame, or
			// Chrome shows it empty while the window is being resized.
			if (reportedFirstFrame) draw(performance.now());
		}
	}
	if (data.size || data.conditions || data.path) requestDraw();
	if (data.canvas)
		setup(data).catch((error) =>
			self.postMessage({ failed: String(error) }),
		);
};
