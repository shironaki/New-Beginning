import { paintCookware, paintLoot } from "./cookware.js";
/**
 * render — the frame.
 *
 * Five layers, in order:
 *   1. ground      — baked per 16×16 chunk into offscreen canvases (static)
 *   2. decals      — paths, edges, tilled soil (baked with the ground)
 *   3. objects     — props, characters, buildings; y-sorted every frame
 *   4. weather     — rain, snow, fog in screen space
 *   5. light       — the light map, composited last
 *
 * Only visible chunks are drawn, and a chunk is re-baked only when a tile in
 * it changes. That is the whole performance story for a 96×72 zone.
 */
import { projectGround } from "./projected-ground.js";
import { syncWaterState, waterIce } from "../world/water-state.js";
import { CHUNK } from "../world/tilemap.js";
import { TILE_SIZE, TILES } from "../world/tiles.js";
import { paintTile, paintSnowGround, paintEdges, paintProp, paintFlames, paintSpitItem, setSun, setFireLights, setShadowOrigin, setWalker, setBreeze, propHeight, propTone, puddleScreenPath, coastReach, SUN } from "./tilesart.js";
import { drawCharacter, drawSleeping, toolAttachment } from "./character.js";
import { paintProp3D, paintDebris3D, propSunFor, setPropSun } from "./props3d.js";
import { HERO3D, hero3dTone } from "./hero3d.js";
import { LightMap, LIGHT, ambientAt, moonStrength } from "./lighting.js";
import { bakeTerrain, drawTerrainWater } from "./terrain.js";
import { drawWetGround } from "./surface.js";
import { itemEmoji } from "../sandbox/items.js";

/**
 * Occlusion fade. A hero who disappears behind a pine is a lost hero: the
 * player stops steering and starts guessing. So anything tall that covers
 * him goes part-way transparent — never off, because then the forest loses
 * its depth, and never instantly, because a popping tree is worse than a
 * hidden hero.
 */
export const OCCLUDE = {
    minHeight: 22,     // u — only things taller than the hero can hide him
    spread: 0.34,      // crown half-width as a fraction of the prop's height
    bodyHalf: 5,       // u — half the hero's own shoulders
    headroom: 6,       // u above the crown that still counts
    alpha: 0.35,       // how much of the prop is left when it covers him
    ramp: 2.2,         // how fast the fade reaches full across the overlap
    fadeIn: 6.5,       // 1/s — how fast it gets out of the way
    fadeOut: 3.0       // 1/s — and how slowly it comes back
};

/**
 * Water, in numbers. The baked ground gives the colour; everything here is
 * the movement on top of it. Phases are computed in WORLD space so a swell
 * crosses tile borders instead of restarting at every seam.
 */
export const WATER = {
    swellLines: 2,          // crests per tile
    swellSpeed: 0.45,       // 1/s — travel of the first crest
    swellSpeedStep: 0.2,    // each further crest travels a little faster
    swellKx: 0.055,         // world-space frequency, x
    swellKy: 0.085,         // world-space frequency, y
    swellDark: 0.13,        // α of the trough line
    swellLight: 0.12,       // α of the crest line
    glintRows: 2,           // specular dots per water tile
    caveTint: 0.55,         // α of the darkness over underground water
    glintA: 0.5,            // α of a glint at full daylight
    glintSize: 1.5,         // u
    glintSpeed: 1.9,        // 1/s — twinkle rate
    // Mist on the water at first light: the valley breathes before the sun
    // gets high enough to burn it off. Painted per water tile, so it hugs
    // the water instead of lying over the whole screen like weather fog.
    mistFrom: 4.0,          // hour it starts
    mistPeak: 6.0,          // hour it is thickest
    mistTo: 9.0,            // hour it is gone
    mistA: 0.3,             // α at the peak
    mistSpeed: 5,           // px/s drift
    mistScale: 0.014,       // rad/px — size of the patches
    skyBandA: 0.09,         // α of the sky reflected off the far bank
    skyBandSteps: 4,        // soft steps of that reflection (no gradients)
    skyBandCols: 6,         // slices along the shore — the band must not be a straight bar
    skyBandH: 0.5,          // fraction of a tile the reflection covers
    foamBase: 0.22,         // α of surf at rest
    foamPulse: 0.16,        // ± breathing of the surf
    foamSpeed: 1.6,         // 1/s
    foamWobble: 4.6,        // u — how far the foam line wanders
    foamSeg: 8,             // segments of the foam polyline
    foamFlecks: 3,          // specks of spray thrown past the foam line
    foamFleckA: 0.3,
    shelfA: 0.2,            // reserved: the shallow shelf is baked, see paintEdges
    fireStreakA: 0.4,       // α of a flame reflected in the water
    fireStreakSeg: 3,       // broken pieces of that reflection
    fireStreakLen: 0.5      // fraction of a tile each piece covers
};

/**
 * Weather, in numbers. Three depth layers so rain and snow have volume, all
 * of them world-anchored (they drift with the camera) and all drawn from
 * pools built once — zero allocation per frame.
 */
export const SKY = {
    layers: 3,
    rainPerLayer: [70, 54, 38],   // near → far
    rainLen: [16, 11, 7],         // px at zoom 1
    rainSpeed: [1500, 1080, 760], // px/s
    rainA: [0.42, 0.3, 0.2],
    rainW: [1.3, 1, 0.8],
    stormBoost: 2,              // more drops, harder slant in a storm
    rainSlant: 0.22,              // base lean, rad
    splashes: 26,                 // ground hits per frame
    splashA: 0.22,
    snowPerLayer: [70, 56, 40],
    snowSize: [2.6, 1.9, 1.3],
    snowSpeed: [78, 54, 36],
    snowSway: [26, 17, 10],       // px of side-to-side drift
    snowA: [0.85, 0.6, 0.4],
    fogBands: 6,
    fogA: 0.17,                    // α per band at the bottom of the screen
    fogTop: 0.26,                 // fog thins to this factor at the top
    fogSpeed: 9,                  // px/s drift of the nearest band
    lightningEvery: 7.5,          // s between strikes in a storm
    lightningA: 0.34
};

/**
 * Cloud shadows, in numbers. A parallax layer between the sky and the
 * ground: soft dark patches that drift with the wind slower than the camera
 * pans, so the clouds read as being high above the valley. Never under
 * ground, never at night (no sun — no shadow), strongest on a cloudy day.
 */
export const CLOUDS = {
    count: 9,            // patches living in the drifting field
    sprite: 128,         // px of the baked soft blob
    rx: 125,             // px of one patch at zoom 1 (half-width)
    ry: 80,              // px (half-height) — patches are flattened by the 3/4 view
    sizeVary: 0.5,       // ± size spread between patches
    alpha: 0.2,          // α of a patch at full daylight on a cloudy day
    parallax: 0.78,      // <1 — shadows lag behind the ground
    speed: 30,           // px/s downwind
    drift: 0.3,          // cross-wind component of that speed
    field: 2.2,          // wrap period, in screens
    minDaylight: 0.3,    // below this the sun is too low to print shadows
    byWeather: { clear: 0.38, wind: 0.72, cloudy: 1, rain: 0.5, storm: 0.34, fog: 0, snow: 0.28 }
};

/**
 * Reflections, in numbers. A bank with trees on it and a mirror-flat void
 * underneath never looks like water. The reflection is not a second copy of
 * the prop — it is its colour, inverted, broken into bars that wobble with
 * the swell and fade with depth. Each bar is tested against the map, so the
 * reflection stops exactly where the water does and needs no clipping.
 */
export const MIRROR = {
    minHeight: 12,       // px of prop height worth reflecting at all
    heroHeight: 30,      // px — the hero reflects too, he is the tallest thing about
    heroTone: "#5c5345",
    gap: 72,             // px of bank the prop may stand back from the water
    gapFade: 0.55,       // α left when it stands the full gap away
    squash: 0.62,        // the reflection is shorter than the thing itself
    rowStep: 4,          // px between bars — finer than this is invisible
    barFill: 0.62,       // of the step a bar actually covers: water shows between
    alpha: 0.36,         // α at the waterline
    fade: 1.0,           // how fast it dies with depth (1 = gone at the end)
    widthOf: 0.46,       // bar width as a fraction of prop height
    taper: 0.45,         // the reflection narrows towards its tip
    wobbleAmp: 2.4,      // px of sideways wander
    wobbleHz: 0.8,
    wobbleK: 0.09,       // rad/px — the wobble travels down the reflection
    byWeather: { clear: 1, cloudy: 0.85, wind: 0.6, fog: 0.45, rain: 0.4, storm: 0.25, snow: 0.7 },
    nightFloor: 0.35,    // reflections do not vanish at night, they go cold
    minZoom: 1.2
};

/** Grading, in numbers. */
export const GRADE = {
    vignetteDay: 0.14,
    vignetteNight: 0.26,
    sunWashA: 0.1
};

export class Renderer {
    constructor(canvas, camera) {
        // Weather pools: positions are fractions of the screen, generated once
        // from a fixed sequence so the sky looks random but never reallocates
        // and never flickers when the window is resized.
        this._sky = [];
        for (let l = 0; l < SKY.layers; l++) {
            const n = Math.max(SKY.rainPerLayer[l], SKY.snowPerLayer[l]);
            const arr = new Float32Array(n * 3);
            for (let i = 0; i < n; i++) {
                arr[i * 3] = frac(i * 0.754877 + l * 0.31);      // x
                arr[i * 3 + 1] = frac(i * 0.569840 + l * 0.17);  // y
                arr[i * 3 + 2] = frac(i * 0.123456 + l * 0.71);  // personal phase
            }
            this._sky.push(arr);
        }
        this._flash = 0;
        this._gradCache = { key: "", vignette: null, sun: null };
        this.canvas = canvas;
        this.ctx = canvas.getContext("2d", { alpha: false });
        this.ctx.imageSmoothingEnabled = false;
        this.camera = camera;
        this.chunkCache = new Map();     // `${zoneId}:${key}` -> canvas
        this.lightMap = new LightMap(canvas.width, canvas.height);
        this.time = 0;
        this.stats = { chunksDrawn: 0, propsDrawn: 0, baked: 0 };
        this.season = "spring";
    }

    resize(w, h) {
        this.canvas.width = w;
        this.canvas.height = h;
        this.ctx.imageSmoothingEnabled = false;
        this.camera.resize(w, h);
        this.lightMap.resize(w, h);
        return this;
    }

    /** Throw away baked chunks (zone change, season change). */
    invalidate(zoneId = null) {
        if (!zoneId) this.chunkCache.clear();
        else for (const k of Array.from(this.chunkCache.keys())) {
            if (k.startsWith(zoneId + ":")) this.chunkCache.delete(k);
        }
        return this;
    }

    /** Bake one chunk's ground into an offscreen canvas. */
    bakeChunk(zone, cx, cy) {
        const size = CHUNK * TILE_SIZE;
        const cv = document.createElement("canvas");
        const inset = zone.terrain ? 8 : 0;
        cv.width = cv.height = size + inset * 2;
        const c = cv.getContext("2d");
        c.imageSmoothingEnabled = false;
        if (zone.terrain) {
            bakeTerrain(c, zone, cx, cy, cv.width, this.season, inset);
            this.stats.baked++;
            const result = zone.playableRelief ? projectGround(cv, zone.playableRelief, cx * size - inset, cy * size - inset) : cv;
            result.groundInset = inset;
            return result;
        }
        for (let ty = 0; ty < CHUNK; ty++) {
            for (let tx = 0; tx < CHUNK; tx++) {
                const wx = cx * CHUNK + tx, wy = cy * CHUNK + ty;
                if (!zone.map.inBounds(wx, wy)) continue;
                const id = zone.map.get(wx, wy);
                paintTile(c, id, tx * TILE_SIZE, ty * TILE_SIZE, TILE_SIZE, wx, wy, this.season, zone.map);
            }
        }
        // Second pass so edges blend over finished neighbours.
        for (let ty = 0; ty < CHUNK; ty++) {
            for (let tx = 0; tx < CHUNK; tx++) {
                const wx = cx * CHUNK + tx, wy = cy * CHUNK + ty;
                if (!zone.map.inBounds(wx, wy)) continue;
                paintEdges(c, zone.map, wx, wy, tx * TILE_SIZE, ty * TILE_SIZE, TILE_SIZE, this.season);
            }
        }
        if (this.season === "winter") {
            for (let ty = 0; ty < CHUNK; ty++) for (let tx = 0; tx < CHUNK; tx++) {
                const wx = cx * CHUNK + tx, wy = cy * CHUNK + ty;
                if (!zone.map.inBounds(wx, wy)) continue;
                paintSnowGround(c, zone.map.get(wx, wy), tx * TILE_SIZE, ty * TILE_SIZE, TILE_SIZE, wx, wy);
            }
        }
        this.stats.baked++;
        return cv;
    }

    /** The baked soft patch every cloud shadow is a scaled copy of. */
    _cloudSprite() {
        if (this._cloud !== undefined) return this._cloud;
        this._cloud = null;
        if (typeof document === "undefined") return null;
        let cv, c;
        try {
            cv = document.createElement("canvas");
            cv.width = cv.height = CLOUDS.sprite;
            c = cv.getContext("2d");
        } catch { return null; }
        if (!c || typeof c.createRadialGradient !== "function") return null;
        const S = CLOUDS.sprite;
        const g = c.createRadialGradient(S / 2, S / 2, S * 0.05, S / 2, S / 2, S / 2);
        // A long tail: the edge of a cloud shadow has no line, it just fades.
        for (const [at, a] of [[0, 1], [0.34, 0.82], [0.58, 0.46], [0.78, 0.18], [0.92, 0.04], [1, 0]]) {
            g.addColorStop(at, `rgba(24,28,38,${a})`);
        }
        c.fillStyle = g;
        c.fillRect(0, 0, S, S);
        this._cloud = cv;
        return cv;
    }

    /**
     * Cloud shadows: patches of shade crossing the ground downwind. They are
     * anchored to the world but moved at `parallax` of the camera, which is
     * what sells the height — everything else on screen slides by faster.
     */
    drawCloudShadows(weather, daylight, underground, windAngle = 0) {
        if (underground) return;
        const mood = CLOUDS.byWeather[weather] !== undefined ? CLOUDS.byWeather[weather] : 0.5;
        const sun = (Math.min(1, Math.max(0, daylight)) - CLOUDS.minDaylight) / (1 - CLOUDS.minDaylight);
        const alpha = CLOUDS.alpha * mood * Math.max(0, sun);
        if (alpha <= 0.004) return;
        const spr = this._cloudSprite();
        if (!spr) return;

        const ctx = this.ctx, cam = this.camera, z = cam.zoom;
        const W = this.canvas.width, H = this.canvas.height;
        const Px = W * CLOUDS.field, Py = H * CLOUDS.field;
        const t = this.time;
        const vx = Math.cos(windAngle) * CLOUDS.speed + Math.sin(windAngle) * CLOUDS.drift * CLOUDS.speed;
        const vy = Math.sin(windAngle) * CLOUDS.speed * CLOUDS.drift + CLOUDS.speed * 0.22;
        const offX = cam.x * z * CLOUDS.parallax - t * vx * z;
        const offY = cam.y * z * CLOUDS.parallax - t * vy * z;

        ctx.save();
        ctx.globalAlpha = alpha;
        for (let i = 0; i < CLOUDS.count; i++) {
            const fx = frac(i * 0.754877 + 0.13), fy = frac(i * 0.569840 + 0.41);
            const size = 1 + (frac(i * 0.123456) * 2 - 1) * CLOUDS.sizeVary;
            const rx = CLOUDS.rx * size * z, ry = CLOUDS.ry * size * z;
            let x = (fx * Px - offX) % Px; if (x < 0) x += Px;
            let y = (fy * Py - offY) % Py; if (y < 0) y += Py;
            x -= rx; y -= ry;
            if (x > W + rx || y > H + ry || x + rx * 2 < -rx || y + ry * 2 < -ry) continue;
            ctx.drawImage(spr, x - rx, y - ry, rx * 2, ry * 2);
        }
        ctx.restore();
        ctx.globalAlpha = 1;
    }

    drawGround(zone) {
        const cam = this.camera;
        const ctx = this.ctx;
        const lift = zone.playableRelief?.maxHeight || 0;
        const chunks = zone.map.chunksInRect(cam.x, cam.y, cam.viewW, cam.viewH + lift);
        this.stats.chunksDrawn = 0;
        for (const ch of chunks) {
            const key = `${zone.id}:${ch.key}`;
            if (zone.map.dirtyChunks.has(ch.key)) {
                this.chunkCache.delete(key);
                zone.map.dirtyChunks.delete(ch.key);
            }
            let cv = this.chunkCache.get(key);
            if (!cv) { cv = this.bakeChunk(zone, ch.cx, ch.cy); this.chunkCache.set(key, cv); }
            const wx = ch.cx * CHUNK * TILE_SIZE;
            const wy = ch.cy * CHUNK * TILE_SIZE;
            // Texture already contains elevation; don't project its origin twice.
            const sx = (wx - (cv.groundInset || 0) - cam.x + cam.offsetX) * cam.zoom;
            const sy = (wy - (cv.groundInset || 0) - (cv.groundLift || 0) - cam.y + cam.offsetY) * cam.zoom;
            // World-sampled gutters overlap, including curved projected row edges.
            // Keep ONE uniform scale; independent rectangle rounding cracks rows.
            ctx.drawImage(cv, sx, sy, cv.width * cam.zoom, cv.height * cam.zoom);
            this.stats.chunksDrawn++;
        }
        return this;
    }

    /**
     * Live water: the baked ground gives the colour, this adds the movement —
     * travelling swell, glints and foam along the shore. Cheap: only the
     * visible tiles, two strokes each.
     */
    drawWater(zone, daylight = 1, hour = 12, underground = false) {
        if (zone.terrain) { drawTerrainWater(this.ctx, zone, this.camera, this.time, daylight); return this; }
        const cam = this.camera;
        const ctx = this.ctx;
        const t = this.time;
        const x0 = Math.floor(cam.x / TILE_SIZE) - 1, y0 = Math.floor(cam.y / TILE_SIZE) - 1;
        const x1 = Math.ceil((cam.x + cam.viewW) / TILE_SIZE) + 1;
        const y1 = Math.ceil((cam.y + cam.viewH) / TILE_SIZE) + 1;
        // Glints are the sun on the ripples: gold low in the sky, white at
        // noon, gone at night.
        const low = Math.max(0, 1 - Math.abs(hour - 13) / 6.5);
        const warm = Math.max(0, 1 - Math.min(Math.abs(hour - 7.5), Math.abs(hour - 18.5)) / 3);
        const glintA = WATER.glintA * daylight * (0.35 + low * 0.65);
        const glintCol = warm > 0.3 ? "255,228,168" : "255,255,255";
        ctx.save();
        for (let ty = y0; ty <= y1; ty++) {
            for (let tx = x0; tx <= x1; tx++) {
                if (!zone.map.inBounds(tx, ty)) continue;
                const id = zone.map.get(tx, ty);
                const info = TILES[id];
                if (!info || !info.liquid) continue;
                // A lone tile of water is a puddle: the baked art already
                // drew it as a blob lying on the floor, and anything painted
                // here tile-wide would put the square straight back.
                let wetAround = 0;
                for (const [ddx, ddy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                    const nb = TILES[zone.map.get(tx + ddx, ty + ddy)];
                    if (nb && nb.liquid) wetAround++;
                }
                if (wetAround === 0) {
                    // …except under ground, where the only thing a puddle
                    // reflects is the dark: tint it, but along the blob's own
                    // outline, never across the tile.
                    if (underground) {
                        const s2 = cam.worldToScreen(tx * TILE_SIZE, ty * TILE_SIZE);
                        ctx.save();
                        ctx.fillStyle = `rgba(10,16,24,${WATER.caveTint})`;
                        puddleScreenPath(ctx, tx, ty, s2.x, s2.y, TILE_SIZE * cam.zoom);
                        ctx.fill();
                        ctx.restore();
                    }
                    continue;
                }
                const s = cam.worldToScreen(tx * TILE_SIZE, ty * TILE_SIZE);
                const z = cam.zoom, S = TILE_SIZE * z;
                const wx = tx * TILE_SIZE, wy = ty * TILE_SIZE;
                if (underground) {
                    // There is no sky down here: a mine puddle is black
                    // water with a sheen, not a bright blue square.
                    ctx.fillStyle = `rgba(10,16,24,${WATER.caveTint})`;
                    ctx.fillRect(s.x, s.y, S + 1, S + 1);
                    continue;
                }
                // Swell: crests travel across the whole body of water. The
                // phase is world-space, so nothing breaks at a tile seam.
                ctx.lineCap = "round";
                for (let k = 0; k < WATER.swellLines; k++) {
                    const sp = WATER.swellSpeed + k * WATER.swellSpeedStep;
                    const phase = t * sp + wx * WATER.swellKx + wy * WATER.swellKy + k * 1.7;
                    const yy = s.y + ((Math.sin(phase) * 0.5 + 0.5) * 0.66 + k * 0.2) * S;
                    const w = (0.4 + 0.3 * Math.abs(Math.cos(phase * 1.3))) * S;
                    const sx = s.x + (frac(Math.sin(tx * 12.9898 + ty * 78.233) * 43758.5453)) * 0.4 * S;
                    ctx.strokeStyle = k
                        ? `rgba(255,255,255,${WATER.swellLight})`
                        : `rgba(10,40,60,${WATER.swellDark})`;
                    ctx.lineWidth = Math.max(1, 1.2 * z);
                    ctx.beginPath();
                    ctx.moveTo(sx, yy);
                    ctx.quadraticCurveTo(sx + w * 0.5, yy - 1.6 * z, sx + w, yy + 0.4 * z);
                    ctx.stroke();
                }
                // Glints: short sparks that wink in and out on the crests.
                if (glintA > 0.02) {
                    for (let g = 0; g < WATER.glintRows; g++) {
                        const ph = t * WATER.glintSpeed + wx * 0.21 + wy * 0.37 + g * 2.3;
                        const tw = Math.sin(ph);
                        if (tw < 0.55) continue;
                        const gx = s.x + (0.2 + frac(Math.sin(tx * 3.7 + ty * 9.1 + g) * 1731.3) * 0.6) * S;
                        const gy = s.y + (0.2 + frac(Math.sin(tx * 8.3 + ty * 2.9 + g) * 917.7) * 0.6) * S
                                 + Math.sin(ph * 0.7) * 1.5 * z;
                        ctx.fillStyle = `rgba(${glintCol},${(glintA * (tw - 0.55) / 0.45).toFixed(3)})`;
                        ctx.fillRect(gx, gy, WATER.glintSize * z, Math.max(1, 0.8 * z));
                    }
                }
                // Fire reflected in the water: a broken warm streak that
                // wobbles with the swell. Night by the lake should look wet.
                for (const L of this._lights || []) {
                    const d = Math.hypot(L.x - (wx + 16), L.y - (wy + 16));
                    if (d > L.r * 0.9) continue;
                    const fade = (1 - d / (L.r * 0.9)) * WATER.fireStreakA * L.i * (1 - daylight * 0.8);
                    if (fade < 0.02) continue;
                    const ls = cam.worldToScreen(L.x, L.y);
                    ctx.fillStyle = `rgba(255,186,96,${fade.toFixed(3)})`;
                    for (let i = 0; i < WATER.fireStreakSeg; i++) {
                        const f = (i + 0.5) / WATER.fireStreakSeg;
                        const yy = s.y + f * S;
                        const sway = Math.sin(t * 2.1 + f * 6 + wy * 0.2) * 2.2 * z;
                        const len = WATER.fireStreakLen * S * (0.5 + 0.5 * Math.abs(Math.cos(t + f * 3)));
                        ctx.fillRect(ls.x - len / 2 + sway, yy, len, Math.max(1, 1.1 * z));
                    }
                }
                // First light: mist sitting on the water.
                if (hour > WATER.mistFrom && hour < WATER.mistTo) {
                    const ramp = hour < WATER.mistPeak
                        ? (hour - WATER.mistFrom) / (WATER.mistPeak - WATER.mistFrom)
                        : 1 - (hour - WATER.mistPeak) / (WATER.mistTo - WATER.mistPeak);
                    const drift = t * WATER.mistSpeed;
                    const n = Math.sin((wx + drift) * WATER.mistScale)
                            * Math.sin((wy - drift * 0.6) * WATER.mistScale * 1.7);
                    const a = WATER.mistA * Math.max(0, ramp) * (0.45 + 0.55 * (n * 0.5 + 0.5));
                    if (a > 0.004) {
                        // Snapped to whole pixels and NOT overdrawn by a
                        // pixel: translucent tiles that overlap print their
                        // seams as a bright grid over the whole lake.
                        const x0 = Math.round(s.x), y0 = Math.round(s.y);
                        ctx.fillStyle = `rgba(226,236,241,${a.toFixed(3)})`;
                        ctx.fillRect(x0, y0, Math.round(s.x + S) - x0, Math.round(s.y + S) - y0);
                    }
                }

                // The bank reflects the sky: a pale band hugging the shore on
                // the near side of land that sits above this tile.
                const above = TILES[zone.map.get(tx, ty - 1)];
                if (above && !above.liquid) {
                    // The band follows the water, not the tile: a straight
                    // bright line along the top of every shore tile drew a
                    // rectangle around every pond.
                    const steps = WATER.skyBandSteps;
                    const cols = WATER.skyBandCols;
                    const cw = S / cols;
                    for (let c = 0; c < cols; c++) {
                        const u = tx + c / cols;
                        const wob = 0.55 + 0.45 * Math.sin(u * 2.3 + ty * 1.7)
                                  * Math.sin(u * 0.7 + ty * 0.9 + 1.3);
                        const top = Math.max(0, coastReach(u, ty)) * z;
                        for (let i = 0; i < steps; i++) {
                            const a = WATER.skyBandA * daylight * (1 - i / steps) * wob;
                            if (a <= 0.004) continue;
                            ctx.fillStyle = `rgba(214,232,246,${a.toFixed(3)})`;
                            const hgt = S * WATER.skyBandH * wob / steps;
                            ctx.fillRect(s.x + c * cw,
                                         s.y + top + (i / steps) * S * WATER.skyBandH * wob,
                                         cw + 0.6, hgt + 0.6);
                        }
                    }
                }
                // Puddles (three or four land neighbours) get no surf at all:
                // waves need a body of water to come from.
                let landAround = 0;
                for (const [ddx, ddy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                    const nb = TILES[zone.map.get(tx + ddx, ty + ddy)];
                    if (!nb || !nb.liquid) landAround++;
                }
                if (landAround >= 3) continue;

                // Surf. The foam follows the shoreline and rounds off inner
                // corners instead of stopping dead at the tile border.
                const neighbours = [[0, -1], [0, 1], [-1, 0], [1, 0]];
                for (const [dx, dy] of neighbours) {
                    const n = zone.map.get(tx + dx, ty + dy);
                    const ni = TILES[n];
                    if (!ni || ni.liquid) continue;
                    // Every stretch of shore breathes at its own rate, so the
                    // waterline never reads as a drawn rectangle.
                    const seed = frac(Math.sin(tx * 41.3 + ty * 17.7) * 3571.9);
                    const pulse = WATER.foamBase + WATER.foamPulse
                        * Math.sin(t * WATER.foamSpeed * (0.7 + seed * 0.6) + tx * 0.8 + ty * 0.5);
                    const amp = WATER.foamWobble * (0.6 + seed * 0.8);
                    ctx.strokeStyle = `rgba(255,255,255,${pulse.toFixed(3)})`;
                    ctx.lineWidth = Math.max(1, 1.6 * z);
                    ctx.beginPath();
                    const seg = WATER.foamSeg;
                    for (let i = 0; i <= seg; i++) {
                        const f = i / seg;
                        // World-space wobble: the line continues into the next
                        // tile instead of restarting at the seam.
                        const u = dy ? tx + f : ty + f;
                        // The shared waterline: the surf has to break where
                        // the bank was actually painted, not on the tile
                        // border a dozen pixels away from it.
                        const seam = dy < 0 ? ty : dy > 0 ? ty + 1 : dx < 0 ? tx : tx + 1;
                        const v = dy ? ty : tx;
                        const shift = coastReach(u, seam) * z;
                        const wob = shift + (Math.sin(t * 1.3 + u * 3.1 + v * 2.3) * 0.34
                                   + Math.sin(t * 0.7 + u * 7.9 + v * 1.1) * 0.16 + 0.5) * amp * z;
                        let X, Y;
                        if (dy < 0) { X = s.x + f * S; Y = s.y + 1.5 * z + wob; }
                        else if (dy > 0) { X = s.x + f * S; Y = s.y + S - 1.5 * z - wob; }
                        else if (dx < 0) { X = s.x + 1.5 * z + wob; Y = s.y + f * S; }
                        else { X = s.x + S - 1.5 * z - wob; Y = s.y + f * S; }
                        if (i) ctx.lineTo(X, Y); else ctx.moveTo(X, Y);
                    }
                    ctx.stroke();
                    // Spray: a few specks thrown past the line of foam.
                    ctx.fillStyle = `rgba(255,255,255,${WATER.foamFleckA})`;
                    for (let i = 0; i < WATER.foamFlecks; i++) {
                        const f = frac(seed * 7 + i * 0.37);
                        const life = frac(t * 0.9 + seed * 5 + i * 0.41);
                        if (life > 0.5) continue;
                        const seam2 = dy < 0 ? ty : dy > 0 ? ty + 1 : dx < 0 ? tx : tx + 1;
                        const u3 = dy ? tx + f : ty + f;
                        const push = (1.5 + life * 5) * z + coastReach(u3, seam2) * z;
                        let X, Y;
                        if (dy < 0) { X = s.x + f * S; Y = s.y + push; }
                        else if (dy > 0) { X = s.x + f * S; Y = s.y + S - push; }
                        else if (dx < 0) { X = s.x + push; Y = s.y + f * S; }
                        else { X = s.x + S - push; Y = s.y + f * S; }
                        ctx.fillRect(X, Y, Math.max(1, z), Math.max(1, z));
                    }
                }
            }
        }
        ctx.restore();
        return this;
    }

    /**
     * Objects layer: props + characters, sorted by their base Y so a hero
     * walking behind a pine is actually behind it.
     */
    /**
     * Mirror the things standing on the bank into the water below them.
     * One pass over the props that are already visible; a prop with no water
     * under it costs a single tile lookup.
     */
    drawReflections(state) {
        const cam = this.camera, ctx = this.ctx, zone = state.zone;
        if (state.underground || cam.zoom < MIRROR.minZoom) return this;
        const weather = MIRROR.byWeather[state.weather] !== undefined
            ? MIRROR.byWeather[state.weather] : 0.8;
        const daylight = state.clock ? state.clock.daylight : 1;
        const lit = MIRROR.nightFloor + (1 - MIRROR.nightFloor) * daylight;
        const strength = MIRROR.alpha * weather * lit;
        if (strength <= 0.01) return this;
        const t = this.time, z = cam.zoom;

        // The hero reflects too — he is usually the tallest thing on the bank,
        // and his own mirror image is what sells the water as water.
        const list = this._mirrorList || (this._mirrorList = []);
        list.length = 0;
        for (const obj of zone.objects) list.push(obj);
        if (!state.player.sleeping) {
            list.push({ kind: "__hero", x: state.player.x, y: state.player.y, size: 1 });
        }

        for (const obj of list) {
            if (obj.removed || obj.depleted) continue;
            const hero = obj.kind === "__hero";
            const hgt = hero ? MIRROR.heroHeight : propHeight(obj.kind, obj.size || 1);
            if (hgt < MIRROR.minHeight) continue;
            if (!cam.isVisible(obj.x, obj.y, 120)) continue;
            // Where does the water start below it? A tree may stand a little
            // way up the bank and still be mirrored — but only a little.
            let start = -1;
            for (let d = 4; d <= MIRROR.gap; d += 4) {
                const info = zone.map.infoAt(obj.x, obj.y + d);
                if (info && info.liquid && waterIce(zone.map, obj.x, obj.y + d).cover < 0.55) { start = d; break; }
            }
            if (start < 0) continue;
            const near = 1 - (start / MIRROR.gap) * (1 - MIRROR.gapFade);

            const len = hgt * MIRROR.squash;
            const halfW = hgt * MIRROR.widthOf * 0.5;
            const tone = hero ? MIRROR.heroTone : propTone(obj.kind);
            ctx.fillStyle = tone;
            for (let d = 0; d < len; d += MIRROR.rowStep) {
                const f = d / len;                       // 0 at the waterline
                // The bar has to be ON water: the map decides where the
                // reflection ends, so it never spills onto the bank.
                const wy = obj.y + start + d;
                const info = zone.map.infoAt(obj.x, wy);
                if (!info || !info.liquid || waterIce(zone.map, obj.x, wy).cover >= 0.55) break;
                const wob = Math.sin(t * MIRROR.wobbleHz * Math.PI * 2 - d * MIRROR.wobbleK)
                          * MIRROR.wobbleAmp * (0.4 + f);
                const w = halfW * (1 - f * MIRROR.taper);
                const a = strength * near * (1 - f * MIRROR.fade);
                if (a <= 0.004) break;
                ctx.globalAlpha = a;
                for (let dx = -w; dx < w; dx += 2) {
                    const wx = obj.x + wob + dx, width = Math.min(2, w - dx);
                    if (!zone.map.infoAt(wx, wy).liquid || !zone.map.infoAt(wx + width, wy + 2).liquid) continue;
                    const sc = cam.worldToScreen(wx, wy);
                    ctx.fillRect(sc.x, sc.y, width * z, MIRROR.rowStep * MIRROR.barFill * z);
                }
            }
            ctx.globalAlpha = 1;
        }
        return this;
    }

    drawObjects(state, dt = 0) {
        const { zone, player, fires } = state;
        const cam = this.camera;
        const ctx = this.ctx;
        const drawables = [];

        // Rim от луны: герой и поселенцы получают ту же величину, что и земля
        // (LightMap). Если в кадре есть огонь, направление задаёт он, а луна
        // остаётся ровной подложкой — двух rim'ов на одном силуэте не бывает.
        const hour = state.clock ? state.clock.minute / 60 : 12;
        const ambient = ambientAt(hour, state.weather, !!state.underground,
            (state.playerLight || 0) > 0);
        const moon = moonStrength(ambient.alpha, state.weather, !!state.underground,
            state.clock ? state.clock.day : 0);
        const hasLocal = (this._lights || []).some((L) => cam.isVisible(L.x, L.y, 200));
        const moonRim = hasLocal ? 0 : moon;

        for (const obj of [...(zone.edgeScenery || []), ...zone.objects]) {
            if (obj.removed) continue;
            if (!cam.isVisible(obj.x, obj.y, 100)) continue;
            drawables.push({ y: obj.y, x: obj.x, ord: drawables.length, kind: "prop", obj });
        }
        // Падающие обломки идут в ту же сортировку, что и пропы: бревно, летящее
        // перед героем, обязано закрыть его, а не висеть поверх всего кадра.
        for (const body of (state.debris && state.debris.list) || []) {
            if (!cam.isVisible(body.x, body.y - body.z, 90)) continue;
            drawables.push({ y: body.y, x: body.x, ord: drawables.length, kind: "debris", obj: body });
        }
        for (const ent of (state.entities || [])) {
            if (!cam.isVisible(ent.x, ent.y, 70)) continue;
            drawables.push({ y: ent.y, x: ent.x, ord: drawables.length, kind: "entity", obj: ent });
        }
        if (!player.sleeping) {
            drawables.push({ y: player.y, x: player.x, ord: drawables.length, kind: "player", obj: player });
        }

        // Painter's order. The key is the foot line, not the centre, and ties
        // are broken by x and then by identity: two props on the same row used
        // to swap places between frames (sort is only stable for equal keys of
        // the same shape) and the overlap flickered.
        const depth = (d) => d.y - (zone.playableRelief?.heightAt(d.x, d.y) || 0);
        drawables.sort((a, b) => (depth(a) - depth(b)) || (a.x - b.x) || (a.ord - b.ord));
        this.stats.propsDrawn = drawables.length;

        for (const d of drawables) {
            const o = d.obj;
            if (d.kind === "debris") {
                // Тело летит над землёй, поэтому нога — это y, а рисунок — на z
                // выше; окклюзия ему не нужна, он и так на виду у всего кадра.
                const s = cam.worldToScreen(o.x, o.y);
                ctx.save();
                ctx.translate(s.x, s.y);
                ctx.scale(cam.zoom, cam.zoom);
                paintDebris3D(ctx, o, {
                    time: this.time, season: this.season,
                    weather: state.weather, groundWet: state.groundWet,
                    settle: state.debris.cfg ? state.debris.cfg.settle : 0.18
                });
                ctx.restore();
                continue;
            }
            if (d.kind === "prop" && !o.depleted) this._occlude(o, player, dt);
            const s = cam.worldToScreen(o.x, o.y);
            ctx.save();
            ctx.translate(d.kind === "prop" ? Math.round(s.x) : s.x, d.kind === "prop" ? Math.round(s.y) : s.y);
            ctx.scale(cam.zoom, cam.zoom);
            if (d.kind === "prop") {
                if (o._fade > 0) ctx.globalAlpha = 1 - (1 - OCCLUDE.alpha) * o._fade;
                if (o.depleted) paintLoot(ctx, o.loot || []);
                // Настоящая 3D-модель, запечённая в спрайт (props3d), если она для
                // этого kind есть; процедурная кривая остаётся запасным путём —
                // побитые пропы, зима без кадра, среда без канваса.
                else if (!paintProp3D(ctx, o, {
                    time: this.time, season: this.season,
                    weather: state.weather, groundWet: state.groundWet,
                    wind: state.underground ? 0 : Math.cos(state.windAngle || 0) * (state.windStrength || 0)
                })) {
                    // Запасной путь обязан стоять на той же высоте: крыша и
                    // труба на `lift` не должны падать на землю, когда 3D-кадр
                    // недоступен или выбран процедурный стиль.
                    if (o.lift) ctx.translate(0, -o.lift);
                    paintProp(ctx, o, this.time, this.season);
                }
                ctx.globalAlpha = 1;
                if (o.kind === "campfire") {
                    const fire = fires && fires.get(o.id != null ? o.id : `${o.tx},${o.ty}`);
                    paintFlames(ctx, fire ? fire.intensity : 0, this.time, fire ? fire.stack : []);
                    paintCookware(ctx, fire, this.time);
                    if (fire) {
                        fire.spit.forEach((slot, i) => {
                            if (slot) paintSpitItem(ctx, i, slot.state, itemEmoji(slot.itemId), slot.itemId);
                        });
                        if (fire.lit) {
                            // Spit frame.
                            ctx.strokeStyle = "#4a3a28"; ctx.lineWidth = 1.2;
                            ctx.beginPath(); ctx.moveTo(-12, -4); ctx.lineTo(-9, -22); ctx.stroke();
                            ctx.beginPath(); ctx.moveTo(12, -4); ctx.lineTo(9, -22); ctx.stroke();
                            ctx.beginPath(); ctx.moveTo(-10, -21); ctx.lineTo(10, -21); ctx.stroke();
                        }
                    }
                }
            } else if (d.kind === "player") {
                setShadowOrigin(o.x, o.y);
                drawCharacter(ctx, {
                    dir: o.dir, phase: o.anim, gait: o.gait, runBlend: o.runBlend,
                    slant: o.slant, moving: o.moving, look: state.look,
                    ax: o.ax, ay: o.ay, leanAX: o.leanAX, leanAY: o.leanAY, faceX: o.faceX, faceY: o.faceY,
                    fallTimer: o.fallTimer, fallDirX: o.fallDirX, fallDirY: o.fallDirY,
                    actionTimer: o.actionTimer, actionKind: o.actionKind,
                    actionHand: o.actionHand, tool: state.tool, ...state.hands, idleTime: this.time,
                    torchWind: state.underground ? 0 : Math.cos(state.windAngle || 0) * (state.windStrength || 0),
                    wading: this._inWater(state.zone, o.x, o.y),
                    // Погода на герое: без этих трёх полей спрайт не знает, что
                    // ткань должна потемнеть от дождя (см. heroWeatherTint).
                    weather: state.weather, groundWet: state.groundWet,
                    underground: !!state.underground, wet: o.wet, moonRim
                });
            } else {
                setShadowOrigin(o.x, o.y);
                drawCharacter(ctx, {
                    wading: this._inWater(state.zone, o.x, o.y),
                    // Settlers and travellers share the hero's locomotion contract:
                    // whatever advances their `anim`/`gait` gets the same walk.
                    dir: o.dir || "down", phase: o.anim || 0,
                    gait: o.gait != null ? o.gait : (o.moving ? 1 : 0),
                    runBlend: o.runBlend || 0,
                    moving: !!o.moving, look: o.look, idleTime: this.time,
                    weather: state.weather, groundWet: state.groundWet,
                    underground: !!state.underground, wet: o.wet, moonRim
                });
            }
            ctx.restore();
        }
        return this;
    }

    /**
     * This frame's point lights in WORLD coordinates, pooled. Used twice:
     * by the shadow painter (before the objects layer) and by the light map
     * (after it, converted to screen space), so a fire that lights the ground
     * is always the same fire that throws the shadows.
     */
    _collectLights(state) {
        const out = this._lights || (this._lights = []);
        let n = 0;
        const push = (x, y, r, i, flicker = 1, glow = 1) => {
            let L = out[n];
            if (!L) { L = { x: 0, y: 0, r: 0, i: 1, phase: 0 }; out[n] = L; }
            L.anchorX = L.anchorY = undefined; L.localX = L.localY = 0;
            L.x = x; L.y = y; L.r = r; L.i = i; L.flicker = flicker; L.glow = glow;
            // Flicker phase keyed to the world, so two fires are out of step
            // with each other and neither changes beat when the camera moves.
            L.phase = (x * 0.013 + y * 0.029) % 6.283;
            n++;
        };
        if (state.fires) {
            for (const [key, fire] of state.fires) {
                if (!fire.lit) continue;
                const obj = state.zone.objects.find((o) => (o.id != null ? o.id : `${o.tx},${o.ty}`) === key);
                if (!obj) continue;
                push(obj.x, obj.y, fire.lightRadius, 0.55 + fire.intensity * 0.45);
            }
        }
        if (state.playerLight > 0) {
            const p = state.player;
            const sides = state.hands ? ["left", "right"].filter((side) => state.hands[side + "Tool"]?.tool === "torch") : ["right"];
            for (const side of sides) {
                const attachment = toolAttachment({ ...p, ...state.hands, phase: p.anim, idleTime: this.time,
                    torchWind: state.underground ? 0 : Math.cos(state.windAngle || 0) * (state.windStrength || 0) }, side);
                push(p.x + attachment.x, p.y + attachment.y, state.playerLight, attachment.intensity, 0, .45);
                Object.assign(out[n - 1], { anchorX: p.x, anchorY: p.y, localX: attachment.x, localY: attachment.y, hand: side });
            }
        }
        for (const L of state.extraLights || []) push(L.x, L.y, L.r, L.i || 0.7);
        out.length = n;
        setFireLights(out);
        return out;
    }

    /** Is this world point standing in water? (Used for the waterline.) */
    _inWater(zone, x, y) {
        if (!zone || !zone.map) return false;
        const info = zone.map.infoAt(x, y);
        return !!(info && info.liquid) && waterIce(zone.map, x, y).cover < 0.55;
    }

    /**
     * Does this prop stand in front of the hero and cover him? Result is
     * eased into `obj._fade` (0..1) so the prop never pops.
     */
    _occlude(obj, player, dt) {
        const tall = propHeight(obj.kind, obj.size || 1);
        let want = 0;
        const surface = this?.camera?.surface;
        const objY = obj.y - (surface?.heightAt(obj.x, obj.y) || 0), playerY = player.y - (surface?.heightAt(player.x, player.y) || 0);
        if (tall >= OCCLUDE.minHeight && objY > playerY) {
            const dx = Math.abs(obj.x - player.x);
            const dy = objY - playerY;                 // prop is in front
            // A crown is as wide as the tree is tall, roughly; the overlap
            // that matters is crown half-width plus the hero's shoulders.
            const reach = tall * OCCLUDE.spread + OCCLUDE.bodyHalf;
            // The hero's head reaches ~26 u up; the crown has to be above it.
            if (dx < reach && dy < tall + OCCLUDE.headroom) {
                want = Math.min(1, (1 - dx / reach) * OCCLUDE.ramp);
            }
        }
        const cur = obj._fade || 0;
        const rate = (want > cur ? OCCLUDE.fadeIn : OCCLUDE.fadeOut) * Math.max(0, dt);
        obj._fade = rate >= 1 ? want : cur + (want - cur) * rate;
        return obj._fade;
    }

    /** Highlight the thing the player is about to interact with. */
    drawInteractHint(target, label) {
        if (!target) return this;
        const cam = this.camera;
        const ctx = this.ctx;
        const s = cam.worldToScreen(target.x, target.y);
        ctx.save();
        ctx.strokeStyle = "rgba(255,226,150,0.85)";
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 4]);
        ctx.lineDashOffset = -this.time * 12;
        ctx.beginPath();
        ctx.ellipse(s.x, s.y, 16 * cam.zoom, 8 * cam.zoom, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();

        if (label) {
            ctx.save();
            ctx.font = `${Math.round(7 * cam.zoom)}px "Segoe UI", system-ui, sans-serif`;
            ctx.textAlign = "center";
            const w = ctx.measureText(label).width + 16;
            const y = s.y - 34 * cam.zoom;
            ctx.fillStyle = "rgba(18,16,14,0.82)";
            roundRect(ctx, s.x - w / 2, y - 16, w, 22, 6);
            ctx.fill();
            ctx.strokeStyle = "rgba(255,210,130,0.5)";
            ctx.lineWidth = 1;
            roundRect(ctx, s.x - w / 2, y - 16, w, 22, 6);
            ctx.stroke();
            ctx.fillStyle = "#ffe6b0";
            ctx.fillText(label, s.x, y);
            ctx.restore();
        }
        return this;
    }

    /**
     * Weather, in screen space but anchored to the world: every layer is
     * offset by the camera times its own parallax, so rain does not slide
     * sideways when the hero walks. Pools are built in the constructor;
     * this draws from them and allocates nothing.
     */
    /**
     * Cached full-screen gradients. Rebuilt only when the canvas changes
     * size — `createRadialGradient` per frame is an allocation per frame.
     */
    _grads(W, H) {
        const key = W + "x" + H;
        const c = this._gradCache;
        if (c.key === key || !this.ctx.createRadialGradient) return c;
        const g = this.ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.34,
                                                W / 2, H / 2, Math.max(W, H) * 0.75);
        g.addColorStop(0, "rgba(0,0,0,0)");
        g.addColorStop(1, "rgb(6,6,10)");
        const sun = this.ctx.createLinearGradient(0, 0, W * 0.9, H);
        sun.addColorStop(0, `rgba(255,236,186,${GRADE.sunWashA})`);
        sun.addColorStop(0.55, "rgba(255,236,186,0)");
        c.key = key; c.vignette = g; c.sun = sun;
        return c;
    }

    _vignette(W, H) { return this._grads(W, H).vignette || "rgba(0,0,0,0)"; }

    _sunWash(W, H) { return this._grads(W, H).sun || "rgba(0,0,0,0)"; }

    drawWeather(weather, dt, windAngle = 0) {
        const ctx = this.ctx;
        const W = this.canvas.width, H = this.canvas.height;
        const cam = this.camera;
        const t = this.time;
        const wind = Math.cos(windAngle);        // -1 … 1, from the west or east

        if (weather === "rain" || weather === "storm") {
            const storm = weather === "storm";
            const boost = storm ? SKY.stormBoost : 1;
            const slant = (SKY.rainSlant + (storm ? 0.16 : 0)) * (0.4 + wind * 0.6);
            ctx.save();
            ctx.lineCap = "round";
            for (let l = 0; l < SKY.layers; l++) {
                const pool = this._sky[l];
                const n = Math.round(SKY.rainPerLayer[l] * boost);
                const par = 0.25 + l * 0.18;                 // far layers lag behind
                const len = SKY.rainLen[l] * (storm ? 1.25 : 1);
                const sp = SKY.rainSpeed[l] * (storm ? 1.2 : 1);
                ctx.strokeStyle = `rgba(178,202,230,${SKY.rainA[l] * (storm ? 1.15 : 1)})`;
                ctx.lineWidth = SKY.rainW[l];
                ctx.beginPath();
                for (let i = 0; i < n; i++) {
                    const px = pool[i * 3], py = pool[i * 3 + 1], ph = pool[i * 3 + 2];
                    const y = mod(py * H + t * sp, H + len) - len;
                    const x = mod(px * W - cam.x * par + y * slant + ph * 13, W);
                    ctx.moveTo(x, y);
                    ctx.lineTo(x - len * slant, y + len);
                }
                ctx.stroke();
            }
            // Splashes: the rain actually lands somewhere.
            ctx.strokeStyle = `rgba(214,232,246,${SKY.splashA})`;
            ctx.lineWidth = 1;
            ctx.beginPath();
            const pool0 = this._sky[0];
            for (let i = 0; i < SKY.splashes; i++) {
                const ph = pool0[i * 3 + 2];
                const life = frac(t * 2.2 + ph * 7);
                if (life > 0.45) continue;
                const r = 1 + life * 5;
                const x = mod(pool0[i * 3] * W - cam.x * 0.4 + ph * 211, W);
                const y = mod(pool0[i * 3 + 1] * H + Math.floor(t * 2.2 + ph * 7) * 137, H);
                ctx.moveTo(x - r, y); ctx.lineTo(x + r, y);
            }
            ctx.stroke();
            // Lightning: a short wash over the whole frame, then darkness.
            if (storm) {
                const since = frac(t / SKY.lightningEvery) * SKY.lightningEvery;
                if (since < 0.22) {
                    const k = (1 - since / 0.22) * (since < 0.07 ? 1 : 0.5);
                    ctx.fillStyle = `rgba(226,238,255,${(SKY.lightningA * k).toFixed(3)})`;
                    ctx.fillRect(0, 0, W, H);
                }
            }
            ctx.restore();
        } else if (weather === "snow") {
            ctx.save();
            for (let l = 0; l < SKY.layers; l++) {
                const pool = this._sky[l];
                const n = SKY.snowPerLayer[l];
                const par = 0.2 + l * 0.16;
                const size = SKY.snowSize[l];
                ctx.fillStyle = `rgba(255,255,255,${SKY.snowA[l]})`;
                for (let i = 0; i < n; i++) {
                    const px = pool[i * 3], py = pool[i * 3 + 1], ph = pool[i * 3 + 2];
                    const y = mod(py * H + t * SKY.snowSpeed[l], H + size) - size;
                    const sway = Math.sin(t * (0.5 + ph) + ph * 11) * SKY.snowSway[l];
                    const x = mod(px * W - cam.x * par + sway + wind * t * 14 + ph * 29, W);
                    ctx.fillRect(x, y, size, size);
                }
            }
            ctx.restore();
        } else if (weather === "fog") {
            // Fog lies in the hollows: thick along the bottom of the frame,
            // thin at the top, in slow bands rather than one flat veil.
            ctx.save();
            for (let b = 0; b < SKY.fogBands; b++) {
                const f = b / (SKY.fogBands - 1);
                const bandY = H * (0.18 + f * 0.9);
                const bandH = H * (0.26 + f * 0.2);
                const depth = SKY.fogTop + (1 - SKY.fogTop) * f;
                const drift = mod(-cam.x * (0.1 + f * 0.2) + t * SKY.fogSpeed * (0.4 + f), W * 2) - W * 0.5;
                ctx.fillStyle = `rgba(198,204,208,${(SKY.fogA * depth).toFixed(3)})`;
                ctx.beginPath();
                ctx.moveTo(-W * 0.5, bandY + bandH);
                for (let i = 0; i <= 8; i++) {
                    const x = -W * 0.5 + (i / 8) * W * 2;
                    const y = bandY + Math.sin((x + drift) * 0.004 + b * 1.7) * bandH * 0.3
                            + Math.sin((x + drift) * 0.011 + b) * bandH * 0.12;
                    ctx.lineTo(x, y);
                }
                ctx.lineTo(W * 1.5, bandY + bandH);
                ctx.closePath(); ctx.fill();
            }
            ctx.restore();
        }
        return this;
    }

    /**
     * Colour grading: a cheap wash that gives each hour its own mood, plus a
     * vignette so the frame has a centre. Runs after the light map.
     */
    grade(clock, weather) {
        const ctx = this.ctx;
        const W = this.canvas.width, H = this.canvas.height;
        const hour = clock ? clock.minute / 60 : 12;
        const daylight = clock ? clock.daylight : 1;

        // Warm, low sun at dawn and dusk; cold blue at night; neutral at noon.
        const dawn = Math.max(0, 1 - Math.abs(hour - 6.5) / 2.6);
        const dusk = Math.max(0, 1 - Math.abs(hour - 19.5) / 2.8);
        const noon = Math.max(0, 1 - Math.abs(hour - 13) / 5);

        ctx.save();
        if (dawn > 0) {
            ctx.globalCompositeOperation = "lighter";
            ctx.fillStyle = `rgba(120,80,50,${0.1 * dawn})`;
            ctx.fillRect(0, 0, W, H);
        }
        if (dusk > 0) {
            ctx.globalCompositeOperation = "lighter";
            ctx.fillStyle = `rgba(140,70,30,${0.12 * dusk})`;
            ctx.fillRect(0, 0, W, H);
        }
        if (noon > 0 && weather === "clear") {
            ctx.globalCompositeOperation = "lighter";
            ctx.fillStyle = `rgba(112,96,56,${0.11 * noon})`;
            ctx.fillRect(0, 0, W, H);
            // Sunlight comes from the upper left: let the frame feel it.
            // Cached: building a gradient every frame is an allocation.
            ctx.fillStyle = this._sunWash(W, H);
            ctx.globalAlpha = noon;
            ctx.fillRect(0, 0, W, H);
            ctx.globalAlpha = 1;
        }
        // Daylight itself: a bright sky bounce that makes noon read as noon
        // instead of "grey and gloomy".
        if (daylight > 0.25) {
            const d = (daylight - 0.25) / 0.75;
            ctx.globalCompositeOperation = "lighter";
            ctx.fillStyle = `rgba(118,122,116,${0.1 * d})`;      // sunlight
            ctx.fillRect(0, 0, W, H);
            ctx.fillStyle = `rgba(74,104,150,${0.05 * d})`;      // sky bounce
            ctx.fillRect(0, 0, W, H);
        }
        ctx.globalCompositeOperation = "source-over";
        // (The cool wash the night used to get lives in lighting.js now, as
        // moonlight: it belongs with the rest of the light budget.)

        // Vignette — barely there in daylight, present but gentle at night;
        // the old 0.42 at midnight ate the corners of the frame whole.
        const vig = GRADE.vignetteDay + (GRADE.vignetteNight - GRADE.vignetteDay) * (1 - daylight);
        ctx.fillStyle = this._vignette(W, H);
        ctx.globalAlpha = vig;
        ctx.fillRect(0, 0, W, H);
        ctx.globalAlpha = 1;
        ctx.restore();
        return this;
    }

    /**
     * Full frame.
     * @param {object} state { zone, player, clock, weather, particles, fires, interact, look, toolEmoji, entities }
     * @param {number} dt
     */
    render(state, dt = 0) {
        this.time += dt;
        syncWaterState(state.zone, state.clock, state.weather);
        // A dev jump, natural season change and loading a save all follow
        // this path. Invalidate once on a palette change, not every frame.
        const season = state.underground ? "spring" : state.clock ? state.clock.season.key : "spring";
        if (season !== this.season) { this.season = season; this.invalidate(); }
        setSun(state.clock ? state.clock.minute / 60 : 12, state.clock ? state.clock.daylight : 1);
        // Тот же свет уходит в запечённые кадры пропов: перекос светотени по
        // граням и блик на мокром. setPropSun сама решает, насколько сильно
        // сдвинулось солнце, чтобы перепечь кадры, — вызов каждый кадр бесплатен.
        const propSun = propSunFor(state, SUN);
        setPropSun(propSun);
        // Живой герой ловит ТОТ ЖЕ свет, что и двор. У листа освещение запечено в
        // кадр, поэтому вечером он оставался полуденным; у three.js источник
        // настоящий, и без этой строки герой светился бы сам по себе.
        if (HERO3D.live) hero3dTone(propSun);
        const ctx = this.ctx;
        ctx.fillStyle = "#0a0c10";
        ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

        // Point lights are collected BEFORE the objects layer: props and
        // characters read them to throw shadows away from the flame, and the
        // light map re-uses the same list afterwards in screen space.
        this._collectLights(state);
        // Undergrowth needs to know who is wading through it this frame.
        const pv = Math.hypot(state.player.vx || 0, state.player.vy || 0);
        setWalker(state.player.x, state.player.y, !state.player.sleeping, pv);
        // …and how hard it blows on them.
        setBreeze(state.windAngle || 0,
                  state.windStrength === undefined ? 0.35 : state.windStrength);
        this.drawGround(state.zone);
        this.drawWater(state.zone,
                       state.clock ? state.clock.daylight : 1,
                       state.clock ? state.clock.minute / 60 : 12,
                       !!state.underground);
        drawWetGround(ctx, this.camera, state, this.time);
        this.drawCloudShadows(state.weather,
                              state.clock ? state.clock.daylight : 1,
                              !!state.underground,
                              state.windAngle || 0);
        this.drawReflections(state);
        if (state.tracks) state.tracks.draw(ctx, this.camera);
        this.drawObjects(state, dt);
        if (state.particles) state.particles.draw(ctx, this.camera);
        if (state.player.sleeping) {
            const s = this.camera.worldToScreen(state.player.x, state.player.y);
            ctx.save();
            ctx.translate(s.x, s.y);
            ctx.scale(this.camera.zoom, this.camera.zoom);
            drawSleeping(ctx, this.time);
            ctx.restore();
        }
        this.drawInteractHint(state.interact && state.interact.target, state.interact && state.interact.label);
        if (!state.underground) this.drawWeather(state.weather, dt, state.windAngle || 0);

        // --- lights ---------------------------------------------------------
        // The very list the shadows were thrown from, now in screen space.
        const cam = this.camera;
        this.lightMap.begin();
        for (const L of this._lights || []) {
            if (!cam.isVisible(L.x, L.y, 200)) continue;
            const s = cam.worldToScreen(L.anchorX ?? L.x, L.anchorY ?? L.y);
            s.x += (L.localX || 0) * cam.zoom; s.y += (L.localY || 0) * cam.zoom;
            this.lightMap.add(s.x, s.y, L.r * cam.zoom,
                { intensity: L.i, warmth: 0.88, flicker: L.flicker ?? 1, phase: L.phase || 0, glow: L.glow ?? 1 });
        }
        // Underground the eye adjusts: a weak glow so galleries are readable
        // even without a torch (a torch is still far brighter).
        if (state.underground) {
            const s2 = cam.worldToScreen(state.player.x, state.player.y - 8);
            // With a torch in hand the eye stops straining: the ambient glow
            // backs off so the flame is what lights the gallery.
            const eye = LIGHT.presets.caveEye;
            const dim = state.playerLight > 0 ? eye.torchDim : 1;
            this.lightMap.addPreset(s2.x, s2.y, "caveEye", cam.zoom, eye.i * dim);
        }
        this.lightMap.render(ctx, {
            hour: state.clock ? state.clock.minute / 60 : 12,
            daylight: state.clock ? state.clock.daylight : 1,
            weather: state.weather,
            underground: !!(state.zone.def && state.zone.def.underground),
            torch: state.playerLight > 0,
            time: this.time,
            day: state.clock ? state.clock.day : 0
        });

        this.grade(state.clock, state.weather);

        return this;
    }
}

function frac(v) { return v - Math.floor(v); }

function mod(v, m) { const r = v % m; return r < 0 ? r + m : r; }

function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
}
