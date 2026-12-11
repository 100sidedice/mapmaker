import { zipFiles, resizeCanvas, isRecord } from './helpers.js';
import App from './src/App.js';
import Mouse from './src/Mouse.js';
import TileEngine from './src/TileEngine.js';
import RegionEngine from './src/RegionEngine.js';
import PixelEngine from './src/PixelEngine.js';
import SpaceEngine from './src/SpaceEngine.js';
import SingleTileEngine from './src/SingleTileEngine.js';
import Saver from './src/Saver.js';
import { hashTiles } from './helpers.js';
import Notes from './src/Notes.js';
import { initializeTooltips } from './src/Tooltip.js';
import { createColorSlider } from './src/Notes.js';
import ServerManager from './src/firebase/ServerManager.js';

class MapMaker extends App{
	constructor() {
		super();
		this.dpi = resizeCanvas();
		window.addEventListener('resize', () => {
			this.dpi = resizeCanvas();
		});
		this.images = {};
		
		// camera (start centered at 0,0)
		this.camera = {
			"x": -this.canvas.width / 5 / this.dpi / 3,
			"y": -this.canvas.height / 5 / this.dpi / 3,
			"vx": 0,
			"vy": 0,
			"speed": 2,
			"zoom": 3,
			"width": this.canvas.width / this.dpi,
			"height": this.canvas.height / this.dpi
		}
		this.multiplayerMode = "client" // "off", "host", "client"
		this.visualViewport = window.visualViewport || { width: window.innerWidth, height: window.innerHeight };
		let textInputFocused = false;
		const updateViewportHeight = () => {
			document.documentElement.style.setProperty("--viewport-height", `${this.visualViewport.height}px`);
			document.documentElement.classList.toggle("keyboard-open", textInputFocused);
		};
		updateViewportHeight();
		if (window.visualViewport) {
			window.visualViewport.addEventListener("resize", updateViewportHeight);
		}
		document.addEventListener("focusin", (event) => {
			textInputFocused = event.target.matches("input, textarea");
			updateViewportHeight();
		});
		document.addEventListener("focusout", (event) => {
			if (event.target.matches("input, textarea")) {
				textInputFocused = false;
				updateViewportHeight();
			}
		});

		// map  "x_y" = 8x8 region of the map, row:[col:[tile type, selected || ""]] 
		this.map = {
		}
		this.notes = { // "rx_ry_x_y" = note text
			"keywords":[] // {"text": "keyword", "color": "#hex", "tooltip": "tooltip text"}
		}
		this.regionTypes = new Map();  // hash -> { count, tiles }
		
		this.annotations = []; // {color, points:[{x,y}], left, top, right, bottom}
		this.markers = [];
		this.regions = {};
		this.undoHistory = [];
		this.shiftUndoSnapshotCaptured = false;
		this.pixelSelection = [];
		this.lastPicked = null;
		this.uploadMode = false;

		this.saver = new Saver();
		this.saver.saveHook = () => {
			const viewCamera = this.singleTileMode && this.singleTileView
				? this.singleTileView.camera
				: this.camera;
			const viewZoomLevel = this.singleTileMode && this.singleTileView
				? this.singleTileView.zoomLevel
				: this.zoomLevel;
			this.saver.saveFile = {
				map: this.map,
				camera: viewCamera,
				notes: this.notes,
				config: this.config,
				zoomLevel: viewZoomLevel,
				tilesInFocus: this.tilesInFocus,
				annotations: this.annotations,
				markers: this.markers,
			};
		};
		this.zoomLevel = 1; // 0 = pixel, 1 = tile, 2 = region
		this.singleTileMode = false;
		this.singleTileView = null;
		// Config declaration
		this.config = {
			showPreview: null,
			lastPicked: null,
			brushSize: 1,
			selectedTileType: "floor",
			selectedColor: "#000000",
			selectedRegionType: 1588504069,
			printedRegionCount: 16, // How many 3d printed region bases we have
			annotate: false,
			annotate_color: "#FF0000",
			lastPickedRegion: null,
			lastPickedGroup: null,
			lastPicked: null,
			tilesInFocus: {},
			markerMode: false,
			selectedMarker: null,
			ctrlFromButton: false,
			pixelStep: 5,
			pixelColorMode: "value"
		}
		this.tilesInFocus = this.config.tilesInFocus;
		this.zoomLevel = 1;
		// give a default region type (default hash is filled floor with wall outline)
		this.defaultRegion = [];
		for (let y = 0; y < 8; y++) {
			const row = [];

			for (let x = 0; x < 8; x++) {
				const type =
					y === 0 || y === 7 || x === 0 || x === 7
						? "wall"
						: "floor";

				row.push([type, ""]);
			}

			this.defaultRegion.push(row);
		}
		this.defaultRegionHash = 1588504069;

		this.inputContext = null;
		this.pointerPosition = null;
		this.bindInputContext();
		
		
		this.regionTypes.set(this.defaultRegionHash, { count: 1, tiles: this.defaultRegion });

		this.Notes = new Notes(this);
		this.serverManager = null;
	}
	async load() {
		let save = null;
		try {
			save = await this.saver.load();
		} catch (error) {
			console.error("Failed to load saved MapMaker state.", error);
			this.saver.disable();
			alert(`Failed to load saved MapMaker state. Starting with a new map.\n\n${error.message}`);
		}
		try {
			if (save) await this.applySave(save);
			else await this.loadImages();
		} catch (error) {
			console.error("Failed to apply saved MapMaker state.", error);
			alert(`Failed to apply saved MapMaker state. Starting with a new map.\n\n${error.message}`);
			await this.loadImages();
		}
		this.config.pixelStep ??= 5;
		this.config.pixelColorMode ??= "value";

		this.PixelEngine = new PixelEngine(this);
		this.TileEngine = new TileEngine(this);
		this.RegionEngine = new RegionEngine(this);
		this.SpaceEngine = new SpaceEngine(this);
		this.SingleTileEngine = new SingleTileEngine(this);

		this.loadKeymap();
		this.loadMouse(true);
		await this.Notes.load();
		this.serverManager = new ServerManager(this, this.firebase);
		this.rebuildRegionTypes();
		this.PixelEngine.load(this);
		this.TileEngine.load(this);
		this.RegionEngine.load(this);
		this.SpaceEngine.load(this);
		this.SingleTileEngine.load(this);

		initializeTooltips();
		const [slider, event] = createColorSlider(null, (color) => {
			if (this.zoomLevel === 1) {
				this.config.annotate_color = color;
			} else {
				this.config.selectedColor = color;
			}
		}, false, this.config.selectedColor, "100%", "3rem", false);
		this.colorSliderEvent = event;
		slider.id = "colorSlider";
		if (this.zoomLevel === 1) {
			this.colorSliderEvent(this.config.annotate_color, true, false);
		} else {
			this.updatePixelColorPicker(this.config.selectedColor);
		}
		this.createToolbar();
		this.saver.startAutosave(this.images);
	}
	async applySave(save) {
		if (!isRecord(save)) throw new Error("The save file must contain a JSON object.");
		

		if (save.map !== undefined) {
			if (!isRecord(save.map)) console.warn("Skipping invalid map in save file.");
			else {
				const map = {};
				for (const [key, region] of Object.entries(save.map)) {
					if (!/^-?\d+_-?\d+$/.test(key) || !isRecord(region) || !Array.isArray(region.tiles)) {
						console.warn(`Skipping invalid map region "${key}".`);
						continue;
					}
					let skippedTiles = false;
					const tiles = Array.from({ length: 8 }, (_, row) =>
						Array.from({ length: 8 }, (_, col) => {
							const tile = Array.isArray(region.tiles[row]) ? region.tiles[row][col] : undefined;
							if (tile === undefined || tile === null || tile === "") return "";
							if (typeof tile === "string") return [tile, ""];
							if (Array.isArray(tile) && typeof tile[0] === "string") {
								return [tile[0], typeof tile[1] === "string" ? tile[1] : ""];
							}
							skippedTiles = true;
							return "";
						})
					);
					if (skippedTiles) console.warn(`Skipped invalid tiles in map region "${key}".`);
					map[key] = { ...region, tiles };
				}
				this.map = map;
			}
		}

		if (save.camera !== undefined) {
			if (!isRecord(save.camera)) console.warn("Skipping invalid camera settings in save file.");
			else {
				const camera = { ...this.camera };
				for (const key of ["x", "y", "vx", "vy", "speed", "zoom", "width", "height"]) {
					if (Number.isFinite(save.camera[key])) camera[key] = save.camera[key];
				}
				this.camera = camera;
			}
		}
		if (save.config !== undefined) {
			if (!isRecord(save.config)) console.warn("Skipping invalid configuration in save file.");
			else {
				this.config = { ...this.config, ...save.config };
				for (const engine of [this.PixelEngine, this.TileEngine, this.RegionEngine, this.SpaceEngine, this.SingleTileEngine]) {
					if (engine) engine.config = this.config;
				}
			}
		}
		if (save.notes !== undefined) {
			if (isRecord(save.notes)) this.notes = save.notes;
			else console.warn("Skipping invalid notes in save file.");
		}
		if (Number.isInteger(save.zoomLevel) && save.zoomLevel >= 0 && save.zoomLevel <= 3) this.zoomLevel = save.zoomLevel;
		else if (save.zoomLevel !== undefined) {
			console.warn("Skipping invalid zoom level in save file.");
		}
		if (save.tilesInFocus !== undefined) {
			if (isRecord(save.tilesInFocus)) this.tilesInFocus = save.tilesInFocus;
			else console.warn("Skipping invalid tile focus data in save file.");
		} else if (isRecord(this.config.tilesInFocus)) {
			this.tilesInFocus = this.config.tilesInFocus;
		}
		if (save.annotations !== undefined) {
			if (Array.isArray(save.annotations)) this.annotations = save.annotations;
			else console.warn("Skipping invalid annotations in save file.");
		}
		if (save.markers !== undefined) {
			if (Array.isArray(save.markers)) this.markers = save.markers;
			else console.warn("Skipping invalid markers in save file.");
		}

		await this.loadImages(save.images);
	}
	/**
	 * Loads the default and saved tile images.
	 * @param {Object<string, Blob|string>} savedImages
	 * @returns {Promise<void>}
	 */
	async loadImages(savedImages) {
		const files = {
			addTile: "assets/add.png",
			floor: "assets/floor.png",
			wall: "assets/wall.png",
			marker: "assets/marker.png",
		};
		for (const [key, src] of Object.entries(files)) {
			try {
				this.images[key] = await this.loadImage(src);
			} catch (error) {
				console.warn(`Failed to load default image "${key}".`, error);
			}
		}
		if (savedImages === undefined || savedImages === null) return;
		if (!isRecord(savedImages)) {
			console.warn("Skipping invalid images in save file.");
			return;
		}
		for (const key of Object.keys(this.images)) {
			if (key.startsWith("tile_")) delete this.images[key];
		}
		for (const [key, imageData] of Object.entries(savedImages)) {
			let src;
			let objectUrl;
			try {
				if (typeof imageData === "string") {
					src = imageData;
				} else if (imageData instanceof Blob) {
					objectUrl = URL.createObjectURL(imageData);
					src = objectUrl;
				} else {
					console.warn(`Skipping invalid image "${key}" in save file.`);
					continue;
				}
				this.images[key] = await this.loadImage(src);
			} catch (error) {
				console.warn(`Failed to load image "${key}" from save file.`, error);
			} finally {
				if (objectUrl) URL.revokeObjectURL(objectUrl);
			}
		}
	}

	/**
	 * Loads an image from a URL.
	 * @param {string} src
	 * @returns {Promise<HTMLImageElement>}
	 */
	loadImage(src) {
		return new Promise((resolve, reject) => {
			const image = new Image();

			image.onload = () => resolve(image);
			image.onerror = reject;
			image.src = src;
		});
	}
	loadKeymap() {
		this.shift = false;
		this.alt = false;
		this.ctrl = false;

		if (this.singleTileMode) this.SingleTileEngine.loadKeymap();
		else if (this.zoomLevel === 0) this.PixelEngine.loadKeymap();
		else if (this.zoomLevel === 1) this.TileEngine.loadKeymap();
		else if (this.zoomLevel === 2) this.RegionEngine.loadKeymap();
		else if (this.zoomLevel === 3) this.SpaceEngine.loadKeymap();

		this.keymapGeneration = (this.keymapGeneration ?? 0) + 1;
		this.activeKeys = new Set();
		this.pausedKeys = new Set();
		if (this.config) {
			this.config.shift = false;
			this.config.alt = false;
			this.config.ctrl = false;
		}
		if (this.mouse?.extraData) this.mouse.extraData.shiftPos = null;
		this.physicalKeys ??= new Set();

		if (this.keyListenersBound) return;
		this.keyListenersBound = true;

		window.addEventListener("keydown", (event) => {
			if (this.inputContext !== "canvas") return;
			event.preventDefault();
			if (
				this.fillAnimationActive &&
				["Alt", "Shift", "Control"].includes(event.key)
			) {
				return;
			}
			if (this.physicalKeys.has(event.key)) return;
			this.physicalKeys.add(event.key);
			if (this.keyMap[event.key]) {
				this.activeKeys.add(event.key);
			}
		});

		window.addEventListener("keyup", (event) => {
			this.physicalKeys.delete(event.key);
			const wasActive = this.activeKeys.has(event.key);
			if (
				wasActive &&
				this.inputContext === "canvas" &&
				!this.fillAnimationActive &&
				this.keyMap[event.key]?.["release-action"]
			) {
				this.keyMap[event.key]["release-action"]();
			}
			this.activeKeys.delete(event.key);
			this.pausedKeys.delete(event.key);
		});
	}
	toggleSingleTileMode() {
		if (this.singleTileMode) {
			const view = this.singleTileView;
			this.SingleTileEngine.exit();
			this.singleTileMode = false;
			this.singleTileView = null;
			if (view) {
				this.camera = view.camera;
				this.zoomLevel = view.zoomLevel;
			}
		} else {
			this.singleTileView = {
				camera: { ...this.camera },
				zoomLevel: this.zoomLevel
			};
			this.singleTileMode = true;
			this.zoomLevel = 0;
			this.SingleTileEngine.enter();
		}

		this.loadKeymap();
		this.loadMouse();
		this.updateToolbar();
		if (this.zoomLevel === 1 && !this.singleTileMode) {
			this.colorSliderEvent(this.config.annotate_color, true, false);
		} else {
			this.updatePixelColorPicker(this.config.selectedColor);
		}
	}
	loadMouse(newMouse=false){
		if (newMouse){
			this.mouse = new Mouse(this.canvas);
			this.mouse.attachListeners();
		}else{
			this.mouse.unhookAll()
		}
		// middle mouse drag to move camera
		this.mouse.hook("mousemove", "camera-move", (pos,delta) => {
			if (this.mouse.get("middle")) {
				this.camera.x -= delta.dx / this.dpi / this.camera.zoom;
				this.camera.y -= delta.dy / this.dpi / this.camera.zoom;
			}
		});

		// camera zoom with mouse wheel
		this.mouse.hook("wheel", "camera-zoom", (pos) => {
			// Store the exact mouse position where the zoom is happening.
			this.mouse.extraData.wheelPos = {
				x: pos.x,
				y: pos.y
			};
		});

		this.mouse.hook("wheel-update", "camera-zoom-update", () => {
			// Trackpad scrolling pans unless control is held, in which case it zooms.
			if (this.mouse.trackpadMode && !this.config.ctrl) {
				this.camera.x += this.mouse.wheelX / this.dpi / this.camera.zoom * 0.04;
				this.camera.y += this.mouse.wheel / this.dpi / this.camera.zoom * 0.04;
				return;
			}

			const wheelPos = this.mouse.extraData.wheelPos;
			if (!wheelPos) return;
			const worldBefore = this.screenToWorld(wheelPos.x, wheelPos.y);
			const zoomFactor = Math.exp(-this.mouse.wheel * 0.0001);
			const oldZoom = this.camera.zoom;
			const newZoom = Math.max(0.05,Math.min(100, oldZoom * zoomFactor));
			const canvasPos = this.screenToCanvas(wheelPos.x,wheelPos.y);
			this.camera.zoom = newZoom;
			this.camera.x = worldBefore.x - canvasPos.x / newZoom;
			this.camera.y = worldBefore.y - canvasPos.y / newZoom;
		});

		this.mouse.hook("touch-pan", "camera-touch-pan", (pos, delta) => {
			this.camera.x -= delta.dx*2 / this.dpi / this.camera.zoom;
			this.camera.y -= delta.dy*2 / this.dpi / this.camera.zoom;
		});
		this.mouse.hook("touch-pinch", "camera-touch-zoom", (pos, delta) => {
			this.mouse.extraData.wheelPos = {
				x: pos.x,
				y: pos.y
			};

			this.mouse.wheel -= delta * 5;
		});

		// add engine keybinds
		if (this.singleTileMode) this.SingleTileEngine.loadMouse(this.mouse)
		else if (this.zoomLevel === 0) this.PixelEngine.loadMouse(this.mouse)
		else if (this.zoomLevel === 1) this.TileEngine.loadMouse(this.mouse)
		else if (this.zoomLevel === 2) this.RegionEngine.loadMouse(this.mouse)
		else if (this.zoomLevel === 3) this.SpaceEngine.loadMouse(this.mouse)
	}

	captureUndoSnapshot() {
		this.serverManager?.beginEdit();
		const images = {};
		for (const [tileType, image] of Object.entries(this.images)) {
			const width = image.naturalWidth || image.width;
			const height = image.naturalHeight || image.height;
			if (!width || !height) continue;
			const canvas = document.createElement("canvas");
			canvas.width = width;
			canvas.height = height;
			const context = canvas.getContext("2d");
			context.drawImage(image, 0, 0, width, height);
			const imageData = context.getImageData(0, 0, width, height);
			images[tileType] = {
				width: imageData.width,
				height: imageData.height,
				data: Array.from(imageData.data)
			};
		}
		if (this.config.shift && this.mouse?.extraData.shiftPos) {
			this.shiftUndoSnapshotCaptured = true;
		}

		this.undoHistory.push({
			map: JSON.parse(JSON.stringify(this.map)),
			annotations: JSON.parse(JSON.stringify(this.annotations)),
			tilesInFocus: JSON.parse(JSON.stringify(this.tilesInFocus)),
			pixelSelection: [...this.pixelSelection],
			images
		});
		if (this.undoHistory.length > 100) {
			this.undoHistory.shift();
		}
	}

	captureShiftUndoSnapshot() {
		if (this.shiftUndoSnapshotCaptured) return false;
		this.captureUndoSnapshot();
		this.shiftUndoSnapshotCaptured = true;
		return true;
	}

	runShiftBrush(brush, finish) {
		const needsSnapshot = !this.shiftUndoSnapshotCaptured;
		if (needsSnapshot) this.captureShiftUndoSnapshot();
		else this.serverManager?.beginEdit();
		try {
			brush();
		} finally {
			try {
				finish?.();
			} finally {
				try {
					this.serverManager?.endEdit();
				} finally {
					this.shiftUndoSnapshotCaptured = false;
				}
			}
		}
	}

	showPixelStepStatus() {
		const mode = this.config.pixelColorMode[0].toUpperCase() + this.config.pixelColorMode.slice(1);
		const text = `${this.config.pixelStep}% - ${mode}`;
		showAlert(text, 2000);
	}

	updatePixelColorPicker(color) {
		const canvas = document.createElement("canvas");
		canvas.width = 1;
		canvas.height = 1;
		const context = canvas.getContext("2d");
		context.fillStyle = color;
		context.fillRect(0, 0, 1, 1);
		const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
		const grayScale = red === green && green === blue;
		this.colorSliderEvent(color, false, grayScale);
	}

	undo() {
		const snapshot = this.undoHistory.pop();
		if (!snapshot) return false;
		this.serverManager?.beginEdit();

		this.map = snapshot.map;
		this.annotations = snapshot.annotations;
		this.tilesInFocus = snapshot.tilesInFocus || {};
		this.pixelSelection = snapshot.pixelSelection || [];
		this.serverManager?.trackRoot("regions", "map");
		this.serverManager?.trackRoot("annotations", "annotations");
		for (const [tileType, imageData] of Object.entries(snapshot.images || {})) {
			const image = this.images[tileType];
			if (!(image instanceof HTMLCanvasElement)) continue;
			const ctx = image.getContext("2d");
			const restored = ctx.createImageData(imageData.width, imageData.height);
			restored.data.set(imageData.data);
			ctx.putImageData(restored, 0, 0);
		}
		this.TileEngine.updateToolbar(true);
		this.rebuildRegionTypes();
		if (this.zoomLevel === 1) {
			this.TileEngine.queue.clear();
			this.TileEngine.updateRegions();
		} else if (this.zoomLevel === 2) {
			this.RegionEngine.queue.clear();
			this.RegionEngine.updateRegions();
		} else if (this.zoomLevel === 0) {
			this.PixelEngine.queue.clear();
			this.PixelEngine.updateRegions();
		}
		this.serverManager?.endEdit();
		return true;
	}
	

	/**
	 * Updates the input context from a pointer position.
	 *
	 * @param {number} x
	 * @param {number} y
	 */
	updateInputContext(x, y) {
		// if on mobile & we are in a text input, set input context to ui
		if (document.activeElement && document.activeElement.tagName === "INPUT") {
			this.inputContext = "ui";
			return;
		}

		const element = document.elementFromPoint(x, y);

		if (element === this.canvas || element?.closest("#mapCanvas") === this.canvas) {
			this.inputContext = "canvas";
			return;
		}

		if (isUIElement(element)) {
			this.inputContext = "ui";
			return;
		}

		this.inputContext = null;
	}

	/**
	 * Tracks pointer position and determines the active input context.
	 *
	 * @param {PointerEvent} event
	 */
	handlePointerMove(event) {
		this.pointerPosition = {
			x: event.clientX,
			y: event.clientY
		};

		this.updateInputContext(event.clientX, event.clientY);
	}

	/**
	 * Restores input context after returning to the application window.
	 */
	restoreInputContext() {
		if (!this.pointerPosition) {
			this.inputContext = null;
			return;
		}

		this.updateInputContext(
			this.pointerPosition.x,
			this.pointerPosition.y
		);
	}

	/**
	 * Initializes application input-context tracking.
	 */
	bindInputContext() {
		document.addEventListener("pointermove", (event) => {
			this.handlePointerMove(event);
		});

		window.addEventListener("blur", () => {
			this.inputContext = null;
			this.activeKeys.clear();
			this.pausedKeys.clear();
			this.physicalKeys?.clear();

			this.shift = false;
			this.alt = false;
			this.ctrl = false;
		});

		window.addEventListener("focus", () => {
			this.restoreInputContext();
		});
		window.addEventListener("pointerdown", (event) => {
			if (document.activeElement && document.activeElement.tagName === "INPUT") {
				document.activeElement.blur();
			}
		});
	}
	loadButtons(container){
		// save map button 
		// create new button element with id "saveMapButton" and text "Save Map"
		

		const saveButton = document.createElement('button');
		saveButton.id = 'saveButton';
		saveButton.textContent = 'Save';
		container.appendChild(saveButton);
		saveButton.addEventListener('click', async () => {
			try {
				await this.saver.save(this.images);
			} catch (error) {
				console.error("Failed to save MapMaker state.", error);
				alert(`Failed to save MapMaker state.\n\n${error.message}`);
			}
		});

		const clearSaveButton = document.createElement('button');
		clearSaveButton.id = 'clearSaveButton';
		clearSaveButton.textContent = 'Clear Save';
		container.appendChild(clearSaveButton);
		clearSaveButton.addEventListener('click', () => {
			const conformation = document.getElementById("conformation");
			conformation.classList.remove("hide");
			const confirmYes = document.getElementById("confirm-yes");
			const confirmNo = document.getElementById("confirm-no");
			const overlay = document.getElementById("overlay");
			overlay.classList.remove("hide");
			overlay.addEventListener("click", () => {
				conformation.classList.add("hide");
				overlay.classList.add("hide");
			});
			conformation.focus();
			confirmYes.addEventListener("click", async () => {
				await this.saver.clear();
				window.location.reload();
			});
			confirmNo.addEventListener("click", () => {
				conformation.classList.add("hide");
				overlay.classList.add("hide");
			});
			conformation.addEventListener("blur", () => {
				conformation.classList.add("hide");
				this.mouse.pause("left", 0.5)
				overlay.classList.add("hide");
			});
		});

		// save json button
		const saveJsonButton = document.createElement('button');
		saveJsonButton.id = 'saveJsonButton';
		saveJsonButton.textContent = 'Download save file';
		container.appendChild(saveJsonButton);
		saveJsonButton.addEventListener('click', () => {
			const json = JSON.stringify({
				map: this.map,
				notes: this.notes,
				camera: this.camera,
				config: this.config,
				zoomLevel: this.zoomLevel,
				tilesInFocus: this.tilesInFocus,
				annotations: this.annotations,
				markers: this.markers,
				images: this.saver.serializeCustomImages(this.images)
			});

			const blob = new Blob([json], { type: 'application/json' });

			const link = document.createElement('a');
			link.href = URL.createObjectURL(blob);
			link.download = 'map.json';
			link.click();
		});
		// load json button
		const loadJsonButton = document.createElement('button');
		loadJsonButton.id = 'loadJSONButton';
		loadJsonButton.textContent = 'Load save file';
		container.appendChild(loadJsonButton);
		loadJsonButton.addEventListener('click', () => {
			const input = document.createElement('input');

			input.type = 'file';
			input.accept = '.json,application/json';

			input.addEventListener('change', (event) => {
				const file = event.target.files?.[0];
				if (!file) return;

				const reader = new FileReader();

				reader.onerror = () => {
					const error = reader.error ?? new Error("The file could not be read.");
					console.error(`Failed to read save file "${file.name}".`, error);
					alert(`Failed to read save file "${file.name}".\n\n${error.message}`);
				};
				reader.onload = async () => {
					try {
						const save = JSON.parse(reader.result);
						await this.applySave(save);
						this.TileEngine.updateToolbar();
						this.rebuildRegionTypes();
						this.draw();
					} catch (error) {
						console.error(`Failed to load save file "${file.name}".`, error);
						alert(`Failed to load save file "${file.name}".\n\n${error.message}`);
					}
				};

				reader.readAsText(file);
			});

			input.click();
		});

		const rasterizeButton = document.createElement('button');
		rasterizeButton.id = "Rasterize";
		rasterizeButton.textContent = "Download map (single-image)";
		container.appendChild(rasterizeButton);
		rasterizeButton.addEventListener("click", () => {
			this.downloadMap();
		});
		const saveMapButton = document.createElement('button');
		saveMapButton.id = 'saveMapButton';
		saveMapButton.textContent = 'Download map (sliced)';
		container.appendChild(saveMapButton);
		saveMapButton.addEventListener('click', async () => {
			const canvas_images = [];
			for (const key in this.map) {
				const regionX = parseInt(key.split('_')[0]);
				const regionY = parseInt(key.split('_')[1]);
				const smallMap = this.map[key]["tiles"];
				const canvas = document.createElement('canvas');
				canvas.width = 8 * 32;
				canvas.height = 8 * 32;
				const ctx = canvas.getContext('2d');
				ctx.imageSmoothingEnabled = false;
				for (let y = 0; y < 8; y++) {
					for (let x = 0; x < 8; x++) {
						const tileType = smallMap[y][x][0]; // get the tile type, ignoring selected state
						if (tileType === "") continue;
						const img = this.images[tileType];
						if (img) {
							ctx.drawImage(img, x * 32, y * 32, 32, 32);
						}
					}
				}
				// scale canvas to 300 dpi so printing is 1 inch = 1 tile
				const scaledCanvas = document.createElement('canvas');
				scaledCanvas.width = 8 * 300; // 300 dpi / 96 dpi
				scaledCanvas.height = 8 * 300;
				const scaledCtx = scaledCanvas.getContext('2d');
				scaledCtx.imageSmoothingEnabled = false;
				scaledCtx.drawImage(canvas, 0, 0, scaledCanvas.width, scaledCanvas.height);
				// add cutout border to scaled canvas
				scaledCtx.strokeStyle = 'rgba(0, 0, 0, 1)';
				scaledCtx.lineWidth = 10; // 10 pixels border
				scaledCtx.strokeRect(0, 0, scaledCanvas.width, scaledCanvas.height);
				canvas_images.push(scaledCanvas);
			}
			// if no regions exist, create a blank canvas
			if (canvas_images.length === 0) {
				alert("No regions exist to save. Please draw something on the map before saving.");
				return;
			}
			// if one canvas image, download it directly, otherwise zip them
			if (canvas_images.length === 1) {
				const dataURL = canvas_images[0].toDataURL('image/png');
				const link = document.createElement('a');
				link.href = dataURL;
				link.download = 'map.png';
				link.click();
			} else {
				const zipBlob = await zipFiles(...canvas_images);
				const link = document.createElement('a');
				link.href = URL.createObjectURL(zipBlob);
				link.download = 'map.zip';
				link.click();
			}
		});

		const closeInstructionsButton = document.getElementById("close-instructions");
		closeInstructionsButton.addEventListener("click", () => {
			// if instructions are open, close them, show toolbar
			// toggle 'hide' class
			const instructions = document.getElementById("instructions");
			const toolbar = document.getElementById("toolbar");
			if (!document.getElementById("tileContainer").checkVisibility()) {
				if (instructions.classList.contains("hide")) {
					document.getElementById("notesMain").classList.add("hidden");
					document.getElementById("notes").style.height = "3rem";
				}
			}
			if (instructions.classList.contains("hide")) {
				instructions.classList.remove("hide");
				if (!window.matchMedia("(max-width: 600px)").matches) {
					toolbar.classList.add("hide");
					document.body.style.gridTemplateColumns = "5fr 2fr 7fr 27rem";
				}
			} else {
				instructions.classList.add("hide");
				if (!window.matchMedia("(max-width: 600px)").matches) {
					toolbar.classList.remove("hide");
					document.body.style.gridTemplateColumns = "2fr 2fr 7fr 27rem";
				}
			}
			if (!window.matchMedia("(max-width: 600px)").matches) {
				if (instructions.classList.contains("hide")) {
					closeInstructionsButton.textContent = "Toolbar";
				} else {
					closeInstructionsButton.textContent = "Information";
				}
			} else {
				if (instructions.classList.contains("hide")) {
					closeInstructionsButton.textContent = "Info";
				} else {
					closeInstructionsButton.textContent = "Close";
				}
			}
		});
		if (window.matchMedia("(max-width: 600px)").matches) {
			document.getElementById("instructions").classList.add("hide");
			closeInstructionsButton.textContent = "Open Information";
		}
		return [
			saveMapButton,
			saveButton,
			clearSaveButton,
			saveJsonButton,
			loadJsonButton,
			rasterizeButton
		];
	}
	draw(){
		this.ctx.setTransform(1, 0, 0, 1, 0, 0); // Reset transform
		
		
		// apply camera zoom
		this.ctx.scale(this.camera.zoom, this.camera.zoom);
		// apply dpi scaling
		this.ctx.scale(this.dpi, this.dpi);
		// apply camera transform
		this.ctx.translate(-this.camera.x, -this.camera.y);

		

		if (this.singleTileMode) {
			this.SingleTileEngine.render();
		} else if (this.zoomLevel === 0) {
			this.PixelEngine.render();
		}
		if (!this.singleTileMode && this.zoomLevel === 1) {
			this.TileEngine.render();
		}
		if (!this.singleTileMode && this.zoomLevel === 2) {
			this.RegionEngine.render();
		}
		if (!this.singleTileMode && this.zoomLevel === 3) {
			this.SpaceEngine.render();
		}
		if (!this.singleTileMode) this.serverManager?.renderCursors(this.ctx);
	}
	createToolbar(){
		const toolbar = document.getElementById("toolbar");
		const swapTileButton = document.getElementById("swap-tile");
		swapTileButton.addEventListener("click", () => {
			if (this.keyMap["e"]) {
				this.keyMap["e"]["action"]();
			}
		});
		const selectButton = document.getElementById("select");
		selectButton.addEventListener("click", () => {
			let action = "enable-selection";
			if (this.zoomLevel === 0 && !this.config.pixelSelectionExists) action = "enable-selection";
			else if (this.zoomLevel === 0 && this.config.pixelSelectionExists) action = "pixel-disable-selection";
			else if (this.zoomLevel === 1 && !this.config.selectionExists) action = "enable-selection";
			else if (this.zoomLevel === 2 && !this.config.regionSelectionExists) action = "enable-selection";
			else if (this.zoomLevel === 3 && !this.config.regionSelectionExists) action = "enable-selection";
			else if (this.zoomLevel === 1 && this.config.selectionExists) action = "tile-disable-selection";
			else if (this.zoomLevel === 2 && this.config.regionSelectionExists) action = "region-disable-selection";
			else if (this.zoomLevel === 3 && this.config.regionSelectionExists) action = "region-disable-selection";
			
			// if nothing is selected, just toggle alt release action
			if (action === "enable-selection" && this.config.alt) {
				console.log("Toggling alt release action");
				this.keyMap["Alt"]["release-action"]();
				return;
			}
			switch (action) {
				case "enable-selection":
					this.keyMap["Alt"]["action"]();
					console.log(this.config.alt)
					break;
				case "pixel-disable-selection":
					this.PixelEngine.deselectAll();
					this.keyMap["Alt"]["release-action"]();
					break;
				case "tile-disable-selection":
					this.keyMap["Alt"]["release-action"]();
					this.TileEngine.deselectAll();
					break;
				case "region-disable-selection":
					this.RegionEngine.deselectAll();
					this.keyMap["Alt"]["release-action"]();
					break;
			}

		});
		const pickButton = document.getElementById("eyedrop");
		pickButton.addEventListener("click", () => {
			if (this.config.ctrl) {
				// remove hook - cancel
				this.mouse.unhook("left-down","eyedrop");
				this.keyMap["Control"]["release-action"]();
				this.config.ctrl = false;
				this.config.ctrlFromButton = false;
				return;
			}
			this.config.ctrl = true;
			this.config.ctrlFromButton = true;
			this.mouse.weakHook("left-down","eyedrop", (pos, event) => {
				event.consume();
				this.keyMap["Control"]["action"]();
				this.keyMap["Control"]["release-action"]();
				this.mouse.pause("left-hold", 0.5);
				this.mouse.pause("left-down", 0.5);
			}, "low");
			
		});
		const fillButton = document.getElementById("fill");
		fillButton.addEventListener("click", () => {
			if (this.config.fill) {
				// remove hook - cancel
				this.mouse.unhook("left-down","fill");
				this.config.fill = false;
				return;
			}
			this.config.fill = true;
			this.mouse.weakHook("left-down","fill", (pos, event) => {
				event.consume();
				this.keyMap["f"]["action"]();
				this.config.fill = false;
				this.mouse.pause("left-hold", 0.5);
				this.mouse.pause("left-down", 0.5);
			}, "low");
		});
		const outlineButton = document.getElementById("outline");
		outlineButton.addEventListener("click", () => {
			this.keyMap["o"]["action"]();
		});
		const groupButton = document.getElementById("group");
		groupButton.addEventListener("click", () => {
			this.keyMap["g"]["action"]();
		});
		const copyButton = document.getElementById("copy");
		copyButton.addEventListener("click", () => {
			copyButton.classList.add("toggled");
			copyButton.textContent = "Pick Origin";
			function copy(pos, event){
				event.consume();
				this.keyMap["c"]["action"]();
				this.clipboard.origin = pos;
				copyButton.classList.remove("toggled");
				copyButton.textContent = "Copied!";
				setTimeout(() => {
					copyButton.textContent = "Copy";
				}, 500);
			}
			this.mouse.weakHook("left-hold","copy", copy, "low", this);
		});
		const markerButton = document.getElementById("marker");
		const markerMoveButton = document.getElementById("marker-move");
		const markerRemoveButton = document.getElementById("marker-remove");
		const markerCancelButton = document.getElementById("marker-cancel");
		const cancelMarkerAction = () => {
			this.mouse.unhook("left-down", "marker-placement");
			this.config.markerMode = false;
			this.config.selectedMarker = null;
		};
		const pickMarkerLocation = (callback, mode = "place") => {
			this.config.markerMode = mode;
			this.mouse.weakHook("left-down", "marker-placement", (pos, event) => {
				event.consume();
				callback(this.screenToWorld(pos.x, pos.y));
				this.mouse.pause("left-hold", 0.5);
				cancelMarkerAction();
			}, "low");
		};
		markerButton.addEventListener("click", () => {
			if (this.config.markerMode === "place") {
				cancelMarkerAction();
				return;
			}
			pickMarkerLocation((worldPos) => {
				const id = `marker_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
				// create marker
				this.markers.push({ x: worldPos.x, y: worldPos.y, color: this.config.selectedColor, id: id, note: id });
				this.notes[id] = { text: "", color: this.config.selectedColor };
				this.Notes.generateCatagories("Markers");
			});
		});
		markerMoveButton.addEventListener("click", () => {
			const marker = this.markers[this.config.selectedMarker];
			if (!marker) return;
			pickMarkerLocation((worldPos) => {
				marker.x = worldPos.x;
				marker.y = worldPos.y;
			}, "move");
		});
		markerRemoveButton.addEventListener("click", () => {
			const marker = this.markers[this.config.selectedMarker];
			if (!marker) return;
			this.markers.splice(this.config.selectedMarker, 1);
			delete this.notes[marker.note];
			cancelMarkerAction();
		});
		markerCancelButton.addEventListener("click", cancelMarkerAction);
		const pasteButton = document.getElementById("paste");
		pasteButton.addEventListener("click", () => {
			this.keyMap["v"]["action"]();

			// need to lock mouse pos & pause when user clicks
			this.mouse.hook("left-down","paste-lock",(pos,event)=>{
				this.mouse.unlockPos();
				this.mouse.pause("left-hold");
				this.mouse.pause("left-down");
				
				this.mouse.weakHook("left-up","paste-unlock",()=>{
					this.mouse.lockPos();
					this.mouse.pause("left-hold",1);
					this.mouse.pause("left-down",1);
				});
			},-100)
		});
		const pasteExclamationButton = document.getElementById("paste!");
		pasteExclamationButton.addEventListener("click", () => {
			this.keyMap["v"]["action"]();
			this.mouse.unlockPos();
			this.mouse.unhook("left-down","paste-lock");
		});
		const cancelPasteButton = document.getElementById("cancel-paste");
		cancelPasteButton.addEventListener("click", () => {
			if (this.zoomLevel === 1) {
				this.mouse.runAction("right-hold", "tile-clipboard-preview");
			}
			if (this.zoomLevel === 2) {
				this.mouse.runAction("right-hold", "region-clipboard-preview");
			}
			this.mouse.unlockPos();
			this.mouse.unhook("left-down","paste-lock");
		});
		const annotateButton = document.getElementById("annotate");
		annotateButton.addEventListener("click", () => {
			this.keyMap["a"]["action"]();
		});
		const eraseButton = document.getElementById("erase");
		eraseButton.addEventListener("click", () => {
			// toggle erase mode
			this.config.erase = !this.config.erase;
		});
		const sizeButton = document.getElementById("brushSize");
		sizeButton.addEventListener("click", () => {
			this.config.brushSize = (this.config.brushSize % 9) + 1;
			sizeButton.textContent = "Set to:" + this.config.brushSize;
			setTimeout(() => {
				sizeButton.textContent = "Size:" + this.config.brushSize;
			}, 500);
		});
		const undoButton = document.getElementById("undo");
		undoButton.addEventListener("click", () => {
			this.undo();
		});
	}
	updateToolbar(){
		const toolbar = document.getElementById("toolbar");
		// select button
		function updateSelectButton() {
			const selectButton = document.getElementById("select");
			// Hide
			let hidden = false;
			if (this.zoomLevel === 1 && this.config.annotate) hidden = true;
			if (this.config.showPreview) hidden = true;
			if (this.config.selectedMarker !== null) hidden = true;

			if (!hidden) selectButton.classList.remove("hide");
			else  selectButton.classList.add("hide");
			
			// If there is selected tiles, show the select button as deselect
			if (this.config.alt){
				selectButton.classList.add("toggled");
				selectButton.textContent = "Deselect";
			} else {
				selectButton.classList.remove("toggled");
				selectButton.textContent = "Select";
			}

			this.config.buttonSelectState = hidden;
		}
		// pick a tile
		function updatePickButton() {
			const button = document.getElementById("eyedrop");
			// Hide
			let hidden = false;
			if (this.zoomLevel === 1 && this.config.selectionExists) hidden = true;
			if (this.config.showPreview) hidden = true;
			if (this.config.selectedMarker !== null) hidden = true;

			if (!hidden) button.classList.remove("hide");
			else  button.classList.add("hide");
			
			let on = false;
			if (this.config.ctrl) on = true;

			if (on) button.classList.add("toggled");
			else button.classList.remove("toggled");

			this.config.buttonPickState = hidden;
		}
		// fill
		function updateFillButton() {
			const button = document.getElementById("fill");
			// Hide
			let hidden = false;
			if (this.zoomLevel === 2) hidden = true;
			if (this.zoomLevel === 3) hidden = true;
			if (this.config.annotate) hidden = true;
			if (this.config.showPreview) hidden = true;
			if (this.config.selectedMarker !== null) hidden = true;

			if (!hidden) button.classList.remove("hide");
			else  button.classList.add("hide");
			
			let on = false;
			if (this.config.fill) on = true;

			if (on) button.classList.add("toggled");
			else button.classList.remove("toggled");

			// if selection, change text to "Fill selection"
			if (this.config.selectionExists && this.zoomLevel === 1) button.textContent = "Fill Selection";
			else if (this.config.regionSelectionExists && (this.zoomLevel === 2 || this.zoomLevel === 3)) button.textContent = "Fill Selection";
			else button.textContent = "Fill";

			this.config.buttonFillState = hidden;
		}
		// annotate
		function updateAnnotateButton() {
			const button = document.getElementById("annotate");
			// Hide
			let hidden = false;
			if (this.zoomLevel === 0) hidden = true;
			if (this.zoomLevel === 1 && this.config.selectionExists) hidden = true;
			if (this.zoomLevel === 2) hidden = true;
			if (this.zoomLevel === 3) hidden = true;
			if (this.config.showPreview) hidden = true;
			if (this.config.selectedMarker !== null) hidden = true;

			if (!hidden) button.classList.remove("hide");
			else  button.classList.add("hide");
			
			let on = false;
			if (this.config.annotate) on = true;

			if (on) button.classList.add("toggled");
			else button.classList.remove("toggled");

			this.config.buttonAnnotateState = hidden;
		}
		function updateEraseButton() {
			const button = document.getElementById("erase");
			// Hide
			let hidden = false;
			if (this.config.selectedMarker !== null) hidden = true;
			if (this.config.showPreview) hidden = true;

			if (!hidden) button.classList.remove("hide");
			else  button.classList.add("hide");
			
			let on = false;
			if (this.config.erase) on = true;

			if (on) button.classList.add("toggled");
			else button.classList.remove("toggled");

			this.config.buttonEraseState = hidden;
		}
		// undo annotate
		function updateUndoAnnotateButton() {
			const button = document.getElementById("undo");
			// Hide
			let hidden = false;
			if (this.zoomLevel === 3) hidden = true;
			if (this.config.selectedMarker !== null) hidden = true;
			if (this.config.showPreview) hidden = true;

			if (!hidden) button.classList.remove("hide");
			else  button.classList.add("hide");
			this.config.buttonUndoAnnotateState = hidden;
		}
		// outline
		function updateOutlineButton() {
			const button = document.getElementById("outline");
			// Hide
			let hidden = false;
			if (this.zoomLevel === 0) hidden = true;
			if (this.zoomLevel === 1 && !this.config.selectionExists) hidden = true;
			if (this.zoomLevel === 2) hidden = true;
			if (this.zoomLevel === 3) hidden = true;
			if (this.config.selectedMarker !== null) hidden = true;
			if (this.config.showPreview) hidden = true;

			if (!hidden) button.classList.remove("hide");
			else  button.classList.add("hide");

			this.config.buttonOutlineState = hidden;
		}
		// group
		function updateGroupButton() {
			const button = document.getElementById("group");
			// Hide
			let hidden = false;
			if (this.zoomLevel === 0) hidden = true;
			if (this.zoomLevel === 1) hidden = true;
			if (this.zoomLevel === 2 && !this.config.regionSelectionExists) hidden = true;
			if (this.zoomLevel === 3) hidden = true;
			if (this.config.selectedMarker !== null) hidden = true;
			if (this.config.showPreview) hidden = true;

			if (!hidden) button.classList.remove("hide");
			else  button.classList.add("hide");
		}
		// copy
		function updateCopyButton() {
			const button = document.getElementById("copy");
			// Hide
			let hidden = false;
			if (this.zoomLevel === 0) hidden = true;
			if (this.zoomLevel === 1 && !this.config.selectionExists) hidden = true;
			if (this.zoomLevel === 2 && !this.config.regionSelectionExists) hidden = true;
			if (this.zoomLevel === 3) hidden = true;
			if (this.config.showPreview) hidden = true;
			if (this.config.selectedMarker !== null) hidden = true;
			
			if (!hidden) button.classList.remove("hide");
			else  button.classList.add("hide");
		}
		function updateMarkerButton() {
			const button = document.getElementById("marker");
			// Hide
			let hidden = false;
			if (this.config.selectedMarker !== null) hidden = true;
			if (this.zoomLevel === 0) hidden = true;
			if (this.zoomLevel === 1 && this.config.selectionExists) hidden = true;
			if (this.zoomLevel === 2 && this.config.regionSelectionExists) hidden = true;
			if (this.zoomLevel === 3) hidden = true;
			if (this.config.showPreview) hidden = true;
			
			if (!hidden) button.classList.remove("hide");
			else  button.classList.add("hide");

			// toggle button on if we're placing a marker
			if (this.config.markerMode === "place") {
				button.classList.add("toggled");
			} else {
				button.classList.remove("toggled");
			}
		}
		function updateMarkerButtons() {
			for (const buttonId of ["marker-move", "marker-remove", "marker-cancel"]) {
				const button = document.getElementById(buttonId);
				// Hide
				let hidden = false;
				if (this.config.selectedMarker === null) hidden = true;
				if (this.zoomLevel === 0) hidden = true;
				if (this.zoomLevel === 1 && this.config.selectionExists) hidden = true;
				if (this.zoomLevel === 2 && this.config.regionSelectionExists) hidden = true;
				if (this.zoomLevel === 3) hidden = true;
				if (this.config.showPreview) hidden = true;
				
				if (!hidden) button.classList.remove("hide");
				else  button.classList.add("hide");
			}
			// toggle move button on if we're moving a marker
			if (this.config.markerMode === "move") {
				document.getElementById("marker-move").classList.add("toggled");
			} else {
				document.getElementById("marker-move").classList.remove("toggled");
			}
		}
		// cut
		function updateCutButton() {
			const button = document.getElementById("cut");
			// Hide
			let hidden = false;
			if (this.zoomLevel === 0) hidden = true;
			if (this.zoomLevel === 1 && !this.config.selectionExists) hidden = true;
			if (this.zoomLevel === 2 && !this.config.regionSelectionExists) hidden = true;
			if (this.zoomLevel === 3) hidden = true;
			if (this.config.showPreview) hidden = true;
			if (this.config.selectedMarker !== null) hidden = true;
			if (!hidden) button.classList.remove("hide");
			else  button.classList.add("hide");

			this.config.buttonCutState = hidden;
		}
		// paste 
		function updatePasteButton() { // the button to show paste preview
			const button = document.getElementById("paste");
			// Hide
			let hidden = false;
			if (this.zoomLevel === 0) hidden = true;
			if (this.zoomLevel === 1 && !this.clipboard?.tiles?.length) hidden = true;
			if (this.zoomLevel === 2 && !this.clipboard?.regions?.length) hidden = true;
			if (this.zoomLevel === 3) hidden = true;
			if (this.config.showPreview) hidden = true;
			if (this.config.selectedMarker !== null) hidden = true;
			if (this.annotate) hidden = true;
			if (!hidden) button.classList.remove("hide");
			else  button.classList.add("hide");

			this.config.buttonPasteState = hidden;
		}
		function updatePasteExclamationButton() { // actually paste
			const button = document.getElementById("paste!");
			// Hide
			let hidden = false;
			if (!this.config.showPreview) hidden = true;
			if (this.config.selectedMarker !== null) hidden = true;
			if (!hidden) button.classList.remove("hide");
			else  button.classList.add("hide");

			this.config.buttonPasteExclamationState = hidden;
		}
		function updateCancelPasteButton() { // cancel the current action
			const button = document.getElementById("cancel-paste");
			// Hide
			let hidden = false;
			if (!this.config.showPreview) hidden = true;
			if (this.config.selectedMarker !== null) hidden = true;
			if (!hidden) button.classList.remove("hide");
			else  button.classList.add("hide");

			this.config.buttonCancelPasteState = hidden;
		}
		function updateSizeButton() { // update the size button
			const button = document.getElementById("brushSize");
			// Hide
			let hidden = false;
			if (this.config.showPreview) hidden = true;
			if (this.config.selectedMarker !== null) hidden = true;
			if (!hidden) button.classList.remove("hide");
			else  button.classList.add("hide");

			this.config.buttonSizeState = hidden;
		}
		// Update all buttons
		updateSelectButton.call(this);
		updatePickButton.call(this);
		updateFillButton.call(this);
		updateAnnotateButton.call(this);
		updateUndoAnnotateButton.call(this);
		updateGroupButton.call(this);
		updateOutlineButton.call(this);
		updateCutButton.call(this);
		updateCopyButton.call(this);
		updatePasteButton.call(this);
		updatePasteExclamationButton.call(this);
		updateCancelPasteButton.call(this);
		updateSizeButton.call(this);
		updateEraseButton.call(this);
		updateMarkerButton.call(this);
		updateMarkerButtons.call(this);
	}
	update(){
		this.mouse.update();
		// update keymap
		const activeKeys = this.activeKeys;
		const pausedKeys = this.pausedKeys;
		const keyMap = this.keyMap;
		const keymapGeneration = this.keymapGeneration;
		for (const key of activeKeys) {
			const binding = keyMap[key];
			if (binding && !pausedKeys.has(key)) {
				if (binding.action) binding.action();
			}
			if (keymapGeneration !== this.keymapGeneration) break;
			if (binding?.type === "tap") {
				pausedKeys.add(key);
			}
		}
		this.updateCamera();
		this.updateToolbar();
		
		// Zoom levels. [Pixel scope, Tile scope, Region scope]
		const zoomLevels = [20, 0.7, 0.2];
		if (this.zoomLevel === 0) zoomLevels[0] = 10;
		const prevZoomLevel = this.zoomLevel;
		if (this.singleTileMode) {
			this.zoomLevel = 0;
			this.SingleTileEngine.update();
		} else if (this.camera.zoom >= zoomLevels[0]) {
			this.zoomLevel = 0;
			this.PixelEngine.update();
		} else if (this.camera.zoom >= zoomLevels[1]) {
			this.zoomLevel = 1; // Tile scope
			this.TileEngine.update();
		} else if (this.camera.zoom >= zoomLevels[2]) {
			this.zoomLevel = 2; // Region scope
			this.RegionEngine.update();
		} else {
			this.zoomLevel = 3; // Space scope
			this.SpaceEngine.update();
		}
		if (prevZoomLevel!==this.zoomLevel){
			console.log("swapping engine")
			this.loadKeymap()
			this.loadMouse()

			// if going to tile scope, change color slider to selected annotate color
			if (this.zoomLevel === 1) {
				this.colorSliderEvent(this.config.annotate_color, true, false);
			} else {
				this.updatePixelColorPicker(this.config.selectedColor);
			}
			// if going to pixel scope, change color slider to selected color
			if (this.zoomLevel === 0) {
				this.updatePixelColorPicker(this.config.selectedColor);
			}
		}
		let hide = false;
		if (this.zoomLevel === 2 || this.zoomLevel === 3) hide = true;
		if (this.zoomLevel === 1 && !this.config.annotate) hide = true;
		const slider = document.getElementById("colorSlider");
		if (hide){
			slider.classList.add("hide");
		}else{
			slider.classList.remove("hide");
		}

		// cursor 
		if (this.mouse.isPaused("left")) this.canvas.style.cursor = "grabbing";
		else if (this.config.ctrl) this.canvas.style.cursor = "crosshair";
		else if (this.config.fill) this.canvas.style.cursor = "crosshair";
		else if (this.config.erase) this.canvas.style.cursor = "grabbing";
		else this.canvas.style.cursor = "default";
	}
	updateCamera(){
		// update camera
		this.camera.x += this.camera.vx;
		this.camera.y += this.camera.vy;
		// multiply camera velocity by 0.9 to slow down over time
		this.camera.vx *= 0.9;
		this.camera.vy *= 0.9;

		this.camera.speed = 2/this.camera.zoom;
	}
	screenToCanvas(x, y) {
		const rect = this.canvas.getBoundingClientRect();

		const physicalX =
			(x - rect.left) * (this.canvas.width / rect.width);

		const physicalY =
			(y - rect.top) * (this.canvas.height / rect.height);

		return {
			x: physicalX / this.dpi,
			y: physicalY / this.dpi
		};
	}
	screenToWorld(x, y) {
		const canvasPos = this.screenToCanvas(x, y);

		return {
			x: canvasPos.x / this.camera.zoom + this.camera.x,
			y: canvasPos.y / this.camera.zoom + this.camera.y
		};
	}
	getBounds() {
		const width = (this.canvas.width / this.dpi) / this.camera.zoom;

		const height = (this.canvas.height / this.dpi) / this.camera.zoom;

		return {
			left: this.camera.x,
			right: this.camera.x + width,
			top: this.camera.y,
			bottom: this.camera.y + height
		};
	}
	save() {
		return this.saver.save(this.images).catch(error => {
			console.error("Failed to save MapMaker state.", error);
			alert(`Failed to save MapMaker state.\n\n${error.message}`);
		});
	}
	rebuildRegionTypes() {
		this.regionTypes.clear();

		for (const key in this.map) {
			const tiles = this.map[key].tiles;
			const hash = hashTiles(tiles);

			const existing = this.regionTypes.get(hash);

			if (existing) {
				existing.count++;
			} else {
				this.regionTypes.set(hash, {
					count: 1,
					tiles: tiles.map(row =>
						row.map(tile =>
							Array.isArray(tile) ? [...tile] : tile
						)
					)
				});
			}
		}

		// Make sure default is available even if no actual region uses it
		if (!this.regionTypes.has(this.defaultRegionHash)) {
			this.regionTypes.set(this.defaultRegionHash, {
				count: 0,
				tiles: this.defaultRegion.map(row => [...row])
			});
		}
		// If selectedRegionType is no longer valid, reset it to default
		if (!this.regionTypes.has(this.config.selectedRegionType)) {
			this.config.selectedRegionType = this.defaultRegionHash;
		}
	}
	downloadMap(){
		// calc bounds of map
		let minX = Infinity;
		let minY = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;
		for (const key in this.map) {
			const [x, y] = key.split("_").map(Number);
			minX = Math.min(minX, x);
			minY = Math.min(minY, y);
			maxX = Math.max(maxX, x);
			maxY = Math.max(maxY, y);
		}
		const pxWidth = (maxX - minX + 1) * 8 * 16;
		const pxHeight = (maxY - minY + 1) * 8 * 16;
		const canvas = document.createElement("canvas");
		canvas.width = pxWidth;
		canvas.height = pxHeight;
		const ctx = canvas.getContext("2d");
		ctx.fillStyle = "#000000";
		ctx.fillRect(0, 0, pxWidth, pxHeight);
		ctx.imageSmoothingEnabled = false;
		for (const key in this.map) {
			const [x, y] = key.split("_").map(Number);
			const tiles = this.map[key].tiles;
			for (let row = 0; row < 8; row++) {
				for (let col = 0; col < 8; col++) {
					const tile = tiles[row][col];
					if (Array.isArray(tile) && tile[0]) {
						const img = this.images[tile[0]];
						if (img) {
							ctx.drawImage(
								img,
								0, 0, img.width, img.height,
								(x - minX) * 8 * 16 + col * 16,
								(y - minY) * 8 * 16 + row * 16,
								16, 16
							);
						}
					}
				}
			}
		}
		const link = document.createElement("a");
		// prompt for filename. use extension if givin
		let filename = prompt("Enter filename (png,jpeg,webp):", "map.png");
		if (!filename) return;
		if (!filename.includes(".")) filename += ".png";
		link.download = filename;
		if (filename.endsWith(".png")) link.href = canvas.toDataURL("image/png");
		else if (filename.endsWith(".jpeg") || filename.endsWith(".jpg")) link.href = canvas.toDataURL("image/jpeg");
		else if (filename.endsWith(".webp")) link.href = canvas.toDataURL("image/webp");
		else {
			alert("Unsupported file extension. Please use .png, .jpeg, or .webp");
			return;
		}
		link.click();
	}
	
}
document.addEventListener("DOMContentLoaded", async () => {
	const mapMaker = new MapMaker();
	await mapMaker.load();
	mapMaker.loop();
});


/**
 * Determines whether an element belongs to the application's UI.
 *
 * @param {Element|null} element
 * @returns {boolean}
 */
function isUIElement(element) {
	if (!element) return false;

	return Boolean(element.closest(
		"#toolbar, #buttonContainer, #instructions, #close-instructions, #overlay, #conformation"
	));
}