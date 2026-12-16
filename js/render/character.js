/**
 * render — procedural character sprite.
 *
 * Drawn from primitives so appearance (gear, hair, skin) is data, not an
 * atlas: the same function draws settlers, travellers and raiders by swapping
 * the palette and the gear flags in `look`.
 *
 * THE CONTRACT LIVES IN charspec.js. There are no magic numbers in here — if
 * you want to change a proportion, a colour or the length of a stride, edit
 * the spec. This file only knows how to paint what the spec describes.
 *
 * Style target: an ink-cut travelling figure — small head, heavy shoulders, pinched
 * waist, big hands and boots, three tone bands with a warm rim, and a contour
 * that exists only on the shadow side. Locomotion is distance driven (see
 * entities/player.js) and carries weight: the pelvis swings over the
 * supporting leg, the shoulders counter-rotate, the belt flap trails behind.
 *
 * Body frame: origin between the feet, on the ground; up is negative Y.
 */
import { drawHead } from "./head.js";
import { torchFlame, paintTorchFlame } from "./torch.js";
import { SUN, castShadow } from "./tilesart.js";
import { heroSprite, heroHandAnchor } from "./hero3d.js";
import { ITEMS } from "../sandbox/items.js";
import { BODY, GEAR, TONE, PALETTE, READ, SHADOW, WADE, GAIT, ACTION, ATTACH, SEX, sexOf, fallPose, clamp01, easeInOutSine, q, shadeHex } from "./charspec.js";

export const DEFAULT_LOOK = {
    gender: "male", coat: "#446d68",
    skin: "#e0b594",
    hair: "#302b29",
    shirt: "#899383",
    vest: "#41524e",
    pants: "#48473e",
    accent: "#c9a063",       // one accent per figure — sash, flap, trim
    cloak: null,
    hairStyle: "short",
    stubble: true,
    satchel: true,
    shoulders: false,         // gear as silhouette
    bracers: false,
    bootCuff: false,
    beltFlap: false
};

/**
 * Tone band of a base colour: band(c, "lit" | "base" | "dark" | "deep").
 * Сам сдвиг тона переехал в charspec.shadeHex: оттуда же его берёт запекка
 * спрайтов, чтобы «светлая сторона» у героя и у поселенца была одним числом.
 */
/**
 * Что дальняя рука обязана показать поверх корпуса: предметы со светом. Факел,
 * спрятанный за телом, превращает ночь в слепое пятно, и «факел виден всегда»
 * из charspec важнее честной окклюзии. Список берётся из тегов ITEMS, а не из
 * догадок: добавишь источник света в items.js — он окажется здесь сам.
 */
export const LIGHT_ITEMS = new Set(
    Object.entries(ITEMS).filter(([, it]) => it.tags && it.tags.includes("light")).map(([id]) => id)
);
/** Во сколько раз предмет меньше векторного у спрайтового героя: пальцы там короче. */
export const SPRITE_ITEM_SCALE = 0.92;

/**
 * Рисовать ли предмет дальней руки ПЕРЕД спрайтом. По умолчанию нет: в профиль
 * рука уходит за корпус, и клинок поверх груди читается наклейкой. Исключения —
 * еда у рта и всё, что светит (см. LIGHT_ITEMS).
 */
export function farItemInFront(p, farHand, tool) {
    return p.eatingHand === farHand || (!!tool && LIGHT_ITEMS.has(tool));
}

const band = (hex, name) => shadeHex(hex, TONE[name]);

/* --- primitives ---------------------------------------------------------
 * Everything lands on the pixel grid. The contour is SELECTIVE: an edge is
 * outlined only when it faces away from the sun (right / down), which is what
 * separates a stylised object from a sticker.
 */

function outlineEdges(ctx, pts, mode) {
    let cx = 0, cy = 0;
    for (const p of pts) { cx += p[0]; cy += p[1]; }
    cx /= pts.length; cy /= pts.length;
    ctx.strokeStyle = PALETTE.outline;
    ctx.lineWidth = PALETTE.outlineW;
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
        // Outward direction of this edge, from the shape's centre.
        const ox = mx - cx, oy = my - cy;
        const len = Math.hypot(ox, oy) || 1;
        if (mode === "all" || ox / len > 0.25 || oy / len > 0.3) {   // away from the sun
            ctx.beginPath();
            ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
            ctx.stroke();
        }
    }
}

function poly(ctx, pts, fill, contour = true) {
    const mode = contour === "all" ? "all" : "lit";
    const p = pts.map(([x, y]) => [q(x), q(y)]);
    ctx.beginPath();
    ctx.moveTo(p[0][0], p[0][1]);
    for (let i = 1; i < p.length; i++) ctx.lineTo(p[i][0], p[i][1]);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    if (contour) outlineEdges(ctx, p, mode);
}

const boxPts = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];

function rect(ctx, x, y, w, h, fill, contour = true) {
    poly(ctx, boxPts(x, y, w, h), fill, contour);
}

/** A tapered quad between two joints — thigh, shin, upper arm, forearm. */
function limb(ctx, x0, y0, x1, y1, w0, w1, fill, contour = true) {
    const dx = x1 - x0, dy = y1 - y0;
    const len = Math.hypot(dx, dy) || 0.001;
    const nx = -dy / len, ny = dx / len;
    poly(ctx, [
        [x0 + nx * w0 / 2, y0 + ny * w0 / 2],
        [x1 + nx * w1 / 2, y1 + ny * w1 / 2],
        [x1 - nx * w1 / 2, y1 - ny * w1 / 2],
        [x0 - nx * w0 / 2, y0 - ny * w0 / 2]
    ], fill, contour);
}

/* --- body profile: rows of (y, halfWidth) ------------------------------- */


/**
 * Two-bone IK: given hip and ankle, where is the knee?
 * The old code faked a lift by SHORTENING the leg, which read as a telescope.
 * A real knee keeps both bones at full length and folds between them.
 */
function knee(hx, hy, ax, ay, bendDir) {
    const l1 = BODY.thigh, l2 = BODY.shin;
    let dx = ax - hx, dy = ay - hy;
    let d = Math.hypot(dx, dy) || 0.001;
    const maxD = l1 + l2 - 0.08;
    if (d > maxD) { dx *= maxD / d; dy *= maxD / d; d = maxD; }
    const a = (d * d + l1 * l1 - l2 * l2) / (2 * d);
    const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
    const ux = dx / d, uy = dy / d;
    return { x: hx + ux * a + uy * h * bendDir, y: hy + uy * a - ux * h * bendDir };
}

/**
 * The pose, as pure numbers. Separated from the painting so the walk can be
 * unit tested — this is where the left/right mirror bug lived.
 */
export function posture(p) {
    if (p.fallTimer > 0) p = { ...p, gait: 0, runBlend: 0, ax: 0, ay: 0, leanAX: 0, leanAY: 0, actionTimer: 0 };
    const dir = p.dir || "down";
    const phase = (p.phase != null ? p.phase : p.anim) || 0;
    const gaitRaw = clamp01(p.gait != null ? p.gait : (p.moving ? 1 : 0));
    const g = easeInOutSine(gaitRaw);                 // the one easing
    const run = clamp01(p.runBlend != null ? p.runBlend : 0);
    const idle = p.idleTime || 0;

    const side = dir === "left" ? -1 : 1;
    const back = dir === "up";
    const sideView = dir === "left" || dir === "right";

    // Distance-driven cadence; bound the visual swing by anatomical reach.
    const strideU = (GAIT.strideWalk + (GAIT.strideRun - GAIT.strideWalk) * run) / GAIT.pxPerUnit;
    // Cadence may slow without overextending the legs or pumping the head.
    const amp = Math.min(3.5, strideU / 4);
    const liftAmp = GAIT.liftWalk + (GAIT.liftRun - GAIT.liftWalk) * run;
    const bobAmp = GAIT.bobWalk + (GAIT.bobRun - GAIT.bobWalk) * run;

    // `side` mirrors the whole gait: +1 facing right, -1 facing left. Without
    // it the feet swung backwards when the hero walked left.
    const swingN = side * Math.sin(phase) * amp * g;           // near leg, forward+
    const swingF = side * Math.sin(phase + Math.PI) * amp * g; // far leg, antiphase
    const fallen = fallPose(p).amount;
    const liftN = Math.max(0, Math.cos(phase)) * liftAmp * g + fallen * 3.5;
    const liftF = Math.max(0, Math.cos(phase + Math.PI)) * liftAmp * g + fallen * 1.4;

    // Hips are HIGH when the legs pass under the body, LOW on contact, with an
    // extra dip the instant the heel lands.
    const breath = Math.sin(idle * GAIT.breathHz * Math.PI * 2) * GAIT.breathAmp;
    const strike = Math.pow(Math.max(0, -Math.cos(phase * 2)), 3) * GAIT.heelStrike * g;
    let bob = (Math.abs(Math.cos(phase)) - 0.5) * bobAmp * g - strike + breath * (1 - g);

    // Weight: the pelvis slides over the supporting leg, shoulders counter it.
    const sway = sideView ? 0 : -Math.cos(phase) * GAIT.hipSway * g;
    const counter = -sway * GAIT.shoulderCounter;
    // Cloth trails the pelvis — which no longer moves sideways, so this is
    // zero by construction. Kept as one expression, not scattered magic.
    const flagX = sideView
        ? 0
        : -Math.cos(phase - GAIT.clothLagPhase) * GAIT.hipSway * g;

    // Travel lean (steady) + acceleration lean (transient). On the side view
    // both are horizontal; head-on, acceleration shows as the body rising
    // onto the toes instead, because a sideways offset would read as a wiggle.
    // How much of the acceleration points the way the hero faces: positive
    // while starting off, negative while braking.
    const fmag = Math.hypot(p.faceX || 0, p.faceY || 0) || 1;
    const accAlong = ((p.leanAX ?? p.ax ?? 0) * (p.faceX || 0) + (p.leanAY ?? p.ay ?? 0) * (p.faceY || 0)) / fmag;
    const accK = Math.max(-1, Math.min(1, accAlong / GAIT.accelRef));
    const lean = (sideView ? side * GAIT.leanRun * run * g : 0)
               + (sideView ? side * GAIT.leanAccel * accK : 0);
    const accLift = sideView ? 0 : -GAIT.leanAccel * 0.45 * accK;
    const squash = -GAIT.squash * Math.cos(phase * 2) * g;     // ±3% on contact
    const stance = sideView ? side * BODY.idleStance * (1 - g) : 0;

    // Action swing: wind-up then strike, both on the same eased curve.
    const act = p.actionTimer > 0 ? clamp01(1 - p.actionTimer / 0.35) : 0;
    const swing = act > 0
        ? (act < ACTION.windUp
            ? easeInOutSine(act / ACTION.windUp) * ACTION.windAmp
            : Math.sin(((act - ACTION.windUp) / (1 - ACTION.windUp)) * Math.PI) * ACTION.strikeAmp)
        : 0;

    bob += accLift - fallPose(p).crouch;                       // head-on: push off / settle back
    // Keep each ankle planted without stretching the shin beyond its IK
    // reach. Previously only the knee target was clamped: the boot was not.
    const reach = BODY.thigh + BODY.shin - 0.08;
    for (const [travel, lift] of [[sideView ? swingN + stance : 0, liftN], [sideView ? swingF - stance : 0, liftF]]) {
        const vertical = Math.sqrt(Math.max(0, reach * reach - travel * travel));
        bob = Math.min(bob, BODY.hipY - BODY.ankleY + lift + vertical);
    }
    return { dir, phase, g, run, idle, side, back, sideView, amp,
        swingN, swingF, liftN, liftF, bob, sway, counter, flagX,
        lean, squash, stance, swing };
}

/** Anatomical hands. RIGHT is screen-left head-on, screen-right from behind;
 * near in right profile, far in left profile. Never swaps hands for visibility. */
export function armRig(p, pose = posture(p)) {
    const { sideView, side, back, bob, counter, lean, swingN, swingF, swing, g, idle } = pose;
    const make = (x, reach, lift) => {
        const sx = x + counter + lean, sy = BODY.armY - bob;
        const ex = sx + reach, ey = sy + BODY.armLen - Math.abs(reach) * 0.25 - lift;
        return { sx, sy, ex, ey, mx: (sx + ex) / 2 + reach * 0.1, my: (sy + ey) / 2 };
    };
    // Плечевой пояс вместе с руками: если у́же только стан, а локти на месте,
    // получается не женская фигура, а «человек с оторванными плечами».
    const ax = (BODY.shoulderW / 2 + BODY.armW / 2) * sexOf(p.look).arm;
    const behind = p.dir === "left" || back;
    const rest = Math.sin(idle * 1.3) * 0.45 * (1 - g);
    const rs = p.actionHand === "left" ? 0 : swing, ls = p.actionHand === "left" ? swing : 0;
    const lr = p.leftTool ? GAIT.armRatioTool : GAIT.armRatio;
    const right = sideView
        ? make(behind ? -BODY.farArmX * side : BODY.nearArmX * side,
            -(behind ? swingF : swingN) * GAIT.armRatioTool + side * rs * 2.2 + rest, Math.max(0, rs) * 1.5)
        : make(back ? ax : -ax, rest, (back ? 1 : -1) * swingN * GAIT.armRatioTool - rs * 2.2);
    const left = sideView
        ? make(behind ? BODY.nearArmX * side : -BODY.farArmX * side,
            -(behind ? swingN : swingF) * lr + side * ls * 2.2 - rest, Math.max(0, ls) * 1.5)
        : make(back ? -ax : ax, -rest, (back ? -1 : 1) * swingN * lr - ls * 2.2);
    // A held far-hand item is carried ahead of the torso in profile, not
    // buried inside it. This changes reach, NEVER anatomical assignment.
    if (sideView) for (const hand of ["left", "right"]) {
        const held = p[hand + "Tool"] || (hand === "right" ? p.tool : null);
        if (held) { const a = hand === "left" ? left : right;
            a.ex += side * (hand === (behind ? "right" : "left") ? 6 : 4);
            a.ey -= 1.8; a.mx = (a.sx + a.ex) / 2; a.my = (a.sy + a.ey) / 2;
        }
    }
    // Eating has a real occupied hand at the mouth; the other item stays held.
    if (p.eatingHand) {
        const a = p.eatingHand === "left" ? left : right;
        a.ex = sideView ? side * 5 : (p.eatingHand === "right" ? -2 : 2);
        a.ey = BODY.headY + 6 - bob;
        a.mx = (a.sx + a.ex) / 2 + (p.eatingHand === "right" ? -3 : 3); a.my = (a.sy + a.ey) / 2 + 5;
    }
    // A free hand braces the fall; held items remain in their anatomical hand.
    const brace = fallPose(p).amount;
    left.ex += side * brace * 3; left.ey -= brace * 3;
    left.mx = (left.sx + left.ex) / 2; left.my = (left.sy + left.ey) / 2 - brace;
    return { right, left, behind };
}

function heldToolAngle(dir, side, swing, hand = "right") {
    const anatomical = hand === "left" ? -1 : 1;
    const lean = dir === "up" ? .65 * anatomical : dir === "down" ? -.65 * anatomical : side * .8;
    return lean - side * swing * 1.9;
}

/** Shared attachment for sprite and light map, relative to the foot line. */
export function toolAttachment(p, hand = "right") {
    const pose = posture(p), rig = armRig(p, pose);
    const dir = p.dir || "down";
    const angle = heldToolAngle(dir, pose.side, p.actionHand && p.actionHand !== hand ? 0 : pose.swing, hand);
    // Спрайтовый герой: кисть уже известна из 3D-рига, и она не совпадает с нашей
    // векторной рукой. Свет факела и предмет обязаны идти за кадром запекки, иначе
    // огненная точка живёт своей жизнью на полшага от ладони.
    const baked = heroHandAnchor(p, hand, {
        angle,
        behind: hand === "right" ? rig.behind : !rig.behind
    });
    const gx = baked ? baked.x : rig[hand].ex;
    const gy = baked ? baked.y : rig[hand].ey + BODY.handH / 2 - 0.5;
    const narrow = pose.sideView ? 1 - GAIT.slantNarrow * Math.abs(p.slant || 0) : 1;
    const flame = torchFlame(p.idleTime || 0, p.torchWind || 0, p.gait || 0);
    const localX = flame.x * (dir === "left" ? -1 : 1);
    let x = (gx + localX * Math.cos(angle) - flame.y * Math.sin(angle)) * narrow;
    let y = gy + localX * Math.sin(angle) + flame.y * Math.cos(angle);
    if (p.fallTimer > 0) {
        const f = fallPose(p), a = f.angle, xx = x;
        x = xx * Math.cos(a) - y * Math.sin(a);
        y = xx * Math.sin(a) + y * Math.cos(a) + f.y;
    }
    return { x, y, intensity: flame.intensity, gripX: gx, gripY: gy, angle, behind: baked ? baked.behind : (hand === "right" ? rig.behind : !rig.behind) };
}

/**
 * @param {CanvasRenderingContext2D} ctx translated to the character's feet
 * @param {object} p { dir, phase|anim, gait|moving, runBlend, look,
 *                     actionTimer, tool, idleTime }
 */
export function drawCharacter(ctx, p) {
    const fall = fallPose(p);
    if (!(p.fallTimer > 0)) { paintCharacter(ctx, p); return; }
    ctx.save();
    // Contact shadow stays on the ground; never rotate it with the body.
    ctx.fillStyle = "rgba(12,16,17,0.22)"; ctx.beginPath();
    ctx.ellipse(Math.sin(fall.angle) * 10, 1, 7 + fall.amount * 10, 2.5, 0, 0, Math.PI * 2); ctx.fill();
    ctx.translate(0, fall.y); ctx.rotate(fall.angle);
    paintCharacter(ctx, { ...p, _noShadow: true });
    ctx.restore();
}
function paintCharacter(ctx, p) {
    ctx.save();
    // A diagonal is drawn as the side view, turned: the body narrows a little
    // and the head leads the travel direction. Cheap, and it stops diagonal
    // movement from looking like the hero is sliding on rails.
    const slant = Math.max(-1, Math.min(1, p.slant || 0));
    const turning = slant !== 0 && (p.dir === "left" || p.dir === "right");
    if (turning) {
        ctx.save();
        ctx.scale(1 - GAIT.slantNarrow * Math.abs(slant), 1);
    }
    const look = Object.assign({}, DEFAULT_LOOK, p.look || {});
    const { phase, g, side, back, sideView,
        swingN, swingF, liftN, liftF, bob, sway, counter, flagX,
        lean, squash, stance, swing } = posture(p);
    const dir = p.dir || "down";
    const idle = p.idleTime || 0;

    const skin = look.skin, shirt = look.coat || look.shirt, pants = look.pants;
    const leather = PALETTE.leather;

    /* ---- contact shadow, under the FEET, not under the sprite ---------- */
    const hipY = BODY.hipY - bob;
    const legSpread = BODY.legW / 2 + BODY.legGap / 2;
    const footNX = sideView ? swingN + stance : legSpread + sway;
    const footFX = sideView ? -0.9 * side + swingF - stance : -legSpread + sway;
    const centroid = (footNX + footFX) / 2;
    const shrink = 1 - SHADOW.liftShrink * Math.max(0, bob);
    // Cast shadow: the hero is lit by the same sun and the same campfire as
    // every prop around him, so he throws the same kind of shadow. The CORE
    // below still sits strictly under the feet — that is what keeps him
    // planted while the cast part stretches away from the light.
    if (!p._noShadow) {
    ctx.save();
    // In the shallows the water takes the shadow; drawing one under a boot
    // that is underwater reads as a hole in the lake.
    if (!p.wading) {
        castShadow(ctx, SHADOW.coreRX * shrink, SHADOW.coreRY * shrink, 0.9,
                   SHADOW.castHeight, idle);
    }
    ctx.restore();
    // Halo: leans with the sun like every other shadow in the world.
    const sunLean = Math.min(1, SUN.alpha * SUN.len / 1.2);
    const lx = SUN.dx * SHADOW.sunLean * sunLean;
    const ly = SUN.dy * SHADOW.sunLean * sunLean * 0.5;
    const stretch = 1 + SHADOW.sunStretch * sunLean;
    ctx.fillStyle = `rgba(10,9,8,${SHADOW.haloA})`;
    ctx.beginPath();
    ctx.ellipse(centroid + lx, ly, SHADOW.haloRX * shrink * stretch,
                SHADOW.haloRY * shrink, Math.atan2(ly, lx) * 0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = `rgba(10,9,8,${SHADOW.coreA})`;
    ctx.beginPath();
    ctx.ellipse(centroid, 0, SHADOW.coreRX * shrink, SHADOW.coreRY * shrink, 0, 0, Math.PI * 2);
    ctx.fill();

    }
    /* ---- запечённый герой: форма из 3D-рига, а не из примитивов ------- */
    const sprite = heroSprite(p, look);
    if (sprite) {
        const rig = armRig(p);
        const held = { right: p.rightTool === undefined ? p.tool : p.rightTool, left: p.leftTool || null };
        const paintItem = (hand, far) => {
            const tool = held[hand];
            if (!tool) return;
            const anchor = heroHandAnchor(p, hand, {
                angle: heldToolAngle(dir, side, !p.actionHand || p.actionHand === hand ? swing : 0, hand),
                behind: far,
                // Инструмент идёт за кистью из кадра; еда и свет — нет: у них свой
                // сценарий (еда у рта, факел поднятым), завязанный на векторный замах.
                follow: !!tool && !LIGHT_ITEMS.has(tool) && tool !== "bundle" && p.eatingHand !== hand
            });
            if (!anchor) return;
            // Предмет держат пальцы, а не запястье: у спрайтового героя кисть
            // занимает несколько пикселей, и векторный клинок в полный размер
            // выглядит наклейкой поверх руки. Чуть уменьшаем — так он выходит из
            // кулака, а не лежит поперёк предплечья.
            ctx.save();
            ctx.translate(anchor.gripX, anchor.gripY);
            ctx.scale(SPRITE_ITEM_SCALE, SPRITE_ITEM_SCALE);
            ctx.translate(-anchor.gripX, -anchor.gripY);
            drawHeldToolAt(ctx, tool, dir, side, anchor, p, hand);
            ctx.restore();
            // …и сразу возвращаем на место кулак. Предмет рисуется поверх
            // спрайта, поэтому без этого куска он выглядит наклеенным на
            // тыльную сторону ладони — глаз это замечает мгновенно.
            const grip = (sprite.grip && !far) ? sprite.grip(hand) : null;
            // `far` — предмет нарисован ДО спрайта, то есть тело его перекроет
            // целиком: возвращать под него кисть нечего, только работа лишняя.
            if (grip) {
                ctx.imageSmoothingEnabled = false;             // пиксели, не размытие
                // Тот же лист, что и для тела (включая тонировку) и то же свёрнутое
                // разрешение: иначе кулак и рука сошлись бы на пиксель разъехавшимися
                // сетками — на телефоне это выглядит как оторванный рукав.
                ctx.drawImage(fit.canvas,
                              Math.round(grip.sx * fit.kx), Math.round(grip.sy * fit.ky),
                              Math.max(1, Math.round(grip.sw * fit.kx)), Math.max(1, Math.round(grip.sh * fit.ky)),
                              grip.dx, grip.dy, grip.dw, grip.dh);
                ctx.imageSmoothingEnabled = true;
            }
        };
        // Порядок «предмет ↔ тело» берётся из кадра. У запекки есть буфер
        // глубины, поэтому она знает, какая кисть в этом кадре ушла за корпус, а
        // какая осталась спереди; `rig.behind` (векторная имитация ракурса) знал
        // только направление взгляда — отсюда и жалоба «спереди предмет за
        // спиной, сзади вылезает». Еда у рта и свет — как всегда, спереди:
        // иначе факел гаснет в каждом втором кадре (см. farItemInFront).
        const farHand = rig.behind ? "right" : "left";
        const hiddenHand = (hand) => {
            if (farItemInFront(p, hand, held[hand])) return false;
            const baked = sprite.hidden ? sprite.hidden(hand) : null;
            if (baked !== null && baked !== undefined) return baked;
            return hand === farHand;                           // векторный герой / нет данных
        };
        const behind = { right: hiddenHand("right"), left: hiddenHand("left") };
        // Тонировка погоды считается ДО спрайта: патч кулака рисуется внутри
        // paintItem, и он обязан видеть тот же слой, что и тело.
        const tint = heroWeatherTint(p);
        const toned = tint ? tintedSheet(sprite.canvas, tint, sprite.pixels, sprite.wet) : sprite.canvas;
        // Rim нужен ОБОИМ путям: направленный свет/WebGL лепит грани, но не
        // отделяет тёмный силуэт от такой же тёмной земли. Раньше live-кадр
        // исключали из-за общего канваса без ревизии — и ночью живой герой
        // оставался чёрным, тогда как лист получал лунный контур. Теперь живой
        // кадр несёт `__rev` (геометрия+поза+свет), поэтому кэши rim и fitSheet
        // честно пересобираются при смене любого из них.
        const rimmed = p.moonRim > 0.002 ? moonRimSheet(toned, p.moonRim) : toned;
        const fit = fitSheet(ctx, rimmed, sprite.w, sprite.h);
        for (const hand of ["right", "left"]) if (behind[hand]) paintItem(hand, true);
        ctx.imageSmoothingEnabled = false;         // спрайт 1:1, интерполяция тут = каша
        ctx.drawImage(fit.canvas, sprite.x, sprite.y, fit.w, fit.h);
        ctx.imageSmoothingEnabled = true;
        for (const hand of ["right", "left"]) if (!behind[hand]) paintItem(hand, false);
        if (p.wading) paintWaterline(ctx, idle);
        if (turning) ctx.restore();
        ctx.restore();
        return;
    }

    /* ---- legs ---------------------------------------------------------- */
    const drawLeg = (hipX, footX, lift, far, bendDir) => {
        const hx = hipX + sway;
        const ax = hx + footX, ay = BODY.ankleY - lift;
        const kn = knee(hx, hipY, ax, ay, bendDir);
        const cloth = far ? shadeHex(pants, PALETTE.pantsFar) : band(pants, "base");
        limb(ctx, hx, hipY, kn.x, kn.y, BODY.legW, BODY.legW * 0.92, cloth);
        limb(ctx, kn.x, kn.y, ax, ay, BODY.legW * 0.92, BODY.legW * 0.84,
            far ? cloth : band(pants, "dark"));
        if (!far) {                                           // knee AO
            rect(ctx, kn.x - BODY.legW / 2, kn.y - 0.3, BODY.legW, PALETTE.aoW, PALETTE.ao, false);
        }
        const toe = sideView ? side * BODY.bootToe : 0;
        const bw = sideView ? BODY.bootW : BODY.bootW * 0.74;
        const bx = ax - bw / 2 + toe, by = ay - 0.4;
        poly(ctx, [[bx + 0.7, by], [bx + bw - 0.8, by], [bx + bw, by + 1],
            [bx + bw - 0.3, by + BODY.bootH], [bx + 0.2, by + BODY.bootH], [bx, by + 1]],
            far ? PALETTE.bootFar : PALETTE.boot);
        rect(ctx, bx, by + BODY.bootH - 0.9, bw, 0.9, far ? PALETTE.soleFar : PALETTE.sole, false);
        // A lit edge on top of the boot and a dark line where it meets the
        // ground: without them the leg and the boot are one brown column.
        if (!far) {
            rect(ctx, bx, by, bw, READ.bootTop, `rgba(255,236,200,${READ.bootTopA})`, false);
        }
        rect(ctx, bx - 0.3, by + BODY.bootH - READ.footAO * 0.4, bw + 0.6, READ.footAO,
            `rgba(0,0,0,${far ? READ.footAOA * 0.7 : READ.footAOA})`, false);
        if (look.bootCuff) {                                  // gear: boot cuff
            const cw = bw * GEAR.cuffW;
            rect(ctx, ax - cw / 2 + toe * 0.6, by - GEAR.cuffH, cw, GEAR.cuffH,
                far ? shadeHex(leather, PALETTE.leatherDark) : leather);
        }
    };

    /* ---- arms: kinematics first, the tool needs the hand --------------- */
    const paintHand = (a, far) => {
        // The cuff line: a hand that butts straight onto a sleeve of the same
        // value disappears at this size.
        rect(ctx, a.ex - BODY.armW / 2 - 0.2, a.ey - 1.1, BODY.armW + 0.4, 0.7,
            `rgba(0,0,0,${READ.handEdgeA})`, false);
        ctx.fillStyle = far ? shadeHex(skin, PALETTE.skinDeep) : shadeHex(skin, PALETTE.skinLit);
        ctx.beginPath(); ctx.ellipse(a.ex, a.ey + BODY.handH / 2 - 0.5,
            BODY.armW * 0.49, BODY.handH * 0.57, 0.12, 0, Math.PI * 2); ctx.fill();
        rect(ctx, a.ex - BODY.armW / 2, a.ey - 0.5 + BODY.handH - 0.7, BODY.armW, 0.7,
            PALETTE.ao, false);
    };

    const paintArm = (a, far, hand = true) => {
        const sleeve = far ? shadeHex(shirt, PALETTE.shirtFar) : band(shirt, "deep");
        const skinC = far ? shadeHex(skin, PALETTE.skinDeep) : skin;
        limb(ctx, a.sx, a.sy, a.mx, a.my, BODY.armW * BODY.sleeveW, BODY.armW, sleeve, true);
        limb(ctx, a.mx, a.my, a.ex, a.ey, BODY.armW, BODY.armW * 0.85, skinC, true);
        if (look.bracers) {                                   // gear: bracer
            const bw = BODY.armW * GEAR.bracerW;
            rect(ctx, a.ex - bw / 2 + (a.mx - a.ex) * 0.1, a.ey - 0.6 - GEAR.bracerH, bw, GEAR.bracerH,
                far ? shadeHex(leather, PALETTE.leatherDark) : shadeHex(leather, PALETTE.leatherLit));
        }
        if (hand) paintHand(a, far);
    };

    const rig = armRig(p);
    const held = { right: p.rightTool === undefined ? p.tool : p.rightTool, left: p.leftTool || null };
    const paintHeldArm = (hand, far) => {
        const arm = rig[hand], tool = held[hand];
        paintArm(arm, far, !tool);
        if (tool) {
            const handSwing = !p.actionHand || p.actionHand === hand ? swing : 0;
            drawHeldTool(ctx, tool, dir, side, handSwing, arm, far, p, hand); paintHand(arm, far);
        }
    };
    const farHand = rig.behind ? "right" : "left";
    const farInFront = p.eatingHand === farHand || (!sideView && !back);
    if (!farInFront) paintHeldArm(farHand, true);

    if (sideView) {
        drawLeg(-0.9 * side, swingF - stance, liftF, true, side);
        drawLeg(0, swingN + stance, liftN, false, side);
    } else {
        drawLeg(-legSpread, 0, liftF, true, -0.5);
        drawLeg(legSpread, 0, liftN, false, 0.5);
        // Head-on the two legs touch and read as one block of cloth. One
        // dark seam between them is all it takes to see two legs.
        rect(ctx, sway - READ.legSeam / 2, hipY + 1, READ.legSeam,
            Math.abs(BODY.ankleY - hipY) - 1.4, `rgba(0,0,0,${READ.legSeamA})`, false);
    }

    /* ---- torso: the pyramid, in three tone bands ----------------------- */
    ctx.save();
    ctx.translate(lean + counter, 0);
    ctx.translate(0, hipY);
    ctx.scale(1 + squash * 0.5, 1 - squash);                  // squash & stretch
    ctx.translate(0, -hipY);

    const top = BODY.torsoY - bob;
    const bottom = top + BODY.torsoH;
    const waistY = top + BODY.torsoH * BODY.waistAt;
    const quarter = sideView ? Math.abs(slant) : 0;
    const narrow = sideView ? (BODY.shoulderWSide + quarter * 2) / BODY.shoulderW : 1;
    // Женская фигура — не «тот же человек, но тоньше на глазок»: плечи у́же,
    // талия уже бёдер, подол длиннее. Пол, который ничего не меняет в кадре,
    // хуже, чем отсутствие пола, — он обесценивает весь редактор.
    const sex = sexOf(look);
    const frame = sex.frame;
    const sw = BODY.shoulderW / 2 * narrow * frame, waist = BODY.waistW / 2 * narrow * sex.waist;
    const hem = (BODY.hipW / 2 + (sex === SEX.female ? 2.6 : 1)) * narrow * sex.hem;
    const rows = [[top,sw*.75],[top+2,sw],[waistY,waist],[bottom,hem]];
    const coat = look.coat || look.vest || shirt;
    // New silhouette: a short travelling coat, split skirts, layered linen,
    // high collar and gathered sleeves; no armour wedges/waistcoat geometry.
    poly(ctx, [[-sw*.65,top], [sw*.65,top], [sw+.5,top+2], [waist+1,waistY],
        [hem+1,bottom+5], [1.1+flagX*.22,bottom+4], [0,bottom],
        [-1.4+flagX*.3,bottom+5.5], [-hem-1,bottom+4], [-waist-1,waistY], [-sw-.5,top+2]], coat);
    poly(ctx,[[-sw*.65,top],[-1.5,top+1],[-1.5,bottom+3],[-hem+.4,bottom+4],[-waist,waistY],[-sw+.3,top+2]],shadeHex(coat,19),false);
    poly(ctx,[[sw*.7,top+1],[sw+.5,top+2],[waist+1,waistY],[hem+1,bottom+5],[3,bottom+3],[waist-.5,waistY]],shadeHex(coat,-24),false);
    if (!back) {
        poly(ctx,[[-2.3,top],[2.3,top],[1.5,bottom-1],[-1.8,bottom-1]],'#c3b89b',false);
        poly(ctx,[[-3,top],[-.9,top+5],[-3.5,top+3]],shadeHex(coat,-15),false);
        poly(ctx,[[3,top],[.9,top+5],[3.5,top+3]],shadeHex(coat,27),false);
        for(let i=0;i<3;i++) { ctx.fillStyle='#645a45';ctx.beginPath();ctx.arc(.2,top+6+i*2.2,.35,0,Math.PI*2);ctx.fill(); }
    } else { ctx.strokeStyle=shadeHex(coat,-20);ctx.lineWidth=.5;ctx.beginPath();ctx.moveTo(0,top+3);ctx.lineTo(0,bottom+3);ctx.stroke(); }
    const beltY = bottom - 2;
    rect(ctx,-waist-1,beltY,waist*2+2,1.4,'#594939',false);
    rect(ctx,-.8,beltY,1.6,1.4,'#bbab79',false);
    // Rolled neck scarf and a wind-responsive tail are distinct at game zoom.
    poly(ctx,[[-3.3,top-.4],[3.1,top-.3],[3.5,top+1.5],[-2.9,top+2.1]],look.accent,false);
    if(!back) poly(ctx,[[1.3,top+1],[3,top+1],[3.5+flagX*.4,top+7],[1.1+flagX*.3,top+6]],shadeHex(look.accent,-17),false);
    if(look.satchel) {
        const sign=back?-1:1;
        ctx.strokeStyle='#baa178';ctx.lineWidth=1.4;ctx.beginPath();ctx.moveTo(-sw*.65*sign,top+2);ctx.lineTo((hem+1)*sign,bottom);ctx.stroke();
        poly(ctx,[[hem*sign,bottom-2],[(hem+3.5)*sign,bottom-1],[(hem+3.1)*sign,bottom+4],[(hem-.5)*sign,bottom+3]],'#7c6041',false);
        ctx.strokeStyle='#c0a77b';ctx.lineWidth=.5;ctx.beginPath();ctx.moveTo(hem*sign,bottom);ctx.lineTo((hem+3.2)*sign,bottom+.5);ctx.stroke();
    }

    // Pauldrons go on AFTER the arms, so they cover the shoulder joint — that
    // is what makes gear read as worn instead of glued on.
    const paintPauldrons = () => {
        if (!look.shoulders) return;
        const sw = rows[0][1];
        const pad = (s, inner, outer, drop) => poly(ctx, [
            [s * inner, top - 0.4],
            [s * outer, top + 0.4],
            [s * (outer - 0.6), top + GEAR.shoulderH + drop],
            [s * (inner - 0.4), top + GEAR.shoulderH + drop * 0.5]
        ], s < 0 ? shadeHex(leather, PALETTE.leatherLit) : leather, "all");
        const out = sw + GEAR.shoulderW * 0.42;
        if (sideView) {
            // In profile the visible cap sits on the near shoulder.
            pad(side, -1.0, sw + 0.9, GEAR.shoulderDrop * 0.6);
        } else {
            pad(-1, sw - 2.6, out, GEAR.shoulderDrop);
            pad(1, sw - 2.6, out, GEAR.shoulderDrop);
        }
    };

    /* ---- near arm ------------------------------------------------------- */
    paintPauldrons();

    /* ---- head: authored silhouette, narrow neck, shaped hair and jaw ---- */
    drawHead(ctx, {
        x: (sideView ? side * 0.5 : 0) + counter * 0.5 + Math.sin(idle * 0.65) * 0.35 * (1 - g),
        y: BODY.headY - bob + (turning ? GAIT.slantHead * slant : 0),
        dir, slant, look, time: idle
    });

    ctx.restore();

    if (farInFront) paintHeldArm(farHand, false);
    paintHeldArm(rig.behind ? "left" : "right", false);
    // --- the waterline -------------------------------------------------
    if (p.wading) paintWaterline(ctx, idle);

    if (turning) ctx.restore();
    ctx.restore();
}

/* --- промокание и иней ----------------------------------------------------
 * Спрайт — это картинка, а не набор фигур: «ткань потемнела от воды» в ней
 * нельзя выразить перекраской дорожек (цвет уже запечён в палитру кадра).
 * Поэтому поверх кадра кладётся ОДИН тонированный слой, удержанный внутри
 * непрозрачных пикселей спрайта (`source-atop`): мокрая одежда темнее и холоднее,
 * снег — наоборот, светлее и синее. Ни одного лишнего пикселя за силуэтом не
 * появляется, и тень на земле, ватерлиния и предмет в руке не трогаются.
 */
export const WET = {
    rainA: 0.44, snowA: 0.14, snowRamp: 0.14, fromWading: 6,  // 6 из 9 секунд TRACK.wetLife — «ещё мокрый»
    wet: [24, 38, 56], snow: [206, 226, 244]
};

/** Насколько герой промёрз/промок, 0..1, и каким слоем это рисуется. */
export function heroWeatherTint(p) {
    const wet = clamp01((p.wet || 0) / WET.fromWading);
    const rain = p.weather === "rain" || p.weather === "storm";
    const snow = p.weather === "snow";
    const sky = p.underground ? 0 : clamp01(p.groundWet || 0);
    // Под крыше́й погода героя не касается: в пещере или в доме герой сохнет, а
    // не темнеет от дождя за стеной. Брод (wet) остаётся — в лужу можно сесть и
    // под навесом.
    const open = p.underground ? 0 : 1;
    const k = Math.max(wet, open * (rain ? 0.35 + 0.5 * sky : 0), open * (snow ? 0.30 + 0.34 * sky : 0));
    if (k <= 0.02) return null;
    // Снег поверх дождя — всё равно вода: иней на мокром не держится.
    const cold = snow && !rain;
    // Альфа не равна k: при k≈0.3 (пошёл дождь, ещё сухо) слой 0.08 ничего не
    // показывает, а при k=1 (стоял в воде) 0.40 уже заливает героя синевой.
    // Поэтому база + надбавка: лёгкая мокрая ткань видна сразу, но потолок тот же.
    return { k, a: cold ? WET.snowA + WET.snowRamp * k : WET.rainA * (0.55 + 0.45 * k), rgb: cold ? WET.snow : WET.wet };
}

/* --------------------- лунный rim на силуэте --------------------- */

/**
 * Ночью без огня лист и так проваливается в тёмный силуэт, а плоская лунная
 * засветка поднимает и героя, и землю одинаково — читаемость не растёт.
 * Поэтому на герое остаётся холодный контур со стороны луны (верхний левый
 * угол), а корпус чуть приглушается. Это не вторая «обводка ради обводки»:
 * край берётся из альфы самого кадра, поэтому на плаще и волосах он повторяет
 * настоящий силуэт.
 *
 * Сила приходит из `moonStrength` через `p.moonRim` (0..1), поэтому облака,
 * фаза и погода здесь уже учтены. Двойка — художественный коэффициент: при
 * `p.moonRim = 1` лунный край попадает в тон `LIGHT.moon.hex`, а корпус
 * остаётся тёмным.
 */
const MOON_RIM_GAIN = 2;
const MOON_RIM_SHADE = 0.32;
const MOON_RIM_CACHE = new Map();
let rimSeq = 0;

function moonRimSheet(source, strength) {
    if (!source || !source.width || !(strength > 0.002)) return source;
    if (typeof document === "undefined" || !document.createElement) return source;
    const amount = strength * MOON_RIM_GAIN;
    // Квант 1/32: пересчёт кадра не нужен на каждый тик часов, но нужен при
    // смене погоды/фазы. `__rev` отличает кадр погоды и живой кадр.
    const q = Math.round(amount * 32);
    const rev = source.__rev || 0;
    const id = source.__rimId || (source.__rimId = ++rimSeq);
    const key = `${id}:${rev}:${q}`;
    const cached = MOON_RIM_CACHE.get(key);
    if (cached) return cached;

    const rim = document.createElement("canvas");
    rim.width = source.width; rim.height = source.height;
    const c = rim.getContext("2d");
    if (!c || !c.getImageData) return source;
    c.clearRect(0, 0, rim.width, rim.height);
    c.drawImage(source, 0, 0);
    const img = c.getImageData(0, 0, rim.width, rim.height);
    const d = img.data, W = rim.width, H = rim.height;
    const src = new Uint8ClampedArray(d);
    const bodyShade = Math.max(0, 1 - amount * MOON_RIM_SHADE);
    const rimK = Math.min(1, amount);
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const o = (y * W + x) * 4, a = src[o + 3];
            if (a < 16) continue;
            // Корпус темнее земли: контур работает именно как rim, а не как
            // подсвеченная изнутри фигура. Альфу не трогаем.
            d[o] = src[o] * bodyShade;
            d[o + 1] = src[o + 1] * bodyShade;
            d[o + 2] = src[o + 2] * bodyShade;
            const up = y > 0 ? src[o - W * 4 + 3] : 0;
            const left = x > 0 ? src[o - 4 + 3] : 0;
            const diag = (x > 0 && y > 0) ? src[o - W * 4 - 4 + 3] : 0;
            const up2 = y > 1 ? src[o - W * 8 + 3] : 0;
            const left2 = x > 1 ? src[o - 8 + 3] : 0;
            const edge1 = (Math.max(0, a - up) + Math.max(0, a - left) + Math.max(0, a - diag)) / (a * 1.6);
            const edge2 = (Math.max(0, a - up2) + Math.max(0, a - left2)) / (a * 2.4);
            const edge = Math.min(1, Math.max(edge1, edge2 * 0.55));
            if (edge <= 0.02) continue;
            const k = rimK * edge;
            d[o] = Math.min(255, d[o] + (150 - d[o]) * k);
            d[o + 1] = Math.min(255, d[o + 1] + (176 - d[o + 1]) * k);
            d[o + 2] = Math.min(255, d[o + 2] + (226 - d[o + 2]) * k);
        }
    }
    c.putImageData(img, 0, 0);
    if (MOON_RIM_CACHE.size > 48) MOON_RIM_CACHE.clear();
    MOON_RIM_CACHE.set(key, rim);
    return rim;
}

let tintSheet = null;
/**
 * Кадр с мокрой ТКАНЬЮ внутри силуэта. Канвас-скретч переиспользуется.
 *
 * Раньше это был один сплошной `fillRect` с `source-atop`: он честно трогал
 * только непрозрачные пиксели, но трогал их все — и лицо, и руки, и ботинки
 * становились тёмно-синими. Теперь слой взвешен по записи палитры каждого
 * пикселя (см. heroWetWeights): ткань мокнет, кожа остаётся кожей.
 */
function tintedSheet(canvas, tint, pixels, weights) {
    if (!canvas || !canvas.width) return canvas;
    if (!tintSheet || tintSheet.width !== canvas.width || tintSheet.height !== canvas.height) {
        tintSheet = document.createElement("canvas");
        tintSheet.width = canvas.width;
        tintSheet.height = canvas.height;
    }
    const c = tintSheet.getContext("2d");
    if (!pixels || !weights) {                                  // данных о пикселях нет — старый честный слой
        c.save();
        c.globalCompositeOperation = "source-over";
        c.clearRect(0, 0, tintSheet.width, tintSheet.height);
        c.drawImage(canvas, 0, 0);
        c.globalCompositeOperation = "source-atop";
        c.fillStyle = `rgb(${tint.rgb[0]},${tint.rgb[1]},${tint.rgb[2]})`;
        c.globalAlpha = tint.a;
        c.fillRect(0, 0, tintSheet.width, tintSheet.height);
        c.restore();
        // Путь без карты пикселей — это живой WebGL-кадр: его содержимое
        // меняется каждый кадр. Ревизия обязана идти и здесь, иначе fitSheet/
        // moonRimSheet держат первый дождь/снег, а в сухую погоду герой
        // остаётся мокрым (и наоборот).
        tintSheet.__rev = (tintSheet.__rev || 0) + 1;
        return tintSheet;
    }
    c.save();
    c.clearRect(0, 0, tintSheet.width, tintSheet.height);
    c.drawImage(canvas, 0, 0);
    const img = c.getImageData(0, 0, tintSheet.width, tintSheet.height);
    const d = img.data;
    for (let i = 0, n = d.length / 4; i < n; i += 1) {
        const o = i * 4;
        if (d[o + 3] < 8) continue;                             // пустота кадра не тонируется
        const a = tint.a * ((weights[pixels[i]] || 0) / 255);
        if (a <= 0.002) continue;
        d[o] += (tint.rgb[0] - d[o]) * a;
        d[o + 1] += (tint.rgb[1] - d[o + 1]) * a;
        d[o + 2] += (tint.rgb[2] - d[o + 2]) * a;
    }
    c.putImageData(img, 0, 0);
    c.restore();
    // Канвас один и тот же, содержимое — новое на каждый кадр. Любой, кто кэширует
    // производное от листа (см. fitSheet), обязан это заметить.
    tintSheet.__rev = (tintSheet.__rev || 0) + 1;
    return tintSheet;
}

/* --------------------- запечённый лист → экран без дыр --------------------- */

const FIT_CACHE = new Map();
let FIT_SEQ = 0;

/**
 * «Одежда просвечивается» — это не палитра и не дизеринг, а способ, каким лист
 * попадает на экран. Запечён он в 101×113, а в мир уходит в ~42 единицы; когда
 * коэффициент экрана не целый (телефон: dpr 2 · zoom 1.6), nearest-neighbour
 * выбрасывает каждый второй столбец — и там, где единственными пикселями были
 * пиксели рубахи, остаётся дыра, сквозь которую видно землю. Поэтому перед
 * уменьшением лист сворачивается фильтром ровно до экранного размера, а блит
 * снова делает 1:1: пиксели остаются пикселями, дыр не возникает.
 */
export function fitSheet(ctx, sheet, dwWorld, dhWorld) {
    const plain = { canvas: sheet, w: dwWorld, h: dhWorld, kx: 1, ky: 1 };
    const t = ctx && ctx.getTransform ? ctx.getTransform() : null;
    const dev = t ? Math.hypot(t.a, t.b) || 0 : 0;      // экранных пикселей на единицу мира
    if (!dev || !sheet || !sheet.width) return plain;
    const dw = Math.round(dwWorld * dev), dh = Math.round(dhWorld * dev);
    if (!(dw > 0 && dh > 0) || dw >= sheet.width || dh >= sheet.height) return plain;
    const seq = sheet.__fitSeq === undefined ? (sheet.__fitSeq = ++FIT_SEQ) : sheet.__fitSeq;
    const key = `${seq}:${sheet.__rev || 0}:${dw}x${dh}`;
    let small = FIT_CACHE.get(key);
    if (!small) {
        if (FIT_CACHE.size > 64) FIT_CACHE.clear();
        if (typeof document === "undefined" || !document.createElement) return plain;
        small = document.createElement("canvas");
        small.width = dw; small.height = dh;
        const c = small.getContext("2d");
        c.imageSmoothingEnabled = true;                 // единственный раз, где нужно сглаживание
        c.drawImage(sheet, 0, 0, sheet.width, sheet.height, 0, 0, dw, dh);
        FIT_CACHE.set(key, small);
    }
    return { canvas: small, w: dw / dev, h: dh / dev, kx: dw / sheet.width, ky: dh / sheet.height };
}


/** Ватерлиния: кольцо на поверхности, вода поверх ботинок, пена у тела. */
function paintWaterline(ctx, idle) {
        const t = idle * WADE.breatheHz;
        const grow = 1 + Math.sin(t) * (WADE.breathe / WADE.ringRX);
        ctx.globalAlpha = 1;
        // Ring on the surface around the legs.
        ctx.strokeStyle = `rgba(226,246,255,${WADE.ringA})`;
        ctx.lineWidth = 0.7;
        ctx.beginPath();
        ctx.ellipse(0, WADE.lineY, WADE.ringRX * grow, WADE.ringRY * grow, 0, 0, Math.PI * 2);
        ctx.stroke();
        // The water itself over the boots…
        ctx.fillStyle = `rgba(79,143,168,${WADE.bodyA})`;
        ctx.beginPath();
        ctx.ellipse(0, WADE.lineY, WADE.rx, WADE.ry, 0, 0, Math.PI * 2);
        ctx.fill();
        // …and the collar of foam where body meets surface.
        ctx.strokeStyle = `rgba(236,252,255,${WADE.foamA})`;
        ctx.lineWidth = WADE.foamW;
        ctx.beginPath();
        ctx.ellipse(0, WADE.lineY, WADE.rx, WADE.ry, 0, 0, Math.PI * 2);
        ctx.stroke();
}

/**
 * Draw the held tool at the hand. `dir` decides which side of the body the
 * grip sits on; the tool is rotated around the grip when swinging.
 */
/**
 * Предмет в запечённой точке хвата (3D-спрайт): графика та же, что у поселенцев,
 * якорь — из позиции кости кисти на этом кадре.
 */
export function drawHeldToolAt(ctx, tool, dir, side, anchor, pose = {}, hand = "right") {
    drawHeldTool(ctx, tool, dir, side, 0, { ex: anchor.x, ey: anchor.y - BODY.handH / 2 + 0.5 },
        anchor.behind, { ...pose, toolAngle: anchor.angle, noMirror: anchor.noMirror }, hand);
}

function drawHeldTool(ctx, tool, dir, side, swing, arm, behind, pose = {}, hand = "right") {
    // The grip IS the hand of the tool arm — passing a fixed GRIP_Y used to
    // leave the knife floating next to a second, phantom hand.
    const gx = arm.ex, gy = arm.ey + BODY.handH / 2 - 0.5;
    const angle = pose.toolAngle !== undefined ? pose.toolAngle : heldToolAngle(dir, side, swing, hand);

    ctx.save();
    ctx.translate(gx, gy);
    ctx.rotate(angle);
    // Зеркало нужно векторной руке; запечённый угол ракурс уже учитывает.
    if (!pose.noMirror && (dir === "left" || (hand === "left" && (dir === "up" || dir === "down")))) ctx.scale(-1, 1);
    if (behind) ctx.globalAlpha = 0.9;

    const id = typeof tool === "string" ? tool : (tool.tool || tool.id || "");
    const itemId = typeof tool === "string" ? tool : (tool.id || "");
    switch (id) {
        case "axe": drawAxe(ctx, itemId.includes("iron")); break;
        case "pick": drawPick(ctx); break;
        case "knife":
            // Уровень оружия обязан быть ВИДЕН. Каменный нож рисовался стальным
            // клинком — отсюда «четыре одинаковых деревянных ножа» в левой руке:
            // стек, берестяная оправа и белая полоса блика были у него общие с
            // железным, и различить предметы в кадре было нельзя.
            ctx.scale(BODY.knifeScale, BODY.knifeScale);
            drawKnife(ctx, typeof tool === "string" ? 1 : (tool.tier ?? (itemId.includes("iron") ? 2 : 1)));
            break;
        case "spear": drawSpear(ctx); break;
        case "rod": drawRod(ctx); break;
        case "hoe": drawHoe(ctx); break;
        case "torch": drawTorch(ctx, pose); break;
        case "pot":
            ctx.fillStyle="#53635f";ctx.beginPath();ctx.ellipse(0,-4,4,3,0,0,Math.PI*2);ctx.fill();
            ctx.strokeStyle="#a1b0a8";ctx.lineWidth=.6;ctx.beginPath();ctx.arc(0,-5,3,Math.PI,0);ctx.stroke();break;
        case "book":
            ctx.fillStyle="#5b3e2e";ctx.fillRect(-3,-6,6,7);ctx.fillStyle="#c6b994";ctx.fillRect(-2,-5,4,5);break;
        case "bundle":
            ctx.rotate(-angle); // horizontal bundle balanced across the forearm
            for (let i = 0; i < Math.min(5, tool.n || 1); i++) {
                ctx.fillStyle = i % 2 ? "#80603c" : "#a68652";
                ctx.fillRect(-9 + i % 2, -4 - i * 1.5, 18, 2);
                ctx.fillStyle = "#dac090"; ctx.fillRect(7 + i % 2, -4 - i * 1.5, 2, 2);
            }
            ctx.fillStyle = "#574b34"; ctx.fillRect(-1, -4 - Math.min(5,tool.n || 1)*1.5, 2, 10); break;
        case "food":
            // Еда — тот же принцип: если у предмета есть своя форма в руке, она
            // и рисуется (рыба, ломоть, гриб); эллипс остаётся для «неопознанного».
            if (typeof tool === "object" && tool.hold) { drawCarried(ctx, tool.hold, tool.tint, tool.n || 1); break; }
            ctx.fillStyle = itemId === "berry" ? "#555984" : itemId.includes("tea") ? "#b3aa88" : "#b18b54";
            ctx.beginPath(); ctx.ellipse(0, -2, itemId === "berry" ? 1.4 : 2.6, itemId === "berry" ? 1.2 : 2.2, 0, 0, Math.PI * 2); ctx.fill(); break;
        default: drawCarried(ctx, typeof tool === "string" ? null : tool.hold,
                             typeof tool === "string" ? null : tool.tint, tool.n || 1); break;
    }

    // No hand here: the fist is part of the arm and is painted by the caller
    // right after this, so it always lines up with the forearm.
    ctx.globalAlpha = 1;
    ctx.restore();
}

/* --- tool drawings: grip at (0,0), the business end points up ------------ */

function handle(ctx, len, w = 1.6, c = "#7a5a34") {
    ctx.fillStyle = c;
    ctx.fillRect(-w / 2, -len, w, len + 2.5);
    ctx.fillStyle = "rgba(255,230,190,0.25)";
    ctx.fillRect(-w / 2, -len, w * 0.4, len + 2.5);
}

function drawAxe(ctx, iron) {
    handle(ctx, 11);
    const head = iron ? "#b9c2cc" : "#9a9890";
    ctx.fillStyle = "#4a3a24";                   // binding
    ctx.fillRect(-1.6, -11.5, 3.2, 2);
    ctx.fillStyle = head;
    ctx.beginPath();
    ctx.moveTo(0.4, -13.5); ctx.lineTo(5.6, -12.2);
    ctx.lineTo(6.4, -8.6); ctx.lineTo(0.4, -8.4);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.55)";    // edge glint
    ctx.beginPath();
    ctx.moveTo(5.6, -12.2); ctx.lineTo(6.4, -8.6); ctx.lineTo(5.2, -8.8); ctx.lineTo(4.6, -11.8);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = "rgba(0,0,0,0.25)";
    ctx.fillRect(0.4, -9.4, 5.4, 1);
}

function drawPick(ctx) {
    handle(ctx, 11);
    ctx.fillStyle = "#8d8b84";
    ctx.beginPath();
    ctx.moveTo(-6.5, -9.6); ctx.quadraticCurveTo(0, -14.2, 6.5, -9.6);
    ctx.quadraticCurveTo(0, -11.8, -6.5, -9.6);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.4)";
    ctx.fillRect(-6.4, -10.2, 2, 1);
    ctx.fillRect(4.4, -10.2, 2, 1);
}

function drawKnife(ctx, tier = 2) {
    // A short blade in the fist: handle through the hand, blade above it.
    const stone = tier <= 1;
    ctx.fillStyle = stone ? "#6a4a2c" : "#5a3f26";      // рукоять: дерево / кость+кожа
    ctx.fillRect(-1.1, -2.6, 2.2, 5);
    ctx.fillStyle = stone ? "#4a3320" : "#3c2a19";
    ctx.fillRect(-1.1, -2.6, 0.8, 5);
    if (stone) {
        // Обмотка: на каменном ноге держит пластина, а не всадной хвост.
        ctx.fillStyle = "#8a6f45";
        ctx.fillRect(-1.6, -3.4, 3.2, 0.7);
        ctx.fillRect(-1.6, -1.2, 3.2, 0.7);
    }
    ctx.fillStyle = stone ? "#7d6b4a" : "#6d5536";      // guard
    ctx.fillRect(-2, -3.6, 4, 1.2);
    ctx.fillStyle = stone ? "#54565c" : "#c9ced6";      // blade: кремень / сталь
    ctx.beginPath();
    if (stone) {
        // Сколотая пластина: неровное лезвие, без зеркальной полосы.
        ctx.moveTo(-1.4, -3.6); ctx.lineTo(1.4, -3.6);
        ctx.lineTo(1.1, -7.4); ctx.lineTo(1.7, -8.6); ctx.lineTo(0.4, -11.1);
        ctx.lineTo(-0.9, -9.4); ctx.lineTo(-1.5, -6.2);
    } else {
        ctx.moveTo(-1.3, -3.6); ctx.lineTo(1.3, -3.6);
        ctx.lineTo(1.5, -9.6); ctx.lineTo(0, -11.4); ctx.lineTo(-1.3, -9.2);
    }
    ctx.closePath(); ctx.fill();
    if (stone) {
        ctx.fillStyle = "#7a7d86";                       // блик по гребню скола
        ctx.beginPath();
        ctx.moveTo(-0.4, -4.4); ctx.lineTo(0.8, -10.2); ctx.lineTo(0.2, -10.2);
        ctx.lineTo(-0.9, -5.2); ctx.closePath(); ctx.fill();
        ctx.fillStyle = "rgba(0,0,0,0.28)";
        ctx.fillRect(-1.5, -6.2, 0.7, 2.6);
    } else {
        ctx.fillStyle = "rgba(255,255,255,0.75)";
        ctx.fillRect(0.3, -10, 0.8, 6);
        ctx.fillStyle = "rgba(0,0,0,0.2)";
        ctx.fillRect(-1.3, -9.4, 0.8, 5.6);
    }
}

function drawSpear(ctx) {
    handle(ctx, 17, 1.4, "#6e5331");
    ctx.fillStyle = "#4a3a24";
    ctx.fillRect(-1.2, -17.5, 2.4, 1.6);
    ctx.fillStyle = "#cfd6de";
    ctx.beginPath();
    ctx.moveTo(0, -23.5); ctx.lineTo(2.2, -17.8); ctx.lineTo(0, -16.6); ctx.lineTo(-2.2, -17.8);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.6)";
    ctx.beginPath();
    ctx.moveTo(0, -23.5); ctx.lineTo(0.9, -18); ctx.lineTo(0, -17.2);
    ctx.closePath(); ctx.fill();
}

function drawRod(ctx) {
    ctx.strokeStyle = "#7a5a34"; ctx.lineWidth = 1.4; ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(0, 2); ctx.quadraticCurveTo(-1, -9, -5, -18);
    ctx.stroke();
    ctx.strokeStyle = "rgba(240,240,240,0.55)"; ctx.lineWidth = 0.6;
    ctx.beginPath();
    ctx.moveTo(-5, -18); ctx.quadraticCurveTo(-7.5, -12, -7, -5);
    ctx.stroke();
    ctx.fillStyle = "#d8d8d8";
    ctx.beginPath(); ctx.arc(-7, -4.4, 0.9, 0, Math.PI * 2); ctx.fill();
}

function drawHoe(ctx) {
    handle(ctx, 13);
    ctx.fillStyle = "#8d8b84";
    ctx.fillRect(-0.8, -13.6, 6.4, 1.8);
    ctx.fillRect(4.4, -13.6, 1.8, 4.2);
    ctx.fillStyle = "rgba(255,255,255,0.4)";
    ctx.fillRect(-0.8, -13.6, 6.4, 0.6);
}

function drawTorch(ctx, pose) {
    ctx.fillStyle = "#5e4228"; ctx.fillRect(-1.2, -11, 2.4, 13);
    ctx.fillStyle = "#95704a"; ctx.fillRect(-1.2, -10, 0.7, 9);
    ctx.fillStyle = "#302b22"; ctx.fillRect(-2.1, -13.5, 4.2, 3.2);
    paintTorchFlame(ctx, pose.idleTime || 0, pose.torchWind || 0, pose.gait || 0);
}

/**
 * Предмет в руке, у которого нет собственного орудия: кремень, моток, связка
 * травы. Прежний drawGeneric рисовал палку с шишкой для всех сорока id, и по
 * руке было невозможно понять, что именно принёс герой, — а рука и есть
 * единственный экран «в руках у меня вот это». Форма берётся из `hold`
 * (ITEMS), цвет — из `tint`: рендерер знает девять форм, а не сорок предметов.
 * Все они держатся за низ (0,0) и растут вверх, как топор и нож, поэтому
 * хват, поворот замаха и патч кулака работают для них бесплатно.
 */
const CARRY_SCALE = {
    rock: 0.75, crystal: 0.82, sheaf: 0.92, coil: 0.9, board: 0.95,
    roll: 0.92, vessel: 0.9, trinket: 0.52, lump: 0.7
};
const CARRY_INK = "rgba(16,14,12,0.62)";    // обводка силуэта: без неё уголь тонет в штанах
/** Словарь форм руки: у items.js нет права на выдуманный `hold`, он проверяется тестом. */
export const CARRY_SHAPES = Object.keys({
    rock: 1, crystal: 1, sheaf: 1, coil: 1, board: 1, roll: 1, vessel: 1,
    trinket: 1, lump: 1, haunch: 1, fillet: 1, fungal: 1, root: 1, dish: 1, jar: 1
});

function drawCarried(ctx, shape, tint, n = 1) {
    const base = tint || "#8a7a60";
    const dark = shadeHex(base, -34), lite = shadeHex(base, 26), glint = shadeHex(base, 58);
    const fat = n >= 5 ? 1.18 : n >= 2 ? 1.08 : 1;   // охапка чуть крупнее одного камня
    // Натуральный размер. Камень размером с голову читается как булыжник-орудие,
    // но герой с ним выглядит карликом, поэтому у каждой формы свой коэффициент:
    // безделушку видно только когда она почти с ладонь, доску — когда она косая.
    const k = CARRY_SCALE[shape] || 0.78;
    ctx.scale(k, k);
    ctx.lineJoin = "round";
    switch (shape) {
        case "rock": {                                 // сколотый кусок: грань + блик
            ctx.fillStyle = dark;
            ctx.beginPath();
            ctx.moveTo(-3.4 * fat, 0.4); ctx.lineTo(-3.9 * fat, -3.6 * fat); ctx.lineTo(-1.2 * fat, -6.6 * fat);
            ctx.lineTo(2.6 * fat, -6.1 * fat); ctx.lineTo(3.9 * fat, -2.2 * fat); ctx.lineTo(1.9 * fat, 0.6);
            ctx.closePath(); ctx.fill();
            ctx.strokeStyle = CARRY_INK; ctx.lineWidth = 0.55; ctx.stroke();   // силуэт держится на фоне одежды
            ctx.fillStyle = base;
            ctx.beginPath();
            ctx.moveTo(-1.2 * fat, -6.6 * fat); ctx.lineTo(2.6 * fat, -6.1 * fat); ctx.lineTo(1.1 * fat, -2.4 * fat);
            ctx.lineTo(-2.3 * fat, -3.1 * fat);
            ctx.closePath(); ctx.fill();
            ctx.strokeStyle = glint; ctx.lineWidth = 0.5;
            ctx.beginPath(); ctx.moveTo(-0.6 * fat, -6.1 * fat); ctx.lineTo(1.6 * fat, -4.1 * fat); ctx.stroke();
            break;
        }
        case "crystal": {                               // огранка: два треугольника разной яркости
            ctx.fillStyle = base;
            ctx.beginPath();
            ctx.moveTo(0, -9.4 * fat); ctx.lineTo(2.7 * fat, -4.2 * fat); ctx.lineTo(1.1 * fat, 0.4);
            ctx.lineTo(-1.4 * fat, 0.2); ctx.lineTo(-2.6 * fat, -4.8 * fat);
            ctx.closePath(); ctx.fill();
            ctx.strokeStyle = CARRY_INK; ctx.lineWidth = 0.5; ctx.stroke();
            ctx.fillStyle = glint; ctx.globalAlpha = 0.75;
            ctx.beginPath(); ctx.moveTo(0, -9.4 * fat); ctx.lineTo(2.7 * fat, -4.2 * fat); ctx.lineTo(0.2, -3.4 * fat);
            ctx.closePath(); ctx.fill(); ctx.globalAlpha = 1;
            ctx.strokeStyle = dark; ctx.lineWidth = 0.4;
            ctx.beginPath(); ctx.moveTo(0, -9.4 * fat); ctx.lineTo(0.2, -3.4 * fat); ctx.stroke();
            break;
        }
        case "sheaf": {                                 // связка стеблей с метёлками
            const stalks = 4;
            ctx.strokeStyle = dark; ctx.lineWidth = 1.3;
            for (let i = 0; i < stalks; i += 1) {
                const dx = (i - (stalks - 1) / 2) * 1.5 * fat;
                ctx.beginPath(); ctx.moveTo(dx * 0.35, 0.4); ctx.lineTo(dx, -7.6 * fat); ctx.stroke();
            }
            ctx.fillStyle = lite;
            for (let i = 0; i < stalks; i += 1) {
                const dx = (i - (stalks - 1) / 2) * 1.5 * fat;
                ctx.beginPath(); ctx.ellipse(dx, -8.4 * fat, 0.85, 1.7, dx * 0.08, 0, Math.PI * 2); ctx.fill();
            }
            ctx.fillStyle = "#5c4a30";                   // перевязка
            ctx.fillRect(-3.1 * fat, -2.9, 6.2 * fat, 1.3);
            break;
        }
        case "coil": {                                   // моток: витки + хвост
            ctx.fillStyle = "rgba(20,17,14,0.5)";        // подложка: витки иначе сливаются с курткой
            ctx.beginPath(); ctx.ellipse(0, -5, 4.2 * fat, 3.4 * fat, 0, 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = base; ctx.lineWidth = 1.6;
            for (let i = 0; i < 3; i += 1) {
                ctx.beginPath();
                ctx.ellipse(0, -4 - i * 0.7, (3.6 - i * 0.7) * fat, (2.5 - i * 0.5) * fat, 0, 0, Math.PI * 2);
                ctx.stroke();
            }
            ctx.strokeStyle = dark; ctx.lineWidth = 0.8;
            ctx.beginPath(); ctx.moveTo(2.6, -2.4); ctx.lineTo(3.6, 1.4); ctx.stroke();
            ctx.fillStyle = "#5c4a30";
            ctx.fillRect(-0.7, -6.4, 1.4, 4.6);
            break;
        }
        case "board": {                                  // доска: торцы и волокна
            ctx.fillStyle = base;
            ctx.beginPath();
            ctx.moveTo(-2.6 * fat, 0.6); ctx.lineTo(-3.4 * fat, -9.4 * fat); ctx.lineTo(3.4 * fat, -10 * fat);
            ctx.lineTo(2.6 * fat, 0);
            ctx.closePath(); ctx.fill();
            ctx.strokeStyle = CARRY_INK; ctx.lineWidth = 0.55; ctx.stroke();
            ctx.fillStyle = dark;
            ctx.fillRect(-3.4 * fat, -9.4 * fat, 6.8 * fat, 1.1);
            ctx.strokeStyle = lite; ctx.lineWidth = 0.4;
            for (let i = -1; i <= 1; i += 1) {
                ctx.beginPath(); ctx.moveTo(i * 1.5, -0.4); ctx.lineTo(i * 1.6 - 0.3, -9.4 * fat); ctx.stroke();
            }
            break;
        }
        case "roll": {                                   // скатанная ткань/спальник
            ctx.fillStyle = base;
            ctx.beginPath(); ctx.ellipse(0, -4.6, 3.1 * fat, 4.6 * fat, 0, 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = CARRY_INK; ctx.lineWidth = 0.55; ctx.stroke();
            ctx.strokeStyle = dark; ctx.lineWidth = 0.7;
            ctx.beginPath(); ctx.ellipse(0, -4.6, 1.8 * fat, 2.6 * fat, 0, 0.4, 5.2); ctx.stroke();
            ctx.fillStyle = "#5c4a30";
            ctx.fillRect(-3.4 * fat, -5.6, 6.8 * fat, 1.4);
            ctx.fillStyle = lite;
            ctx.beginPath(); ctx.ellipse(-1.1, -7.8, 1.2, 0.7, -0.3, 0, Math.PI * 2); ctx.fill();
            break;
        }
        case "vessel": {                                 // бурдюк: горло + пробка + ремень
            ctx.fillStyle = base;
            ctx.beginPath(); ctx.ellipse(0, -3.8, 3.2 * fat, 4 * fat, 0, 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = CARRY_INK; ctx.lineWidth = 0.55; ctx.stroke();
            ctx.fillStyle = dark;
            ctx.fillRect(-1, -9.2 * fat, 2, 2.6);
            ctx.fillStyle = "#6a5236";
            ctx.fillRect(-1.4, -10.2 * fat, 2.8, 1.3);
            ctx.strokeStyle = dark; ctx.lineWidth = 0.6;
            ctx.beginPath(); ctx.moveTo(-3.1, -5.4); ctx.quadraticCurveTo(0, -3.2, 3.1, -5.4); ctx.stroke();
            break;
        }
        case "trinket": {                                // кольцо с биркой (ключ, монета)
            ctx.strokeStyle = base; ctx.lineWidth = 1.1;
            ctx.beginPath(); ctx.arc(0, -7.4 * fat, 2, 0, Math.PI * 2); ctx.stroke();
            ctx.fillStyle = lite;
            ctx.fillRect(-1.1, -5.8 * fat, 2.2, 5.4 * fat);
            ctx.strokeStyle = CARRY_INK; ctx.lineWidth = 0.45;
            ctx.strokeRect(-1.1, -5.8 * fat, 2.2, 5.4 * fat);
            ctx.fillStyle = dark;
            ctx.fillRect(0.4, -2.2, 1.6, 0.9);
            break;
        }
        case "haunch": {                                 // кусок мяса на кости
            ctx.fillStyle = base;
            ctx.beginPath(); ctx.ellipse(-0.4, -4.2, 3.3 * fat, 2.8 * fat, -0.2, 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = CARRY_INK; ctx.lineWidth = 0.5; ctx.stroke();
            ctx.fillStyle = "#e7dccb";                    // кость
            ctx.beginPath(); ctx.ellipse(2.7, -6.4, 1.5, 1, 0.6, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = lite;                         // жир
            ctx.beginPath(); ctx.ellipse(-1.6, -5.4, 1.5, 0.7, -0.4, 0, Math.PI * 2); ctx.fill();
            break;
        }
        case "fillet": {                                 // рыба: тело, плавник, хвост
            ctx.fillStyle = base;
            ctx.beginPath();
            ctx.moveTo(-3.6 * fat, -4.2); ctx.quadraticCurveTo(0.4, -8.4, 3.4 * fat, -4.6);
            ctx.quadraticCurveTo(0.4, -1.2, -3.6 * fat, -4.2);
            ctx.closePath(); ctx.fill();
            ctx.strokeStyle = CARRY_INK; ctx.lineWidth = 0.5; ctx.stroke();
            ctx.fillStyle = dark;                          // хвост
            ctx.beginPath(); ctx.moveTo(-3.4 * fat, -4.2); ctx.lineTo(-5.6 * fat, -6.4); ctx.lineTo(-5.4 * fat, -2.2);
            ctx.closePath(); ctx.fill();
            ctx.fillStyle = glint;                         // бок
            ctx.beginPath(); ctx.ellipse(0.6, -5.2, 1.6, 0.7, -0.2, 0, Math.PI * 2); ctx.fill();
            break;
        }
        case "fungal": {                                 // гриб: шляпка + ножка
            ctx.fillStyle = lite;
            ctx.fillRect(-0.9, -4.4, 1.8, 4.6);
            ctx.fillStyle = base;
            ctx.beginPath(); ctx.ellipse(0, -4.8, 3.2 * fat, 2.3 * fat, 0, Math.PI, Math.PI * 2); ctx.fill();
            ctx.beginPath(); ctx.ellipse(0, -4.8, 3.2 * fat, 1.1 * fat, 0, 0, Math.PI); ctx.fill();
            ctx.strokeStyle = CARRY_INK; ctx.lineWidth = 0.5;
            ctx.beginPath(); ctx.ellipse(0, -4.8, 3.2 * fat, 2.3 * fat, 0, Math.PI, Math.PI * 2); ctx.stroke();
            ctx.fillStyle = "rgba(255,250,240,0.5)";
            ctx.beginPath(); ctx.ellipse(-1.2, -5.8, 0.8, 0.5, 0, 0, Math.PI * 2); ctx.fill();
            break;
        }
        case "root": {                                   // корнеплод: репка с ботвой
            ctx.fillStyle = base;
            ctx.beginPath(); ctx.ellipse(0, -3.6, 2.6 * fat, 3.2 * fat, 0, 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = CARRY_INK; ctx.lineWidth = 0.5; ctx.stroke();
            ctx.fillStyle = dark;
            ctx.beginPath(); ctx.moveTo(-0.7, -0.8); ctx.lineTo(0.7, -0.8); ctx.lineTo(0, 1.8); ctx.closePath(); ctx.fill();
            ctx.strokeStyle = "#6d8a4a"; ctx.lineWidth = 0.8;
            for (let i = -1; i <= 1; i += 1) {
                ctx.beginPath(); ctx.moveTo(0, -6.2); ctx.quadraticCurveTo(i * 1.6, -8, i * 2.4, -9.4); ctx.stroke();
            }
            break;
        }
        case "dish": {                                   // миска (или лепёшка на ладони)
            ctx.fillStyle = base;
            ctx.beginPath(); ctx.ellipse(0, -3.4, 3.8 * fat, 2.4 * fat, 0, Math.PI, Math.PI * 2); ctx.fill();
            ctx.fillStyle = dark;
            ctx.beginPath(); ctx.ellipse(0, -3.4, 3.8 * fat, 1.4 * fat, 0, 0, Math.PI); ctx.fill();
            ctx.strokeStyle = CARRY_INK; ctx.lineWidth = 0.5;
            ctx.beginPath(); ctx.ellipse(0, -3.4, 3.8 * fat, 2.4 * fat, 0, Math.PI, Math.PI * 2); ctx.stroke();
            ctx.fillStyle = lite;                          // содержимое
            ctx.beginPath(); ctx.ellipse(0, -3.6, 2.5 * fat, 0.9, 0, 0, Math.PI * 2); ctx.fill();
            break;
        }
        case "jar": {                                    // банка с крышкой (варенье, отвар)
            ctx.fillStyle = base;
            ctx.beginPath(); ctx.ellipse(0, -4.4, 2.6 * fat, 3.4 * fat, 0, 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = CARRY_INK; ctx.lineWidth = 0.5; ctx.stroke();
            ctx.fillStyle = "#6a5236";
            ctx.fillRect(-2.1, -8.4 * fat, 4.2, 1.4);
            ctx.fillStyle = "rgba(255,250,240,0.42)";
            ctx.fillRect(-1.4, -6.6, 1, 3.4);
            break;
        }
        default: {                                       // комок в ладони (смола, зола)
            ctx.fillStyle = base;
            ctx.beginPath(); ctx.ellipse(0, -3.4, 3.2 * fat, 2.9 * fat, 0, 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = CARRY_INK; ctx.lineWidth = 0.55; ctx.stroke();
            ctx.fillStyle = dark;
            ctx.beginPath(); ctx.ellipse(0.9, -2.4, 2.1, 1.4, 0.3, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = glint; ctx.globalAlpha = 0.6;
            ctx.beginPath(); ctx.ellipse(-1.1, -4.6, 1, 0.6, -0.4, 0, Math.PI * 2); ctx.fill();
            ctx.globalAlpha = 1;
        }
    }
}

/** Sleeping hero: a bedroll lump with zzz, drawn inside the tent. */
export function drawSleeping(ctx, time) {
    ctx.fillStyle = "rgba(0,0,0,0.25)";
    ctx.beginPath(); ctx.ellipse(0, 0, 12, 4, 0, 0, Math.PI * 2); ctx.fill();
    const breathe = Math.sin(time * 1.2) * 0.4;
    ctx.fillStyle = "#6d5e48";
    ctx.beginPath(); ctx.ellipse(0, -4, 11.5, 5.4 + breathe, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#7f6e54";
    ctx.beginPath(); ctx.ellipse(-1, -5.4, 9.5, 3.8 + breathe, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "rgba(0,0,0,0.18)";
    ctx.beginPath(); ctx.ellipse(4, -3.4, 6, 2.6, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#e2b48a";
    ctx.beginPath(); ctx.arc(-9.5, -5.5, 3.2, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#4a3526";
    ctx.beginPath(); ctx.arc(-10.6, -6.6, 2.6, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.75)";
    ctx.font = "7px serif";
    const n = Math.floor(time) % 3;
    for (let i = 0; i <= n; i++) ctx.fillText("z", 6 + i * 4, -13 - i * 5);
}
