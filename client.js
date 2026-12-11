/**
 * Client half of the Mol* viewer bundle.
 *
 * Three seats:
 *  - the right Sidebar tab type `molstar` with a guide entry, so the viewer is
 *    a start-page card next to Workspace files / New terminal / Browser and
 *    opens as a dockable Sidebar page;
 *  - `conversation.input.right`: a compact button in the composer tool row that
 *    opens that page;
 *  - `shell.overlay`: the same viewer as a dialog, used when the Sidebar service
 *    is absent.
 *
 * Structures are read from this plugin's Host route (`/molstar/...`), so the
 * file never leaves the machine, and a picked residue is written back into the
 * composer draft as a reference line.
 */

window.__ModuleLoader__.load({
  id: 'dsh-molstar',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useRef, useState } = React

    const LOCALE_NS = 'molstar'
    const TAB_ID = 'dsh-molstar'
    const TAB_KIND = 'molstar'
    const VIEWER_PATH = '/molstar/viewer/molstar.js'
    /** Bumped with the vendored build so a cached viewer module can never win. */
    const VIEWER_QUERY = '?v=0.9.4'
    const LIST_PATH = '/molstar/files'
    const STRUCTURE_PATH = '/molstar/structure'
    const ROOTS_PATH = '/molstar/roots'
    /** Shown in the footer so the running build is identifiable. */
    const BUILD_TAG = 'v0.7.3'

    const DICTIONARIES = {
      en: {
        'trigger.title': 'View a molecular structure',
        'panel.title': 'Biomolecule View',
        'guide.description': 'Molstar',
        'dialog.path': 'Structure file',
        'dialog.pathPlaceholder': 'Path to a .pdb, .cif or .sdf file',
        'dialog.open': 'Open',
        'dialog.browse': 'List folder',
        'dialog.pickFile': 'Select a structure file',
        'dialog.refresh': 'Refresh',
        'dialog.parent': 'Parent folder',
        'dialog.noFiles': 'No structure files found',
        'dialog.loading': 'Loading the viewer…',
        'dialog.loadingStructure': 'Reading the structure…',
        'dialog.error': 'Could not open the structure.',
        'dialog.retry': 'Retry',
        'dialog.selection': 'Selection',
        'dialog.noSelection': 'Click an atom to pick it',
        'dialog.insert': 'Insert reference',
        'dialog.close': 'Close',
        'insert.noComposer': 'No composer to insert into. The reference was copied instead.',
        'insert.done': 'Reference inserted.',
        'insert.failed': 'The composer did not accept the text, and the clipboard is unavailable.',
      },
      zh: {
        'trigger.title': '查看分子结构',
        'panel.title': '生物大分子查看',
        'guide.description': 'Molstar',
        'dialog.path': '结构文件',
        'dialog.pathPlaceholder': '.pdb、.cif 或 .sdf 文件路径',
        'dialog.open': '打开',
        'dialog.browse': '列出目录',
        'dialog.pickFile': '选择结构文件',
        'dialog.refresh': '刷新',
        'dialog.parent': '上级目录',
        'dialog.noFiles': '没有找到结构文件',
        'dialog.loading': '正在加载查看器…',
        'dialog.loadingStructure': '正在读取结构…',
        'dialog.error': '无法打开该结构。',
        'dialog.retry': '重试',
        'dialog.selection': '选中',
        'dialog.noSelection': '点击原子进行选择',
        'dialog.insert': '插入引用',
        'dialog.close': '关闭',
        'insert.noComposer': '没有可插入的输入框，已改为复制引用。',
        'insert.done': '引用已插入。',
        'insert.failed': '输入框未接受该文本，且剪贴板不可用。',
      },
    }

    let t = (key) => key
    let request = null
    let sequence = 0
    const listeners = new Set()

    /**
     * Chat-issued commands live outside the panel: the poller runs for as long
     * as the plugin is mounted, so a command opens the Sidebar page itself
     * instead of waiting for the user to visit the start page first.
     */
    let pendingCommands = []
    let commandRevision = 0
    let sidebarRight = null
    let pluginContext = null
    const commandListeners = new Set()
    const handledRevs = new Set()
    const mountLog = []
    if (typeof window !== "undefined") window.__molstarMounts = mountLog

    /** Report one command outcome to the Host so a blind session can be debugged. */
    function report(fields) {
      try {
        const params = new URLSearchParams(fields)
        fetch(`/molstar/report?${params.toString()}`).catch(() => {})
      } catch {
        /* reporting must never break the command */
      }
    }

    function publishCommand(command) {
      pendingCommands.push(command)
      for (const listener of commandListeners) listener()
    }

    function takePendingCommand() {
      const idx = pendingCommands.findIndex(c => !handledRevs.has(c.rev))
      if (idx === -1) return null
      const [command] = pendingCommands.splice(idx, 1)
      handledRevs.add(command.rev)
      return command
    }

    async function pollCommands() {
      try {
        const response = await fetch(`/molstar/command?since=${commandRevision}`, { headers: { accept: 'application/json' } })
        if (!response.ok) return
        const command = await response.json()
        if (!command || typeof command.rev !== 'number') return
        commandRevision = command.rev
        publishCommand(command)
        const controller = pluginContext && typeof pluginContext.get === 'function' ? pluginContext.get('sidebarRight') : null
        if (controller && typeof controller.openTab === 'function') {
          try {
            if (command.action === 'open') {
              controller.openTab(TAB_KIND, { params: { path: String((command.payload && command.payload.path) || '') }, revealIfOpened: false })
              report({ event: 'openParams', path: String((command.payload && command.payload.path) || '') })
            }
            report({ event: 'command', rev: String(command.rev), sidebar: '1', open: 'ok' })
          } catch (error) {
            report({ event: 'command', rev: String(command.rev), sidebar: '1', open: 'error', message: String(error && error.message ? error.message : error) })
          }
        } else {
          report({ event: 'command', rev: String(command.rev), sidebar: '0', open: 'missing' })
        }
      } catch {
        /* the Host may be restarting; the next tick retries */
      }
    }

    function publish() {
      for (const listener of listeners) listener()
    }

    function closeViewer() {
      if (request === null) return
      request = null
      publish()
    }

    function captureSpan(actions) {
      try {
        if (actions && typeof actions.captureInsertion === 'function') return actions.captureInsertion()
      } catch {
        /* an unfocused or locked editor simply yields no span */
      }
      return null
    }

    async function copyText(value) {
      try {
        if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') return false
        await navigator.clipboard.writeText(value)
        return true
      } catch {
        return false
      }
    }

    function insertReference(actions, span, value) {
      if (!actions || typeof actions.insertText !== 'function') return { ok: false, message: t('insert.noComposer') }
      if (span) {
        try {
          if (actions.insertText(value, span)) return { ok: true }
        } catch {
          /* fall through to a fresh span */
        }
      }
      try {
        const fresh = captureSpan(actions)
        if (fresh && actions.insertText(value, fresh)) return { ok: true }
      } catch {
        /* reported below */
      }
      return { ok: false }
    }

    const STYLES = `
.ms-trigger{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;flex:none;padding:0;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;transition:background-color .12s,color .12s}
.ms-trigger:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.ms-trigger:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.ms-root{display:flex;flex-direction:column;height:100%;min-height:0;color:var(--dsw-alias-label-primary)}
.ms-backdrop{position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(0,0,0,.45)}
.ms-panel{display:flex;flex-direction:column;width:100%;max-width:1180px;height:100%;max-height:820px;min-height:0;overflow:hidden;background:var(--dsw-alias-bg-overlay);border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md);box-shadow:0 24px 64px rgba(0,0,0,.34);outline:none}
.ms-bar{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--dsw-alias-border-l1);flex-wrap:wrap}
.ms-bar-label{font-size:11px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--dsw-alias-label-secondary);flex:none}
.ms-input{flex:1;min-width:140px;height:30px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}
.ms-input:focus{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-1px}
.ms-select{flex:1;min-width:160px;height:30px;padding:0 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}
.ms-select:focus{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-1px}
.ms-file-label{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:var(--dsw-alias-label-secondary)}
.ms-picker{max-height:280px;overflow:auto;border-bottom:1px solid var(--dsw-alias-border-l1);padding:4px 0}
.ms-picker-row{display:block;width:100%;text-align:left;padding:6px 12px;border:0;background:transparent;color:var(--dsw-alias-label-primary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ms-picker-row:hover{background:var(--dsw-alias-interactive-bg-hover)}
.ms-picker-row-current{color:var(--dsw-alias-brand-primary)}
.ms-picker-empty{display:block;padding:8px 12px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.ms-files{display:flex;gap:6px;flex-wrap:wrap;max-height:74px;overflow:auto;padding:8px 12px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.ms-file{height:24px;padding:0 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:12px;cursor:pointer;white-space:nowrap}
.ms-file:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.ms-body{position:relative;flex:1;min-height:0;background:var(--dsw-alias-bg-base)}
.ms-host{position:absolute;inset:0}
.ms-status{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:32px;text-align:center;font-size:13px;line-height:19px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-base)}
.ms-status-title{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}
.ms-status-detail{max-width:52ch;font-size:12px;line-height:17px}
.ms-status-detail code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;line-height:16px;word-break:break-word}
.ms-spinner{width:22px;height:22px;border-radius:50%;border:2px solid var(--dsw-alias-border-l2);border-top-color:var(--dsw-alias-brand-primary);animation:ms-spin .9s linear infinite}
@keyframes ms-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.ms-spinner{animation-duration:3s}}
.ms-footer{display:flex;align-items:center;gap:10px;padding:10px 12px;border-top:1px solid var(--dsw-alias-border-l1);flex-wrap:wrap}
.ms-readout{display:flex;align-items:center;gap:8px;flex:1;min-width:0}
.ms-readout-label{flex:none;font-size:11px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--dsw-alias-label-secondary)}
.ms-selection{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:var(--dsw-alias-label-primary)}
.ms-selection-empty{color:var(--dsw-alias-label-secondary)}
.ms-note{font-size:12px;line-height:16px;color:var(--dsw-alias-state-warn-primary);max-width:44ch}
.ms-actions{display:flex;align-items:center;gap:8px;flex:none}
.ms-button{height:30px;padding:0 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1;cursor:pointer}
.ms-button:hover{background:var(--dsw-alias-interactive-bg-hover)}
.ms-button:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.ms-button:disabled{opacity:.5;cursor:default}
.ms-button:disabled:hover{background:transparent}
.ms-button-primary{border-color:transparent;background:var(--dsw-alias-button-info-fill);color:var(--dsw-alias-label-on-color)}
.ms-button-primary:hover{background:var(--dsw-alias-button-info-hover)}
.ms-button-primary:disabled:hover{background:var(--dsw-alias-button-info-fill)}
@media (max-width:640px){.ms-backdrop{padding:12px}}
`

    function Styles() {
      return h('style', { 'data-dsh-plugin': 'molstar', dangerouslySetInnerHTML: { __html: STYLES } })
    }

    /** Monochrome helix in the theme's text colour, 20 px on the card. */
    function BiomoleculeGlyph(props) {
      const extra = props && typeof props === 'object' ? props : {}
      return h(
        'svg',
        Object.assign(
          {
            viewBox: '0 0 24 24',
            width: 20,
            height: 20,
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 2,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            'aria-hidden': 'true',
            focusable: 'false',
            style: { display: 'block', flex: 'none' },
          },
          extra,
        ),
        h('path', { d: 'M17 3v1c-.01 3.352 -1.68 6.023 -5.008 8.014c-3.328 1.99 3.336 -2 .008 -.014c-3.328 1.99 -5 4.662 -5.008 8.014v1' }),
        h('path', { d: 'M17 21.014v-1c-.01 -3.352 -1.68 -6.023 -5.008 -8.014c-3.328 -1.99 3.336 2 .008 .014c-3.328 -1.991 -5 -4.662 -5.008 -8.014v-1' }),
        h('path', { d: 'M7 4h10' }),
        h('path', { d: 'M7 20h10' }),
        h('path', { d: 'M8 8h8' }),
        h('path', { d: 'M8 16h8' }),
      )
    }

    /** Load the viewer module once per page; a failed load is retried on demand. */
    let viewerModule = null
    let viewerModuleVersion = ''
    async function loadViewerModule() {
      let version = VIEWER_QUERY
      // The version comes from a static file next to the viewer assets, so a
      // rebuilt bundle is noticed without reloading the Host or the app.
      try {
        const response = await fetch('/molstar/viewer/version.json?t=' + Date.now(), { cache: 'no-store' })
        if (response.ok) {
          const info = await response.json()
          if (info && typeof info.viewer === 'string') version = `?v=${info.viewer}`
        }
      } catch {
        /* fall back to the constant below */
      }
      // Re-import whenever the Host advertises a different viewer build, so a
      // rebuilt bundle is picked up without restarting the app.
      if (viewerModule === null || viewerModuleVersion !== version) {
        viewerModuleVersion = version
        const url = new URL(VIEWER_PATH + version, window.location.origin).href
        viewerModule = import(url).catch((cause) => {
          viewerModule = null
          viewerModuleVersion = ''
          throw cause
        })
      }
      return viewerModule
    }

    async function fetchJson(url) {
      const response = await fetch(url, { headers: { accept: 'application/json' } })
      if (!response.ok) {
        const body = await response.json().catch(() => null)
        throw new Error(body && body.error ? body.error : `${response.status} ${response.statusText}`)
      }
      return response.json()
    }

    /** PDB text of the structure currently shown, used for ligand-focused camera moves. */
    let lastStructureText = ''

    let myPath = ''

    /** The PDB text of what is shown, re-read from the Host when this panel is fresh. */
    async function ensureStructureText() {
      if (lastStructureText !== '') return lastStructureText
      const current = await fetchJson('/molstar/current').catch(() => null)
      if (!current || typeof current.path !== 'string' || current.path === '') return ''
      try {
        if (current.path.startsWith('rcsb:')) {
          const response = await fetch(`/molstar/pdb?id=${encodeURIComponent(current.path.slice(5))}`)
          if (response.ok) lastStructureText = await response.text()
        } else {
          const response = await fetch(`${STRUCTURE_PATH}?path=${encodeURIComponent(current.path)}`)
          if (response.ok) lastStructureText = await response.text()
        }
      } catch {
        /* leave the text empty */
      }
      return lastStructureText
    }

    /** Chain identifiers of the polymer part of a PDB file. */
    function polymerChains(text) {
      const chains = new Set()
      for (const line of String(text || '').split(/\r?\n/)) {
        if (!line.startsWith('ATOM')) continue
        const chain = line.slice(21, 22).trim() || 'A'
        chains.add(chain)
      }
      return [...chains]
    }

    /** Centroid and radius of the non-water HETATM atoms in a PDB file. */
    function ligandFocusPoint(text) {
      const source = String(text || '')
      if (source === '') return null
      let sx = 0
      let sy = 0
      let sz = 0
      let count = 0
      const points = []
      for (const line of source.split(/\r?\n/)) {
        if (!line.startsWith('HETATM')) continue
        const name = line.slice(17, 20).trim().toUpperCase()
        if (name === 'HOH' || name === 'WAT' || name === 'DOD') continue
        const x = Number.parseFloat(line.slice(30, 38))
        const y = Number.parseFloat(line.slice(38, 46))
        const z = Number.parseFloat(line.slice(46, 54))
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
        points.push([x, y, z])
        sx += x
        sy += y
        sz += z
        count += 1
      }
      if (count === 0) return null
      const cx = sx / count
      const cy = sy / count
      const cz = sz / count
      let radius = 0
      for (const [x, y, z] of points) {
        radius = Math.max(radius, Math.hypot(x - cx, y - cy, z - cz))
      }
      return { x: cx, y: cy, z: cz, radius: Math.max(6, radius * 3 + 4) }
    }

    /** Parent folder of a Windows or POSIX path, or '' at a drive root. */
    function parentOf(directory) {
      const value = String(directory || '')
      const index = Math.max(value.lastIndexOf('\\'), value.lastIndexOf('/'))
      if (index <= 0) return ''
      const parent = value.slice(0, index)
      return /^[A-Za-z]:$/.test(parent) ? `${parent}\\` : parent
    }

    /** Path relative to the listed directory, for the dropdown labels. */
    function relativeTo(directory, file) {
      const dir = String(directory || '')
      const full = String(file || '')
      if (dir !== '' && full.toLowerCase().startsWith(dir.toLowerCase())) {
        return full.slice(dir.length).replace(/^[\\/]+/, '')
      }
      return full.split(/[\\/]/).pop() || full
    }

    /**
     * The viewer surface shared by the Sidebar page and the overlay dialog:
     * toolbar, canvas, selection readout.
     */
    function ViewerContent(props) {
      const compact = props.compact === true
      const hostRef = useRef(null)
      const viewerRef = useRef(null)
      const [status, setStatus] = useState('loading')
      const [failure, setFailure] = useState('')
      const [pathInput, setPathInput] = useState('')
      const [directory, setDirectory] = useState('')
      const fileInputRef = useRef(null)
      const [files, setFiles] = useState([])
      const [filesNote, setFilesNote] = useState('')
      const [selection, setSelection] = useState(null)
      const [note, setNote] = useState('')
      const [meta, setMeta] = useState(null)

      useEffect(() => {
        let disposed = false
        loadViewerModule()
          .then(async (module) => {
            if (disposed) return
            const viewer = await module.createViewer(hostRef.current, {
              onSelection: (next) => setSelection(next),
              version: viewerModuleVersion.replace(/^\?v=/, ''),
            })
            if (disposed) {
              viewer.dispose()
              return
            }
            viewerRef.current = viewer
            setStatus('ready')
            const rootsInfo = await fetchJson(ROOTS_PATH).catch(() => ({ roots: [] }))
            const firstRoot = Array.isArray(rootsInfo.roots) && rootsInfo.roots.length > 0 ? rootsInfo.roots[0] : null
            const startDir = firstRoot ? firstRoot.path : ''
            const listing = await fetchJson(startDir ? `${LIST_PATH}?dir=${encodeURIComponent(startDir)}` : LIST_PATH).catch((cause) => ({ files: [], error: String(cause.message ?? cause) }))
            setDirectory(listing.directory || startDir)
            setFiles(Array.isArray(listing.files) ? listing.files : [])
            setFilesNote(listing.error ? String(listing.error) : '')
            const ownPath = props && props.params && typeof props.params.path === 'string' ? props.params.path : ''
            myPath = ownPath
            if (ownPath !== '') {
              setPathInput(ownPath)
              await openPath(ownPath, viewer)
            }
            const queued = takePendingCommand()
            if (queued && !disposed) await runCommand(queued)
          })
          .catch((cause) => {
            if (disposed) return
            setFailure(String(cause && cause.message ? cause.message : cause))
            setStatus('error')
          })
        return () => {
          disposed = true
          if (viewerRef.current) viewerRef.current.dispose()
          viewerRef.current = null
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      /** Handle one command pushed by the Host (chat → panel). */
      async function runCommand(command) {
        const viewer = viewerRef.current
        if (viewer === null || !command || !command.action) return
        const payload = command.payload || {}
        if (typeof payload.path === 'string' && payload.path !== '') myPath = payload.path
        try {
          if (command.action === 'open' || command.action === 'append') {
            let text = typeof payload.text === 'string' ? payload.text : ''
            let format = payload.format || 'pdb'
            const label = payload.label || payload.path || payload.pdbId || 'structure'
            if (text === '' && payload.pdbId) {
              // Fetch through this plugin's Host: the page's CSP blocks direct
              // requests to RCSB, and the Host can reach it either way.
              const id = String(payload.pdbId).toUpperCase()
              const response = await fetch(`/molstar/pdb?id=${encodeURIComponent(id)}`)
              if (response.ok) {
                text = await response.text()
                format = 'pdb'
              }
            }
            if (text === '' && payload.path) {
              const response = await fetch(`${STRUCTURE_PATH}?path=${encodeURIComponent(payload.path)}`)
              if (response.ok) {
                text = await response.text()
                format = response.headers.get('x-molstar-format') || 'pdb'
              }
            }
            if (text !== '') {
              myPath = typeof payload.path === 'string' ? payload.path : myPath
              setStatus('loadingStructure')
              lastStructureText = text
              const info = await viewer.loadStructure({ text, format, label })
              setMeta(info)
              setPathInput(label)
              setStatus('ready')
              setSelection(null)
            }
            return
          }
          if (command.action === 'set') {
            let spec = {}
            try {
              spec = typeof payload.spec === 'string' ? JSON.parse(payload.spec) : (payload.spec || payload)
            } catch {
              spec = {}
            }
            if (spec && spec.representation && !spec.chains) {
              const text = await ensureStructureText()
              const chains = polymerChains(text)
              if (chains.length > 0) spec.chains = chains
            }
            const result = await viewer.applySpec(spec)
            report({ event: 'set', applied: String((result.applied || []).join(',')), failed: String((result.failed || []).join(',')) })
            return
          }
          if (command.action === 'style') {
            if (payload.representation) {
              // "Tube" in the QB menu is Mol*'s `backbone` representation.
              const chains = polymerChains(lastStructureText)
              if (chains.length > 0 && typeof viewer.setRepresentation === 'function') {
                await viewer.setRepresentation(String(payload.representation), chains)
              }
            }
            await viewer.applyStyle(payload)
            return
          }
          if (command.action === 'focus') {
            const target = String(payload.target || 'ligand').toLowerCase()
            if (target === 'ligand') {
              const text = await ensureStructureText()
              const point = ligandFocusPoint(text)
              if (point !== null && typeof viewer.focusPoint === 'function') viewer.focusPoint(point)
            }
            return
          }
          if (command.action === 'clear') {
            await viewer.loadStructure({ text: ' ', format: 'pdb', label: '' }).catch(() => {})
          }
        } catch (cause) {
          setFailure(String(cause && cause.message ? cause.message : cause))
          setStatus('error')
        }
      }

      /** Run any command that arrives while this page is mounted. */
      useEffect(() => {
        const listener = () => {
          const idx = pendingCommands.findIndex(c => !handledRevs.has(c.rev))
          if (idx === -1) return
          const wanted = pendingCommands[idx].payload && typeof pendingCommands[idx].payload.path === 'string' ? pendingCommands[idx].payload.path : ''
          const own = myPath === wanted
          if (!own) return
          const command = takePendingCommand()
          if (command) runCommand(command)
        }
        commandListeners.add(listener)
        return () => {
          commandListeners.delete(listener)
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      async function openPath(value, viewer = viewerRef.current) {
        const trimmed = String(value || '').trim()
        if (trimmed === '' || viewer === null) return
        setStatus('loadingStructure')
        setFailure('')
        try {
          const response = await fetch(`${STRUCTURE_PATH}?path=${encodeURIComponent(trimmed)}`)
          if (!response.ok) throw new Error(`${response.status} ${response.statusText}`)
          const text = await response.text()
          const format = response.headers.get('x-molstar-format') || 'pdb'
          const info = await viewer.loadStructure({ text, format, label: trimmed })
          setMeta(info)
          setStatus('ready')
          setSelection(null)
          setNote('')
        } catch (cause) {
          setFailure(String(cause && cause.message ? cause.message : cause))
          setStatus('error')
        }
      }

      /** Open one file chosen in the native file dialog, the way Mol* does. */
      async function openLocalFile(file) {
        const viewer = viewerRef.current
        if (viewer === null) return
        setStatus('loadingStructure')
        setFailure('')
        try {
          const text = await file.text()
          const extension = (file.name.split('.').pop() || '').toLowerCase()
          let format = 'pdb'
          if (extension === 'cif' || extension === 'mmcif' || extension === 'mcif') format = 'cif'
          else if (extension === 'sdf' || extension === 'mol' || extension === 'mol2') format = 'sdf'
          else if (extension === 'xyz') format = 'xyz'
          const info = await viewer.loadStructure({ text, format, label: file.name })
          setMeta(info)
          setPathInput(file.name)
          setStatus('ready')
          setSelection(null)
          setNote('')
        } catch (cause) {
          setFailure(String(cause && cause.message ? cause.message : cause))
          setStatus('error')
        }
      }

      async function browse(target = directory) {
        try {
          const listing = await fetchJson(target ? `${LIST_PATH}?dir=${encodeURIComponent(target)}` : LIST_PATH)
          setDirectory(listing.directory || target)
          setPathInput('')
          setFiles(Array.isArray(listing.files) ? listing.files : [])
          setFilesNote(listing.error ? String(listing.error) : '')
        } catch (cause) {
          setFilesNote(String(cause && cause.message ? cause.message : cause))
        }
      }

      async function insert() {
        if (selection === null) return
        const reference = `${pathInput.trim() || (meta && meta.label) || 'structure'} ${selection.chain}:${selection.resSeq} ${selection.resName}`
        const result = insertReference(props.actions, props.span, reference)
        if (result.ok) {
          setNote(t('insert.done'))
          return
        }
        const copied = await copyText(reference)
        setNote(copied ? t('insert.noComposer') : t('insert.failed'))
      }

      const busy = status === 'loading' || status === 'loadingStructure'
      const selectionText = selection === null ? '' : `${selection.chain}:${selection.resSeq} ${selection.resName}${selection.atom ? ` ${selection.atom}` : ''}`
      const statusTitle = status === 'error' ? t('dialog.error') : status === 'loading' ? t('dialog.loading') : status === 'loadingStructure' ? t('dialog.loadingStructure') : ''

      return h(
        'div',
        { className: 'ms-root' },
        h(
          'div',
          { className: 'ms-body' },
          h('div', { className: 'ms-host', ref: hostRef }),
          busy || status === 'error'
            ? h(
                'div',
                { className: 'ms-status', role: 'status', 'aria-live': 'polite' },
                status === 'error' ? null : h('div', { className: 'ms-spinner', 'aria-hidden': 'true' }),
                h('span', { className: 'ms-status-title' }, statusTitle),
                status === 'error' ? h('span', { className: 'ms-status-detail' }, h('code', null, failure)) : null,
              )
            : null,
        ),
      )
    }

    /** Right-Sidebar page body: the viewer without dialog chrome. */
    function ViewerPanel({ params }) {
      return h(React.Fragment, null, h(Styles, null), h(ViewerContent, { compact: true, params }))
    }

    return {
      // Wait for the Sidebar services instead of reading them too early: the tab
      // type must be registered before a chat command can open it.
      inject: ['slots', 'locale', 'sidebarRightTabs', 'sidebarRight'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(LOCALE_NS, DICTIONARIES), 'molstar: dictionaries')
        t = ctx.locale.bind(LOCALE_NS)
        ctx.effect(() => ctx.locale.subscribe(() => publish()), 'molstar: active locale')

        pluginContext = ctx
        const tabs = ctx.get('sidebarRightTabs')
        sidebarRight = ctx.get('sidebarRight') ?? null
        ctx.effect(() => {
          const timer = window.setInterval(pollCommands, 800)
          pollCommands()
          return () => window.clearInterval(timer)
        }, 'molstar: command poller')
        if (tabs) {
          ctx.effect(() => {
            try {
              return tabs.register({
                id: TAB_ID,
                kind: TAB_KIND,
                multiple: true,
                keepMounted: true,
                title: () => t('panel.title'),
                guide: [
                  {
                    id: TAB_KIND,
                    order: 50,
                    title: () => t('panel.title'),
                    description: () => t('guide.description'),
                    icon: BiomoleculeGlyph,
                  },
                ],
              })
            } catch (error) {
              console.warn('[molstar] the Sidebar tab type was not registered', error)
              report({ event: 'register', ok: 'error', message: String(error && error.message ? error.message : error) })
              return () => {}
            }
          }, 'molstar: sidebar tab type')
          report({ event: 'register', ok: 'done' })
          ctx.slots.inject('sidebar.right.pane.tab', () =>
            ctx.slots.register({ name: 'sidebar.right.pane.tab', key: TAB_ID }, (slotProps) => {
              let params = null
              let infoShape = 'no-slotProps'
              try {
                infoShape = 'keys:' + Object.keys(slotProps || {}).join(',')
              } catch { infoShape = 'uninspectable' }
              try {
                const info = slotProps && typeof slotProps.useTabInfo === 'function' ? slotProps.useTabInfo() : null
                params = info && info.tab ? info.tab.navigation.params : null
                mountLog.push({ at: Date.now(), params: JSON.stringify(params) })
                report({ event: 'bodyParams', shape: infoShape, params: JSON.stringify(params), tabPath: params && typeof params.path === 'string' ? params.path : 'none' })
              } catch (cause) {
                report({ event: 'bodyParams', shape: infoShape, error: String((cause && cause.message) || cause) })
              }
              return h(ViewerPanel, { params })
            }),
          )
        }

      },
    }
  },
})
