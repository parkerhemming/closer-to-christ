// A short tutorial before the day begins: a spotlight moves from control to
// control with a line about each, and one step spreads the scene's own layers
// apart in depth, each by its parallax distance, while the parallax keeps
// moving them. Shown on a first visit (the settings panel can show
// it again), once the loading screen and the motion question are gone. The
// clock waits for it (see sceneCovered).
function sceneTour() {
	const tour = document.getElementById("tour");
	const spotlight = tour.querySelector(".tour-spotlight");
	const card = tour.querySelector(".tour-card");
	const title = tour.querySelector(".tour-title");
	const text = tour.querySelector(".tour-text");
	const eyebrow = tour.querySelector(".tour-eyebrow");
	const next = tour.querySelector(".tour-next");
	const skip = tour.querySelector(".tour-skip");
	const root = document.documentElement;
	const touch = matchMedia("(hover: none)").matches;
	const tap = touch ? "tap" : "click";

	const lookAround = !sceneSettings.parallax
		? ""
		: touch
			? " Tilt your phone to look around: the nearer a layer, the more it moves."
			: " Move your mouse to look around: the nearer a layer, the more it moves.";
	const marker = () =>
		document.querySelector('.marker[aria-label="The Crown of Thorns"]') ??
		document.querySelector(".marker");
	const steps = [
		{
			welcome: true,
			title: "Welcome",
			text: "Take a quick look at how the scene works before the day begins. It’s five short steps.",
			next: "Start the tour",
		},
		{
			targets: [".clock-bar", ".clock-time"],
			title: "The day of the Crucifixion",
			text: `Follow the day hour by hour, from Christ’s trial at 6:00 AM to His death at 3:00 PM. Time moves on its own: pause it, or ${tap} the speed to go faster.`,
		},
		{
			targets: [".caption"],
			title: "What’s happening",
			text: `Each event appears here with its scriptures. Step through with the arrows, or ${tap} the caption to see every event.`,
		},
		{
			targets: [marker],
			round: true,
			title: "Places to learn",
			text: `${touch ? "Tap" : "Click"} a gold circle to read what that part of the scene teaches.`,
		},
		{
			layers: true,
			title: "Look around",
			text: `The scene is built from layers, each at its own distance.${lookAround}`,
		},
		{
			targets: [".sound-toggle", "#settings-button"],
			title: "Sound and settings",
			text: "Turn on the sound, or open Settings to change the time, the weather and more.",
		},
	];
	const numbered = steps.filter((step) => !step.welcome);

	let current = -1;
	let following = 0;
	let followTimer;

	// The spotlight's box around the step's controls (with a little room), or
	// null for the layers step.
	function spotlightBox(step) {
		const elements = (step.targets ?? [])
			.map((target) =>
				typeof target === "string"
					? document.querySelector(target)
					: target(),
			)
			.filter(Boolean);
		if (!elements.length) return null;
		const boxes = elements.map((element) =>
			element.getBoundingClientRect(),
		);
		let left = Math.min(...boxes.map((box) => box.left));
		let top = Math.min(...boxes.map((box) => box.top));
		let right = Math.max(...boxes.map((box) => box.right));
		let bottom = Math.max(...boxes.map((box) => box.bottom));
		const room = 8;
		if (step.round) {
			const x = (left + right) / 2;
			const y = (top + bottom) / 2;
			const radius = Math.max(right - left, bottom - top) / 2 + room;
			return {
				left: x - radius,
				top: y - radius,
				right: x + radius,
				bottom: y + radius,
			};
		}
		return {
			left: left - room,
			top: top - room,
			right: right + room,
			bottom: bottom + room,
		};
	}

	function placeSpotlight() {
		const step = steps[current];
		const box = spotlightBox(step);
		// The welcome: no opening yet, so it opens out of the middle onto the clock.
		if (step.welcome)
			setStyleProperties(spotlight, {
				left: `${innerWidth / 2}px`,
				top: `${innerHeight / 2}px`,
				width: "0px",
				height: "0px",
				"border-radius": "50%",
			});
		else if (box)
			setStyleProperties(spotlight, {
				left: `${box.left}px`,
				top: `${box.top}px`,
				width: `${box.right - box.left}px`,
				height: `${box.bottom - box.top}px`,
				"border-radius": step.round ? "50%" : "18px",
			});
		return box;
	}

	// Beside the spotlight, on whichever side has more room (the welcome: in
	// the middle; the layers step: along the bottom), kept on the screen.
	function placeCard(box) {
		const edge = parseFloat(
			getComputedStyle(root).getPropertyValue("--edge-gap"),
		);
		const gap = 14;
		const width = card.offsetWidth;
		const height = card.offsetHeight;
		let x = (innerWidth - width) / 2;
		let y = steps[current].welcome
			? (innerHeight - height) / 2
			: innerHeight - height - edge;
		if (box) {
			x = (box.left + box.right) / 2 - width / 2;
			y =
				(box.top + box.bottom) / 2 < innerHeight / 2
					? box.bottom + gap
					: box.top - gap - height;
		}
		card.style.left = `${clamp(x, edge, innerWidth - edge - width)}px`;
		card.style.top = `${clamp(y, edge, innerHeight - edge - height)}px`;
	}

	function place() {
		placeCard(placeSpotlight());
	}

	// The layers step: each layer is pushed back by its parallax depth (on a
	// log scale, so the far ones don't bunch up) and the stack is turned, all
	// around the middle of the screen. The parallax still moves them.
	const layerAnimations = new Map();
	const flat =
		"translateY(0px) perspective(1600px) scale3d(1, 1, 1) rotateX(0deg) rotateY(0deg) translateZ(0px) var(--tour-own)";
	const turned = (angle) =>
		`translateY(var(--tour-lift)) perspective(1600px) scale3d(var(--tour-scale), var(--tour-scale), var(--tour-scale)) rotateX(var(--tour-tilt)) rotateY(${angle}deg) translateZ(calc(var(--tour-depth) * var(--tour-spread))) var(--tour-own)`;

	function clearLayer(layer) {
		layerAnimations.get(layer)?.cancel();
		layerAnimations.delete(layer);
		delete layer.dataset.tourLayer;
		for (const property of ["depth", "origin", "own", "crop"])
			layer.style.removeProperty("--tour-" + property);
	}
	const layers = () =>
		[...document.querySelectorAll("[data-z_index]")].filter(
			(layer) => !layer.parentElement.closest("[data-z_index]"),
		);
	// Where a layer sits in the turn, measured from the screen as it is now
	// (again on every resize): its own transform (centring, overscan) moved
	// from its own origin to the screen's middle, which all the layers turn
	// around, and the part of it the screen shows.
	function placeLayer(layer) {
		// Its own transform and origin, without the turn running on it or
		// the tour's own origin in the way (all within this one step, so
		// nothing on screen changes).
		const running = layerAnimations.get(layer);
		const effect = running?.effect;
		const tagged = "tourLayer" in layer.dataset;
		if (running) running.effect = null;
		delete layer.dataset.tourLayer;
		const style = getComputedStyle(layer);
		const own = style.transform;
		const [ownX, ownY] = style.transformOrigin.split(" ").map(parseFloat);
		if (tagged) layer.dataset.tourLayer = "";
		if (running) running.effect = effect;
		// Cut to the part the screen shows (the screen crops it the same
		// way), so every plane is the screen's width and ends at its bottom,
		// and the depth between them is plain to see.
		const toLayer = new DOMMatrix()
			.translate(ownX, ownY)
			.multiply(new DOMMatrix(own === "none" ? undefined : own).inverse())
			.translate(-ownX, -ownY);
		const corners = [
			[0, 0],
			[innerWidth, 0],
			[0, innerHeight],
			[innerWidth, innerHeight],
		].map(([x, y]) =>
			toLayer.transformPoint(
				new DOMPoint(x - layer.offsetLeft, y - layer.offsetTop),
			),
		);
		const xs = corners.map((point) => point.x);
		const ys = corners.map((point) => point.y);
		const crop = [
			Math.min(...ys),
			layer.offsetWidth - Math.max(...xs),
			layer.offsetHeight - Math.max(...ys),
			Math.min(...xs),
		].map((inset) => `${Math.max(0, inset)}px`);
		const middleX = innerWidth / 2 - layer.offsetLeft;
		const middleY = innerHeight / 2 - layer.offsetTop;
		const dx = ownX - middleX;
		const dy = ownY - middleY;
		setStyleProperties(layer, {
			"--tour-depth":
				Math.log(Number(layer.dataset.z_index)) / Math.log(16) - 0.5,
			"--tour-origin": `${middleX}px ${middleY}px`,
			"--tour-crop": `inset(${crop.join(" ")})`,
			"--tour-own":
				own === "none"
					? "translate(0)"
					: `translate(${dx}px, ${dy}px) ${own} translate(${-dx}px, ${-dy}px)`,
		});
	}

	// The turn's keyframes for a layer. The paint order reverses as the
	// planes pass edge-on, so the more distant layers come forward on the
	// back half. A layer shows its back from the moment it's edge-on to the
	// eye (not at 90deg: the perspective sees a plane behind the middle side
	// on later, and one in front of it earlier): the sky turns transparent
	// there, and the figure shows a flat, dark shade (its back).
	const probe = document.createElement("div");
	probe.style.cssText =
		"position: absolute; visibility: hidden; width: var(--tour-spread)";
	// The figure's back: one flat, dark wooden shade (a silhouette).
	const backOfFigure = "brightness(0) invert(0.14) sepia(1) saturate(2.2)";
	function spinFrames(layer, front) {
		const back = 90 - front;
		const sky = layer.id === "sky";
		const figure = layer.classList.contains("christ");
		document.body.append(probe);
		const spreadPx = probe.offsetWidth;
		probe.remove();
		const settings = getComputedStyle(root);
		const scale = parseFloat(settings.getPropertyValue("--tour-scale"));
		const tilt =
			(parseFloat(settings.getPropertyValue("--tour-tilt")) * Math.PI) /
			180;
		const depth =
			parseFloat(layer.style.getPropertyValue("--tour-depth")) * spreadPx;
		// Facing the eye while 1600 cos(angle) cos(tilt) > scale * depth.
		const edgeOn =
			(Math.acos(
				clamp((scale * depth) / (1600 * Math.cos(tilt)), -1, 1),
			) *
				180) /
			Math.PI;
		const turnsAway = -edgeOn;
		const turnsBack = -360 + edgeOn;
		const frame = (angle, nudge = 0) => {
			const at = angle + nudge; // which side of a switch this frame is on
			const showsBack = at < turnsAway && at > turnsBack;
			return {
				offset: (-angle - 36) / 360,
				transform: turned(angle),
				zIndex: at < -90 && at > -270 ? back : front,
				...(sky && { opacity: showsBack ? 0 : 1 }),
				...(figure && { filter: showsBack ? backOfFigure : "none" }),
			};
		};
		// A keyframe every 30deg: Safari plays the turn through Core
		// Animation, which blends each pair of keyframes the shortest way
		// round, so a jump of 180deg could turn some layers backwards. Each
		// switch gets a keyframe on either side of it, so it happens exactly
		// there.
		const switches = [-90, -270, turnsAway, turnsBack];
		const angles = [
			...new Set([
				...Array.from({ length: 13 }, (_, i) => -36 - 30 * i),
				...switches,
			]),
		]
			.filter((angle) => angle <= -36 && angle >= -396)
			.sort((a, b) => b - a);
		return angles.flatMap((angle) =>
			switches.includes(angle)
				? [frame(angle, 0.001), frame(angle, -0.001)]
				: [frame(angle)],
		);
	}

	const fronts = new Map();
	function spreadLayers(on) {
		if (on) {
			for (const layer of layerAnimations.keys()) clearLayer(layer);
			root.dataset.tourLayers = "";
			for (const layer of layers()) {
				const front = parseInt(getComputedStyle(layer).zIndex, 10) || 0;
				fronts.set(layer, front);
				placeLayer(layer);
				layer.dataset.tourLayer = "";
				const frames = spinFrames(layer, front);
				const spread = layer.animate(
					[{ transform: flat }, { transform: turned(-36) }],
					{ duration: 1800, easing: "ease-out", fill: "forwards" },
				);
				layerAnimations.set(layer, spread);
				spread.onfinish = () => {
					if (layerAnimations.get(layer) !== spread) return;
					const spin = layer.animate(frames, {
						duration: 30000,
						iterations: Infinity,
					});
					spin.startTime =
						spread.startTime + spread.effect.getTiming().duration;
					layerAnimations.set(layer, spin);
					spread.cancel();
				};
			}
		} else if ("tourLayers" in root.dataset) {
			delete root.dataset.tourLayers;
			for (const [layer, spin] of layerAnimations) {
				const from = getComputedStyle(layer).transform;
				spin.cancel();
				const exit = layer.animate(
					[{ transform: from }, { transform: flat }],
					{
						duration: 850,
						easing: "ease-in-out",
						fill: "forwards",
					},
				);
				layerAnimations.set(layer, exit);
				exit.onfinish = () => {
					if (layerAnimations.get(layer) === exit) clearLayer(layer);
				};
			}
		}
	}

	function show(index) {
		current = index;
		const step = steps[index];
		title.textContent = step.title;
		text.textContent = step.text;
		eyebrow.textContent = step.welcome
			? "Tutorial"
			: `Tutorial · ${numbered.indexOf(step) + 1} of ${numbered.length}`;
		next.textContent =
			step.next ?? (index === steps.length - 1 ? "Begin" : "Next");
		skip.hidden = index === steps.length - 1; // the last card only begins
		tour.classList.toggle("is-welcome", Boolean(step.welcome));
		tour.classList.toggle("is-layers", Boolean(step.layers));
		tour.classList.toggle("is-round", Boolean(step.round));
		tour.classList.remove("is-following");
		spreadLayers(step.layers && !reducedMotion);
		place();
		card.focus({ preventScroll: true });
		// The marker moves with the parallax: once the spotlight has reached
		// it (quickly, see .is-round), it follows it exactly, without easing.
		cancelAnimationFrame(following);
		clearTimeout(followTimer);
		if (step.round)
			followTimer = setTimeout(() => {
				tour.classList.add("is-following");
				following = requestAnimationFrame(function follow() {
					placeSpotlight();
					following = requestAnimationFrame(follow);
				});
			}, 260);
	}

	// Up at once, so the clock waits, but begun only once the loading screen
	// and the motion question have gone.
	function start() {
		tour.hidden = false;
		(function whenClear() {
			if (
				document.querySelector(
					"#loading:not(.is-done), #motion-prompt:not([hidden])",
				)
			)
				return setTimeout(whenClear, 250);
			tour.classList.add("is-shown");
			show(0);
		})();
	}

	function finish() {
		try {
			localStorage.setItem("tourSeen", "yes");
		} catch {}
		cancelAnimationFrame(following);
		clearTimeout(followTimer);
		spreadLayers(false);
		tour.classList.remove("is-shown");
		setTimeout(() => {
			if (!tour.classList.contains("is-shown")) tour.hidden = true;
		}, 400);
	}

	next.addEventListener("click", () =>
		current < steps.length - 1 ? show(current + 1) : finish(),
	);
	skip.addEventListener("click", finish);
	document.addEventListener("keydown", (event) => {
		if (tour.hidden) return;
		if (event.key === "Escape") finish();
		if (event.key === "ArrowRight") next.click();
	});
	// A resize re-measures the layers and hands the running turn its new
	// keyframes (it carries on from where it was), once a frame at most.
	let relayout = 0;
	window.addEventListener(
		"resize",
		() => {
			if (tour.hidden) return;
			place();
			if (!("tourLayers" in root.dataset) || relayout) return;
			relayout = requestAnimationFrame(() => {
				relayout = 0;
				for (const [layer, animation] of layerAnimations) {
					placeLayer(layer);
					const duration = animation.effect?.getTiming().duration;
					if (duration === 30000)
						animation.effect.setKeyframes(
							spinFrames(layer, fronts.get(layer)),
						);
					else if (duration === 1800)
						animation.effect.setKeyframes([
							{ transform: flat },
							{ transform: turned(-36) },
						]);
				}
			});
		},
		{ passive: true },
	);

	// Settings can show it again.
	document.querySelector(".tour-replay").addEventListener("click", () => {
		document.getElementById("settings-button").click(); // closes the panel
		start();
	});

	let seen = false;
	try {
		seen = localStorage.getItem("tourSeen") === "yes";
	} catch {}
	if (!seen) start();
}
