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
    const LIST_PATH = '/molstar/files'
    const STRUCTURE_PATH = '/molstar/structure'
    const ROOTS_PATH = '/molstar/roots'

    const DICTIONARIES = {
      en: {
        'trigger.title': 'View a molecular structure',
        'panel.title': 'Biomolecule View',
        'guide.description': 'Molstar',
        'dialog.path': 'Structure file',
        'dialog.pathPlaceholder': 'Path to a .pdb, .cif or .sdf file',
        'dialog.open': 'Open',
        'dialog.browse': 'List folder',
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

    /**
     * The reference ribbon artwork as a silhouette mask, painted in
     * `currentColor`: black on the light theme, white on the dark one.
     */
    const GLYPH_MASK = 'data:image/png;base64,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'

    const GLYPH_STYLE = {
      display: 'inline-block',
      width: 20,
      height: 20,
      flex: 'none',
      backgroundColor: 'currentColor',
      WebkitMaskImage: `url(${GLYPH_MASK})`,
      maskImage: `url(${GLYPH_MASK})`,
      WebkitMaskSize: 'contain',
      maskSize: 'contain',
      WebkitMaskRepeat: 'no-repeat',
      maskRepeat: 'no-repeat',
      WebkitMaskPosition: 'center',
      maskPosition: 'center',
    }

    function BiomoleculeGlyph(props) {
      const extra = props && typeof props === 'object' ? props : {}
      return h('span', Object.assign({ role: 'img', 'aria-hidden': 'true', style: GLYPH_STYLE }, extra))
    }

    /** Load the viewer module once per page; a failed load is retried on demand. */
    let viewerModule = null
    function loadViewerModule() {
      if (viewerModule === null) {
        const url = new URL(VIEWER_PATH, window.location.origin).href
        viewerModule = import(url).catch((cause) => {
          viewerModule = null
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
            })
            if (disposed) {
              viewer.dispose()
              return
            }
            viewerRef.current = viewer
            setStatus('ready')
            const current = await fetchJson('/molstar/current').catch(() => null)
            if (current && current.path) {
              setPathInput(current.path)
              await openPath(current.path, viewer)
              return
            }
            const rootsInfo = await fetchJson(ROOTS_PATH).catch(() => ({ roots: [] }))
            const firstRoot = Array.isArray(rootsInfo.roots) && rootsInfo.roots.length > 0 ? rootsInfo.roots[0] : null
            if (firstRoot) setPathInput(firstRoot.path)
            const startDir = firstRoot ? firstRoot.path : ''
            const listing = await fetchJson(startDir ? `${LIST_PATH}?dir=${encodeURIComponent(startDir)}` : LIST_PATH).catch((cause) => ({ files: [], error: String(cause.message ?? cause) }))
            setFiles(Array.isArray(listing.files) ? listing.files : [])
            setFilesNote(listing.error ? String(listing.error) : '')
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

      async function browse() {
        try {
          const listing = await fetchJson(pathInput.trim() ? `${LIST_PATH}?dir=${encodeURIComponent(pathInput.trim())}` : LIST_PATH)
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
          { className: 'ms-bar' },
          compact ? null : h('span', { className: 'ms-bar-label' }, t('dialog.path')),
          h('input', {
            className: 'ms-input',
            value: pathInput,
            placeholder: t('dialog.pathPlaceholder'),
            spellCheck: false,
            onChange: (event) => setPathInput(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter') openPath(pathInput)
            },
          }),
          h('button', { type: 'button', className: 'ms-button', onClick: () => openPath(pathInput), disabled: busy }, t('dialog.open')),
          h('button', { type: 'button', className: 'ms-button', onClick: browse, disabled: busy }, t('dialog.browse')),
        ),
        files.length > 0
          ? h(
              'div',
              { className: 'ms-files' },
              files.map((file) =>
                h(
                  'button',
                  {
                    key: file.path,
                    type: 'button',
                    className: 'ms-file',
                    title: file.path,
                    onClick: () => {
                      setPathInput(file.path)
                      openPath(file.path)
                    },
                  },
                  file.name,
                ),
              ),
            )
          : filesNote
            ? h('div', { className: 'ms-files' }, h('span', { className: 'ms-status-detail' }, filesNote))
            : null,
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
                status === 'error'
                  ? h('button', { type: 'button', className: 'ms-button', onClick: () => openPath(pathInput) }, t('dialog.retry'))
                  : null,
              )
            : null,
        ),
        h(
          'div',
          { className: 'ms-footer' },
          h(
            'div',
            { className: 'ms-readout' },
            h('span', { className: 'ms-readout-label' }, t('dialog.selection')),
            h('code', { className: selectionText === '' ? 'ms-selection ms-selection-empty' : 'ms-selection' }, selectionText === '' ? t('dialog.noSelection') : selectionText),
          ),
          note === '' ? null : h('span', { className: 'ms-note', role: 'status' }, note),
          h(
            'div',
            { className: 'ms-actions' },
            h('button', { type: 'button', className: 'ms-button ms-button-primary', onClick: insert, disabled: selection === null }, t('dialog.insert')),
            compact ? null : h('button', { type: 'button', className: 'ms-button', onClick: closeViewer }, t('dialog.close')),
          ),
        ),
      )
    }

    /** Right-Sidebar page body: the viewer without dialog chrome. */
    function ViewerPanel() {
      return h(React.Fragment, null, h(Styles, null), h(ViewerContent, { compact: true }))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(LOCALE_NS, DICTIONARIES), 'molstar: dictionaries')
        t = ctx.locale.bind(LOCALE_NS)
        ctx.effect(() => ctx.locale.subscribe(() => publish()), 'molstar: active locale')

        const tabs = ctx.get('sidebarRightTabs')
        if (tabs) {
          ctx.effect(() => {
            try {
              return tabs.register({
                id: TAB_ID,
                kind: TAB_KIND,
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
              // A Sidebar that rejects the type must not take the composer button down with it.
              console.warn('[molstar] the Sidebar tab type was not registered', error)
              return () => {}
            }
          }, 'molstar: sidebar tab type')
          ctx.slots.inject('sidebar.right.pane.tab', () =>
            ctx.slots.register({ name: 'sidebar.right.pane.tab', key: TAB_ID }, ViewerPanel),
          )
        }

      },
    }
  },
})
