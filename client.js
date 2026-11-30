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

    /** The reference ribbon artwork, embedded so the card and the icon match exactly. */
    const GLYPH_PNG = 'data:image/png;base64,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'

    function BiomoleculeGlyph(props) {
      const extra = props && typeof props === 'object' ? props : {}
      return h(
        'img',
        Object.assign(
          { src: GLYPH_PNG, width: 16, height: 16, alt: '', 'aria-hidden': 'true', style: { display: 'block', objectFit: 'contain' } },
          extra,
        ),
      )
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
