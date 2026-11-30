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
 * The easy-viewer's own UI (the left style/chain/ligand panel) is part of that
 * build, so it appears inside `container` exactly as it does in the app.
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
 * Empty the scene. `loadInputs` adds to whatever the plugin already shows, so a
 * replace has to clear the plugin state first.
 * @param {any} viewer - the EasyViewer instance.
 */
function clearScene(viewer) {
  try {
    if (viewer.plugin && typeof viewer.plugin.clear === 'function') {
      viewer.plugin.clear()
      return
    }
  } catch { /* fall through */ }
  try {
    const hierarchy = viewer.plugin && viewer.plugin.managers && viewer.plugin.managers.structure && viewer.plugin.managers.structure.hierarchy
    if (hierarchy && typeof hierarchy.clear === 'function') hierarchy.clear()
  } catch { /* nothing else to try */ }
}

/**
 * Create one viewer bound to a container element.
 * @param {HTMLElement} container - element the viewer fills.
 * @param {{ onSelection?: (selection: object | null) => void }} [options]
 * @returns {Promise<object>} viewer handle.
 */
export async function createViewer(container, options = {}) {
  const lib = await loadBuild()
  const id = `qb-molstar-${Math.random().toString(36).slice(2)}`
  const host = document.createElement('div')
  host.id = id
  host.style.cssText = 'position:absolute;inset:0;display:flex;overflow:hidden;min-width:0;min-height:0'
  container.appendChild(host)

  const viewer = await lib.EasyViewer.create(id)
  /** Structures loaded in this viewer, in insertion order; Open appends to it. */
  const structures = []
  const onSelection = typeof options.onSelection === 'function' ? options.onSelection : () => {}
  let releaseSelection = () => {}
  if (typeof viewer.onSelectionChange === 'function') {
    const dispose = viewer.onSelectionChange(onSelection)
    if (typeof dispose === 'function') releaseSelection = dispose
  }

  return {
    /**
     * Load one structure.
     * @param {{ text: string, format?: string, label?: string }} input
     * @param {{ append?: boolean }} [options] - append keeps what is already shown.
     */
    async loadStructure(input, options = {}) {
      const text = String((input && input.text) || '')
      const format = molstarFormat(input && input.format)
      const label = (input && input.label) || 'structure'
      const entry = { data: text, format, label }
      if (options.append === true && structures.length > 0) {
        structures.push(entry)
      } else {
        structures.splice(0, structures.length, entry)
        clearScene(viewer)
      }
      await viewer.loadInputs({ structures: structures.slice() })
      return { label, atomCount: null, count: structures.length }
    },

    /** How many structures this viewer holds. */
    structureCount() {
      return structures.length
    },

    /** Current selection, when this build supports it. */
    getSelection() {
      return typeof viewer.getSelection === 'function' ? viewer.getSelection() : null
    },

    /** Clear the current selection, when this build supports it. */
    clearSelection() {
      if (typeof viewer.clearSelection === 'function') viewer.clearSelection()
    },

    /** PNG data URL, when this build supports screenshots. */
    screenshot() {
      return typeof viewer.screenshot === 'function' ? viewer.screenshot() : ''
    },

    /** Release the viewer and its element. */
    dispose() {
      try { releaseSelection() } catch { /* nothing to release */ }
      try { if (typeof viewer.dispose === 'function') viewer.dispose() } catch { /* already gone */ }
      host.remove()
    },
  }
}

export const create = createViewer
