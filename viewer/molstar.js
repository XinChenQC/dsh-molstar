/**
 * Minimal stand-in for a Mol* viewer build.
 *
 * This file exists so the DSH plugin can be installed, opened and exercised
 * before a real viewer build is vendored into `viewer/`. It draws a C-alpha
 * trace plus hetero atoms of a PDB file on a 2D canvas, supports rotate, zoom
 * and click-to-pick, and exposes the same small contract the real adapter
 * implements:
 *
 *   const viewer = await createViewer(container, { onSelection })
 *   await viewer.loadStructure({ text, format, label })
 *   viewer.getSelection() -> { chain, resSeq, resName, atom, isHet } | null
 *   viewer.focus(selection) / viewer.dispose() / viewer.screenshot()
 *
 * Replace this file (and the rest of `viewer/`) with the production
 * `build/easy-viewer/` output of QB-molstar and keep the same exported
 * `createViewer` name via `viewer/adapter.js`; see `scripts/vendor-viewer.mjs`.
 *
 * @module dsh-molstar/viewer
 */

const CA_COLOR = '#3d7bbf'
const HET_COLOR = '#c46a1f'
const PICK_RADIUS = 10

/**
 * Parse PDB ATOM/HETATM records.
 * @param {string} text - PDB file content.
 * @returns {{ atoms: Array<object>, residues: Array<object> }}
 */
function parsePdb(text) {
  const atoms = []
  const residues = new Map()
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('ATOM') && !line.startsWith('HETATM')) continue
    const x = Number.parseFloat(line.slice(30, 38))
    const y = Number.parseFloat(line.slice(38, 46))
    const z = Number.parseFloat(line.slice(46, 54))
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
    const atom = {
      serial: Number.parseInt(line.slice(6, 11), 10) || atoms.length + 1,
      atom: line.slice(12, 16).trim(),
      resName: line.slice(17, 20).trim(),
      chain: line.slice(21, 22).trim() || 'A',
      resSeq: Number.parseInt(line.slice(22, 26), 10) || 0,
      x, y, z,
      element: line.slice(76, 78).trim() || line.slice(12, 14).trim().slice(0, 1),
      isHet: line.startsWith('HETATM'),
    }
    atoms.push(atom)
    const key = `${atom.chain}:${atom.resSeq}:${atom.resName}`
    if (!residues.has(key)) residues.set(key, { key, chain: atom.chain, resSeq: atom.resSeq, resName: atom.resName, atoms: [] })
    residues.get(key).atoms.push(atom)
  }
  return { atoms, residues: [...residues.values()] }
}

/**
 * Pick the atoms drawn as the backbone: C-alpha when present, otherwise the
 * first atom of each residue, plus every hetero atom.
 */
function traceAtoms(parsed) {
  const polymer = []
  for (const residue of parsed.residues) {
    if (residue.atoms.every((atom) => atom.isHet)) continue
    const alpha = residue.atoms.find((atom) => atom.atom === 'CA' && !atom.isHet)
    polymer.push(alpha ?? residue.atoms.find((atom) => !atom.isHet) ?? residue.atoms[0])
  }
  return { polymer, hetero: parsed.atoms.filter((atom) => atom.isHet) }
}

function centerAndScale(atoms) {
  const center = { x: 0, y: 0, z: 0 }
  for (const atom of atoms) { center.x += atom.x; center.y += atom.y; center.z += atom.z }
  const count = Math.max(1, atoms.length)
  center.x /= count; center.y /= count; center.z /= count
  let radius = 0
  for (const atom of atoms) {
    const dx = atom.x - center.x
    const dy = atom.y - center.y
    const dz = atom.z - center.z
    radius = Math.max(radius, Math.sqrt(dx * dx + dy * dy + dz * dz))
  }
  return { center, radius: Math.max(radius, 1) }
}

/**
 * Create a viewer bound to one container element.
 * @param {HTMLElement} container - element the canvas fills.
 * @param {{ onSelection?: (selection: object | null) => void }} [options]
 * @returns {Promise<object>} viewer handle.
 */
export async function createViewer(container, options = {}) {
  const doc = container.ownerDocument
  const canvas = doc.createElement('canvas')
  canvas.style.width = '100%'
  canvas.style.height = '100%'
  canvas.style.display = 'block'
  canvas.style.cursor = 'grab'
  canvas.setAttribute('role', 'img')
  canvas.setAttribute('aria-label', 'Molecular structure view')
  container.appendChild(canvas)
  const context = canvas.getContext('2d')

  let atoms = []
  let hetero = []
  let frame = null
  let selected = null
  let rotation = { x: -0.35, y: 0.6 }
  let zoom = 1
  let dragging = null
  let disposed = false
  const onSelection = typeof options.onSelection === 'function' ? options.onSelection : () => {}

  function resize() {
    const ratio = window.devicePixelRatio || 1
    const width = Math.max(1, container.clientWidth)
    const height = Math.max(1, container.clientHeight)
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
    context.setTransform(ratio, 0, 0, ratio, 0, 0)
    draw()
  }

  function project(atom) {
    const { center, radius } = frame
    const cosY = Math.cos(rotation.y)
    const sinY = Math.sin(rotation.y)
    const cosX = Math.cos(rotation.x)
    const sinX = Math.sin(rotation.x)
    const x0 = atom.x - center.x
    const y0 = atom.y - center.y
    const z0 = atom.z - center.z
    const x1 = x0 * cosY + z0 * sinY
    const z1 = -x0 * sinY + z0 * cosY
    const y2 = y0 * cosX - z1 * sinX
    const z2 = y0 * sinX + z1 * cosX
    const width = container.clientWidth
    const height = container.clientHeight
    const scale = (Math.min(width, height) * 0.42 * zoom) / radius
    return { x: width / 2 + x1 * scale, y: height / 2 - y2 * scale, depth: z2, scale }
  }

  function draw() {
    if (disposed || !context) return
    const width = container.clientWidth
    const height = container.clientHeight
    context.clearRect(0, 0, width, height)
    if (frame === null) return

    const projected = atoms.map((atom) => ({ atom, point: project(atom) }))
    projected.sort((a, b) => a.point.depth - b.point.depth)

    context.lineWidth = 1.4
    context.strokeStyle = CA_COLOR
    context.globalAlpha = 0.85
    context.beginPath()
    let previousChain = null
    let previous = null
    for (const item of projected) {
      if (item.atom.isHet) continue
      if (previous !== null && previousChain === item.atom.chain) {
        const distance = Math.hypot(item.point.x - previous.x, item.point.y - previous.y)
        if (distance < 24) {
          context.moveTo(previous.x, previous.y)
          context.lineTo(item.point.x, item.point.y)
        }
      }
      previous = item.point
      previousChain = item.atom.chain
    }
    context.stroke()

    for (const item of projected) {
      const isSelected = selected !== null && item.atom.serial === selected.serial
      context.globalAlpha = item.atom.isHet ? 0.95 : 0.9
      context.fillStyle = isSelected ? '#e0483c' : item.atom.isHet ? HET_COLOR : CA_COLOR
      const size = isSelected ? 5.5 : item.atom.isHet ? 3.2 : 1.9
      context.beginPath()
      context.arc(item.point.x, item.point.y, size, 0, Math.PI * 2)
      context.fill()
    }
    context.globalAlpha = 1

    if (selected !== null) {
      const point = project(selected)
      const label = `${selected.resName} ${selected.chain}:${selected.resSeq}${selected.atom ? ` ${selected.atom}` : ''}`
      context.font = '12px ui-sans-serif, system-ui, sans-serif'
      const padding = 6
      const textWidth = context.measureText(label).width
      const boxX = Math.min(Math.max(8, point.x + 8), width - textWidth - padding * 2 - 8)
      const boxY = Math.max(8, point.y - 26)
      context.fillStyle = 'rgba(0,0,0,0.72)'
      context.fillRect(boxX, boxY, textWidth + padding * 2, 20)
      context.fillStyle = '#ffffff'
      context.fillText(label, boxX + padding, boxY + 14)
    }
  }

  function pick(event) {
    if (frame === null) return null
    const rect = canvas.getBoundingClientRect()
    const x = event.clientX - rect.left
    const y = event.clientY - rect.top
    let best = null
    let bestDistance = PICK_RADIUS
    for (const atom of atoms) {
      const point = project(atom)
      const distance = Math.hypot(point.x - x, point.y - y)
      const bias = atom.isHet ? -2 : 0
      if (distance + bias < bestDistance) {
        bestDistance = distance + bias
        best = atom
      }
    }
    return best
  }

  function pointerDown(event) {
    canvas.setPointerCapture?.(event.pointerId)
    dragging = { x: event.clientX, y: event.clientY, rotation: { ...rotation }, moved: false }
    canvas.style.cursor = 'grabbing'
  }

  function pointerMove(event) {
    if (dragging === null) return
    const dx = event.clientX - dragging.x
    const dy = event.clientY - dragging.y
    if (Math.abs(dx) + Math.abs(dy) > 3) dragging.moved = true
    rotation = { x: dragging.rotation.x + dy * 0.01, y: dragging.rotation.y + dx * 0.01 }
    draw()
  }

  function pointerUp(event) {
    const wasDragging = dragging
    dragging = null
    canvas.style.cursor = 'grab'
    if (wasDragging !== null && wasDragging.moved) return
    const atom = pick(event)
    selected = atom
    draw()
    onSelection(atom === null ? null : {
      chain: atom.chain,
      resSeq: atom.resSeq,
      resName: atom.resName,
      atom: atom.atom,
      isHet: atom.isHet,
      serial: atom.serial,
    })
  }

  function wheel(event) {
    event.preventDefault()
    zoom = Math.min(6, Math.max(0.3, zoom * (event.deltaY > 0 ? 0.92 : 1.08)))
    draw()
  }

  canvas.addEventListener('pointerdown', pointerDown)
  canvas.addEventListener('pointermove', pointerMove)
  canvas.addEventListener('pointerup', pointerUp)
  canvas.addEventListener('pointercancel', pointerUp)
  canvas.addEventListener('wheel', wheel, { passive: false })
  const observer = new ResizeObserver(() => resize())
  observer.observe(container)

  return {
    /**
     * Load one structure.
     * @param {{ text: string, format?: string, label?: string }} input - structure content.
     */
    async loadStructure(input) {
      const text = String(input && input.text ? input.text : '')
      const parsed = parsePdb(text)
      const traced = traceAtoms(parsed)
      atoms = [...traced.polymer, ...traced.hetero]
      hetero = traced.hetero
      if (atoms.length === 0) throw new Error('No atoms found. The bundled placeholder viewer parses PDB only.')
      frame = centerAndScale(atoms)
      selected = null
      zoom = 1
      rotation = { x: -0.35, y: 0.6 }
      resize()
      onSelection(null)
      return { atomCount: atoms.length, residueCount: parsed.residues.length, heteroCount: hetero.length, label: input?.label ?? '' }
    },

    /** Current picked atom ({ chain, resSeq, resName, atom, isHet }) or null. */
    getSelection() {
      return selected === null ? null : {
        chain: selected.chain,
        resSeq: selected.resSeq,
        resName: selected.resName,
        atom: selected.atom,
        isHet: selected.isHet,
        serial: selected.serial,
      }
    },

    /** Clear the current pick. */
    clearSelection() {
      selected = null
      draw()
      onSelection(null)
    },

    /** PNG data URL of the current frame. */
    screenshot() {
      return canvas.toDataURL('image/png')
    },

    /** Release every listener and node this viewer owns. */
    dispose() {
      disposed = true
      observer.disconnect()
      canvas.removeEventListener('pointerdown', pointerDown)
      canvas.removeEventListener('pointermove', pointerMove)
      canvas.removeEventListener('pointerup', pointerUp)
      canvas.removeEventListener('pointercancel', pointerUp)
      canvas.removeEventListener('wheel', wheel)
      canvas.remove()
    },
  }
}
