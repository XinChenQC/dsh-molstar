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
 * Load the viewer build once per page.
 * @returns {Promise<any>} the `molstar` global.
 */
function loadBuild() {
  if (typeof window !== 'undefined' && window.molstar && window.molstar.EasyViewer) {
    return Promise.resolve(window.molstar)
  }
  if (loading !== null) return loading
  loading = new Promise((resolve, reject) => {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = CSS_URL
    link.dataset.dshPlugin = 'molstar'
    document.head.appendChild(link)

    const script = document.createElement('script')
    script.src = BUILD_URL
    script.async = true
    script.onload = () => {
      if (window.molstar && window.molstar.EasyViewer) resolve(window.molstar)
      else reject(new Error('The viewer build loaded without exposing molstar.EasyViewer.'))
    }
    script.onerror = () => reject(new Error('The viewer build could not be loaded.'))
    document.head.appendChild(script)
  })
  return loading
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
  const lib = await loadBuild()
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
     * Show exactly one structure, replacing whatever was shown before.
     * @param {{ text: string, format?: string, label?: string }} input
     */
    async loadStructure(input) {
      const text = String((input && input.text) || '')
      const format = molstarFormat(input && input.format)
      const label = (input && input.label) || 'structure'
      unmount()
      await mount()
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
