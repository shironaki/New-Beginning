/**
 * tools/scene.js — render ONE arbitrary moment of the game to a PNG.
 *
 * `tools/screenshot.js` renders the fixed gallery of scenes we keep in the
 * repository. This is the other half: a free-form look at any zone, hour,
 * season or weather while working on a specific detail, without editing the
 * gallery and re-rendering 27 frames.
 *
 *   node tools/scene.js --zone mine --hour 2 --zoom 3.2 --torch
 *   node tools/scene.js --zone forest --day 90 --weather snow --out .artifacts/winter.png
 *   node tools/scene.js --list
 *
 * Flags
 *   --relief           isolated relief pilot (supports --hour, --weather, --day, --wet)
 *   --zone <id>        zone to enter (default: the starting valley)
 *   --at x,y           world position for the hero (default: the zone spawn)
 *   --near <kind>      stand next to the closest prop of that kind (--gap px)
 *   --puddle           stand by the closest lone tile of water
 *   --shore            stand on a bank with water to the south
 *   --hour <0..24>     clock, fractional hours allowed        (default 12)
 *   --day <n>          day number — picks the season          (default 1)
 *   --weather <key>    clear|wind|cloudy|rain|storm|fog|snow  (default clear)
 *   --wet <0..1>      ground moisture (default 0; does not imply instant rain)
 *   --zoom <n>         camera zoom                            (default 2.6)
 *   --size WxH         canvas size                            (default 960x560)
 *   --frames <n>       frames to simulate before the shot     (default 8)
 *   --walk <dx,dy>     hold this input while simulating (prints, splashes)
 *   --dir <direction>  face down|up|left|right for attachment review
 *   --hero3d off       векторный герой вместо запечённых 3D-кадров (для сравнения)
 *   --props3d off      процедурные пропы вместо запечённых 3D-кадров (для сравнения)
 *   --fallen           freeze a fallen pose after simulation
 *   --chop [kind]      сломать ближайший проп и снять кадр, когда обломки ещё
 *                      в воздухе (без kind — ближайшее дерево)
 *   --light-fire       light the closest campfire with a log
 *   --torch            put a lit torch in the hero's hand
 *   --tool <id>        equip any item in a hand (--hand left|right)
 *   --hud              keep the interaction prompt visible
 *   --out <path>       output file (default .artifacts/scene.png)
 */
import fs from "node:fs";
import path from "node:path";
import { ShimCanvas, encodePNG } from "./canvas-shim.js";
import { installDOM } from "../tests/dom-harness.js";
import { ZONES } from "../js/world/regions.js";
import { propDef } from "../js/sandbox/gather.js";

const args = process.argv.slice(2);
const flag = (name, dflt = null) => {
    const i = args.indexOf("--" + name);
    if (i < 0) return dflt;
    const v = args[i + 1];
    return v === undefined || v.startsWith("--") ? true : v;
};
const num = (name, dflt) => {
    const v = flag(name, null);
    return v === null || v === true ? dflt : Number(v);
};

if (flag("list", false)) {
    for (const [id, z] of Object.entries(ZONES)) {
        console.log(`${id.padEnd(12)} ${(z.name || "").padEnd(18)} ${z.w}x${z.h}  ${z.biome}`);
    }
    process.exit(0);
}

const SIZE = String(flag("size", "960x560")).split("x").map(Number);
const OUT = String(flag("out", ".artifacts/scene.png"));
fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });

// A DOM whose canvases are real (software) pixel buffers — same rig the
// gallery uses, so what you see here is what the gallery will show.
installDOM();
const baseCreate = globalThis.document.createElement;
globalThis.document.createElement = (tag) =>
    (tag === "canvas" ? new ShimCanvas(300, 150) : baseCreate(tag));

const screen = new ShimCanvas(SIZE[0] || 960, SIZE[1] || 560);
screen.addEventListener = () => {};
screen.style = {};
const hudRoot = globalThis.document.getElementById("hud");
globalThis.document.getElementById = (id) => (id === "game" ? screen : hudRoot);

const { Game } = await import("../js/main.js");
const seedArg = flag("seed", "ashes-and-grain");
const seed = /^\d+$/.test(String(seedArg)) ? Number(seedArg) : String(seedArg);
const GameClass = flag("relief", false) ? (await import("../js/dev/relief-trial.js")).ReliefTrialGame : Game;
const game = new GameClass({ canvas: screen, hudRoot, seed });
game.hud.hideStory();
game.paused = false;

// --hero3d off возвращает героя в векторную отрисовку: нужен, чтобы сравнивать
// запечённого 3D-героя с прежним и видеть, что именно далла запекка.
const hero3d = flag("hero3d", null);
if (hero3d === "off") (await import("../js/render/hero3d.js")).HERO3D.enabled = false;
// --hero3d smooth снимает пиксельный грейд: тот же риг, та же сетка и те же якоря
// кистей, но 14 тонов на дорожку, ни дизеринга, ни обводки. Сравнивают именно так —
// на одной сцене, тем же кадром.
else if (hero3d) {
    const ok = await (await import("../js/render/hero3d.js")).hero3dQuality(String(hero3d));
    if (!ok) console.log(`   (герой: режим «${hero3d}» недоступен — играет то, что есть)`);
}
// Процедурный путь проверяется отдельно: у него тоже обязан быть КАЖДЫЙ вид,
// а не серая коробка-заглушка, если 3D-кадр недоступен.
const props3d = flag("props3d", null);
if (props3d) {
    const m = await import("../js/render/props3d.js");
    m.PROPS3D.enabled = String(props3d) !== "off";
    console.log(`   (пропы: ${m.PROPS3D.enabled ? "3D-кадры" : "процедурные кривые"})`);
}

const zone = flag("zone", null);
if (zone && zone !== true) {
    game.enterZone(String(zone), null, true);
    game.placeSafely(game.zone.spawn.x, game.zone.spawn.y);
}

// --near <kind>: stand the hero right next to the closest prop of that kind,
// which is how you look at one plant, one stump or one fire up close.
const near = flag("near", null);
if (near && near !== true) {
    const want = String(near);
    let best = null, bd = Infinity;
    for (const o of game.zone.objects) {
        if (o.kind !== want) continue;
        const d = (o.x - game.player.x) ** 2 + (o.y - game.player.y) ** 2;
        if (d < bd) { bd = d; best = o; }
    }
    if (!best) { console.error(`no "${want}" in zone ${game.zone.id}`); process.exit(1); }
    game.placeSafely(best.x - num("gap", 11), best.y + 1);
}

// --puddle: stand next to the closest lone tile of water (mine puddles).
if (flag("puddle", false)) {
    const { TILES, TILE_SIZE } = await import("../js/world/tiles.js");
    const map = game.zone.map;
    const liquid = (x, y) => { const t = TILES[map.get(x, y)]; return !!(t && t.liquid); };
    let best = null, bd = Infinity;
    for (let y = 1; y < map.h - 1; y++) {
        for (let x = 1; x < map.w - 1; x++) {
            if (!liquid(x, y)) continue;
            if (liquid(x + 1, y) || liquid(x - 1, y) || liquid(x, y + 1) || liquid(x, y - 1)) continue;
            const wx = x * TILE_SIZE + 16, wy = y * TILE_SIZE + 16;
            const d = (wx - game.player.x) ** 2 + (wy - game.player.y) ** 2;
            if (d < bd) { bd = d; best = [wx, wy]; }
        }
    }
    if (!best) { console.error("no lone puddle in " + game.zone.id); process.exit(1); }
    console.error(`puddle at ${best[0]},${best[1]}`);
    game.placeSafely(best[0] - num("gap", 26), best[1] + 10);
}

// --shore: stand on the bank with water to the south (reflections, surf).
if (flag("shore", false)) {
    const { TILES, TILE_SIZE } = await import("../js/world/tiles.js");
    const map = game.zone.map;
    const liquid = (x, y) => { const t = TILES[map.get(x, y)]; return !!(t && t.liquid); };
    // A bank that reflects is one with something tall on it and water to the
    // SOUTH — in a 3/4 view a reflection falls towards the viewer.
    const { propHeight } = await import("../js/render/tilesart.js");
    let best = null, bh = 0;
    for (const o of game.zone.objects) {
        if (propHeight(o.kind, o.size || 1) < 20) continue;
        if (!liquid(o.tx, o.ty + 1) && !liquid(o.tx, o.ty + 2)) continue;
        const hgt = propHeight(o.kind, o.size || 1);
        if (hgt > bh) { bh = hgt; best = o; }
    }
    if (!best) { console.error("no reflecting bank in " + game.zone.id); process.exit(1); }
    game.placeSafely(best.x - num("gap", 40), best.y - 6);
}

const at = flag("at", null);
if (at && at !== true) {
    const [x, y] = String(at).split(",").map(Number);
    game.placeSafely(x, y);
}

game.clock.day = num("day", game.clock.day);
game.clock.minute = Math.min(1439, Math.round(Math.max(0, Math.min(24, num("hour", 12))) * 60));
const weather = flag("weather", null);
if (weather && weather !== true) game.weather.current = String(weather);
game.weather.groundWet = Math.max(0, Math.min(1, num("wet", 0)));

if (flag("torch", false)) {
    game.inventory.add("torch", 1);
    game.inventory.setActive(game.inventory.list().findIndex((s) => s.id === "torch"));
}
/**
 * --tool <itemId> — положить предмет в руку (и взять его): так видно хват,
 * наклон клинка и то, не прячется ли предмет за телом. --hand left|right.
 */
const toolArg = flag("tool", null);
if (toolArg && toolArg !== true) {
    const id = String(toolArg), hand = String(flag("hand", "right"));
    game.inventory.add(id, 1);
    const i = game.inventory.slots.findIndex((sl) => sl?.id === id);
    if (i >= 0 && !game.inventory.equipHand(hand, i)) console.error(`рука ${hand} не приняла ${id}`);
    else if (i < 0) console.error(`нет предмета ${id} в рюкзаке`);
}
if (flag("light-fire", false)) {
    const fires = game.zone.objects.filter((o) => o.kind === "campfire" && !o.removed);
    fires.sort((a, b) => Math.hypot(a.x - game.player.x, a.y - game.player.y) - Math.hypot(b.x - game.player.x, b.y - game.player.y));
    if (fires[0]) {
        const f = game.fires.get(game.fireKey(game.zone, fires[0]));
        f.addFuel("log"); f.setExposure(game.fireEnvironment(game.zone, fires[0]));
        for (let i = 0; i < 6 && !f.lit; i++) f.light();
    }
}
if (!flag("hud", false)) game.findInteractable = () => null;

const walk = flag("walk", null);
if (walk && walk !== true) {
    const [dx, dy] = String(walk).split(",").map(Number);
    game.input.axis = () => ({ x: dx || 0, y: dy || 0 });
    game.input.pressed = (action) => action === "sprint" && !!flag("run", false);
}

game.player.stamina = Math.max(0, Math.min(game.player.maxStamina, num("stamina", game.player.stamina)));
const frames = num("frames", 8);
for (let i = 0; i < frames; i++) { game.update(1 / 60); game.render(); }

const dir = flag("dir", null);
if (["down", "up", "left", "right"].includes(dir)) game.player.dir = dir;
if (flag("fallen", false)) game.player.fallTimer = 1;
// --look "coat=#8f3b3b,pants=#2f3a4a" — цвета образа в игре: спрайт героя красится
// из них, поэтому кадр с --look проверяет не пекарню, а связку look → палитра → пиксель.
if (flag("look", null) !== null) {
    const look = { ...game.look };
    for (const kv of String(flag("look")).split(/[, ]+/)) {
        const [k, v] = kv.split("=");
        if (k && v) look[k] = v;
    }
    game.look = look;
}
// --chop: разрушение в кадре. Берём ближайший проп нужного вида, выдаём
// инструмент, добиваем одним ударом и прогоняем несколько кадров — так видно и
// направление падения, и то, где обломки лягут.
const chop = flag("chop", null);
if (chop) {
    const want = typeof chop === "string" ? chop : null;
    const near = (o) => Math.hypot(o.x - game.player.x, o.y - game.player.y);
    const cands = (game.zone.objects || []).filter((o) => {
        if (o.removed || o.depleted) return false;
        const def = propDef(o.kind);
        if (!def) return false;
        // Без аргумента — любое дерево; с аргументом — любой проп, даже тот,
        // для которого инструмент не нужен (осыпь, куст).
        return want ? o.kind === want : def.tool === "axe";
    });
    cands.sort((a, b) => near(a) - near(b));
    const target = cands[0];
    if (target) {
        // Инструмент — это предмет с тегом инструмента: «axe» в сумке нет и не
        // будет, ищется axe_stone. Кадр не должен молча показывать «ничего».
        const tool = propDef(target.kind).tool;
        if (tool) game.inventory.add(`${tool}_stone`, 1);
        target.hits = 0.01;
        game.harvest(target);
        if (!target.depleted) console.log("⚠️  --chop: проп не сломался — проверьте инструмент");
        const shot = num("chop-frames", 22);
        for (let i = 0; i < shot; i += 1) { game.update(1 / 60); game.render(); }
        game.camera.snapTo(game.player.x, game.player.y - 8);
        console.log(`🪓 ${target.kind}: обломков в воздухе ${game.debris ? game.debris.count : "?"}`);
    } else {
        console.log("⚠️  --chop: рядом нет подходящего пропа");
    }
}
game.camera.zoom = num("zoom", 2.6);
game.camera.snapTo(game.player.x, game.player.y - 8);
// Pin visual time without replaying hundreds of software-rendered frames.
if (flag("pose-time", null) !== null) game.renderer.time = num("pose-time", 0) - 1 / 60;
game.render();

fs.writeFileSync(OUT, encodePNG(screen));
console.log(`📸 ${game.zone.id}  день ${game.clock.day}, ${game.clock.clockString()}, `
    + `${game.weather.current}, zoom ${game.camera.zoom} → ${OUT}`);
