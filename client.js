/**
 * Client half of the Mol* viewer bundle.
 *
 * Two seats, the same shape as the Ketcher bundle:
 *  - `conversation.input.right`: a compact "open structure" button in the
 *    composer tool row. It remembers the composer caret.
 *  - `shell.overlay`: the viewer dialog. Structures are read from this plugin's
 *    Host route (`/molstar/...`), so the file never leaves the machine, and a
 *    picked residue is written back into the same draft as a reference line.
 *
 * The viewer module itself is loaded from the Host route rather than imported
 * through the client module table: a real Mol* build brings its own chunks and
 * workers, which resolve against their own document origin.
 */

window.__ModuleLoader__.load({
  id: 'dsh-molstar',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useRef, useState } = React

    const LOCALE_NS = 'molstar'
    const VIEWER_PATH = '/molstar/viewer/molstar.js'
    const LIST_PATH = '/molstar/files'
    const STRUCTURE_PATH = '/molstar/structure'

    /** Every user-visible string of this plugin. */
    const DICTIONARIES = {
      en: {
        'trigger.title': 'View a molecular structure',
        'dialog.title': 'Molecular structure',
        'dialog.path': 'Structure file',
        'dialog.pathPlaceholder': 'Path to a .pdb, .cif or .sdf file',
        'dialog.open': 'Open',
        'dialog.browse': 'List folder',
        'dialog.loading': 'Loading the viewer…',
        'dialog.loadingStructure': 'Reading the structure…',
        'dialog.ready': 'Loaded',
        'dialog.empty': 'No structure loaded',
        'dialog.error': 'Could not open the structure.',
        'dialog.viewerError': 'The viewer failed to start.',
        'dialog.retry': 'Retry',
        'dialog.noFiles': 'No structure files in this folder.',
        'dialog.selection': 'Selection',
        'dialog.noSelection': 'Click an atom to pick it',
        'dialog.insert': 'Insert reference',
        'dialog.close': 'Close',
        'dialog.placeholder': 'Bundled placeholder viewer: PDB only, one click-picked atom at a time.',
        'insert.noComposer': 'No composer to insert into. The reference was copied instead.',
        'insert.done': 'Reference inserted.',
        'insert.failed': 'The composer did not accept the text, and the clipboard is unavailable.',
      },
      zh: {
        'trigger.title': '查看分子结构',
        'dialog.title': '分子结构',
        'dialog.path': '结构文件',
        'dialog.pathPlaceholder': '.pdb、.cif 或 .sdf 文件路径',
        'dialog.open': '打开',
        'dialog.browse': '列出目录',
        'dialog.loading': '正在加载查看器…',
        'dialog.loadingStructure': '正在读取结构…',
        'dialog.ready': '已载入',
        'dialog.empty': '未载入结构',
        'dialog.error': '无法打开该结构。',
        'dialog.viewerError': '查看器启动失败。',
        'dialog.retry': '重试',
        'dialog.noFiles': '该目录下没有结构文件。',
        'dialog.selection': '选中',
        'dialog.noSelection': '点击原子进行选择',
        'dialog.insert': '插入引用',
        'dialog.close': '关闭',
        'dialog.placeholder': '当前为内置占位查看器：仅解析 PDB，每次点选一个原子。',
        'insert.noComposer': '没有可插入的输入框，已改为复制引用。',
        'insert.done': '引用已插入。',
        'insert.failed': '输入框未接受该文本，且剪贴板不可用。',
      },
    }

    let t = (key) => key
    let request = null
    let sequence = 0
    let triggerEl = null
    const listeners = new Set()

    function publish() {
      for (const listener of listeners) listener()
    }

    function openViewer(next) {
      if (request !== null) return
      sequence += 1
      request = { ...next, seq: sequence }
      publish()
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

    function useViewerRequest() {
      const [, rerender] = useState(0)
      useEffect(() => {
        const listener = () => rerender((n) => n + 1)
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      }, [])
      return request
    }

    const STYLES = `
.ms-trigger{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;flex:none;padding:0;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;transition:background-color .12s,color .12s}
.ms-trigger:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.ms-trigger:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.ms-backdrop{position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(0,0,0,.45)}
.ms-panel{display:flex;flex-direction:column;width:100%;max-width:1180px;height:100%;max-height:820px;min-height:0;overflow:hidden;background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md);box-shadow:0 24px 64px rgba(0,0,0,.34);outline:none}
.ms-bar{display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid var(--dsw-alias-border-l1);flex-wrap:wrap}
.ms-bar-label{font-size:11px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--dsw-alias-label-secondary);flex:none}
.ms-input{flex:1;min-width:200px;height:30px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}
.ms-input:focus{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-1px}
.ms-files{display:flex;gap:6px;flex-wrap:wrap;max-height:74px;overflow:auto;padding:8px 14px;border-bottom:1px solid var(--dsw-alias-border-l1)}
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
.ms-footer{display:flex;align-items:center;gap:12px;padding:11px 16px;border-top:1px solid var(--dsw-alias-border-l1)}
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
@media (max-width:640px){.ms-backdrop{padding:12px}.ms-footer{flex-wrap:wrap}.ms-readout{flex-basis:100%}}
`

    function Styles() {
      return h('style', { 'data-dsh-plugin': 'molstar', dangerouslySetInnerHTML: { __html: STYLES } })
    }

    /** A compact atom-and-bonds glyph for the composer tool row. */
    function StructureIcon() {
      return h(
        'svg',
        { viewBox: '0 0 16 16', width: 20, height: 20, 'aria-hidden': 'true', focusable: 'false' },
        h('g', { fill: 'none', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round' }, h('path', { d: 'M4 11.6 7.2 5.2 12.4 7.8 9.6 12.4Z' })),
        h('g', { fill: 'currentColor' }, h('circle', { cx: 4, cy: 11.6, r: 1.5 }), h('circle', { cx: 7.2, cy: 5.2, r: 1.5 }), h('circle', { cx: 12.4, cy: 7.8, r: 1.5 }), h('circle', { cx: 9.6, cy: 12.4, r: 1.2 })),
      )
    }

    function TriggerButton(props) {
      useViewerRequest()
      const actions = props ? props.inputActions : undefined
      const label = t('trigger.title')
      const onClick = () => {
        const span = captureSpan(actions)
        openViewer({ actions, span })
      }
      return h(
        React.Fragment,
        null,
        h(Styles, null),
        h(
          'button',
          {
            type: 'button',
            className: 'ms-trigger',
            title: label,
            'aria-label': label,
            'aria-haspopup': 'dialog',
            ref: (node) => {
              triggerEl = node
            },
            onMouseDown: (event) => event.preventDefault(),
            onClick,
          },
          h(StructureIcon, null),
        ),
      )
    }

    function ViewerDialog() {
      const active = useViewerRequest()
      if (!active) return null
      return h(ViewerInstance, { key: active.seq, request: active })
    }

    async function fetchJson(url) {
      const response = await fetch(url, { headers: { accept: 'application/json' } })
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`)
      return response.json()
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

    function ViewerInstance(props) {
      const request = props.request
      const hostRef = useRef(null)
      const viewerRef = useRef(null)
      const panelRef = useRef(null)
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
              onSelection: (next) => {
                setSelection(next)
              },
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
            const listing = await fetchJson(`${LIST_PATH}`).catch(() => null)
            if (listing) applyListing(listing)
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

      function applyListing(listing) {
        setFiles(Array.isArray(listing.files) ? listing.files : [])
        setFilesNote(listing.error ? String(listing.error) : '')
      }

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
          const listing = await fetchJson(`${LIST_PATH}?dir=${encodeURIComponent(pathInput)}`)
          applyListing(listing)
        } catch (cause) {
          setFilesNote(String(cause && cause.message ? cause.message : cause))
        }
      }

      async function insert() {
        if (selection === null) return
        const reference = `${pathInput.trim() || meta?.label || 'structure'} ${selection.chain}:${selection.resSeq} ${selection.resName}`
        const result = insertReference(request.actions, request.span, reference)
        if (result.ok) {
          setNote(t('insert.done'))
          return
        }
        const copied = await copyText(reference)
        setNote(copied ? t('insert.noComposer') : t('insert.failed'))
      }

      function onKeyDown(event) {
        if (event.key === 'Escape') {
          event.stopPropagation()
          closeViewer()
          return
        }
        if (event.key !== 'Tab') return
        const panel = panelRef.current
        if (panel === null) return
        const focusable = panel.querySelectorAll('button, input, [tabindex]:not([tabindex="-1"])')
        if (focusable.length === 0) return
        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault()
          last.focus()
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault()
          first.focus()
        }
      }

      useEffect(() => {
        panelRef.current?.focus()
      }, [])

      const busy = status === 'loading' || status === 'loadingStructure'
      const selectionText = selection === null ? '' : `${selection.chain}:${selection.resSeq} ${selection.resName}${selection.atom ? ` ${selection.atom}` : ''}`
      const statusTitle = status === 'error' ? t('dialog.error') : status === 'loading' ? t('dialog.loading') : status === 'loadingStructure' ? t('dialog.loadingStructure') : ''

      return h(
        React.Fragment,
        null,
        h(Styles, null),
        h(
          'div',
          { className: 'ms-backdrop' },
          h(
            'div',
            { className: 'ms-panel', ref: panelRef, role: 'dialog', 'aria-modal': 'true', 'aria-label': t('dialog.title'), tabIndex: -1, onKeyDown },
            h(
              'div',
              { className: 'ms-bar' },
              h('span', { className: 'ms-bar-label' }, t('dialog.path')),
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
                      ? h(
                          'button',
                          { type: 'button', className: 'ms-button', onClick: () => openPath(pathInput) },
                          t('dialog.retry'),
                        )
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
              meta !== null && meta.atomCount ? h('span', { className: 'ms-status-detail' }, `${meta.atomCount} atoms`) : null,
              h(
                'div',
                { className: 'ms-actions' },
                h('button', { type: 'button', className: 'ms-button ms-button-primary', onClick: insert, disabled: selection === null }, t('dialog.insert')),
                h('button', { type: 'button', className: 'ms-button', onClick: closeViewer }, t('dialog.close')),
              ),
            ),
          ),
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(LOCALE_NS, DICTIONARIES), 'molstar: dictionaries')
        t = ctx.locale.bind(LOCALE_NS)
        ctx.effect(() => ctx.locale.subscribe(() => publish()), 'molstar: active locale')
        ctx.slots.inject('conversation.input.right', () =>
          ctx.slots.register({ name: 'conversation.input.right', id: 'molstar.trigger', order: 88 }, TriggerButton),
        )
        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register({ name: 'shell.overlay', id: 'molstar.viewer' }, ViewerDialog),
        )
      },
    }
  },
})
