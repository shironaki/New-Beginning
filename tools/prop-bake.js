/**
 * tools/prop-bake.js — запекка пропов мира из настоящих 3D-моделей (CC0).
 *
 *   node tools/prop-bake.js --sheet                 # лист: current vs 3D, .artifacts/prop-bake.png
 *   node tools/prop-bake.js --emit                  # + js/render/propsprites.js для игры
 *   node tools/prop-bake.js --emit /tmp/x.js --ppu 4.8    # путь и плотность пикселя
 *   node tools/prop-bake.js --sheet --yaw 1.57      # повернуть камеру (другой ракурс)
 *
 * Откуда модели: CC0-паки, лежащие в dev/character-style-lab/assets:
 *   • kenney — Kenney «Nature Kit» (LICENSE-CC0.txt рядом);
 *   • village — Quaternius «Medieval Village MegaKit» (glTF-детали домов);
 *   • nature — Quaternius «Ultimate Nature Pack» (деревья/камни/трава);
 *   • survival — Quaternius «Survival Pack» (палатка, кострище);
 *   • kaykit — KayKit «Medieval Hexagon» (оставлен как материал теста, см. README).
 * Всё это 250 КБ–2.5 МБ на набор, и перепечь проп можно, а не перерисовать на
 * глаз. Пайплайн тот же, что у героя: растеризатор (tools/raster3d.js) →
 * фиксированная сетка → квантизация в 10 цветов → RLE. Свет — DEFAULT_LIGHT
 * растеризатора, так что проп и персонаж затенены одной лампой.
 *
 * Что здесь СОЗНАТЕЛЬНО не сделано:
 *   • 4 ракурса на проп — в игре пропы билбордингом (см. paintProp), лист
 *     показывает один; ракурсы включаются `--dirs` и дают ×4 к объёму;
 *   • состояние «обрубили» (hits): для него нужны пары model_felled/model_stump;
 *   • зима/снег и ветер не пекутся: их красит рантайм (оттенок + наклон).
 */
import fs from "node:fs";
import path from "node:path";
import { readGlb, readGltf, readMesh, materialInfo } from "./gltf-rig.js";
import { loadPngFile, decodePng, flipTextureY } from "./png-decode.js";
import { makeFrame, cameraBasis, renderFrame } from "./raster3d.js";
import { ShimCanvas, encodePNG } from "./canvas-shim.js";
import { paintProp, setSun, propHeight } from "../js/render/tilesart.js";

const argv = process.argv.slice(2);
const flag = (name, dflt = null) => {
    const i = argv.indexOf(`--${name}`);
    if (i < 0) return dflt;
    const v = argv[i + 1];
    return v === undefined || v.startsWith("--") ? true : v;
};
const num = (name, dflt) => {
    const v = flag(name, null);
    return v === null || v === true ? dflt : Number(v);
};
/** Каталог пака; PACKS объявлен ниже, поэтому резолвим лениво. */
const packOf = (name) => PACKS[name] || PACKS.kenney;
/** Подпись паков в шапке сгенерированного файла: путь + что меняло вид. */
const packSourceNotes = () => Object.fromEntries(Object.entries(PACKS).map(([k, v]) =>
    [k, [v.dir, v.uvFlip ? "V перевёрнут (Unity-экспорт)" : null, v.note || null]
        .filter(Boolean).join(" · ")]));
const packDir = (name) => path.resolve(packOf(name).dir);
/**
 * Переворот текстуры по V — см. `flipTextureY` (png-decode) и `PACKS.uvFlip`.
 * Кэшируется по файлу: у пака одна текстура на много моделéй.
 */
const flipCache = new Map();
const flipV = (tex, key) => {
    if (!tex) return tex;
    if (!flipCache.has(key)) flipCache.set(key, flipTextureY(tex));
    return flipCache.get(key);
};
const PX_PER_UNIT = num("ppu", 2.4);                                   // как у героя
const PITCH = num("pitch", 0.2);
// 0.7 рад, а не «в анфас»: мир виден под three-quarter, и проп с этого же
// ракурса садится в кадр, тогда как фронтальный wagon выглядит табуреткой.
const YAW = num("yaw", 0.7);
const COLORS = num("colors", 15);
const OUT = String(flag("sheet", null) === null ? ".artifacts/prop-bake.png" : (flag("out") || ".artifacts/prop-bake.png"));

/**
 * Паки. `uvFlip` — про способ, каким экспорт хранил V-координату:
 *   • честный glTF (и KayKit) — v = 0 это ВЕРХ изображения, флип не нужен;
 *   • Quaternius «Medieval Village MegaKit» пришёл из Unity-пакета, где V растёт
 *     снизу вверх, поэтому ему нужен переворот — иначе кладка стены берёт цвета
 *     с кирпичей крыши (без флипа `ruin_wall` [979697 71737a] → [673506 733b0b]);
 *   • у Kenney текстур нет вовсе (материал = фактор), ему всё равно.
 * `tools/raster3d.js` сэмплирует по спецификации (без флипа), поэтому флип
 * делается здесь — переворотом текстуры один раз на пак.
 *
 * `sourceColors` — пак красит моделéй материалом, а не текстурой: его
 * baseColorFactor берём как есть (с переводом linear → sRGB), а не подменяем
 * тинтом Kenney. У Quaternius имена материалов говорящие (Green, Wood, White),
 * и тащить их через regex `/leaf|grass/` значило бы красить зелень в чужой цвет.
 */
const PACKS = {
    kenney: { dir: "dev/character-style-lab/assets/kenney" },
    village: { dir: "dev/character-style-lab/assets/quaternius/village", uvFlip: true },
    kaykit: { dir: "dev/character-style-lab/assets/kaykit" },
    nature: {
        dir: "dev/character-style-lab/assets/quaternius/nature",
        sourceColors: true,
        note: "Quaternius Ultimate Nature Pack (CC0-1.0), зеркало trebeljahr/quaternius-showcase"
    },
    survival: {
        dir: "dev/character-style-lab/assets/quaternius/survival",
        sourceColors: true,
        note: "Quaternius Survival Pack (CC0-1.0), зеркало trebeljahr/quaternius-showcase"
    }
};
/**
 * kind пропа → модель, пак и размер. Высоты — из `propHeight(kind, 1)` в
 * tilesart: печём ровно под зарезервированное место, иначе проп встанет в
 * другую сетку коллизий. Поля: `file`/`models` — модель(и), `pack`, `px` —
 * размер в пикселях (по умолчанию propHeight), `fit` — ось подгонки:
 * `y` (дерево), `max` (длинная ось лежит на земле: бревно, крыша), `x`
 * (ширина следа: стена, забор, телега); `lit` — развернуть грани к камере;
 * `orient: "depth"|"side"` — поставить длинную ось вдоль взгляда/экрана.
 *
 * `models` — три моделéи на вид: мир раздаёт `variant` 0..2 (деревьям/камням),
 * и запечка кладёт базу + `@1`, `@2`. База остаётся первым вариантом.
 */
const PROP_MODEL = {
    rock: { pack: "nature", models: ["Rock_3.gltf", "Rock_5.gltf", "Rock_1.gltf"] },
    ore_rock: { pack: "nature", models: ["Rock_4.gltf", "Rock_6.gltf", "Rock_2.gltf"] },
    bush: { pack: "nature", models: ["Bush_1.gltf", "Bush_2.gltf", "BushBerries_1.gltf"] },
    pine: { pack: "nature", models: ["PineTree_1.gltf", "PineTree_3.gltf", "PineTree_5.gltf"] },
    spruce: { pack: "nature", models: ["PineTree_2.gltf", "PineTree_4.gltf", "PineTree_1.gltf"] },
    oak: { pack: "nature", models: ["CommonTree_1.gltf", "CommonTree_3.gltf", "CommonTree_5.gltf"] },
    birch: { pack: "nature", models: ["BirchTree_1.gltf", "BirchTree_3.gltf", "BirchTree_5.gltf"] },
    willow: { pack: "nature", models: ["Willow_1.gltf", "Willow_2.gltf", "Willow_3.gltf"] },
    palm: { pack: "nature", models: ["PalmTree_2.gltf", "PalmTree_3.gltf", "PalmTree_4.gltf"] },
    dead_tree: { pack: "nature", models: ["CommonTree_Dead_1.gltf", "CommonTree_Dead_2.gltf", "CommonTree_Dead_3.gltf"] },
    ancient_oak: { pack: "nature", models: ["CommonTree_2.gltf", "CommonTree_4.gltf", "CommonTree_5.gltf"] },
    // Палатка с входом (KayKit-hex-шатёр для этой роли не годился — см. README
    // пака kaykit). `orient: "depth"` ставит длинную ось вдоль взгляда: виден
    // фасад, а не 72-пиксельная простыня поперёк кадра.
    tent: { pack: "survival", file: "Tent.gltf", fit: "y", px: 30, orient: "depth" },
    // Брёвна из Survival Pack; языки пламени и свет остаются у рантайма
    // (paintFlames/LightMap) — иначе печёный огонь горел бы и днём.
    campfire: { pack: "survival", file: "Bonfire.gltf", fit: "y", px: 6 },
    // Мелочь: габариты повторяют процедурные (трава ~18 px, лекарство ~16,
    // цветок ~14) — проп встаёт туда же, где его уже ждёт сетка.
    grass_tuft: { pack: "nature", models: ["Grass.gltf", "Grass_2.gltf", "Grass_Short.gltf"], fit: "y", px: 18 },
    herb: { pack: "nature", models: ["Plant_1.gltf", "Plant_4.gltf", "Plant_5.gltf"], fit: "y", px: 16 },
    flower: { pack: "nature", file: "Flowers.gltf", fit: "y", px: 14 },
    // У плоских деталей px — ШИРИНА кадра (fit:"max"), а не высота: без явного
    // числа осыпь пеклась в 2×4 пикселя одного тона и исчезала на земле.
    scree: { pack: "nature", models: ["Rock_3.gltf", "Rock_5.gltf", "Rock_1.gltf"], fit: "max", px: 15, lit: true },
    beach_pebbles: { pack: "nature", models: ["Rock_2.gltf", "Rock_4.gltf", "Rock_6.gltf"], fit: "max", px: 10, lit: true },
    log: { file: "log.glb", fit: "max", px: 16, lit: true },
    driftwood: { file: "log_large.glb", fit: "max", px: 20, lit: true },
    firewood: { file: "log.glb", fit: "max", px: 12, lit: true },
    // Высокая версия пня + подгонка по длинной оси дают обрубок 16 px в
    // поперечнике; по Y пень сжимался в щепку (7 px).
    burnt_stump: { file: "stump_oldTall.glb", fit: "max", px: 16, lit: true },
    mushroom_patch: { file: "mushroom_redGroup.glb", fit: "max", px: 12, lit: true },
    /* Деревня: Quaternius «Medieval Village MegaKit» (CC0), glTF-модули.
       Это детали конструктора, из которых дом собирается на сетке: стена +
       крыша + труба дают reading, которого у процедурного «треугольника с
       полосками» нет никогда. */
    // Long-версия (модуль на два тайла) даёт ширину порядка тайла, и «стена +
    // крыша» читаются как сарай, а не как щит на палке.
    hut_wall: { file: "Wall_Plaster_Straight_L.gltf", pack: "village", fit: "x", px: 44 },
    // Обломок = нижняя часть стены с проёмом: аспект близок к 1, и обломок
    // читается остатком комнаты, а не дорогой.
    ruin_wall: { file: "Wall_BottomCover.gltf", pack: "village", fit: "x", px: 44 },
    // Крыша садится НА стену: её cap меньше высоты стены (50), иначе кадр
    // залезает за карниз и снова читается как навес в воздухе.
    hut_roof: { file: "Roof_RoundTile_2x1.gltf", pack: "village", fit: "max", px: 52 },
    chimney: { file: "Prop_Chimney.gltf", pack: "village", fit: "y", px: 30 },
    // Секция обязана дотягиваться до соседа, иначе «плетень» — гребёнка колышков.
    fence: { file: "Prop_WoodenFence_Single.gltf", pack: "village", fit: "x", px: 40 },
    crate: { file: "Prop_Crate.gltf", pack: "village", fit: "max", px: 16 },
    /* KayKit «Medieval Hexagon Pack» (CC0) ПРОБОВАЛИ и не взяли: набор
       рассчитан на hex-tile вид сверху, и на 40-пиксельной фигурке палатка —
       навес на четырёх ножках, сосна — бледный конус, камень — плита. Каталог
       остаётся в dev/ как материал теста атласной запекки и склад деталей. */
    // Телега стоит РЯДОМ (ящик, кострище, стена), значит размерить её надо по
    // ширине следа: «max» даёт 37×23, и телега оказывается МЕНЬШЕ ящика.
    wagon: { file: "Prop_Wagon.gltf", pack: "village", fit: "x", px: 48 }
};
/** База вида: `oak@2` → `oak`. У вариантов есть только кадр, не новая роль. */
const baseKind = (kind) => String(kind).split("@")[0];
/** Номер варианта: база = 0, `oak@2` = 2. */
const variantOf = (kind) => {
    const at = String(kind).indexOf("@");
    return at < 0 ? 0 : Number(String(kind).slice(at + 1)) || 0;
};
/** Запись таблицы → нормализованный вид. Строка — это просто файл. */
function modelOf(kind) {
    const base = baseKind(kind);
    const raw = PROP_MODEL[base];
    if (!raw) return null;
    const spec = typeof raw === "string" ? { file: raw } : raw;
    const list = spec.models || (spec.file ? [spec.file] : []);
    if (!list.length) return null;
    const file = list[Math.min(variantOf(kind), list.length - 1)];
    // `lit` — «разверни нормаль к камере»: у деталей деревни тонкие грани, и
    // тыльная сторона стены иначе выходит чёрной. Лёжащий хлам (бревно, осыпь,
    // пень) — тот же случай: у цилиндра, положенного на бок, видна сторона,
    // повёрнутая ОТ солнца, и без разворота бревно рисуется чёрной лестницей.
    return {
        file, base, pack: spec.pack || "kenney", fit: spec.fit || "y", px: spec.px || null,
        lit: !!spec.lit, orient: spec.orient || null, spin: spec.spin ?? null
    };
}
const KINDS = String(flag("kinds", null) || Object.keys(PROP_MODEL)).split(",").flatMap((kind) => {
    const raw = PROP_MODEL[kind];
    const list = raw && typeof raw === "object" ? raw.models : null;
    return list && list.length > 1
        ? [kind, ...list.slice(1).map((_, i) => `${kind}@${i + 1}`)]
        : [kind];
});

/* ----------------------------- растеризация ----------------------------- */

const TEX_CACHE = new Map();
/** PNG читается один раз на каталог: 6 моделей дергают одну T_WoodTrim. */
function loadPng(file) {
    if (!TEX_CACHE.has(file)) TEX_CACHE.set(file, loadPngFile(file));
    return TEX_CACHE.get(file);
}

/**
 * Пак Kenney перекрашивается на рантайме: в GLB «grass» = бирюза (0.17,0.85,0.72),
 * «woodBarkDark» = лосось. Это не баг — это заготовка под краску. Мы делаем то
 * же самое, только один раз при запекке: имя материала → цвет мира. Множитель
 * по яркости сохраняет разницу между «тёмной хвоё» и «светлой листвой».
 */
const MATERIAL_TINT = [
    [/leaf|needle|pine|bush|grass|foliage|plant|reed|fern/i, "#4c6b45"],
    [/moss|lichen/i, "#5f6f43"],
    [/bark|wood|trunk|branch|stump|log|root/i, "#6a4e33"],
    [/stone|rock|boulder|cliff|pebble|flint|ore|metal/i, "#7e7c76"],
    [/snow|ice/i, "#cfd8da"],
    [/red|berry|mushroom|toadstool|cap/i, "#9c5140"],
    [/tan|sand|dirt|soil|ground|stem|_default/i, "#a3937a"]
];
/** Каменные пропы пака выкрашены «землёй» и «мхом» — salmon-дирт даёт белую
 * булку вместо валуна. Для каменной семьи переопределяем роль материала. */
const STONE_KINDS = /rock|stone|scree|pebble|ore|flint/i;
const STONE_TINT = {
    // Серый держится ниже 0.56 яркости: верхняя грань валуна получает полный
    // свет солнца, и на более светлом камне она выбеливается в снежный ком.
    grass: "#4e5a43", dirt: "#736f68", stone: "#7c7972", moss: "#59643f",
    snow: "#cfd8da", tan: "#7b7568", _default: "#736f68"
};
function stoneRole(name) {
    const key = Object.keys(STONE_TINT).find(k => k !== "_default" && new RegExp(k, "i").test(name || ""));
    return STONE_TINT[key || "_default"];
}
const lumOf = (rgb) => 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
function tintFactor(name, factor) {
    const hit = MATERIAL_TINT.find(([re]) => re.test(name || ""));
    const l = Math.max(0.35, Math.min(1.25, lumOf(factor) / 0.62));
    if (!hit) return [factor[0] * l, factor[1] * l, factor[2] * l, factor[3] ?? 1];
    const hex = hit[1].replace("#", "");
    const base = [parseInt(hex.slice(0, 2), 16) / 255, parseInt(hex.slice(2, 4), 16) / 255, parseInt(hex.slice(4, 6), 16) / 255];
    return [base[0] * l, base[1] * l, base[2] * l, factor[3] ?? 1];
}

/**
 * glTF-узел несёт поворот и масштаб: Quaternius экспортирует Blender Z-up с
 * поворотом -90° вокруг X, а Survival Pack ещё и масштабом ×348 (моделéй в
 * сантиметрах). `readMesh` отдаёт вершины в системе модели, поэтому без
 * мирового преобразования узла дерево ложилось на бок, а высотой становилась
 * глубина кроны. Здесь считаем matrix узла для каждого меша. Формат —
 * column-major, как в three.js; обход идёт по всем корням сцены.
 */
const mIdent = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function mMul(a, b) {
    const o = new Array(16);
    for (let c = 0; c < 4; c += 1) for (let r = 0; r < 4; r += 1) {
        o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1]
            + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
    return o;
}
function mTRS(t, q, s) {
    const [x, y, z, w] = q;
    const m = [
        1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0,
        2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0,
        2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0,
        0, 0, 0, 1
    ];
    for (let c = 0; c < 3; c += 1) for (let r = 0; r < 3; r += 1) m[c * 4 + r] *= s[c];
    m[12] = t[0]; m[13] = t[1]; m[14] = t[2];
    return m;
}
const mPoint = (m, x, y, z) => [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14]
];
/** Нормаль: у выбранных паков масштаб узла равномерный, хватает поворота. */
const mNormal = (m, x, y, z) => {
    const v = [m[0] * x + m[4] * y + m[8] * z, m[1] * x + m[5] * y + m[9] * z, m[2] * x + m[6] * y + m[10] * z];
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
};
function meshWorldMatrices(json) {
    const nodes = json.nodes || [];
    const parent = new Map();
    nodes.forEach((n, i) => (n.children || []).forEach(c => parent.set(c, i)));
    const scene = json.scenes?.[json.scene || 0];
    const roots = scene?.nodes || nodes.map((_, i) => i).filter(i => !parent.has(i));
    const world = new Map();
    const walk = (i, pm) => {
        const n = nodes[i];
        if (!n) return;
        const wm = mMul(pm, mTRS(n.translation || [0, 0, 0], n.rotation || [0, 0, 0, 1], n.scale || [1, 1, 1]));
        world.set(i, wm);
        for (const c of n.children || []) walk(c, wm);
    };
    for (const r of roots) walk(r, mIdent());
    const byMesh = new Map();
    nodes.forEach((n, i) => {
        if (n.mesh !== undefined && !byMesh.has(n.mesh)) byMesh.set(n.mesh, world.get(i) || mIdent());
    });
    return byMesh;
}
/** Вершины и нормали примитива в мировых координатах сцены. */
function transformPrim(prim, m) {
    const linearIdentity = m[0] === 1 && m[5] === 1 && m[10] === 1
        && m[1] === 0 && m[2] === 0 && m[4] === 0 && m[6] === 0 && m[8] === 0 && m[9] === 0;
    if (linearIdentity) return prim;              // сдвиг узла гасится привязкой к minY
    const p = prim.positions, n = prim.normals;
    const positions = new Float32Array(p.length);
    for (let i = 0; i + 2 < p.length; i += 3) {
        const v = mPoint(m, p[i], p[i + 1], p[i + 2]);
        positions[i] = v[0]; positions[i + 1] = v[1]; positions[i + 2] = v[2];
    }
    let normals = n;
    if (n) {
        normals = new Float32Array(n.length);
        for (let i = 0; i + 2 < n.length; i += 3) {
            const v = mNormal(m, n[i], n[i + 1], n[i + 2]);
            normals[i] = v[0]; normals[i + 1] = v[1]; normals[i + 2] = v[2];
        }
    }
    return { ...prim, positions, normals };
}
/**
 * Линейный baseColorFactor glTF → sRGB. Паки, которые красили материалами,
 * хранят именно линейные числа: [0.07,0.12,0.05] — тёмная зелень, а не почти
 * чёрный (0.07*255). Kenney и деревня в это не лезут: у них factor исторически
 * задан готовым цветом под тинт/текстуру.
 */
const srgb = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
const sourceFactor = (f) => [srgb(f[0]), srgb(f[1]), srgb(f[2]), f[3] ?? 1];
/** Поворот вокруг Y: модельная ось → заданное направление, x/z-плоскость. */
function spinPositions(prim, theta) {
    const c = Math.cos(theta), s = Math.sin(theta);
    const turn = (arr) => {
        const out = new Float32Array(arr.length);
        for (let i = 0; i + 2 < arr.length; i += 3) {
            const x = arr[i], z = arr[i + 2];
            out[i] = c * x + s * z;
            out[i + 1] = arr[i + 1];
            out[i + 2] = -s * x + c * z;
        }
        return out;
    };
    return { ...prim, positions: turn(prim.positions), normals: prim.normals ? turn(prim.normals) : prim.normals };
}

/**
 * Модель → один кадр. Нормалей у low-poly пака нет (или они сглаженные), а нам
 * нужен именно гранёный свет: нормаль считаем по грани и пишем каждому из трёх
 * вершин, индексацию разворачиваем — растеризатор тогда не интерполирует shading
 * между гранями, и низкая полигональность остаётся видимой.
 */
function bakeKind(kind) {
    const spec = modelOf(kind);
    if (!spec) throw new Error(`для «${kind}» нет модели в PROP_MODEL`);
    const { file, pack, fit, px } = spec;
    const dir = packDir(pack);
    const full = path.join(dir, file);
    if (!fs.existsSync(full)) throw new Error(`нет файла ${full} — импортируйте пак (tools/pack-import.js, см. README пака)`);
    const rig = full.endsWith(".glb") ? readGlb(full) : readGltf(full);
    const world = meshWorldMatrices(rig.json);
    const meshes = [];
    for (let m = 0; m < (rig.json.meshes?.length || 0); m += 1) {
        const matrix = world.get(m) || mIdent();
        for (const prim of readMesh(rig, m)) meshes.push(transformPrim(prim, matrix));
    }
    if (!meshes.length) throw new Error(`${file}: ни одного примитива`);
    const base = baseKind(kind);
    const height = px || propHeight(base, 1) || 8;                   // пикселей экрана при зуме 1
    const basis = cameraBasis({ yaw: YAW, pitch: PITCH, target: [0, height * 0.45, 0], distance: height * 3.2 });
    const fwd = basis.fwd;
    // `orient`: длинная ось модели — «вглубь» (палатка фасадом к камере) или
    // «вдоль экрана» (телега боком). Без этого палатка Survival Pack вставала
    // длинной стороной поперёк кадра, и fit:"y" раздувал её в 72 px ширины.
    if (spec.orient) {
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
        for (const prim of meshes) for (let i = 0; i + 2 < prim.positions.length; i += 3) {
            minX = Math.min(minX, prim.positions[i]); maxX = Math.max(maxX, prim.positions[i]);
            minZ = Math.min(minZ, prim.positions[i + 2]); maxZ = Math.max(maxZ, prim.positions[i + 2]);
        }
        const spanX = maxX - minX, spanZ = maxZ - minZ;
        const axis = spec.orient === "side" ? basis.right : fwd;
        let theta = Math.atan2(axis[0], axis[2]);
        if (spanX > spanZ) theta += Math.PI / 2;
        for (let m = 0; m < meshes.length; m += 1) meshes[m] = spinPositions(meshes[m], theta);
    } else if (spec.spin != null) {
        for (let m = 0; m < meshes.length; m += 1) meshes[m] = spinPositions(meshes[m], spec.spin);
    }
    /**
     * ГАБАРИТ ВСЕЙ МОДЕЛИ. У детали конструктора примитивов несколько, и раньше
     * масштаб считался ДЛЯ КАЖДОГО из них: каждый растягивался к одному и тому
     * же числу пикселей. Труба = кирпичная колонна 1×1×3 м + каменное кольцо
     * верха 0.9×0.9×0.34 м — и кольцо вырастало в 88 раз, колонка в 10, обе
     * стартовали от «своего» низа. На кадре это плоское кольцо камней с дырой —
     * ровно «жернов», о котором говорил владелец. Стена из трёх примитивов
     * (кладка 0.88 м, штукатурка 3 м, доска-раскоска) давала «полосатую» панель
     * с гигантской диагональной подпоркой. Один габарит, один масштаб, один
     * ноль — и части остаются соотнесены ровно как в паке.
     */
    let gMinX = Infinity, gMaxX = -Infinity, gMinY = Infinity, gMaxY = -Infinity, gMinZ = Infinity, gMaxZ = -Infinity;
    for (const prim of meshes) {
        const p = prim.positions;
        for (let i = 0; i + 2 < p.length; i += 3) {
            if (p[i] < gMinX) gMinX = p[i]; if (p[i] > gMaxX) gMaxX = p[i];
            if (p[i + 1] < gMinY) gMinY = p[i + 1]; if (p[i + 1] > gMaxY) gMaxY = p[i + 1];
            if (p[i + 2] < gMinZ) gMinZ = p[i + 2]; if (p[i + 2] > gMaxZ) gMaxZ = p[i + 2];
        }
    }
    const gSpanY = Math.max(1e-4, gMaxY - gMinY);
    const gSpanFoot = Math.max(1e-4, gMaxX - gMinX, gMaxZ - gMinZ);
    const gSpan = fit === "max" ? Math.max(gSpanY, gSpanFoot) : fit === "x" ? gSpanFoot : gSpanY;
    const modelScale = height / gSpan;
    const drawables = meshes.map((prim) => {
        const count = prim.count;
        let positions = prim.positions, normals = prim.normals, used = count;
        let uv = prim.uv;
        const index = prim.indices;
        if (index) {                                              // разворачиваем индексы
            positions = new Float32Array(index.length * 3);
            if (uv) uv = new Float32Array(index.length * 2);
            for (let i = 0; i < index.length; i += 1) {
                const v = index[i] * 3;
                positions[i * 3] = prim.positions[v]; positions[i * 3 + 1] = prim.positions[v + 1]; positions[i * 3 + 2] = prim.positions[v + 2];
                // UV обязан развернуться вместе с позициями: после разворота
                // вершин их стало втрое больше, и старый массив на новый индекс
                // просто не тянет — растеризатор читает undefined, получает NaN
                // и вместо камня рисует чёрную дыру.
                if (uv) { const t = index[i] * 2; uv[i * 2] = prim.uv[t]; uv[i * 2 + 1] = prim.uv[t + 1]; }
            }
            used = index.length;
        }
        normals = new Float32Array(used * 3);                     // плоские нормали по граням
        let ctr = [0, 0, 0];
        for (let i = 0; i < used * 3; i += 3) { ctr[0] += positions[i]; ctr[1] += positions[i + 1]; ctr[2] += positions[i + 2]; }
        ctr = ctr.map(v => v / Math.max(1, used));
        for (let t = 0; t + 2 < used; t += 3) {
            const a = t * 3, b = a + 3, c = a + 6;
            const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
            const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
            let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
            const ln = Math.hypot(nx, ny, nz) || 1;
            nx /= ln; ny /= ln; nz /= ln;
            // Грань разворачиваем «наружу» от центра примитива: у деталей
            // конструктора (стена, крыша, труба) половина треугольников смотрит
            // от камеры, и без этого они выходят абсолютно чёрными — растеризатор
            // не отбрасывает задние грани, а света для них он не считает.
            const cxm = (positions[a] + positions[b] + positions[c]) / 3 - ctr[0];
            const cym = (positions[a + 1] + positions[b + 1] + positions[c + 1]) / 3 - ctr[1];
            const czm = (positions[a + 2] + positions[b + 2] + positions[c + 2]) / 3 - ctr[2];
            if (nx * cxm + ny * cym + nz * czm < 0) { nx = -nx; ny = -ny; nz = -nz; }
            // …и добиваем разворотом к камере: проп — билборд, задняя грань стены
            // или внутренний скат крыши не должны оставаться неосвещёнными.
            // Но только у конструктора/лёжачего хлама: у Kenney-моделей задняя
            // грань и должна оставаться тёмной, иначе крона выцветает в пятно.
            if ((pack === "village" || spec.lit) && nx * fwd[0] + ny * fwd[1] + nz * fwd[2] > 0) { nx = -nx; ny = -ny; nz = -nz; }
            for (const o of [a, b, c]) { normals[o] = nx; normals[o + 1] = ny; normals[o + 2] = nz; }
        }
        const mat = materialInfo(rig, prim.material, dir, (uri) => path.join(dir, path.basename(decodeURIComponent(uri))));
        const texFile = mat.texture?.file && fs.existsSync(mat.texture.file) ? mat.texture.file : null;
        const textureRaw = texFile ? loadPng(texFile) : (mat.texture?.buffer ? decodePng(mat.texture.buffer) : null);
        const texture = packOf(pack).uvFlip ? flipV(textureRaw, texFile || mat.texture?.name || "tex") : textureRaw;
        // Текстура сама несёт цвет — красить её поверх фактора пака значит получить
        // кашу: для текстурных материалов factor остаётся как есть.
        const srcColors = !!packOf(pack).sourceColors;
        let factor = texture ? (mat.factor || [1, 1, 1, 1])
            : (srcColors ? sourceFactor(mat.factor || [1, 1, 1, 1]) : tintFactor(mat.name, mat.factor));
        if (!texture && !srcColors && STONE_KINDS.test(base)) {
            const hex = stoneRole(mat.name).replace("#", "");
            const baseC = [parseInt(hex.slice(0, 2), 16) / 255, parseInt(hex.slice(2, 4), 16) / 255, parseInt(hex.slice(4, 6), 16) / 255];
            const l = Math.max(0.5, Math.min(1.15, lumOf(mat.factor) / 0.62));
            factor = [baseC[0] * l, baseC[1] * l, baseC[2] * l, 1];
        }
        // Модель в метрах: приводим к нужному размеру и ставим ногами в 0 —
        // ОДНИМ масштабом на всю модель (см. gSpan выше). «y» — рост по
        // вертикали (дерево), «max» — самая длинная ось (бревно, крыша, ящик),
        // «x» — ширина следа (стена, забор, фундамент): модуль, подогнанный по
        // вертикали, даёт 20 px при тайле 44 — и «ряд обелисков» вместо стены.
        const scale = modelScale;
        const pos = new Float32Array(used * 3);
        for (let i = 0; i < used; i += 1) {
            pos[i * 3] = positions[i * 3] * scale;
            pos[i * 3 + 1] = (positions[i * 3 + 1] - gMinY) * scale;
            pos[i * 3 + 2] = positions[i * 3 + 2] * scale;
        }
        // Плита «под моделью»: паки стелют под проп горизонтальную подложку
        // (мох/земля), и в билборде она разрастается в бледный щит поверх тайлов.
        // Режем треугольники, которые лежат на земле и смотрят строго вверх.
        const keep = [];
        for (let t = 0; t + 2 < used; t += 3) {
            const a = t * 3, b = a + 3, c = a + 6;
            const ny = (normals[a + 1] + normals[b + 1] + normals[c + 1]) / 3;
            const yMax = Math.max(pos[a + 1], pos[b + 1], pos[c + 1]);
            if (Math.abs(ny) > 0.92 && yMax < height * 0.03) continue;
            keep.push(t, t + 1, t + 2);
        }
        if (keep.length !== used) {
            const kp = new Float32Array(keep.length * 3), kn = new Float32Array(keep.length * 3);
            const ku = texture ? new Float32Array(keep.length * 2) : null;
            keep.forEach((v, i) => {
                kp[i * 3] = pos[v * 3]; kp[i * 3 + 1] = pos[v * 3 + 1]; kp[i * 3 + 2] = pos[v * 3 + 2];
                kn[i * 3] = normals[v * 3]; kn[i * 3 + 1] = normals[v * 3 + 1]; kn[i * 3 + 2] = normals[v * 3 + 2];
                if (ku) { ku[i * 2] = uv[v * 2]; ku[i * 2 + 1] = uv[v * 2 + 1]; }
            });
            return { positions: kp, normals: kn, uv: ku, count: keep.length, indices: null, factor, texture,
                 doubleSided: true };
        }
        return { positions: pos, normals, uv: texture ? uv : null, count: used, indices: null, factor, texture,
                 doubleSided: true };
    });
    const w = Math.ceil(height * PX_PER_UNIT * 2) + 8;               // ширина с запасом на тень и уклон
    const h = Math.ceil(height * PX_PER_UNIT) + 10;
    const frame = makeFrame(w, h);
    renderFrame(frame, { basis }, drawables, { pxPerUnit: PX_PER_UNIT });
    if (flag("debug")) {
        let lit = 0, maxA = 0;
        for (let i = 3; i < frame.data.length; i += 4) { if (frame.data[i] > 0) { lit += 1; maxA = Math.max(maxA, frame.data[i]); } }
        console.log(`   [dbg] ${kind} frame ${frame.width}×${frame.height} px=${frame.data.length / 4} lit=${lit} maxA=${maxA} h=${height}`);
    }
    // Кадр фиксирован, но проп в нём не отцентрован: режем по альфа-габариту и
    // помним, где центр основания — игра ставит проп по ноге, а не по пупку.
    let x0 = frame.width, y0 = frame.height, x1 = -1, y1 = -1;
    for (let y = 0; y < frame.height; y += 1) for (let x = 0; x < frame.width; x += 1) {
        if (frame.data[(y * frame.width + x) * 4 + 3] < 40) continue;
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    if (x1 < x0) throw new Error(`${file}: модель не попала в кадр — проверьте distance/pxPerUnit`);
    const bbox = { x0, y0, x1, y1 };
    if (flag("debug")) {
        // Доля пикселей по сторонам света: если «верх» (3) почти не набрал, кадр
        // смотрит на модель ребром и солнце на пропе будет не видно.
        const fs = faceStats(frame, bbox), tot = fs.reduce((a, c) => a + c, 0) || 1;
        console.log(`   [dbg] ${kind} face ` + fs.slice(1)
            .map((c, i) => `${FACE_LABEL[i]}:${Math.round((c / tot) * 100)}%`).join(" "));
    }
    return { kind, file, height, frame, w: frame.width, h: frame.height, bbox };
}

/* ----------------------------- стороны света ----------------------------- */

/**
 * Куда смотрит грань в этом пикселе: 1..6 = +X,-X,+Y,-Y,+Z,-Z (0 = пусто).
 * Код пишет растеризатор (frame.face в tools/raster3d.js), а мы несём его во
 * второй RLE-поток. Рантайму хватает шести значений, чтобы пересчитать яркость
 * палитры под текущее солнце и погоду: нормалей в растре нет, а «эта часть
 * кроны смотрит на восток» — есть. Наслоение по 3 слоя (side/rough/ao/wear),
 * как в RAMPS героя, сюда не переносится: у пропа 10 тонов на весь лист, и
 * вторая дорожка тона просто съела бы бюджет спрайтов.
 */
const FACE_LABEL = ["east", "west", "up", "down", "back", "front"];

function faceStats(frame, bbox) {
    const seen = new Array(7).fill(0);
    for (let y = bbox.y0; y <= bbox.y1; y += 1) {
        for (let x = bbox.x0; x <= bbox.x1; x += 1) {
            const i = y * frame.width + x;
            if (frame.data[i * 4 + 3] < 40) continue;
            seen[frame.face[i]] += 1;
        }
    }
    return seen;
}

/* ------------------------------ квантизация ------------------------------ */

/**
 * Палитра из самого рендера: 4096 корзин 4-битного RGB, берём самые частые.
 * Для пропа в 20–40 пикселей этого хватает, и главное — палитра получается
 * «внутренней» для модели, а не притянутой из палитры земли.
 */
function quantize(frame, colors) {
    const bins = new Map();
    const d = frame.data;
    // Контраст по яркости с точкой 0.45: flat-нормали low-poly дают «ватное»
    // освещение, и валун выглядит пенной подушкой. Поднимаем разброс вокруг
    // середины — тени становятся тенями, как это делают RAMPS у героя.
    const ramp = (v) => {
        const t = Math.max(0, Math.min(1, 1.45 * (v / 255 - 0.45) + 0.45));
        return Math.round(t * 255);
    };
    const px = (i) => [ramp(d[i]), ramp(d[i + 1]), ramp(d[i + 2])];
    for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 40) continue;
        const [r, g, b] = px(i);
        const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
        const bin = bins.get(key) || [0, 0, 0, 0];
        bin[0] += r; bin[1] += g; bin[2] += b; bin[3] += 1;
        bins.set(key, bin);
    }
    const pal = [...bins.values()].sort((a, b) => b[3] - a[3]).slice(0, colors)
        .map(bin => [Math.round(bin[0] / bin[3]), Math.round(bin[1] / bin[3]), Math.round(bin[2] / bin[3])]);
    if (!pal.length) throw new Error("пустой кадр — нечего квантовать");
    const index = new Uint8Array(frame.width * frame.height);
    for (let i = 0, p = 0; i < d.length; i += 4, p += 1) {
        if (d[i + 3] < 40) { index[p] = 0; continue; }
        const [r, g, b] = px(i);
        let best = 0, dist = Infinity;
        for (let c = 0; c < pal.length; c += 1) {
            const dr = pal[c][0] - r, dg = pal[c][1] - g, db = pal[c][2] - b;
            const s = dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11;
            if (s < dist) { dist = s; best = c; }
        }
        index[p] = best + 1;                                       // 0 = пусто
    }
    return { pal, index };
}

/* --------------------------------- вывод --------------------------------- */

function cellOf(entry, ctx, ox, oy, scale) {
    const q = entry.q, b = entry.bbox;
    for (let y = b.y0; y <= b.y1; y += 1) {
        for (let x = b.x0; x <= b.x1; x += 1) {
            const v = q.index[y * entry.w + x];
            if (!v) continue;
            const c = q.pal[v - 1];
            ctx.fillStyle = `rgb(${c[0]},${c[1]},${c[2]})`;
            ctx.fillRect(ox + (x - b.x0) * scale, oy + (y - b.y0) * scale, scale, scale);
        }
    }
}

function bakeAll() {
    setSun(12, 1);
    const out = [];
    for (const kind of KINDS) {
        try {
            const entry = bakeKind(kind);
            entry.pack = modelOf(kind).pack;
            entry.base = baseKind(kind);
            entry.q = quantize(entry.frame, COLORS);
            out.push(entry);
        } catch (err) {
            console.log(`   (${kind}: ${err.message})`);
        }
    }
    // Молчаливый пропуск = проп без кадра, а `paintProp3D` честно уйдёт на
    // кривые: это надо заметить здесь, а не в кадре. Ошибку печатаем выше, а
    // код возврата делаем ненулевым — иначе `npm run props3d` зелёный без пропа.
    if (out.length !== KINDS.length) process.exitCode = 1;
    return out;
}

function sheet(entries) {
    // Один и тот же масштаб на обе колонки: 1 единица мира = 3 пикселя экрана.
    // Иначе «3D-камень» всегда кажется крупнее нарисованного, и спорить не о чем.
    const scale = Math.max(1, Math.round(3 / PX_PER_UNIT * 100) / 100);
    const view = 3;
    const cw = 190, ch = 130;                                        // строка: current | 3D
    const perRow = Math.min(4, Math.max(1, entries.length));        // по 4 пары в ряд: лист должен влезать в просмотрщик
    const rows = Math.ceil(entries.length / perRow);
    const cv = new ShimCanvas(perRow * (cw * 2 + 16) + 8, rows * (ch + 26) + 8);
    const ctx = cv.getContext("2d");
    ctx.fillStyle = "#6f7a5e";
    ctx.fillRect(0, 0, cv.width, cv.height);
    // Один проп на строку: слева текущая отрисовка, справа запечённая модель.
    entries.forEach((e, i) => {
        const x0 = 4 + (i % perRow) * (cw * 2 + 20);
        const y = 4 + Math.floor(i / perRow) * (ch + 26);
        ctx.fillStyle = "#5c6a4f";
        ctx.fillRect(x0, y, cw * 2 + 8, ch);
        ctx.save();
        ctx.translate(x0 + cw / 2, y + ch * 0.82);
        ctx.scale(view, view);
        try {
            paintProp(ctx, { kind: e.base || e.kind, size: 1, x: 0, y: 0, tx: 3 + i, ty: 7 + i * 2, variant: i % 4, hits: 0, berries: true, ore: "copper" }, 1.2, "spring");
        } catch (err) {
            console.log(`   [dbg] ${e.kind}: текущая отрисовка упала — ${err.message}`);
        }
        ctx.restore();
        const bh = e.bbox.y1 - e.bbox.y0 + 1;
        const bw = e.bbox.x1 - e.bbox.x0 + 1;
        cellOf(e, ctx, x0 + cw + 8 + Math.max(0, (cw - bw * scale) / 2), y + ch - bh * scale - 6, scale);
        ctx.fillStyle = "rgba(255,255,255,0.6)";
        ctx.fillRect(x0 + cw + 4, y, 1, ch);
        // «подпись» полосой: шрифта в shim нет, поэтому длина полосы = длина имени.
        ctx.fillStyle = "#e8e2d0";
        ctx.fillRect(x0, y + ch + 3, Math.max(12, e.kind.length * 7), 7);
        ctx.fillStyle = "#f0cc8c";
        ctx.fillRect(x0 + cw + 8, y + ch + 3, Math.max(12, e.file.length * 6), 7);
    });
    fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
    fs.writeFileSync(OUT, encodePNG(cv, [40, 46, 38]));
    console.log(`PROP-SHEET: ${entries.length} пропов → ${OUT} (левая колонка — как сейчас, правая — 3D-модель)`);
}

const entries = bakeAll();
sheet(entries);
const EMIT = String(flag("emit", "") === true ? "js/render/propsprites.js" : (flag("emit", "") || ""));
if (EMIT) {
    const kinds = {};
    for (const e of entries) {
        const bw = e.bbox.x1 - e.bbox.x0 + 1, bh = e.bbox.y1 - e.bbox.y0 + 1;
        // Дорожка граней: та же вырезка по габоиту и те же RLE-пары, что и у
        // цвета — рантайм идёт по двум потокам параллельно и не должен разъехаться.
        const faces = [];
        {
            const arr = new Uint8Array(bw * bh);
            for (let y = 0; y < bh; y += 1) {
                const src = (e.bbox.y0 + y) * e.w + e.bbox.x0;
                for (let x = 0; x < bw; x += 1) arr[y * bw + x] = e.frame.face[src + x];
            }
            for (let i = 0; i < arr.length; i += 1) {
                const value = arr[i];
                let run = 1;
                while (i + run < arr.length && arr[i + run] === value && run < 255) run += 1;
                faces.push(run, value);
                i += run - 1;
            }
        }
        // Поток режем по габоиту, а не по кадру: в файле должно жить ровно то, что
        // рисуется. Иначе рантайму пришлось бы знать размеры кадра (w*PPU*2+8),
        // а это уже удвоение контракта между запеккой и игрой.
        const crop = new Uint8Array(bw * bh);
        for (let y = 0; y < bh; y += 1) {
            const src = (e.bbox.y0 + y) * e.w + e.bbox.x0;
            crop.set(e.q.index.subarray(src, src + bw), y * bw);
        }
        const bytes = [];
        for (let i = 0; i < crop.length; i += 1) {
            const value = crop[i];
            let run = 1;
            while (i + run < crop.length && crop[i + run] === value && run < 255) run += 1;
            bytes.push(run, value);
            i += run - 1;
        }
        const model = modelOf(e.kind);
        kinds[e.kind] = {
            pack: e.pack, source: e.file,
            // Что пекарня считало главной осью: «y» — рост (дерево), «max» — самая
            // длинная сторона (лежачее бревно, панель крыши). Ревизии без этого
            // нечем отличить «низкий пень» от «короткой крыши»: у второй высота не
            // подгоняется вовсе, и флаги сыпались на ровные места.
            fit: model.fit || "y", px: e.height,
            x0: e.bbox.x0, y0: e.bbox.y0, w: bw, h: bh,
            // смещение центра основания кадра к точке пропа, в единицах мира
            anchorX: +(-(e.bbox.x0 + bw / 2) / PX_PER_UNIT).toFixed(3),
            anchorY: 0, foot: 0, height: +e.height.toFixed(2),
            palette: e.q.pal.map(c => `#${c.map(v => v.toString(16).padStart(2, "0")).join("")}`),
            stream: Buffer.from(bytes).toString("base64"),
            faces: Buffer.from(faces).toString("base64")
        };
    }
    const body = `/**
 * js/render/propsprites.js — ПРОПЫ, запечённые из CC0-моделей (Kenney Nature Kit,
 * Quaternius «Medieval Village MegaKit», «Ultimate Nature Pack», Survival Pack).
 * Генерирует \`node tools/prop-bake.js --emit\`. Формат кадра тот же, что у героя:
 * RLE-пары (длина, индекс палитры), 0 = пусто, поток покрывает именно габоит
 * (w×h), не кадр растеризатора. Ключ «kind@N» — вариант модели из worldgen;
 * база = вариант 0, и рантайм падает на неё, если номера нет. Поля pack/source
 * говорят, откуда модель, — чтобы перепечь можно было без угадывания.
 * Не править руками.
 */
export const PROP_SPRITES = ${JSON.stringify(kinds)};
export const PROP_META = { pxPerUnit: ${PX_PER_UNIT}, pitch: ${PITCH}, yaw: ${YAW}, baked: "${new Date().toISOString().slice(0, 10)}", source: ${JSON.stringify(packSourceNotes())} };
`;
    fs.mkdirSync(path.dirname(path.resolve(EMIT)), { recursive: true });
    fs.writeFileSync(EMIT, body);
    const kb = (fs.statSync(EMIT).size / 1024).toFixed(0);
    console.log(`EMIT: ${EMIT} — ${kb} KB, ${entries.length} пропов`);
}
