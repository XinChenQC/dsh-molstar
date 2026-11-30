/**
 * Host half of the Mol* viewer bundle.
 *
 * Two jobs, both local:
 *  - serve the viewer asset folder (a Mol* build, or the bundled minimal
 *    placeholder) under `/molstar/viewer/`, because the viewer resolves its own
 *    chunks and workers against its document origin;
 *  - answer structure reads for the Client panel: list structure files in a
 *    directory and return one file's bytes as text.
 *
 * Nothing here reaches the network. The Client half renders the panel; the
 * structure files stay on disk and are read on demand.
 */

import { readFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** Public mount point for the viewer asset folder. */
const VIEWER_BASE = '/molstar/viewer'

/** Route prefix claimed for every request of this plugin. */
const BASE = '/molstar'

/** Directory holding the viewer build shipped with this package. */
const VIEWER_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'viewer')

/** Structure formats the panel opens. */
const STRUCTURE_EXTENSIONS = new Set(['.pdb', '.ent', '.cif', '.mmcif', '.mcif', '.sdf', '.mol', '.mol2', '.xyz', '.pdbqt'])

/** Files larger than this are refused instead of loaded into the panel. */
const MAX_STRUCTURE_BYTES = 64 * 1024 * 1024

const CONTENT_TYPES = new Map([
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.wasm', 'application/wasm'],
  ['.map', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.html', 'text/html; charset=utf-8'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.glb', 'model/gltf-binary'],
  ['.data', 'application/octet-stream'],
  ['.bin', 'application/octet-stream'],
])

/** Structure format label for a path, or null when the extension is unsupported. */
function structureFormat(file) {
  const extension = path.extname(file).toLowerCase()
  if (!STRUCTURE_EXTENSIONS.has(extension)) return null
  if (extension === '.pdb' || extension === '.ent' || extension === '.pdbqt') return 'pdb'
  if (extension === '.mol' || extension === '.mol2' || extension === '.sdf') return 'sdf'
  if (extension === '.xyz') return 'xyz'
  return 'cif'
}

function text(status, body, cache = 'no-store') {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': cache },
  })
}

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

function notFound() {
  return text(404, 'Not found')
}

/** Resolve a request pathname to a file inside {@link VIEWER_ROOT}, or null. */
function resolveViewerFile(pathname) {
  let relative
  try {
    relative = decodeURIComponent(pathname.slice(VIEWER_BASE.length + 1))
  } catch {
    return null
  }
  if (relative === '' || relative.includes('\0')) return null
  const file = path.resolve(VIEWER_ROOT, relative)
  if (file !== VIEWER_ROOT && !file.startsWith(VIEWER_ROOT + path.sep)) return null
  return file
}

async function serveViewerAsset(pathname) {
  const file = resolveViewerFile(pathname)
  if (file === null) return notFound()
  try {
    const info = await stat(file)
    if (!info.isFile()) return notFound()
    const body = await readFile(file)
    return new Response(body, {
      status: 200,
      headers: {
        'content-type': CONTENT_TYPES.get(path.extname(file).toLowerCase()) ?? 'application/octet-stream',
        'content-length': String(body.byteLength),
        'cache-control': 'no-cache',
        'x-content-type-options': 'nosniff',
      },
    })
  } catch {
    return notFound()
  }
}

/** Resolve one structure path against the configured root. */
function resolveStructure(value, root) {
  if (typeof value !== 'string' || value.trim() === '') return null
  const trimmed = value.trim()
  const absolute = path.isAbsolute(trimmed) ? trimmed : path.resolve(root, trimmed)
  const format = structureFormat(absolute)
  if (format === null) return null
  return { file: absolute, format }
}

/**
 * Build the plugin's request handler over a resolved root and the shared
 * "last opened" record.
 * @param {() => string} getRoot - current structure root directory.
 * @param {{ current: { path: string | null, format: string | null, updatedAt: string | null } }} state - shared record.
 * @param {boolean} hasConfiguredRoot - whether the row configured `root`.
 * @returns {(request: Request) => Promise<Response>} Fetch handler.
 */
function createHandler(getRoot, state, hasConfiguredRoot) {
  return async (request) => {
    const url = new URL(request.url, 'http://localhost')
    const pathname = url.pathname

    if (pathname === VIEWER_BASE || pathname.startsWith(VIEWER_BASE + '/')) {
      return serveViewerAsset(pathname)
    }

    if (pathname === BASE + '/current') {
      return json(state.current)
    }

    if (pathname === BASE + '/files') {
      const root = getRoot()
      const directory = url.searchParams.get('dir')
      if (!directory && !hasConfiguredRoot) {
        return json({ directory: null, files: [], error: 'No structure root configured: type a folder path, or set config.root in the patch.' }, 400)
      }
      const target = directory ? (path.isAbsolute(directory) ? directory : path.resolve(root, directory)) : root
      try {
        const entries = await readdir(target, { withFileTypes: true })
        const files = []
        for (const entry of entries) {
          if (!entry.isFile()) continue
          if (structureFormat(entry.name) === null) continue
          files.push({ name: entry.name, path: path.join(target, entry.name) })
        }
        files.sort((a, b) => a.name.localeCompare(b.name))
        return json({ directory: target, files: files.slice(0, 500) })
      } catch (error) {
        return json({ directory: target, files: [], error: String(error && error.message ? error.message : error) }, 404)
      }
    }

    if (pathname === BASE + '/structure') {
      const resolved = resolveStructure(url.searchParams.get('path'), getRoot())
      if (resolved === null) return text(400, 'Unsupported or missing structure path')
      try {
        const info = await stat(resolved.file)
        if (!info.isFile()) return text(404, 'Not a file')
        if (info.size > MAX_STRUCTURE_BYTES) return text(413, `Structure is larger than ${MAX_STRUCTURE_BYTES} bytes`)
        const body = await readFile(resolved.file, 'utf8')
        state.current = { path: resolved.file, format: resolved.format, updatedAt: new Date().toISOString() }
        return new Response(body, {
          status: 200,
          headers: {
            'content-type': 'text/plain; charset=utf-8',
            'cache-control': 'no-store',
            'x-molstar-format': resolved.format,
            'x-molstar-path': encodeURIComponent(resolved.file),
          },
        })
      } catch {
        return text(404, 'Structure file could not be read')
      }
    }

    return notFound()
  }
}

export const inject = ['webServer']

/**
 * Claim the plugin's route for as long as it is mounted.
 * @param {import('cordis').Context} ctx - owning Context; the effect owns the route.
 * @param {{ root?: string | null }} [config] - row configuration.
 */
export function apply(ctx, config) {
  const configuredRoot = config && typeof config.root === 'string' && config.root.trim() !== '' ? config.root : null
  const getRoot = () => configuredRoot ?? process.cwd()
  const state = { current: { path: null, format: null, updatedAt: null } }

  ctx.effect(
    () => ctx.webServer.register({ kind: 'prefix', path: BASE, resource: createHandler(getRoot, state, configuredRoot !== null) }),
    'molstar: viewer and structure routes',
  )
}
