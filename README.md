# Molecular structure viewer

Opens a structure in a dialog over the conversation, lists the structure files
of a folder, and turns a click on an atom into a reference line in the draft.

## What it does

- A small molecule button in the composer tool row opens the viewer as a **right
  Sidebar page**, so it docks, splits and stays open like the other Sidebar
  pages. Profiles without the Sidebar fall back to an overlay dialog.
- The Sidebar's start page lists it as its own entry, next to the other tools.
- The page reads `.pdb`, `.cif`/`.mmcif`, `.sdf`/`.mol`/`.mol2`, `.xyz` and
  `.pdbqt` files through this bundle's Host route. Files never leave the machine.
- **List folder** lists structure files in the configured root (or a typed
  directory) and offers them as chips.
- Clicking an atom shows its residue; **Insert reference** writes
  `<file> <chain>:<resSeq> <resName>` at the composer caret.
- The Host remembers the last opened structure, so reopening the page restores
  it and the current agent turn can refer to the same file.

## Limitations of this version

- `viewer/` ships a **placeholder** viewer, not Mol*: PDB only, one picked atom
  at a time, no surfaces, no cartoon, no CIF. It exists so the plugin can be
  installed and exercised end to end; replace it with a Mol* build (below).
- No agent-facing tool yet. The host half exposes routes only
  (`/molstar/files`, `/molstar/structure`, `/molstar/current`,
  `/molstar/viewer/*`); a `molstar_open` tool needs `@deepseek-ai/dsh-tools`
  resolution from the installation and is the next step.
- One structure at a time; no multi-model alignment, no trajectory.

## Replacing the placeholder with Mol*

1. Build QB-molstar's `easy-viewer` app:
   `node ./scripts/build.mjs -a easy-viewer --prd` (in that repository) and copy
   `build/easy-viewer/*` into this package's `viewer/` directory.
2. Keep the module contract this bundle calls:

   ```js
   export async function createViewer(container, { onSelection }) {
     // mount Mol*, call onSelection({ chain, resSeq, resName, atom, isHet })
     return { loadStructure, getSelection, clearSelection, screenshot, dispose }
   }
   ```

   Write `viewer/molstar.js` as a thin adapter over `molstar.EasyViewer` (the
   production build is a UMD bundle exposing `window.molstar`); the adapter is
   the only file that knows about Mol*.
3. Reload the page. Cached viewer assets revalidate (`cache-control: no-cache`).

## Configuration

The bundle patch sets `root`; relative structure paths resolve against it, and
`null` means the Host process working directory.

```yaml
- insert:
    - id: molstar
      name: 'dsh-molstar'
      config:
        root: null
```

## Routes

| Route | Purpose |
|---|---|
| `/molstar/viewer/*` | Viewer assets (JS, CSS, wasm, worker chunks) |
| `/molstar/files?dir=` | Structure files in a directory |
| `/molstar/structure?path=` | One structure file as text (≤64 MiB) |
| `/molstar/current` | Last structure this Host opened |

## Development

```bash
node --check index.js
node --check client.js
node --check viewer/molstar.js
```

Install the directory with **Plugins → Add plugin** or `plugin_manager
install_bundle`; the plugin appears as `molstar` and adds a button to the
composer tool row.

## License

MIT for this bundle. Mol* is MIT; PyMOL is not involved.
