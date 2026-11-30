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

/** Map this plugin's format labels onto the ones Mol* expects. */
function molstarFormat(format) {
  const value = String(format || 'pdb').toLowerCase()
  if (value === 'cif' || value === 'mmcif' || value === 'mcif') return 'mmcif'
  return value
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

    /** Current selection, when this build supports it. */
    getSelection() {
      return viewer && typeof viewer.getSelection === 'function' ? viewer.getSelection() : null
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
