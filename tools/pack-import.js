/**
 * tools/pack-import.js — импорт CC0-паков в репозиторий без мегабайт мусора.
 *
 *   node tools/pack-import.js --list --src /tmp/nature --grep tree      # что вообще есть
 *   node tools/pack-import.js --src /tmp/nature/glTF_Textured --size 64 \
 *        --out dev/character-style-lab/assets/nature \
 *        --models tree_large,tree_medium,bush_round \
 *        --note "Quaternius, Ultimate Nature Pack (CC0)"
 *   node tools/pack-import.js --src /tmp/kay/gltf --out … --models all --grep rock
 *
 * Зачем: песочница не имеет выхода в Dropbox/itch.io/Google Drive (исходящий
 * трафик закрыт кроме github/npm/pypi), а коннектор облака отдаёт файл только
 * текстом внутри ответа — пачку архивов так не перенести. Поэтому паки приходят
 * либо GitHub-зеркалом (sparse-клон каталога с gltf), либо руками владельца.
 * Дальше важны два факта:
 *   • в GitHub файл > 25 МБ через веб-морду не грузится, > 100 МБ не грузится
 *     никак — «огромный файл в репозиторий» недоступен и мне, и владельцу;
 *   • для запекки спрайта нужна только baseColor-текстура, и та — размером с
 *     проп, а не 2048². Проп в игре 40–60 пикселей, поэтому 64×64 хватает.
 * Скрипт берёт из пака перечисленные моделéй (или все), кладёт их в OUT плоско
 * (`.gltf` + `.bin` + текстура по имени файла), URI внутри json переписывает на
 * базовые имена и урезает baseColor усреднением блоков. Normal/ORM не
 * копируются: растеризатор (tools/raster3d.js) их не читает, а весят они больше
 * всего. `.glb` разбирается на те же три части — отдельного GLB-записатора в
 * проекте нет и не надо. На выходе — каталог, который можно закоммитить.
 */
import fs from "node:fs";
import path from "node:path";
import { readGlb } from "./gltf-rig.js";
import { loadPngFile, decodePng } from "./png-decode.js";
import { ShimCanvas, encodePNG } from "./canvas-shim.js";

const argv = process.argv.slice(2);
const flag = (name, dflt = null) => {
    const i = argv.indexOf(`--${name}`);
    if (i < 0) return dflt;
    const v = argv[i + 1];
    return v === undefined || v.startsWith("--") ? true : v;
};

const SRC = path.resolve(String(flag("src", "")));
const OUT = String(flag("out", ""));
const SIZE = Number(flag("size", 64));
const GREP = String(flag("grep", "")).toLowerCase();
const LIST = !!flag("list", false);
const DRY = !!flag("dry-run", false);
const MODELS_RAW = String(flag("models", "all"));
const NOTE = String(flag("note", ""));
if (!SRC || (!LIST && !OUT)) {
    console.error("нужны --src и --out (или --list для осмотра пака)");
    process.exit(2);
}
if (!fs.existsSync(SRC)) { console.error(`нет каталога ${SRC}`); process.exit(2); }

/** Все gltf/glb в дереве — паки складывают моделéй в 2–4 уровня подкаталогов. */
function walk(dir, depth = 0, out = []) {
    if (depth > 6) return out;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full, depth + 1, out);
        else if (/\.gltf$|\.glb$/i.test(e.name)) out.push(full);
    }
    return out;
}

const found = walk(SRC).filter(f => !GREP || path.basename(f).toLowerCase().includes(GREP));
if (LIST) {
    console.log(`PAK-LIST: ${found.length} моделéй в ${SRC}` + (GREP ? ` (фильтр «${GREP}»)` : ""));
    for (const f of found.slice(0, 400)) {
        const kb = fs.statSync(f).size / 1024;
        console.log(`  ${path.relative(SRC, f).padEnd(58)} ${kb.toFixed(0).padStart(7)} КБ`);
    }
    if (found.length > 400) console.log(`  …ещё ${found.length - 400}`);
    process.exit(0);
}

const wanted = MODELS_RAW === "all" || MODELS_RAW === ""
    ? found
    : MODELS_RAW.split(",").map(s => s.trim()).filter(Boolean)
        .map(name => found.find(f => path.basename(f).replace(/\.(gltf|glb)$/i, "") === name)
            || found.find(f => path.basename(f).replace(/\.(gltf|glb)$/i, "").toLowerCase() === name.toLowerCase()))
        .filter(Boolean);
if (!wanted.length) {
    console.error("ни одна моделéй не выбрана — сначала `--list`, чтобы увидеть имена");
    process.exit(2);
}
const skipped = found.length - wanted.length;
if (!DRY) fs.mkdirSync(OUT, { recursive: true });

/** baseColor-текстуры, на которые ссылается материал (без normal/ORM). */
function baseColorImages(json) {
    const out = new Set();
    for (const mat of json.materials || []) {
        const idx = mat.pbrMetallicRoughness?.baseColorTexture?.index;
        if (idx === undefined) continue;
        const src = json.textures?.[idx]?.source;
        if (src !== undefined) out.add(src);
    }
    return [...out];
}

/** Понизить усреднением блоков: nearest-сэмплинг оставил бы «дырки» на 64px. */
function shrink(img, dst) {
    const sx = Math.max(1, Math.floor(img.width / SIZE));
    const sy = Math.max(1, Math.floor(img.height / SIZE));
    const w = Math.max(1, Math.round(img.width / sx)), h = Math.max(1, Math.round(img.height / sy));
    const cv = new ShimCanvas(w, h);
    for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
            let r = 0, g = 0, b = 0, a = 0, n = 0;
            for (let j = 0; j < sy; j += 1) {
                for (let i = 0; i < sx; i += 1) {
                    const px = Math.min(img.width - 1, x * sx + i), py = Math.min(img.height - 1, y * sy + j);
                    const o = (py * img.width + px) * 4;
                    r += img.data[o]; g += img.data[o + 1]; b += img.data[o + 2]; a += img.data[o + 3]; n += 1;
                }
            }
            const o = (y * w + x) * 4;
            cv.data[o] = r / n; cv.data[o + 1] = g / n; cv.data[o + 2] = b / n; cv.data[o + 3] = a / n;
        }
    }
    if (!DRY) fs.writeFileSync(dst, encodePNG(cv, [0, 0, 0]));
    return { from: `${img.width}×${img.height}`, to: `${w}×${h}`, bytes: SIZE ? fs.statSync(dst).size : w * h * 4 };
}

/**
 * Одна текстула → файл в OUT. Возвращает имя, на которое надо переписать uri.
 * Буфер приходит либо из соседнего файла (gltf), либо из чанка (.glb);
 * не-PNG (JPEG в старых паках) копируем как есть — наш декодер его не читает,
 * но и терять картинку пекарня не обязана: она покрасит фактором.
 */
function emitImage(stem, bytes, fromFile) {
    const dst = path.join(OUT, stem);
    let img = null;
    try { img = fromFile ? loadPngFile(fromFile) : decodePng(bytes); } catch { img = null; }
    if (!img) {
        if (fromFile && !DRY) fs.copyFileSync(fromFile, dst);
        else if (!DRY) fs.writeFileSync(dst, bytes);
        console.log(`   ${stem}: не PNG → скопирован как есть (${(bytes ? bytes.length : fs.statSync(fromFile).size) / 1024 | 0} КБ)`);
        return { stem, bytes: 0, note: "не-PNG" };
    }
    const res = shrink(img, dst);
    console.log(`   ${stem}: ${res.from} → ${res.to} (${(res.bytes / 1024).toFixed(0)} КБ)`);
    // stem возвращаем обязательно: без него вызывающий пишет images[] без uri,
    // и gltf теряет ссылку на текстуру молча (пекарня красит фактором).
    return { ...res, stem };
}

let copied = 0, textureBytes = 0, modelBytes = 0;
const texCache = new Map();          // паки делят атлас на десятки моделéй
for (const file of wanted) {
    const name = path.basename(file).replace(/\.(gltf|glb)$/i, "");
    const gltf = /glb$/i.test(path.extname(file));
    let json, bin = null;
    if (gltf) {
        const rig = readGlb(file);
        json = rig.json; bin = rig.bin;
    } else {
        json = JSON.parse(fs.readFileSync(file, "utf8"));
        const uri = json.buffers?.[0]?.uri;
        const binFile = uri ? path.join(path.dirname(file), decodeURIComponent(uri)) : null;
        if (binFile && fs.existsSync(binFile)) bin = fs.readFileSync(binFile);
    }
    if (!json?.meshes?.length) { console.log(`   ${name}: нет мешей — пропуск`); continue; }

    // Буфер пишем всегда рядом с json и под одним именем: каталог плоский.
    if (bin) {
        const binName = `${name}.bin`;
        if (!DRY) fs.writeFileSync(path.join(OUT, binName), bin);
        modelBytes += bin.length;
        // byteLength обязателен по спецификации — не «лишнее», а требование.
        json.buffers = [{ uri: binName, byteLength: bin.length }];
    }
    // Изображения: у gltf это соседние файлы, у glb — чанки bin. Наружу — только
    // baseColor; нормаль и ORM растеризатору не нужны (см. шапку файла).
    const keep = new Map();
    for (const src of baseColorImages(json)) {
        const im = json.images?.[src];
        if (!im) continue;
        const rawStem = im.uri ? path.basename(decodeURIComponent(im.uri)) : `${name}_tex${src}.png`;
        const stem = /\.(png|jpg|jpeg)$/i.test(rawStem) ? rawStem.replace(/\.jpe?g$/i, ".png") : `${rawStem}.png`;
        const fromFile = im.uri && !gltf ? path.join(path.dirname(file), decodeURIComponent(im.uri)) : null;
        if (/(normal|roughness|metallic|orm|ao)\.png$/i.test(rawStem)) continue;
        let done = texCache.get(stem);
        if (!done) {
            const bytes = im.bufferView !== undefined && bin
                ? bin.subarray(json.bufferViews[im.bufferView].byteOffset || 0,
                    (json.bufferViews[im.bufferView].byteOffset || 0) + json.bufferViews[im.bufferView].byteLength)
                : null;
            done = emitImage(stem, bytes, fromFile && fs.existsSync(fromFile) ? fromFile : null);
            texCache.set(stem, done);
            textureBytes += done.bytes || 0;
        }
        keep.set(src, done.stem);
    }
    // Списки пересобираем целиком: images/textures/materials держат индексы
    // друг на друга, а «дырка» в середине читаётся как испорченный пак.
    const oldSrcToImage = new Map();
    const images = [];
    for (const [oldSrc, stem] of [...keep.entries()].sort((a, b) => a[0] - b[0])) {
        oldSrcToImage.set(oldSrc, images.length);
        images.push({ uri: stem, mimeType: "image/png" });
    }
    const textures = [];
    for (const tex of json.textures || []) {
        const img = tex.source === undefined ? undefined : oldSrcToImage.get(tex.source);
        if (img === undefined) continue;
        textures.push({ ...(tex.sampler === undefined ? {} : { sampler: tex.sampler }), source: img });
    }
    // Индекс старого texture → новый: идём по исходному порядку, как в json.
    const remap = new Map();
    (json.textures || []).forEach((tex, i) => {
        const t = tex.source === undefined ? undefined : oldSrcToImage.get(tex.source);
        if (t !== undefined) remap.set(i, textures.findIndex(x => x.source === t));
    });
    for (const mat of json.materials || []) {
        const t = mat.pbrMetallicRoughness?.baseColorTexture;
        if (!t) continue;
        const next = remap.get(t.index);
        if (next === undefined) delete mat.pbrMetallicRoughness.baseColorTexture;
        else t.index = next;
    }
    if (images.length) json.images = images; else delete json.images;
    if (textures.length) json.textures = textures; else delete json.textures;
    if (!DRY) fs.writeFileSync(path.join(OUT, `${name}.gltf`), `${JSON.stringify(json)}\n`);
    modelBytes += JSON.stringify(json).length;
    copied += 1;
    console.log(`  ${name}: ${gltf ? "glb → gltf+bin" : "gltf"} · текстур ${keep.size}`);
}

if (NOTE && !DRY) {
    fs.writeFileSync(path.join(OUT, "README.md"), `# ${path.basename(OUT)} — импорт из пака\n\n`
        + `Источник: ${NOTE}\n\n`
        + `Скопировано \`node tools/pack-import.js\`: ${copied} моделéй, текстуры урезаны `
        + `до ${SIZE}×${SIZE} (baseColor; normal/ORM не нужны растеризатору).\n\n`
        + `Формат: \`.gltf\` + \`.bin\` — и \`.glb\` из пака разбирается на эти же три части, `
        + `отдельного GLB-записатора в проекте нет. \`tools/gltf-rig.js#readGltf\` читает `
        + `его как есть, каталог плоский (uri = имя файла).\n`);
    fs.writeFileSync(path.join(OUT, "LICENSE-CC0.txt"),
        "Creative Commons CC0 1.0 Universal (Public Domain Dedication).\n\n"
        + `${NOTE}\n\nПолный текст: https://creativecommons.org/publicdomain/zero/1.0/legalcode\n`);
}

const total = modelBytes + textureBytes;
console.log(`IMPORT${DRY ? " (dry-run)" : ""}: ${copied} из ${found.length} моделéй → ${OUT}`
    + ` · модели ${(modelBytes / 1048576).toFixed(2)} МБ, текстуры ${(textureBytes / 1048576).toFixed(2)} МБ`);
if (skipped > 0) console.log(`   пропущено фильтром: ${skipped}`);
if (total > 6 * 1048576) console.log("   ⚠ больше 6 МБ — в GitHub такие ассеты класть не стоит, оставьте их внешними");
