/**
 * Adapter over the QB-molstar `easy-viewer` production build.
 *
 * The build is a UMD bundle that exposes `window.molstar`; this module injects
 * its stylesheet and script once, then hands the panel a small contract:
 *
 *   const viewer = await createViewer(container, { onSelection })
 *   await viewer.loadStructure({ text, format, label })
 *   viewer.getSelection() / viewer.clearSelection() / viewer.dispose()
 *
 * `loadStructure` replaces what is shown: Mol*'s `loadInputs` only ever adds to
 * the scene, so a replacing load disposes the EasyViewer instance and creates a
 * fresh one in the same container. That is the only reliable way to drop every
 * state node the previous structure left behind.
 */

const BUILD_URL = new URL('./molstar.build.js', import.meta.url).href
const CSS_URL = new URL('./molstar.css', import.meta.url).href

let loading = null

/**
 * Load the viewer build once per page and version.
 * A new version discards the previously mounted `window.molstar`, so a rebuilt
 * bundle replaces the running one without reloading the whole page.
 * @param {string} version - build version from the Host.
 * @returns {Promise<any>} the `molstar` global.
 */
function loadBuild(version) {
  const tag = String(version || 'dev')
  if (typeof window !== 'undefined' && window.__qbMolstarVersion === tag && window.molstar && window.molstar.EasyViewer) {
    return Promise.resolve(window.molstar)
  }
  if (loading !== null && loading.tag === tag) return loading.promise
  if (typeof window !== 'undefined') {
    try { delete window.molstar } catch { window.molstar = undefined }
    window.__qbMolstarVersion = tag
  }
  const promise = new Promise((resolve, reject) => {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = `${CSS_URL}?v=${encodeURIComponent(tag)}`
    link.dataset.dshPlugin = 'molstar'
    document.head.appendChild(link)

    const script = document.createElement('script')
    script.src = `${BUILD_URL}?v=${encodeURIComponent(tag)}`
    script.async = true
    script.onload = () => {
      if (window.molstar && window.molstar.EasyViewer) resolve(window.molstar)
      else reject(new Error('The viewer build loaded without exposing molstar.EasyViewer.'))
    }
    script.onerror = () => reject(new Error('The viewer build could not be loaded.'))
    document.head.appendChild(script)
  })
  loading = { tag, promise }
  return promise
}

/** Parse `#rrggbb`, `rrggbb` or a number into the 0xRRGGBB Mol* expects. */
function toColorNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  const text = String(value || '').trim().replace(/^#/, '')
  if (/^[0-9a-fA-F]{6}$/.test(text)) return Number.parseInt(text, 16)
  if (/^[0-9a-fA-F]{3}$/.test(text)) {
    const [r, g, b] = text.split('')
    return Number.parseInt(`${r}${r}${g}${g}${b}${b}`, 16)
  }
  return 0xffffff
}

/** Map this plugin's format labels onto the ones Mol* expects. */
function molstarFormat(format) {
  const value = String(format || 'pdb').toLowerCase()
  if (value === 'cif' || value === 'mmcif' || value === 'mcif') return 'mmcif'
  return value
}

/** Ligand components of the loaded structure, found by the easy-viewer's tags. */
function ligandComponents(viewer) {
  const structures = viewer && viewer.plugin && viewer.plugin.managers && viewer.plugin.managers.structure
    ? viewer.plugin.managers.structure.hierarchy.current.structures
    : []
  const found = []
  for (const structure of structures) {
    for (const component of structure.components) {
      const tags = (component.cell && component.cell.transform && component.cell.transform.tags) || []
      const params = component.cell && component.cell.transform ? component.cell.transform.params : undefined
      // Glycans and other branched residues are classified as `branched`, not
      // `ligand`, but they still need ligand styling — otherwise Mol* keeps its
      // carbohydrate (SNFG) representation and the panel's ligand row points at
      // the wrong component.
      const isLigand = tags.includes('structure-component-static-ligand')
        || tags.includes('structure-component-static-branched')
        || (params && params.type && params.type.name === 'static'
          && (params.type.params === 'ligand' || params.type.params === 'branched'))
      if (isLigand) found.push(component)
    }
  }
  return found
}

/**
 * Set the scene background. Mol* only takes flat colours, so the gradient
 * variants paint a CSS gradient behind a transparent canvas and fall back to a
 * flat colour when the canvas cannot be made transparent.
 * @param {HTMLElement} container - the panel body.
 * @param {any} viewer - the EasyViewer instance.
 * @param {string} value - colour, or a gradient keyword.
 */
function applyBackground(container, viewer, value) {
  const name = String(value).toLowerCase()
  const gradients = {
    'blue-black': 'linear-gradient(180deg, #0a1a2f 0%, #000000 100%)',
    'gradient': 'linear-gradient(180deg, #0a1a2f 0%, #000000 100%)',
    'blue-black-gradient': 'linear-gradient(180deg, #0a1a2f 0%, #000000 100%)',
  }
  const gradient = gradients[name]
  if (gradient) {
    container.style.background = gradient
    let transparent = false
    try {
      if (viewer.plugin && viewer.plugin.canvas3d) {
        viewer.plugin.canvas3d.setProps({ transparentBackground: true })
        transparent = true
      }
    } catch { /* fall back to a flat colour */ }
    if (!transparent) {
      try { if (typeof viewer.setBackground === 'function') viewer.setBackground('#0a1a2f') } catch { /* optional */ }
    }
    return
  }
  container.style.background = ''
  try {
    if (viewer.plugin && viewer.plugin.canvas3d) viewer.plugin.canvas3d.setProps({ transparentBackground: false })
  } catch { /* optional */ }
  try { if (typeof viewer.setBackground === 'function') viewer.setBackground(toColorNumber(value)) } catch { /* optional */ }
}

/**
 * Create one viewer bound to a container element.
 * @param {HTMLElement} container - element the viewer fills.
 * @param {{ onSelection?: (selection: object | null) => void }} [options]
 * @returns {Promise<object>} viewer handle.
 */
export async function createViewer(container, options = {}) {
  const lib = await loadBuild(options.version)
  const onSelection = typeof options.onSelection === 'function' ? options.onSelection : () => {}

  let generation = 0
  let viewer = null
  let releaseSelection = () => {}
  let host = null

  /**
   * Mount a fresh EasyViewer in a fresh child element.
   * @returns {Promise<void>}
   */
  async function mount() {
    generation += 1
    // Drop every node the previous instance (or a duplicated mount) left behind.
    while (container.firstChild) container.removeChild(container.firstChild)
    host = document.createElement('div')
    host.id = `qb-molstar-${generation}-${Math.random().toString(36).slice(2)}`
    host.style.cssText = 'position:absolute;inset:0;display:flex;overflow:hidden;min-width:0;min-height:0'
    container.appendChild(host)
    viewer = await lib.EasyViewer.create(host.id)
    releaseSelection = () => {}
    if (typeof viewer.onSelectionChange === 'function') {
      const dispose = viewer.onSelectionChange(onSelection)
      if (typeof dispose === 'function') releaseSelection = dispose
    }
  }

  /** Drop the current instance and everything the plugin put in the DOM. */
  function unmount() {
    try { releaseSelection() } catch { /* nothing to release */ }
    releaseSelection = () => {}
    try { if (viewer && typeof viewer.dispose === 'function') viewer.dispose() } catch { /* already gone */ }
    viewer = null
    if (host !== null) {
      host.remove()
      host = null
    }
  }

  await mount()

  return {
    /**
     * Add one more structure to the scene without dropping what is already
     * shown. Mol* keeps each load as its own structure, so a ligand appended
     * this way is never bonded to the protein that was already loaded.
     * @param {{ text: string, format?: string, label?: string }} input
     */
    async appendStructure(input) {
      const text = String((input && input.text) || '')
      const format = molstarFormat(input && input.format)
      const label = (input && input.label) || 'structure'
      if (!viewer) await mount()
      await viewer.loadInputs({ structures: [{ data: text, format, label }] })
      let count = 1
      try {
        const current = viewer.plugin && viewer.plugin.managers && viewer.plugin.managers.structure
          ? viewer.plugin.managers.structure.hierarchy.current
          : null
        if (current && Array.isArray(current.structures)) count = current.structures.length
      } catch { /* keep the assumed count */ }
      return { label, atomCount: null, count }
    },

    /**
     * Show exactly one structure, replacing whatever was shown before.
     * @param {{ text: string, format?: string, label?: string }} input
     */
    async loadStructure(input) {
      const text = String((input && input.text) || '')
      const format = molstarFormat(input && input.format)
      let label = (input && input.label) || 'structure'
      // Append mode: the Host sends `label=append::<name>` so a ligand can be
      // added to the scene without dropping what is already loaded. The client
      // half needs no change for this; the flag rides on the label.
      const append = label.startsWith('append::')
      if (append) label = label.slice('append::'.length) || 'structure'
      if (!append) {
        unmount()
        await mount()
      }
      await viewer.loadInputs({ structures: [{ data: text, format, label }] })
      let count = 1
      try {
        const current = viewer.plugin && viewer.plugin.managers && viewer.plugin.managers.structure
          ? viewer.plugin.managers.structure.hierarchy.current
          : null
        if (current && Array.isArray(current.structures)) count = current.structures.length
      } catch { /* keep the assumed count */ }
      return { label, atomCount: null, count }
    },

    /**
     * Replace the polymer representation on the given chains.
     * @param {string} type - EasyViewer representation type (`backbone` is the UI's "Tube").
     * @param {string[]} chains - chain identifiers to apply it to.
     */
    async setRepresentation(type, chains) {
      if (!viewer || typeof viewer.setChainPresentations !== 'function') return false
      const list = Array.isArray(chains) && chains.length > 0 ? chains : []
      if (list.length === 0) return false
      await viewer.setChainPresentations(list.map((chain) => ({ chain, layers: [{ type }] })))
      return true
    },

    /**
     * Everything this build can be told to do, for discovery.
     * @returns {{ instance: string[], helpers: string[] }}
     */
    capabilities() {
      const instance = []
      try {
        const seen = new Set()
        for (const source of [viewer, viewer ? Object.getPrototypeOf(viewer) : null]) {
          if (!source) continue
          for (const name of Object.getOwnPropertyNames(source)) {
            if (name === 'constructor' || seen.has(name)) continue
            try {
              if (typeof viewer[name] === 'function') {
                seen.add(name)
                instance.push(name)
              }
            } catch { /* ignore unreadable members */ }
          }
        }
      } catch { /* discovery is best effort */ }
      const helpers = Object.keys(lib).filter((name) => typeof lib[name] === 'function').sort()
      return { instance: instance.sort(), helpers }
    },

    /**
     * Call one viewer method, or one module helper (helpers take the Mol* plugin
     * as their first argument). This is the escape hatch for controls that do not
     * have a named spec key yet.
     * @param {string} method
     * @param {unknown[]} [args]
     */
    async call(method, args) {
      const name = String(method || '')
      if (name === '') throw new Error('missing method name')
      // The panel can only send query-string commands, so complex arguments
      // arrive as a JSON string. Parse it here instead of trusting the caller.
      let parsed = args
      if (typeof parsed === 'string') {
        try {
          const value = JSON.parse(parsed)
          parsed = Array.isArray(value) ? value : [value]
        } catch {
          parsed = [parsed]
        }
      }
      const list = Array.isArray(parsed) ? parsed : (parsed === undefined ? [] : [parsed])
      let out
      if (viewer && typeof viewer[name] === 'function') out = await viewer[name](...list)
      else if (typeof lib[name] === 'function') out = await lib[name](viewer.plugin, ...list)
      else throw new Error(`unknown method: ${name}`)
      let summary
      try { summary = typeof out === 'string' ? out : (JSON.stringify(out) ?? String(out)) } catch { summary = String(out) }
      return { method: name, result: String(summary).slice(0, 4000) }
    },

    /**
     * Apply one style spec covering the viewer's left-panel controls. Every key
     * is independent: one failing control never blocks the others.
     * @param {object} spec
     * @returns {Promise<{ applied: string[], failed: string[] }>}
     */
    async applySpec(spec) {
      const value = spec || {}
      const applied = []
      const failed = []
      const plugin = viewer && viewer.plugin ? viewer.plugin : null

      const run = async (key, fn) => {
        try {
          await fn()
          applied.push(key)
        } catch (error) {
          failed.push(`${key}: ${error && error.message ? error.message : String(error)}`)
        }
      }

      // Style presets: Flat (illustrative), Matte 3D, Reflective.
      const baseStyleMap = { flat: 'cartoon', cartoon: 'cartoon', illustrative: 'cartoon', matte: '3d', '3d': '3d', matte3d: '3d', reflective: 'reflective' }
      if (value.baseStyle) {
        const mode = baseStyleMap[String(value.baseStyle).toLowerCase()]
        if (mode) await run('baseStyle', () => viewer.setBaseStyle(mode))
      }
      if (value.preset) await run('preset', () => viewer.setStyle(String(value.preset)))

      // Colour theme (+ palette or uniform colour).
      if (value.theme || value.colorTheme) {
        const theme = String(value.theme || value.colorTheme)
        const opts = {}
        if (value.color) opts.uniformColor = toColorNumber(value.color)
        if (value.palette) {
          opts.chainPalette = String(value.palette)
          opts.rainbowPalette = String(value.palette)
        }
        await run('theme', () => viewer.setColorTheme(theme, Object.keys(opts).length > 0 ? opts : undefined))
        // The theme call covers every component; keep the ligand's element colours.
        if (value.ligandColor !== false) {
          await run('ligandColor', async () => {
            const ligands = ligandComponents(viewer)
            if (ligands.length === 0) return
            await viewer.plugin.managers.structure.component.updateRepresentationsTheme(ligands, { color: 'element-symbol' })
          })
        }
      }

      // Representation per chain (or every chain the client listed).
      if (value.representation) {
        const chains = Array.isArray(value.chains) && value.chains.length > 0 ? value.chains : []
        if (chains.length > 0) {
          const layers = [{ type: String(value.representation) }]
          if (value.opacity !== undefined) layers[0].alpha = Number(value.opacity)
          if (value.color) layers[0].color = 'uniform'
          if (value.color) layers[0].colorOptions = { uniformColor: toColorNumber(value.color) }
          await run('representation', () => viewer.setChainPresentations(chains.map((chain) => ({ chain, layers }))))
        } else {
          failed.push('representation')
        }
      }

      // One chain on its own.
      if (value.chain && (value.chainRepresentation || value.chainColor || value.chainVisible !== undefined)) {
        const chain = String(value.chain)
        if (value.chainVisible !== undefined) {
          await run('chainVisible', () => viewer.setChainVisible(chain, value.chainVisible === true || value.chainVisible === 'true'))
        }
        if (value.chainRepresentation) {
          const layer = { type: String(value.chainRepresentation) }
          if (value.chainColor) {
            layer.color = 'uniform'
            layer.colorOptions = { uniformColor: toColorNumber(value.chainColor) }
          }
          if (value.chainOpacity !== undefined) layer.alpha = Number(value.chainOpacity)
          await run('chainRepresentation', () => viewer.addChainPresentation({ chain, layers: [layer] }))
        }
      }

      // Re-colour one chain's existing layer: keeps its representation, changes
      // only the colour theme (e.g. restore the default `sequence-id` gradient).
      if (value.chain && value.chainTheme) {
        const chain = String(value.chain)
        const type = String(value.chainRepresentation || 'cartoon')
        const theme = String(value.chainTheme)
        const opts = {}
        if (value.chainPalette) opts.rainbowPalette = String(value.chainPalette)
        if (value.chainColor) opts.uniformColor = toColorNumber(value.chainColor)
        const options = Object.keys(opts).length > 0 ? opts : undefined
        await run('chainTheme', async () => {
          // `updateLayerColor` is a module-level helper taking the plugin first;
          // older builds may also expose it on the viewer handle.
          if (typeof lib.updateLayerColor === 'function') {
            await lib.updateLayerColor(viewer.plugin, chain, type, theme, options)
            return
          }
          if (typeof viewer.updateLayerColor === 'function') {
            await viewer.updateLayerColor(chain, type, theme, options)
            return
          }
          throw new Error('updateLayerColor unavailable')
        })
      }

      // Ligands.
      if (value.ligandsVisible !== undefined) {
        await run('ligandsVisible', () => viewer.setLigandsVisible(value.ligandsVisible === true || value.ligandsVisible === 'true'))
      }
      if (value.ligandRepresentation) {
        await run('ligandRepresentation', async () => {
          // Replace, do not stack: drop the ligand's current representations,
          // then add the requested one. Delete by state ref — the builder's
          // `to(cells).delete()` path resolves a node ref from the cell and
          // throws "Could not find node 'undefined'" for representation cells.
          const ligands = ligandComponents(viewer)
          const refs = ligands
            .flatMap((component) => component.representations || [])
            .map((repr) => repr && repr.cell && repr.cell.transform ? repr.cell.transform.ref : undefined)
            .filter((ref) => typeof ref === 'string' && ref.length > 0)
          if (refs.length > 0 && viewer.plugin && typeof viewer.plugin.build === 'function') {
            const builder = viewer.plugin.build()
            for (const ref of refs) builder.delete(ref)
            await builder.commit({ canUndo: 'Replace ligand representation' })
          }
          await viewer.addLigandLayer(String(value.ligandRepresentation))
        })
      }
      if (value.ligandTheme) {
        await run('ligandTheme', async () => {
          const ligands = ligandComponents(viewer)
          if (ligands.length === 0) return
          const theme = String(value.ligandTheme)
          const params = value.ligandColorValue ? { value: toColorNumber(value.ligandColorValue) } : undefined
          await viewer.plugin.managers.structure.component.updateRepresentationsTheme(ligands, { color: theme, colorParams: params })
        })
      }
      if (value.ligandColor) {
        // Runs after the theme block, so the red survives the element-symbol reset.
        await run('ligandColorValue', async () => {
          const ligands = ligandComponents(viewer)
          if (ligands.length === 0) throw new Error('no ligand in the structure')
          const color = toColorNumber(value.ligandColor)
          if (typeof viewer.updateLigandLayerColor === 'function') {
            await viewer.updateLigandLayerColor(ligands, 'uniform', { uniformColor: color })
            return
          }
          await viewer.plugin.managers.structure.component.updateRepresentationsTheme(ligands, {
            color: 'uniform',
            colorParams: { value: color },
          })
        })
      }

      // Display switches.
      if (value.water !== undefined) {
        await run('water', () => viewer.setWaterVisible(value.water === true || value.water === 'true'))
      }
      if (value.hydrogens) {
        const mode = String(value.hydrogens).toLowerCase()
        const mapped = mode === 'all' ? 'all' : mode === 'polar' ? 'polar' : 'none'
        await run('hydrogens', () => viewer.setHydrogens(mapped))
      }
      if (value.symmetry === true || value.symmetry === 'true') await run('symmetry', () => viewer.toggleSymmetry())
      if (value.pocketsVisible !== undefined) {
        await run('pocketsVisible', () => viewer.setPocketsVisible(value.pocketsVisible === true || value.pocketsVisible === 'true'))
      }
      if (value.pharmacophoreVisible !== undefined) {
        await run('pharmacophoreVisible', () => viewer.setPharmacophoreVisible(value.pharmacophoreVisible === true || value.pharmacophoreVisible === 'true'))
      }

      // Outline / shadow / occlusion postprocessing.
      if (value.outline !== undefined || value.shadow !== undefined || value.occlusion !== undefined) {
        await run('postprocessing', () => {
          if (!plugin || !plugin.canvas3d) throw new Error('no canvas')
          const next = {}
          if (value.outline !== undefined) {
            const text = String(value.outline)
            const off = text === 'none' || text === 'off' || text === 'false' || text === '0'
            next.outline = off ? { name: 'off', params: {} } : { name: 'on', params: { scale: Number(text) || 1, color: 0x000000, threshold: 0.33, overlap: true } }
          }
          if (value.shadow !== undefined) {
            next.shadow = value.shadow === true || value.shadow === 'true' ? { name: 'on', params: {} } : { name: 'off', params: {} }
          }
          if (value.occlusion !== undefined) {
            next.occlusion = value.occlusion === true || value.occlusion === 'true' ? { name: 'on', params: {} } : { name: 'off', params: {} }
          }
          plugin.canvas3d.setProps({ postprocessing: next })
        })
      }

      // View.
      if (value.reset === true || value.reset === 'true') await run('reset', () => viewer.resetCamera())
      if (value.spin !== undefined) await run('spin', () => viewer.setSpin(value.spin === true || value.spin === 'true'))
      if (value.background !== undefined) await run('background', () => applyBackground(container, viewer, value.background))

      return { applied, failed }
    },

    /** Move the camera to a point in structure coordinates. */
    focusPoint(point) {
      try {
        const p = point || {}
        const x = Number(p.x) || 0
        const y = Number(p.y) || 0
        const z = Number(p.z) || 0
        const radius = Math.max(4, Number(p.radius) || 20)
        const canvas = viewer && viewer.plugin ? viewer.plugin.canvas3d : null
        if (canvas && canvas.camera) {
          const target = new Float32Array([x, y, z])
          canvas.camera.setState({ target, radius }, 400)
          return true
        }
      } catch { /* fall through */ }
      return false
    },

    /** Current selection, when this build supports it. */
    getSelection() {
      return viewer && typeof viewer.getSelection === 'function' ? viewer.getSelection() : null
    },

    /**
     * Apply a small style command from the Host or the chat.
     * @param {{ style?: string, colorTheme?: string, background?: string, spin?: boolean, reset?: boolean }} spec
     */
    async applyStyle(spec) {
      const value = spec || {}
      if (value.reset === true) {
        try { if (viewer && typeof viewer.resetCamera === 'function') viewer.resetCamera() } catch { /* optional */ }
      }
      if (value.style) {
        try { if (viewer && typeof viewer.setStyle === 'function') viewer.setStyle(value.style) } catch { /* optional */ }
      }
      if (value.baseStyle) {
        try { if (viewer && typeof viewer.setBaseStyle === 'function') await viewer.setBaseStyle(value.baseStyle) } catch { /* optional */ }
      }
      if (value.colorTheme) {
        try {
          if (viewer && typeof viewer.setColorTheme === 'function') {
            await viewer.setColorTheme(value.colorTheme, value.color ? { uniformColor: toColorNumber(value.color) } : undefined)
          }
        } catch { /* optional */ }
      }
      if (value.outline !== undefined) {
        try {
          if (viewer.plugin && viewer.plugin.canvas3d) {
            const text = String(value.outline)
            const off = text === 'none' || text === 'off' || text === '0'
            viewer.plugin.canvas3d.setProps({
              postprocessing: {
                outline: off
                  ? { name: 'off', params: {} }
                  : { name: 'on', params: { scale: Number(text) || 1, color: 0x000000, threshold: 0.33, overlap: true } },
              },
            })
          }
        } catch { /* optional */ }
      }
      if (value.spin !== undefined) {
        try { if (viewer && typeof viewer.setSpin === 'function') viewer.setSpin(value.spin === true) } catch { /* optional */ }
      }
      if (value.background) applyBackground(container, viewer, value.background)
      return { ok: true, applied: Object.keys(value) }
    },

    /** Clear the current selection, when this build supports it. */
    clearSelection() {
      if (viewer && typeof viewer.clearSelection === 'function') viewer.clearSelection()
    },

    /** PNG data URL, when this build supports screenshots. */
    screenshot() {
      return viewer && typeof viewer.screenshot === 'function' ? viewer.screenshot() : ''
    },

    /** Release the viewer and its element. */
    dispose() {
      unmount()
    },
  }
}

export const create = createViewer
