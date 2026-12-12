/**
 * Browser half of dsh-delete-sessions.
 *
 * DSH 0.3.0-alpha.1 registers the sidebar Archive entries inside ui-workspace
 * and offers no public way to withdraw or rename them. This plugin therefore
 * gates the two archive endpoints off through the Client `remoteAccess`
 * service (so the built-in entries disappear) and registers Delete entries in
 * the same positions. Every other access answer is delegated unchanged.
 *
 * The package's page in the Plugins manager also renders this plugin's
 * configuration (`confirmDelete`, `pruneBlankSessions`, and
 * `blankSessionMaxAgeHours`) through the shared settings forms, so the fields
 * are edited as staged controls and saved into the profile patch instead of a
 * hand-written `cordis.patch.yml`.
 */
window.__ModuleLoader__.load({
  id: 'dsh-delete-sessions',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const primitives = require('@deepseek-ai/dsh-client-ui-primitives')

    const SettingsForm = primitives.SettingsForm
    const SettingsFormModel = primitives.SettingsFormModel
    const SettingsValueField = primitives.SettingsValueField
    const Switch = primitives.Switch

    const NS = 'deleteSessions'
    const PACKAGE = 'dsh-delete-sessions'
    /** Settings namespace: the Loader entry id this bundle's row is inserted under. */
    const SETTINGS_NAMESPACE = 'delete-sessions'
    /** Slot keyed by the bundle's package name on the Plugins page. */
    const SETTINGS_SLOT = 'plugins.bundle.config'
    /** Tag id keeping the injected stylesheet unique across hot reloads. */
    const SETTINGS_STYLE_ID = 'delete-sessions/settings'
    const ICON_KEY = 'delete-sessions.trash'
    const SESSION_ROUTE = '/api/delete-sessions.session'
    const WORKSPACE_ROUTE = '/api/delete-sessions.workspace'
    const HIDDEN_ARCHIVE_ACTIONS = new Set([
      'workspace/archiveSession',
      'workspace/archiveAllSessions',
    ])
    /** Identity-stable "not allowed" answer used by the archive gate. */
    const DENIED = Object.freeze({ getSnapshot: () => false, subscribe: () => () => {} })
    /**
     * The Cordis service proxy returns a new wrapper on every function read, so
     * gate identity cannot be compared. These symbols survive that wrapping and
     * let a later activation recover the true native answer (and clean up only
     * its own gate).
     */
    const ORIGINAL_SOURCE = Symbol.for('dsh-delete-sessions.original-source')
    const GATE_MARK = Symbol.for('dsh-delete-sessions.archive-gate')

    const en = {
      unnamed: 'Untitled',
      'menu.deleteSession': 'Delete session',
      'menu.deleteAllSessions': 'Delete all sessions',
      'dialog.session.title': 'Delete this session?',
      'dialog.session.desc': '“{title}” and its saved history will be permanently deleted.',
      'dialog.workspace.title': 'Delete all sessions?',
      'dialog.workspace.desc': 'All {n} sessions in “{title}” and their saved history will be permanently deleted.',
      'dialog.warning': 'Running work in these sessions will be stopped. This cannot be undone.',
      'dialog.cancel': 'Cancel',
      'dialog.confirm': 'Delete',
      'dialog.confirmAll': 'Delete all',
      'dialog.pending': 'Deleting…',
      'shortcut.noSession': 'No session is open.',
      'toast.deleted': 'Deleted {n} session(s).',
      'toast.partial': 'Deleted {n} session(s); {m} failed.',
      'toast.none': 'No sessions were deleted.',
      'toast.failed': 'Delete failed: {message}',
      'config.summary': 'Confirmation, blank-session cleanup, and its age limit.',
      'config.confirmDelete.label': 'Confirm before deleting',
      'config.confirmDelete.hint': 'Ask before deleting a session or every session in a workspace.',
      'config.pruneBlankSessions.label': 'Prune blank sessions at startup',
      'config.pruneBlankSessions.hint': 'Remove stored untitled sessions that never started a turn and are older than the age limit. Runs once per start.',
      'config.blankSessionMaxAgeHours.label': 'Blank session age limit (hours)',
      'config.blankSessionMaxAgeHours.hint': 'A blank session becomes eligible for the startup prune after this many hours.',
      'config.overridden': 'Overridden',
      'config.reset': 'Reset',
      'config.invalidNumber': 'Enter a whole number of hours, at least 1.',
      'config.unavailable': 'This configuration is not available in this deployment.',
      'config.readOnly': 'This deployment does not accept configuration writes.',
      'config.saveFailed': 'The save was not accepted. Check the values and try again.',
      'config.save': 'Save',
      'config.saving': 'Saving…',
    }
    const zh = {
      unnamed: '未命名',
      'menu.deleteSession': '删除会话',
      'menu.deleteAllSessions': '删除所有会话',
      'dialog.session.title': '删除此会话？',
      'dialog.session.desc': '“{title}”及其保存的历史将被永久删除。',
      'dialog.workspace.title': '删除所有会话？',
      'dialog.workspace.desc': '“{title}”下的 {n} 个会话及其保存的历史将被永久删除。',
      'dialog.warning': '这些会话中正在进行的工作将被停止。此操作无法撤销。',
      'dialog.cancel': '取消',
      'dialog.confirm': '删除',
      'dialog.confirmAll': '全部删除',
      'dialog.pending': '正在删除…',
      'shortcut.noSession': '当前没有打开的会话。',
      'toast.deleted': '已删除 {n} 个会话。',
      'toast.partial': '已删除 {n} 个会话，{m} 个失败。',
      'toast.none': '没有删除任何会话。',
      'toast.failed': '删除失败：{message}',
      'config.summary': '确认对话框、空会话清理及其时间阈值。',
      'config.confirmDelete.label': '删除前确认',
      'config.confirmDelete.hint': '删除会话或工作区中的全部会话前先弹出确认对话框。',
      'config.pruneBlankSessions.label': '启动时清理空会话',
      'config.pruneBlankSessions.hint': '删除从未开始过回合、且超过时间阈值的未命名会话。每次启动执行一次。',
      'config.blankSessionMaxAgeHours.label': '空会话保留时长（小时）',
      'config.blankSessionMaxAgeHours.hint': '空会话超过该时长后，才会在启动时被清理。',
      'config.overridden': '已覆盖',
      'config.reset': '重置',
      'config.invalidNumber': '请输入不小于 1 的整数小时数。',
      'config.unavailable': '当前部署不提供该配置。',
      'config.readOnly': '当前部署不允许修改配置。',
      'config.saveFailed': '保存未被接受，请检查取值后重试。',
      'config.save': '保存',
      'config.saving': '保存中…',
    }

    const backdropStyle = {
      position: 'fixed',
      inset: 0,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '24px',
      background: 'var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, 0.35))',
    }
    const panelStyle = {
      width: 'min(440px, 100%)',
      boxSizing: 'border-box',
      display: 'flex',
      flexDirection: 'column',
      gap: '12px',
      padding: '20px',
      borderRadius: '12px',
      background: 'var(--dsw-alias-bg-base, #ffffff)',
      border: '1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.12))',
      boxShadow: '0 18px 48px rgba(0, 0, 0, 0.28)',
      color: 'var(--dsw-alias-label-primary, inherit)',
    }
    const titleStyle = { margin: 0, fontSize: '16px', fontWeight: 600, lineHeight: 1.4 }
    const descStyle = { margin: 0, fontSize: '13px', lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary, inherit)' }
    const warningStyle = { margin: 0, fontSize: '12px', lineHeight: 1.6, color: 'var(--dsw-alias-state-error-primary, #b4433b)' }
    const errorStyle = {
      margin: 0,
      padding: '8px 10px',
      borderRadius: '8px',
      fontSize: '12px',
      lineHeight: 1.5,
      color: 'var(--dsw-alias-state-error-primary, #b4433b)',
      border: '1px solid var(--dsw-alias-state-error-primary, #b4433b)',
    }
    const actionsStyle = { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '4px' }
    const buttonBase = {
      appearance: 'none',
      cursor: 'pointer',
      padding: '6px 14px',
      borderRadius: '8px',
      fontSize: '13px',
      lineHeight: '20px',
      fontWeight: 500,
      background: 'transparent',
      color: 'var(--dsw-alias-label-primary, inherit)',
      border: '1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.12))',
    }
    const dangerButtonStyle = {
      ...buttonBase,
      background: 'var(--dsw-alias-state-error-primary, #b4433b)',
      border: '1px solid var(--dsw-alias-state-error-primary, #b4433b)',
      color: '#ffffff',
    }
    const disabledStyle = { opacity: 0.55, cursor: 'default' }

    /** Stylesheet for the plugin's configuration page, scoped by class prefix. */
    const SETTINGS_STYLES = `
.dsh-delete-sessions-settings { display: flex; flex-direction: column; gap: 2px; }
.dsh-delete-sessions-field { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; padding: 12px 0; }
.dsh-delete-sessions-fieldText { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.dsh-delete-sessions-head { display: flex; align-items: center; gap: 8px; min-height: 20px; }
.dsh-delete-sessions-label { color: var(--dsw-alias-label-primary); font-size: 13px; font-weight: 500; line-height: 1.5; }
.dsh-delete-sessions-badges { display: inline-flex; align-items: center; gap: 8px; }
.dsh-delete-sessions-badge { color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 1.5; }
.dsh-delete-sessions-reset { border: none; background: none; padding: 0; font: inherit; font-size: 12px; line-height: 1.5; color: var(--dsw-alias-label-secondary); cursor: pointer; }
.dsh-delete-sessions-reset:hover:not(:disabled) { color: var(--dsw-alias-label-primary); }
.dsh-delete-sessions-reset:disabled { cursor: default; opacity: 0.55; }
.dsh-delete-sessions-hint { margin: 0; font-size: 12px; line-height: 1.5; color: var(--dsw-alias-label-tertiary); }
`

    /** Inject (or refresh) the configuration page stylesheet once per page. */
    function injectSettingsStyles() {
      if (typeof document === 'undefined') return
      let tag = document.querySelector(`style[data-plugin-css="${SETTINGS_STYLE_ID}"]`)
      if (tag === null) {
        tag = document.createElement('style')
        tag.dataset.plugin = PACKAGE
        tag.dataset.pluginCss = SETTINGS_STYLE_ID
        document.head.appendChild(tag)
      }
      tag.textContent = SETTINGS_STYLES
    }

    /**
     * A staged checkbox over a boolean Config field: the draft text is
     * `'true'` or `'false'`, exactly what the write stores.
     * @param field - Config field name.
     * @returns the field's conversion spec.
     */
    const booleanField = (field) => ({
      field,
      format: (value) => value === true ? 'true' : value === false ? 'false' : '',
      parse: (text) => {
        const trimmed = text.trim()
        if (trimmed === '') return { kind: 'clear' }
        if (trimmed === 'true') return { kind: 'set', value: true }
        if (trimmed === 'false') return { kind: 'set', value: false }
        return undefined
      },
    })

    /**
     * A staged whole-hour field that refuses drafts the Config schema would
     * reject, so an invalid value blocks the save instead of failing it.
     * @param field - Config field name.
     * @returns the field's conversion spec.
     */
    const hoursField = (field) => ({
      field,
      format: (value) => typeof value === 'number' ? String(value) : '',
      parse: (text) => {
        const trimmed = text.trim()
        if (trimmed === '') return { kind: 'clear' }
        const parsed = Number(trimmed)
        return Number.isSafeInteger(parsed) && parsed >= 1 ? { kind: 'set', value: parsed } : undefined
      },
    })

    /** Trash glyph shown by both menu entries. */
    function TrashIcon() {
      return h('svg', {
        viewBox: '0 0 16 16',
        width: 14,
        height: 14,
        'aria-hidden': true,
        focusable: 'false',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      },
      h('path', { d: 'M2.8 4.2h10.4' }),
      h('path', { d: 'M6.2 4.2V2.9h3.6v1.3' }),
      h('path', { d: 'M4.1 4.2l.6 8.1a1.3 1.3 0 0 0 1.3 1.2h4a1.3 1.3 0 0 0 1.3-1.2l.6-8.1' }),
      h('path', { d: 'M6.7 6.7v4.2M9.3 6.7v4.2' }),
      )
    }

    const messageOf = (reason) => reason instanceof Error ? reason.message : String(reason)

    /** Keep only values the menu registry can actually subscribe to. */
    const observablesOf = (...candidates) => candidates.filter(candidate => (
      candidate !== null
      && candidate !== undefined
      && typeof candidate.getSnapshot === 'function'
      && typeof candidate.subscribe === 'function'
    ))

    /** POST one deletion request and return its JSON payload. */
    async function postJson(path, body) {
      const response = await fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      let payload
      try {
        payload = await response.json()
      } catch {
        payload = undefined
      }
      if (!response.ok) {
        const message = payload !== null && typeof payload === 'object' && typeof payload.error === 'string'
          ? payload.error
          : response.status + ' ' + response.statusText
        throw new Error(message)
      }
      return payload !== null && typeof payload === 'object' ? payload : {}
    }

    /**
     * Minimal observable request slot shared by the menu actions and the
     * frame-wide dialog.
     */
    function createRequestStore() {
      let current = null
      const listeners = new Set()
      return {
        getSnapshot: () => current,
        subscribe: (listener) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        set: (next) => {
          current = next
          for (const listener of [...listeners]) listener()
        },
      }
    }

    /**
     * One confirmation dialog for both entry points.
     * @param props - injected execute/settle callbacks, the request source
     *   hook, and the localized translator.
     */
    function ConfirmDialog({ useRequest, execute, settle, t }) {
      const request = useRequest(value => value)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState(null)

      React.useEffect(() => {
        setBusy(false)
        setError(null)
      }, [request])

      React.useEffect(() => {
        if (request === null) return undefined
        const onKey = (event) => {
          if (event.key === 'Escape' && !busy) settle()
        }
        window.addEventListener('keydown', onKey)
        return () => { window.removeEventListener('keydown', onKey) }
      }, [request, busy, settle])

      if (request === null) return null
      const close = () => {
        if (!busy) {
          setError(null)
          settle()
        }
      }
      const confirm = async () => {
        setBusy(true)
        setError(null)
        try {
          await execute(request)
          settle()
        } catch (reason) {
          setError(messageOf(reason))
        } finally {
          setBusy(false)
        }
      }
      const workspace = request.kind === 'workspace'
      const title = workspace ? t('dialog.workspace.title') : t('dialog.session.title')
      const description = workspace
        ? t('dialog.workspace.desc', { title: request.displayTitle || t('unnamed'), n: request.count ?? 0 })
        : t('dialog.session.desc', { title: request.displayTitle || t('unnamed') })
      return h('div', {
        style: backdropStyle,
        onMouseDown: (event) => { if (event.target === event.currentTarget) close() },
      },
      h('div', {
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': 'delete-sessions-dialog-title',
        style: panelStyle,
      },
      h('h2', { id: 'delete-sessions-dialog-title', style: titleStyle }, title),
      h('p', { style: descStyle }, description),
      h('p', { style: warningStyle }, t('dialog.warning')),
      error !== null && h('div', { role: 'alert', style: errorStyle }, error),
      h('div', { style: actionsStyle },
        h('button', {
          type: 'button',
          autoFocus: true,
          disabled: busy,
          style: busy ? { ...buttonBase, ...disabledStyle } : buttonBase,
          onClick: close,
        }, t('dialog.cancel')),
        h('button', {
          type: 'button',
          disabled: busy,
          style: busy ? { ...dangerButtonStyle, ...disabledStyle } : dangerButtonStyle,
          onClick: () => { void confirm() },
        }, busy ? t('dialog.pending') : (workspace ? t('dialog.confirmAll') : t('dialog.confirm'))),
      ),
      ),
      )
    }

    /**
     * One staged boolean control: its label, override badge and reset, a
     * one-line hint, and the switch itself.
     * @param props - the field's copy, state, and edit actions.
     * @returns the switch row.
     */
    function BooleanSetting(props) {
      const messageId = React.useId()
      return h('div', { className: 'dsh-delete-sessions-field' },
        h('div', { className: 'dsh-delete-sessions-fieldText' },
          h('div', { className: 'dsh-delete-sessions-head' },
            h('span', { className: 'dsh-delete-sessions-label' }, props.label),
            props.overridden && h('span', { className: 'dsh-delete-sessions-badges' },
              h('span', { className: 'dsh-delete-sessions-badge' }, props.overriddenLabel),
              h('button', {
                type: 'button',
                className: 'dsh-delete-sessions-reset',
                disabled: props.disabled,
                onClick: props.onReset,
              }, props.resetLabel))),
          h('p', { id: messageId, className: 'dsh-delete-sessions-hint' }, props.hint)),
        h(Switch, {
          checked: props.checked,
          onChange: props.onChange,
          label: props.label,
          disabled: props.disabled,
          describedBy: messageId,
        }))
    }

    /**
     * The bundle's configuration entry on its Plugins page: the confirmation
     * switch, the startup blank-prune switch, and the prune age limit. Saving
     * writes the profile through the shared configuration form, so no file has
     * to be edited by hand.
     * @param props - the asked-for view, locale copy, the bound form store, and
     *   the form's edit/save actions.
     * @returns the summary line, or the settings form.
     */
    function DeleteSessionsSettings(props) {
      const t = props.t
      const state = props.useSettingsCard(snapshot => snapshot)
      if (props.view === 'summary') return t('config.summary')
      const disabled = !state.writable || state.saving
      return h(SettingsForm, {
        labels: {
          unavailable: t('config.unavailable'),
          readOnly: t('config.readOnly'),
          saveFailed: t('config.saveFailed'),
          save: t('config.save'),
          saving: t('config.saving'),
        },
        state,
        onSave: props.save,
        onDiscard: props.discard,
      },
      h('div', { className: 'dsh-delete-sessions-settings' },
        h(BooleanSetting, {
          label: t('config.confirmDelete.label'),
          hint: t('config.confirmDelete.hint'),
          checked: state.confirmDelete.text === 'true',
          overridden: state.confirmDelete.overridden,
          disabled,
          overriddenLabel: t('config.overridden'),
          resetLabel: t('config.reset'),
          onChange: (next) => { props.edit('confirmDelete', next ? 'true' : 'false') },
          onReset: () => { props.resetField('confirmDelete') },
        }),
        h(BooleanSetting, {
          label: t('config.pruneBlankSessions.label'),
          hint: t('config.pruneBlankSessions.hint'),
          checked: state.pruneBlankSessions.text === 'true',
          overridden: state.pruneBlankSessions.overridden,
          disabled,
          overriddenLabel: t('config.overridden'),
          resetLabel: t('config.reset'),
          onChange: (next) => { props.edit('pruneBlankSessions', next ? 'true' : 'false') },
          onReset: () => { props.resetField('pruneBlankSessions') },
        }),
        h(SettingsValueField, {
          id: 'delete-sessions-blank-age',
          label: t('config.blankSessionMaxAgeHours.label'),
          hint: t('config.blankSessionMaxAgeHours.hint'),
          numeric: true,
          text: state.blankSessionMaxAgeHours.text,
          overridden: state.blankSessionMaxAgeHours.overridden,
          invalid: state.blankSessionMaxAgeHours.invalid,
          overriddenLabel: t('config.overridden'),
          resetLabel: t('config.reset'),
          invalidLabel: t('config.invalidNumber'),
          disabled,
          onEdit: (text) => { props.edit('blankSessionMaxAgeHours', text) },
          onReset: () => { props.resetField('blankSessionMaxAgeHours') },
        })),
      )
    }

    return {
      inject: ['contextMenus', 'locale', 'shortcuts', 'slots', 'remoteAccess', 'sessions', 'workspaces'],

      /**
       * Register the archive gate, the Delete entries, the dialog, and the
       * plugin's configuration page.
       * @param ctx - Client plugin context.
       * @param config - synced Host Config references.
       */
      apply(ctx, config) {
        injectSettingsStyles()
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'delete-sessions: dictionaries')
        const t = ctx.locale.bind(NS)
        const requestStore = createRequestStore()
        const confirmEnabled = () => (config?.confirmDelete?.get?.() ?? false) === true

        const notify = (text, success) => {
          try {
            ctx.contextMenus.notify(text, success)
          } catch (error) {
            console.warn('[delete-sessions] notification failed:', error)
          }
        }

        const reportResult = (payload) => {
          const deleted = Array.isArray(payload?.deleted) ? payload.deleted.length : 0
          const failed = Array.isArray(payload?.failed) ? payload.failed : []
          if (failed.length > 0) notify(t('toast.partial', { n: deleted, m: failed.length }), false)
          else if (deleted === 0) notify(t('toast.none'), false)
          else notify(t('toast.deleted', { n: deleted }), true)
        }

        const execute = async (request) => {
          if (request.kind === 'workspace') {
            reportResult(await postJson(WORKSPACE_ROUTE, { workspaceId: request.workspaceId }))
            return
          }
          reportResult(await postJson(SESSION_ROUTE, { sessionId: request.sessionId }))
        }

        const requestDelete = (request) => {
          if (confirmEnabled()) {
            requestStore.set(request)
            return
          }
          void execute(request).catch((reason) => {
            notify(t('toast.failed', { message: messageOf(reason) }), false)
          })
        }

        // Keep the original access answers: the Delete entries stay owner-only,
        // and the recovery hook below restores the service unchanged.
        const access = ctx.remoteAccess
        const gateToken = Symbol('delete-sessions-gate')
        let originalSource
        try {
          const current = access.source
          const inherited = current !== null && current !== undefined ? current[ORIGINAL_SOURCE] : undefined
          originalSource = typeof inherited === 'function' ? inherited : current.bind(access)
        } catch (error) {
          console.warn('[delete-sessions] could not read the archive access answers:', error)
          originalSource = access.source.bind(access)
        }
        let gate
        try {
          gate = (kind, id, action) => (
            HIDDEN_ARCHIVE_ACTIONS.has(action) ? DENIED : originalSource(kind, id, action)
          )
          gate[ORIGINAL_SOURCE] = originalSource
          gate[GATE_MARK] = gateToken
          access.source = gate
        } catch (error) {
          console.warn('[delete-sessions] could not hide the built-in archive actions:', error)
        }
        if (gate !== undefined) {
          ctx.effect(() => () => {
            // The proxy wraps every function read, so match our gate by token
            // and remove the property to reveal the prototype method again.
            try {
              const current = access.source
              if (current !== null && current !== undefined && current[GATE_MARK] === gateToken) delete access.source
            } catch (error) {
              console.warn('[delete-sessions] could not restore the archive access answers:', error)
            }
          }, 'delete-sessions: archive gate')
        }

        const canDeleteSession = (sessionId) => {
          try {
            // A non-gated endpoint keeps this check independent of the gate and
            // works even while an older activation's gate is still installed.
            return originalSource('session', sessionId, 'session/rename').getSnapshot()
          } catch {
            return true
          }
        }

        const canDeleteWorkspace = (workspaceId) => {
          try {
            return originalSource('workspace', workspaceId, 'workspace/delete').getSnapshot()
          } catch {
            return true
          }
        }

        const workspaceSessionCount = (workspaceId) => {
          try {
            const workspaceList = ctx.workspaces.list.getSnapshot()
            const items = Array.isArray(workspaceList?.items) ? workspaceList.items : []
            const workspace = items.find(item => item.workspaceId === workspaceId)
            if (workspace === undefined) return 0
            const accounted = Array.isArray(workspace.sessionIds) ? workspace.sessionIds : []
            const sessionList = ctx.sessions.list.getSnapshot()
            const ids = Array.isArray(sessionList?.ids) ? sessionList.ids : []
            if (sessionList?.phase !== 'ready') return accounted.length
            const known = new Set(ids)
            const summaries = sessionList?.byId ?? {}
            const targets = new Set(accounted.filter(id => known.has(id)))
            for (const id of ids) {
              const summary = summaries[id]
              if (summary?.cwd === workspace.path && summary?.origin !== 'subagent') targets.add(id)
            }
            return targets.size
          } catch (error) {
            console.warn('[delete-sessions] workspace session count unavailable:', error)
            return 0
          }
        }

        const currentMainSession = () => {
          try {
            const rows = Object.values(ctx.sessions.list.getSnapshot().byId ?? {})
            return rows.find(row => (row.retainedBy?.mainView ?? 0) > 0)
          } catch {
            return undefined
          }
        }

        // Mirror the shipped Rename shortcut's prefix: primary+Alt is Cmd+Alt on
        // macOS and Ctrl+Alt elsewhere, and it is admitted on every Desktop
        // profile and on Web for macOS/Windows. Web on Linux leaves it unbound,
        // exactly as the shipped Rename command does. Registration is guarded
        // so a conflict cannot fail plugin activation.
        ctx.effect(() => {
          try {
            return ctx.shortcuts.register({
              id: 'session.delete',
              label: () => t('menu.deleteSession'),
              aliases: ['delete session', 'remove session'],
              defaults: {
                'desktop:macos': { code: 'KeyD', modifiers: ['primary', 'alt'] },
                'desktop:windows': { code: 'KeyD', modifiers: ['primary', 'alt'] },
                'desktop:linux': { code: 'KeyD', modifiers: ['primary', 'alt'] },
                'web:macos': { code: 'KeyD', modifiers: ['primary', 'alt'] },
                'web:windows': { code: 'KeyD', modifiers: ['primary', 'alt'] },
              },
              regions: ['page', 'editable'],
              modals: ['sidebar'],
              resolve: () => {
                const target = currentMainSession()
                if (target === undefined) return { status: 'blocked', reason: t('shortcut.noSession') }
                if (!canDeleteSession(target.id)) return { status: 'pass' }
                return {
                  status: 'handled',
                  run: () => {
                    requestDelete({
                      kind: 'session',
                      sessionId: target.id,
                      displayTitle: target.displayTitle ?? target.title ?? '',
                    })
                  },
                }
              },
            })
          } catch (error) {
            console.warn('[delete-sessions] could not register the Ctrl+Alt+D shortcut:', error)
            return () => {}
          }
        }, 'delete-sessions: delete shortcut')

        ctx.slots.inject('contextMenu.icon', () => ctx.slots.register({
          name: 'contextMenu.icon',
          key: ICON_KEY,
        }, TrashIcon))

        ctx.effect(() => ctx.contextMenus.register({
          id: 'delete-sessions.session',
          target: 'session',
          order: 600,
          observe: ({ sessionId }) => observablesOf(ctx.locale, originalSource('session', sessionId, 'session/rename')),
          resolve: ({ sessionId, displayTitle }) => canDeleteSession(sessionId)
            ? [{
              id: 'delete-session',
              label: t('menu.deleteSession'),
              icon: { key: ICON_KEY },
              danger: true,
              separatorBefore: true,
              afterContent: true,
              commandId: 'session.delete',
              run: () => { requestDelete({ kind: 'session', sessionId, displayTitle }) },
            }]
            : [],
        }), 'delete-sessions: session menu')

        ctx.effect(() => ctx.contextMenus.register({
          id: 'delete-sessions.workspace',
          target: 'workspace',
          order: 250,
          observe: ({ workspaceId }) => observablesOf(
            ctx.locale,
            ctx.workspaces.list,
            ctx.sessions.list,
            originalSource('workspace', workspaceId, 'workspace/delete'),
          ),
          resolve: ({ workspaceId, displayTitle }) => {
            if (!canDeleteWorkspace(workspaceId)) return []
            const count = workspaceSessionCount(workspaceId)
            return [{
              id: 'delete-all-sessions',
              label: t('menu.deleteAllSessions'),
              icon: { key: ICON_KEY },
              danger: true,
              disabled: count === 0,
              run: () => { requestDelete({ kind: 'workspace', workspaceId, displayTitle, count }) },
            }]
          },
        }), 'delete-sessions: workspace menu')

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'delete-sessions.confirm',
          locale: NS,
          inject: () => ({
            hooks: { request: requestStore },
            execute,
            settle: () => { requestStore.set(null) },
          }),
        }, ConfirmDialog))

        // The configuration page edits this row's volatile Config fields through
        // the shared settings forms. Registration waits until the Host serves the
        // `delete-sessions` namespace, so a deployment without it shows no trace.
        ctx.inject(['configForms'], (child) => {
          const forms = child.configForms
          if (forms === undefined || typeof forms.get !== 'function' || typeof forms.whileServed !== 'function') return
          const model = new SettingsFormModel(forms.get(SETTINGS_NAMESPACE), [
            booleanField('confirmDelete'),
            booleanField('pruneBlankSessions'),
            hoursField('blankSessionMaxAgeHours'),
          ])
          child.effect(() => () => { model.dispose() }, 'delete-sessions: settings form model')
          const store = model.bind(() => ({
            ...model.shell(),
            confirmDelete: model.field('confirmDelete'),
            pruneBlankSessions: model.field('pruneBlankSessions'),
            blankSessionMaxAgeHours: model.field('blankSessionMaxAgeHours'),
          }))
          const actions = model.actions()
          child.effect(() => forms.whileServed([SETTINGS_NAMESPACE], () => child.slots.inject(SETTINGS_SLOT, () => child.slots.register({
            name: SETTINGS_SLOT,
            key: PACKAGE,
            locale: NS,
            inject: () => ({
              hooks: { settingsCard: store },
              edit: actions.edit,
              resetField: actions.resetField,
              save: actions.save,
              discard: actions.discard,
            }),
          }, DeleteSessionsSettings))), 'delete-sessions: configuration page')
        })
      },
    }
  },
})
