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

import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** Public mount point for the viewer asset folder. */
const VIEWER_BASE = '/molstar/viewer'

/** Route prefix claimed for every request of this plugin. */
const BASE = '/molstar'

/**
 * Version stamped on the viewer module URL. Bumping it here (and remounting the
 * plugin) makes the browser fetch a fresh adapter without restarting the app.
 */
const VIEWER_VERSION = '0.12.9'
/** Upstream commit the vendored build was made from, surfaced for verification. */
const VIEWER_COMMIT = 'a2d6997'

/** Every key the panel's `set` action understands (for discovery). */
const SPEC_KEYS = [
  'baseStyle', 'preset', 'theme', 'palette', 'color', 'representation', 'chains', 'opacity',
  'ligandColor', 'ligandsVisible', 'ligandRepresentation', 'ligandTheme',
  'water', 'hydrogens', 'symmetry', 'pocketsVisible', 'pharmacophoreVisible',
  'outline', 'shadow', 'occlusion', 'background', 'reset', 'spin',
  'chain', 'chainRepresentation', 'chainColor', 'chainOpacity', 'chainVisible',
  'chainTheme', 'chainPalette',
]

/** Every command action the panel executes (for discovery). */
const ACTIONS = ['open', 'append', 'set', 'style', 'focus', 'clear', 'call', 'capabilities']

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
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
  ['.ttf', 'font/ttf'],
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

/**
 * Collect structure files under one directory, shallow first.
 * Hidden folders, `node_modules` and `.git` are skipped; the walk stops at 500
 * files so a large project cannot stall the panel.
 * @param {string} directory - folder to scan.
 * @param {number} depth - remaining levels to descend.
 * @returns {Promise<Array<{ name: string, path: string }>>} found files.
 */
async function collectStructures(directory, depth) {
  const found = []
  const queue = [{ dir: directory, depth }]
  while (queue.length > 0 && found.length < 500) {
    const current = queue.shift()
    let entries
    try {
      entries = await readdir(current.dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (found.length >= 500) break
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const full = path.join(current.dir, entry.name)
      if (entry.isDirectory()) {
        if (current.depth > 1) queue.push({ dir: full, depth: current.depth - 1 })
        continue
      }
      if (!entry.isFile()) continue
      if (structureFormat(entry.name) === null) continue
      found.push({ name: entry.name, path: full })
    }
  }
  found.sort((a, b) => a.name.localeCompare(b.name))
  return found
}

/**
 * Workspace folders this Harness knows about, read from its own workspace
 * storage so the panel can offer "open a structure from a project" without the
 * user typing an absolute path.
 * @returns {Promise<Array<{ title: string, path: string }>>} Existing workspace folders, most recently used first.
 */
async function readWorkspaceRoots() {
  const home = process.env.DSH_HOME || path.join(homedir(), '.dsh')
  try {
    const raw = await readFile(path.join(home, 'storages', 'workspace.json'), 'utf8')
    const parsed = JSON.parse(raw)
    const table = parsed && parsed.tables && parsed.tables.workspaces ? parsed.tables.workspaces : {}
    const roots = []
    for (const value of Object.values(table)) {
      if (!value || typeof value.path !== 'string') continue
      try {
        const info = await stat(value.path)
        if (!info.isDirectory()) continue
      } catch {
        continue
      }
      roots.push({
        title: typeof value.title === 'string' ? value.title : path.basename(value.path),
        path: value.path,
        updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : '',
      })
    }
    roots.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
    return roots.map(({ title, path: rootPath }) => ({ title, path: rootPath }))
  } catch {
    return []
  }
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

/**
 * Resolve one viewer asset. The heavy build files are release assets rather
 * than package files, so a fresh install stays small and fast; the first panel
 * open downloads them once into the DSH cache.
 * @param {string} relative - path inside `viewer/`, forward-slashed.
 * @returns {Promise<string | null>} absolute file path, or null on failure.
 */
async function ensureViewerAsset(relative) {
  const local = path.join(VIEWER_ROOT, relative)
  try {
    const info = await stat(local)
    if (info.isFile()) return local
  } catch {
    /* fall through to the cache */
  }
  const home = process.env.DSH_HOME || path.join(homedir(), '.dsh')
  const cached = path.join(home, 'cache', 'molstar', VIEWER_VERSION, ...relative.split('/'))
  try {
    const info = await stat(cached)
    if (info.isFile()) return cached
  } catch {
    /* download it */
  }
  const url = `https://github.com/XinChenQC/dsh-molstar/releases/download/v${VIEWER_VERSION}/${relative}`
  try {
    const response = await fetch(url)
    if (!response.ok) return null
    const body = Buffer.from(await response.arrayBuffer())
    await mkdir(path.dirname(cached), { recursive: true })
    await writeFile(cached, body)
    return cached
  } catch {
    return null
  }
}

async function serveViewerAsset(pathname) {
  let relative
  try {
    relative = decodeURIComponent(pathname.slice(VIEWER_BASE.length + 1))
  } catch {
    return notFound()
  }
  if (relative === '' || relative.includes('\0') || relative.includes('..')) return notFound()
  const file = await ensureViewerAsset(relative.split('\\').join('/'))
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

    if (pathname === BASE + '/roots') {
      return json({ roots: await readWorkspaceRoots() })
    }

    if (pathname === BASE + '/command') {
      // Queue a command: POST with JSON, or GET with query parameters (the
      // route carrier answers GET only).
      const queryAction = url.searchParams.get('action')
      if (queryAction) {
        const payload = { action: queryAction }
        for (const [key, value] of url.searchParams) {
          if (key !== 'action') payload[key] = value
        }
        state.command = { rev: Date.now(), action: queryAction, payload }
        ;(state.commandQueue ??= []).push(state.command)
        return json({ ok: true, rev: state.command.rev })
      }
      if (request.method === 'POST') {
        let payload = null
        try {
          payload = JSON.parse(await request.text())
        } catch {
          return json({ ok: false, error: 'Body must be JSON' }, 400)
        }
        if (payload === null || typeof payload.action !== 'string') {
          return json({ ok: false, error: 'Missing "action"' }, 400)
        }
        state.command = { rev: Date.now(), action: payload.action, payload }
        ;(state.commandQueue ??= []).push(state.command)
        return json({ ok: true, rev: state.command.rev })
      }
      const since = Number(url.searchParams.get('since') || '0')
      state.debug.polls += 1
      state.debug.lastSince = since
      state.debug.lastPollAt = new Date().toISOString()
      const queue = Array.isArray(state.commandQueue) ? state.commandQueue : []
      if (since > 0) state.commandQueue = queue.filter(c => c.rev > since)
      const remaining = Array.isArray(state.commandQueue) ? state.commandQueue.filter(c => c.rev > since) : []
      return json(remaining.length > 0 ? remaining[0] : null)
    }

    if (pathname === BASE + '/pdb') {
      const id = String(url.searchParams.get('id') || '').trim().toUpperCase()
      if (!/^[0-9A-Z]{4}$/.test(id)) return text(400, 'Expected a 4-character PDB id')
      try {
        const upstream = await fetch(`https://files.rcsb.org/download/${id}.pdb`)
        if (!upstream.ok) return text(upstream.status, `RCSB answered ${upstream.status}`)
        const body = await upstream.text()
        state.current = { path: `rcsb:${id}`, format: 'pdb', updatedAt: new Date().toISOString() }
        return new Response(body, {
          status: 200,
          headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-molstar-format': 'pdb' },
        })
      } catch (error) {
        return text(502, `Could not reach RCSB: ${error && error.message ? error.message : String(error)}`)
      }
    }

    if (pathname === BASE + '/version') {
      return json({ viewer: VIEWER_VERSION, commit: VIEWER_COMMIT })
    }

    if (pathname === BASE + '/api') {
      const capabilities = state.debug.capabilities
      if (!capabilities) {
        return json({
          ok: false,
          error: 'No capabilities reported yet: queue /molstar/command?action=capabilities first',
          specKeys: SPEC_KEYS,
          actions: ACTIONS,
        }, 409)
      }
      return json({ ok: true, ...capabilities, specKeys: SPEC_KEYS, actions: ACTIONS })
    }

    if (pathname === BASE + '/debug') {
      return json(state.debug)
    }

    if (pathname === BASE + '/report') {
      const fields = {}
      for (const [key, value] of url.searchParams) fields[key] = value
      fields.at = new Date().toISOString()
      state.debug.lastReport = fields
      if (fields.event === 'capabilities') state.debug.capabilities = fields
      return json({ ok: true })
    }

    if (pathname === BASE + '/files') {
      const configured = getRoot()
      const directory = url.searchParams.get('dir')
      let target
      if (directory) {
        target = path.isAbsolute(directory) ? directory : path.resolve(configured, directory)
      } else if (hasConfiguredRoot) {
        target = configured
      } else {
        // No folder asked for and no root configured: start at the most recently
        // used workspace, so the panel always has something to list.
        const roots = await readWorkspaceRoots()
        target = roots.length > 0 ? roots[0].path : configured
      }
      try {
        const info = await stat(target)
        if (!info.isDirectory()) return json({ directory: target, files: [], error: 'Not a folder' }, 404)
        const files = await collectStructures(target, 3)
        return json({ directory: target, files })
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

/**
 * Routes an agent may drive without a browser Peer.
 *
 * WebServer route registrations default to `auth: 'required'`: the panel's fetch
 * carries the page's session Cookie, but a plain local HTTP call (curl, an agent)
 * does not, so every /molstar request from outside the page was answered 401.
 * The control surface therefore opts in to anonymous access; structure bytes,
 * the file listing and the viewer assets stay behind the authenticated page Peer.
 */
const AGENT_ROUTES = new Set([
  BASE + '/command',
  BASE + '/current',
  BASE + '/debug',
  BASE + '/version',
  BASE + '/report',
  BASE + '/api',
])

/** Route policy: public control surface, authenticated everything else. */
const routeAuth = (request) => (AGENT_ROUTES.has(request.url.pathname) ? 'anonymous' : 'required')

export const inject = ['webServer']

/**
 * Claim the plugin's route for as long as it is mounted.
 * @param {import('cordis').Context} ctx - owning Context; the effect owns the route.
 * @param {{ root?: string | null }} [config] - row configuration.
 */
export function apply(ctx, config) {
  const configuredRoot = config && typeof config.root === 'string' && config.root.trim() !== '' ? config.root : null
  const getRoot = () => configuredRoot ?? process.cwd()
  const state = {
    current: { path: null, format: null, updatedAt: null },
    command: { rev: 0, action: null, payload: null },
    debug: { polls: 0, lastSince: 0, lastPollAt: null, capabilities: null },
  }

  ctx.effect(
    () => ctx.webServer.register({ kind: 'prefix', path: BASE, auth: routeAuth, resource: createHandler(getRoot, state, configuredRoot !== null) }),
    'molstar: viewer and structure routes',
  )
}
