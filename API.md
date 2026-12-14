# Agent control surface (`/molstar`)

Every control the panel exposes is reachable from a plain HTTP call. No MCP, no
SDK: queue a command, read the receipt.

```
Agent ──GET/POST──▶ Host /molstar/command ──queue──▶ Panel (0.8 s poll) ──▶ Mol*
                                             ◀── POST /molstar/report ──
```

## Queue

```
GET  /molstar/command?action=<name>&<field>=<value>
POST /molstar/command            {"action": "...", ...fields}
GET  /molstar/command?since=<rev>   # panel poll
```

`<rev>` is a millisecond timestamp. One command is kept; the panel applies it once.

## Access

`/molstar/command`, `/current`, `/debug`, `/version`, `/report` and `/api` are
anonymous routes: a local process can queue commands and read state without the
browser's session Cookie. Structure bytes (`/structure`, `/files`, `/pdb`),
`/roots` and the viewer assets still require the authenticated page Peer.

## Actions

| action | fields | purpose |
|---|---|---|
| `open` | `pdbId` \| `path` \| `text` (+`format`) | replace the scene with a structure |
| `append` | same | same path, kept for compatibility |
| `set` | `spec` (JSON) | apply any subset of the spec keys below |
| `style` | `style`, `colorTheme`, `color`, `background`, `outline`, `spin`, `reset` | shorthand for the left-panel controls |
| `focus` | `target=ligand` | move the camera to the ligand |
| `clear` | — | empty the scene |
| `call` | `method`, `args` (JSON array) | **call any viewer method or module helper** |
| `capabilities` | — | report every callable name to `/molstar/debug` |

## `set` spec keys

```
baseStyle preset theme palette color representation chains opacity
ligandColor ligandsVisible ligandRepresentation ligandTheme
water hydrogens symmetry pocketsVisible pharmacophoreVisible
outline shadow occlusion background reset spin
chain chainRepresentation chainColor chainOpacity chainVisible
chainTheme chainPalette
```

Notes:
- `theme` / `palette` are global: they recolour every component.
- `chain` + `chainColor` colours one chain, **uniform only** (hex value).
- `chain` + `chainTheme` (+`chainPalette`) recolours one chain's existing layer
  with a theme, e.g. `{"chain":"A","chainTheme":"sequence-id","chainPalette":"blue"}`.
  This is the "restore the default per-chain look" path.
- `representation` + `chains` rebuilds per-chain layers; the panel fills `chains`
  with every polymer chain when omitted.
- Palettes: `rainbow blue sunset ocean forest pastel warm cool`.
- Themes: `sequence-id chain-id element-symbol uniform hydrophobicity
  residue-charge secondary-structure`.

## Escape hatch: `call`

Anything the build exports is callable without a new spec key:

```
GET /molstar/command?action=call&method=setSpin&args=[true]
GET /molstar/command?action=call&method=toggleSymmetry&args=[]
GET /molstar/command?action=call&method=updateLayerColor&args=["A","cartoon","sequence-id",{"rainbowPalette":"blue"}]
```

Resolution order: viewer instance method → module export (module helpers receive
the Mol\* plugin as their first argument). The result is posted to
`/molstar/report` and visible in `/molstar/debug` (`lastReport.result`).

## Discovery

```
GET /molstar/command?action=capabilities
GET /molstar/api          # instance methods + module helpers + spec keys
GET /molstar/debug        # polls, lastReport{applied,failed}, capabilities
GET /molstar/current      # last structure this Host opened
```

`/molstar/api` answers `409` until the panel has reported capabilities once.

## Structures

| route | purpose |
|---|---|
| `/molstar/pdb?id=7TDW` | RCSB download through the Host (page CSP blocks direct calls) |
| `/molstar/structure?path=...` | one local structure file as text |
| `/molstar/files?dir=...` | structure files in a folder |
| `/molstar/roots` | workspace roots known to this Harness |
