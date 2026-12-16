# survival — Quaternius «Survival Pack» (CC0-1.0)

Источник: https://quaternius.com/packs/survival.html
Зеркало, из которого взят каталог: https://github.com/trebeljahr/quaternius-showcase
(`public/glb/survival_pack`; его `LICENSES.md` подтверждает CC0-1.0 для
`survival_pack`). MIT витрины-репозитория на модели не распространяется —
лицензия пака CC0, текст в `LICENSE-CC0.txt`.

## Что здесь лежит и зачем

Две модели (`.gltf` + `.bin`, ~96 КБ), ровно те, что поехали в игру:

| kind | файл | размер в кадре | примечание |
|---|---|---|---|
| `tent` | `Tent.gltf` | 30 px в высоту, 42 px по фасаду | `orient: "depth"` — длинная ось вдоль взгляда, виден вход |
| `campfire` | `Bonfire.gltf` | 6 px в высоту | только брёвна; огонь и свет остаются у рантайма (`paintFlames`, LightMap) |

`Bonfire_Fire.gltf` (с языками пламени в меше) сознательно НЕ взят: печёный
огонь горел бы и днём. В GLB пака нет текстур, только материалы; узел несёт
масштаб ×198–348 (модели в сантиметрах), поэтому `tools/prop-bake.js`
применяет мировую матрицу узла, а `sourceColors` переводит линейный
`baseColorFactor` в sRGB.

## Как повторить импорт

```
git clone -q --depth 1 --filter=blob:none --sparse \
    https://github.com/trebeljahr/quaternius-showcase /tmp/showcase
cd /tmp/showcase && git sparse-checkout set public/glb/survival_pack
cd <repo> && node tools/pack-import.js \
    --src /tmp/showcase/public/glb/survival_pack \
    --out dev/character-style-lab/assets/quaternius/survival \
    --models Tent,Bonfire --note "Quaternius, Survival Pack (CC0-1.0)"
npm run props3d && npm run props:audit
```

`pack-import` оставил README/LICENSE под себя, поэтому этот файл после повторного
импорта надо восстановить (`git checkout -- dev/.../survival/README.md`).