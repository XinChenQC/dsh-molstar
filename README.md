# Biomolecule View (`dsh-molstar`)

A DSH plugin that puts a Mol* structure viewer in the right Sidebar and lets a
chat instruction drive it: open a protein, change the representation, colour,
background, camera. Structures stay local; only the PDB lookup goes out.

---

## Quick start

1. **Install** — Settings → Plugins → Discover → **Manage index sources…** → paste
   `https://quantabricks.github.io/dsh-plugins/index.json` → save; then install
   **Biomolecule View** from the Discover card.
   ⚠️ Do **not** paste that index URL into **Add plugin** — that field wants a
   plugin repository, and pnpm fails with `ERR_PNPM_TARBALL_EXTRACT` because it
   would be installing a JSON file. Direct repository install is:
   `pnpm add github:XinChenQC/dsh-molstar#<commit>`.
2. **Open** — right Sidebar → Start page → the **Biomolecule View** card, or just
   ask in chat: *“打开 1ubq”*.
3. **Command it in chat** — say what you want; the agent turns it into a command
   and the panel applies it within a second.

No restart is needed after the first install. Later viewer updates load when the
panel is reopened (the version is read from `viewer/version.json`).

---

## How to ask for things

Anything in the tables below can be phrased naturally. The agent translates it
into one command and reports what was applied.

### Structures

| Say | Command | Notes |
|---|---|---|
| 打开 1ubq / open 6w63 | `open&pdbId=<id>` | fetched through the plugin Host from RCSB |
| 打开 net/x.pdb | `open&path=<file>` | any `.pdb .cif .mmcif .sdf .mol .mol2 .xyz .pdbqt` |
| 换个蛋白 / 重新加载 | `open` (again) | replaces the current structure |

Loading always **replaces** the scene: the previous structure is dropped.

### Representation

| Say | `representation` |
|---|---|
| ribbon / 卡通 / 飘带 | `cartoon` |
| tube / 管状 | `backbone` |
| 球棍 / ball and stick | `ball-and-stick` |
| 空间填充 | `spacefill` |
| 表面 | `molecular-surface` |
| 线框 / 点 | `line` / `point` |

### Colour

| Say | Parameters |
|---|---|
| 彩虹渐变 | `theme=sequence-id&palette=rainbow` |
| 蓝色渐变 | `theme=sequence-id&palette=blue` |
| 日落 / 海洋 / 森林 | `palette=sunset` / `ocean` / `forest` |
| 按链着色 | `theme=chain-id` |
| 按元素 | `theme=element-symbol` |
| 疏水 / 电荷 / 二级结构 | `theme=hydrophobicity` / `residue-charge` / `secondary-structure` |
| 纯白 / 纯灰 / 自定义色 | `theme=uniform&color=#ffffff` |

Applying a theme keeps the ligand's element colours, so the ligand stays
distinguishable from the protein. Pass `ligandColor=false` to colour the ligand
too.

> Order matters inside one call: a representation change rebuilds the
> representations and resets their colour. Send `representation` **and** `theme`
> in the same spec — the adapter applies the representation first, then the
> theme.

### Background, outline, lighting

| Say | Parameters |
|---|---|
| 背景白 / 黑 / 深蓝 / 蓝黑渐变 | `background=#ffffff` / `#000000` / `#0a1a2f` / `blue-black` |
| 加描边 / 去描边 / 细描边 | `outline=1` / `none` / `0.4` |
| 阴影 / 遮蔽 | `shadow=true` / `occlusion=true` |
| 扁平插画 / 哑光 3D / 高反光 | `baseStyle=cartoon` / `3d` / `reflective` |

### Display switches

| Say | Parameters |
|---|---|
| 去水 / 加水 | `water=false` / `true` |
| 加氢 / 极性氢 / 去氢 | `hydrogens=all` / `polar` / `none` |
| 显示对称 / 关闭对称 | `symmetry=true` |
| 隐藏配体 / 显示配体 | `ligandsVisible=false` / `true` |
| 配体改球棍 | `ligandRepresentation=ball-and-stick` |
| 显示口袋 / 药效团 | `pocketsVisible=true` / `pharmacophoreVisible=true` |

### Camera

| Say | Command |
|---|---|
| 放大到配体 | `focus&target=ligand` |
| 复位视角 | `set&spec={"reset":true}` |
| 转起来 / 停 | `set&spec={"spin":true}` / `{"spin":false}` |

---

## Command reference (HTTP)

The panel polls the Host every 0.8 s; commands are queued and applied once.

```
GET  /molstar/command?action=open&pdbId=6w63
GET  /molstar/command?action=open&path=C:\data\ligand.pdb
GET  /molstar/command?action=set&spec={"representation":"backbone","theme":"sequence-id","palette":"rainbow"}
GET  /molstar/command?action=focus&target=ligand
GET  /molstar/command?since=<rev>        # the poll endpoint the panel uses
```

`spec` is a JSON object; every key is optional and independent:

```jsonc
{
  "baseStyle": "flat | matte | reflective",
  "preset": "polymer-and-ligand | illustrative | atomic-detail | molecular-surface",
  "theme": "sequence-id | chain-id | element-symbol | uniform | hydrophobicity | residue-charge | secondary-structure",
  "palette": "rainbow | blue | sunset | ocean | forest | pastel | warm | cool",
  "color": "#ffffff",
  "representation": "cartoon | backbone | ball-and-stick | spacefill | molecular-surface | line | point",
  "opacity": 0.8,
  "ligandColor": false,
  "ligandsVisible": true,
  "ligandRepresentation": "ball-and-stick",
  "water": false,
  "hydrogens": "none | polar | all",
  "symmetry": true,
  "pocketsVisible": true,
  "pharmacophoreVisible": true,
  "outline": "none | 0.4 | 1",
  "shadow": true,
  "occlusion": false,
  "reset": true,
  "spin": false,
  "background": "#ffffff | black | white | blue-black"
}
```

The Host answers with `{ "ok": true, "rev": <timestamp> }`. The panel reports what
it applied back to `/molstar/report`, which `/molstar/debug` exposes:

```
GET /molstar/debug
{ "polls": 512, "lastSince": 1796090034688,
  "lastReport": { "event": "set", "applied": "theme,ligandColor", "failed": "" } }
```

`failed` lists the keys that threw, with the exception message — the fastest way
to see why an instruction had no effect.

### Other routes

| Route | Purpose |
|---|---|
| `/molstar/viewer/*` | viewer assets; heavy files are fetched once from the release and cached |
| `/molstar/viewer/version.json` | build version the client uses to bust its module cache |
| `/molstar/pdb?id=<pdb>` | RCSB download through the Host (the page CSP blocks direct calls) |
| `/molstar/structure?path=` | one local structure file as text |
| `/molstar/files?dir=` | structure files in a folder (3 levels, max 500) |
| `/molstar/roots` | workspaces known to this Harness |
| `/molstar/current` | last structure this Host opened |

---

## Configuration

```yaml
- insert:
    - id: molstar
      name: 'dsh-molstar'
      config:
        root: null   # default folder for relative structure paths; null = process cwd
```

---

## Limitations

- **One structure at a time.** Opening replaces the scene; there is no multi-model
  overlay.
- **No selection read-back yet.** The vendored build exposes no
  `onSelectionChange`, so “click a residue and send it to the draft” is not
  wired; the camera focus is computed from the PDB text instead.
- **Focus is a camera move, not a Mol* selection.** It centres the ligand's
  centroid; it does not create a selection or highlight contacts.
- **Labels follow the representation colour.** A uniform white protein gives
  white labels unless the representation colour is changed back.
- **Per-chain targeting** is limited to `chain`/`chainRepresentation`/
  `chainColor`; arbitrary multi-chain layer stacks are not exposed.
- **Export** (PNG/GLB/state) is not implemented; use the viewer's own View
  section.

---

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Panel blank after opening a PDB id | page CSP blocked RCSB | it goes through `/molstar/pdb`; if still blank, check `/molstar/current` |
| Instruction has no effect | key not supported or threw | read `/molstar/debug` → `lastReport.failed` |
| Still the old viewer UI | module cache | reopen the panel tab; version comes from `version.json` |
| Install stuck at `added 0` | stale `node_modules/dsh-molstar` junction | remove that folder, reinstall |
| Colours reset after changing representation | representation rebuild | send representation and theme in one spec |

---

## Layout

```
index.js             Host: routes, command queue, RCSB proxy, asset cache
client.js            Client: Sidebar card, command poller, spec executor
viewer/molstar.js    adapter over the QB-molstar `easy-viewer` build
viewer/version.json  build version used for cache busting
viewer/*.html        standalone harness pages for local checks
scripts/vendor-viewer.mjs  copies a QB-molstar build into viewer/
```

The viewer core is **QB-molstar** (`easy-viewer`), built from
`QuantaBricks/QB-molstar`; the production bundle lives in this repository's
GitHub Release assets and is downloaded on first use.
