# nature — Quaternius «Ultimate Nature Pack» (CC0-1.0)

Источник: https://quaternius.com/packs/ultimatenature.html
Зеркало, из которого взят каталог: https://github.com/trebeljahr/quaternius-showcase
(`public/glb/nature_pack`; его `LICENSES.md` подтверждает CC0-1.0 для
`nature_pack`). MIT самого витрины-репозитория на модели не распространяется —
лицензия именно пака CC0, текст в `LICENSE-CC0.txt`.

## Что здесь лежит и зачем

**38 моделей** (`.gltf` + `.bin`, 2.6 МБ), отобранных под пропы мира.
В GLB пака нет ни текстур, ни атласа — только материалы (`Green`, `DarkGreen`,
`Wood`, `White`, `Rock`), поэтому «урезать текстуры до 64×64» было нечего.
`tools/pack-import.js` разобрал `.glb` на `.gltf + .bin` и переписал URI на
базовые имена; `tools/prop-bake.js` переводит линейный `baseColorFactor` в sRGB
(`sourceColors`) и применяет мировой поворот узла (у пака Blender Z-up:
rotation -90° вокруг X, без этого дерево ложится на бок).

Каталог плоский: `tools/gltf-rig.js#readGltf` читает его как есть.

## Кто куда пошёл

| kind | модели (variant 0..2) |
|---|---|
| `pine` | PineTree_1, PineTree_3, PineTree_5 |
| `spruce` | PineTree_2, PineTree_4, PineTree_1 |
| `oak` | CommonTree_1, CommonTree_3, CommonTree_5 |
| `birch` | BirchTree_1, BirchTree_3, BirchTree_5 |
| `willow` | Willow_1, Willow_2, Willow_3 |
| `palm` | PalmTree_2, PalmTree_3, PalmTree_4 |
| `dead_tree` | CommonTree_Dead_1..3 |
| `ancient_oak` | CommonTree_2, CommonTree_4, CommonTree_5 |
| `bush` | Bush_1, Bush_2, BushBerries_1 |
| `rock` | Rock_3, Rock_5, Rock_1 |
| `ore_rock` | Rock_4, Rock_6, Rock_2 |
| `scree` | Rock_3, Rock_5, Rock_1 |
| `beach_pebbles` | Rock_2, Rock_4, Rock_6 |
| `grass_tuft` | Grass, Grass_2, Grass_Short |
| `herb` | Plant_1, Plant_4, Plant_5 |
| `flower` | Flowers (окраски variant 0..3 делает `variantPal` в `js/render/props3d.js`) |

Неиспользованные модели (BirchTree_2/4, PalmTree_1, Plant_2/3, Rock_Moss_1,
TreeStump, WoodLog) из каталога удалены: правило «в git только то, что поехало
в игру». Забрать их снова — одна команда ниже.

## Как повторить импорт

```
git clone -q --depth 1 --filter=blob:none --sparse \
    https://github.com/trebeljahr/quaternius-showcase /tmp/showcase
cd /tmp/showcase && git sparse-checkout set public/glb/nature_pack
cd <repo> && node tools/pack-import.js \
    --src /tmp/showcase/public/glb/nature_pack \
    --out dev/character-style-lab/assets/quaternius/nature \
    --models BirchTree_1,BirchTree_3,BirchTree_5,BushBerries_1,Bush_1,Bush_2,CommonTree_1,CommonTree_2,CommonTree_3,CommonTree_4,CommonTree_5,CommonTree_Dead_1,CommonTree_Dead_2,CommonTree_Dead_3,Flowers,Grass,Grass_2,Grass_Short,PalmTree_2,PalmTree_3,PalmTree_4,PineTree_1,PineTree_2,PineTree_3,PineTree_4,PineTree_5,Plant_1,Plant_4,Plant_5,Rock_1,Rock_2,Rock_3,Rock_4,Rock_5,Rock_6,Willow_1,Willow_2,Willow_3 \
    --note "Quaternius, Ultimate Nature Pack (CC0-1.0)"
npm run props3d && npm run props:audit
```

`pack-import` оставил README/LICENSE под себя, поэтому этот файл после повторного
импорта надо восстановить (`git checkout -- dev/.../nature/README.md`).