/**
 * Browser half of dsh-global-memory.
 *
 * The package's page in the Plugins manager gets one editable textarea: the
 * global-memory prose injected into every agent's system prompt. The host row
 * declares a volatile `memory` field, so this page stages drafts over the
 * `global-memory` settings namespace through the shared configuration forms
 * and one save writes the profile patch — no restart, no file to edit.
 *
 * Bundled shape: the web module system loads this file as a closure factory
 * (`window.__ModuleLoader__.load({id, factory})`); `react` and
 * `@deepseek-ai/dsh-client-ui-primitives` arrive through the injected module
 * table, everything else is plain code in this closure.
 */
window.__ModuleLoader__.load({
  id: 'dsh-global-memory',
  factory: (require) => {
    const react = require('react')
    const primitives = require('@deepseek-ai/dsh-client-ui-primitives')

    const SettingsForm = primitives.SettingsForm
    const SettingsFormModel = primitives.SettingsFormModel
    const settingsTextField = primitives.settingsTextField

    /** Locale namespace used by this plugin's copy. */
    const NS = 'dsh-global-memory'
    /** Settings namespace: the host Loader entry id this bundle's row is inserted under. */
    const SETTINGS_NAMESPACE = 'global-memory'
    /** npm package name: the key the Plugins page matches a bundle's configuration entry by. */
    const PACKAGE = 'dsh-global-memory'
    /** Field name inside the settings section that carries the memory prose. */
    const FIELD = 'memory'
    /** Tag id keeping the injected stylesheet unique across hot reloads. */
    const STYLE_ID = 'dsh-global-memory/form'

    const ZH = {
      summary: '注入到每个智能体系统提示词中的全局记忆。',
      label: '全局记忆',
      hint: '这段文本会作为一个 <<global-memory>> 段落注入到每个智能体的系统提示词中。保存后立即生效。',
      overridden: '已覆盖',
      reset: '重置',
      invalid: '无法保存当前内容',
      save: '保存',
      saving: '保存中…',
      saveFailed: '保存失败，请重试',
      readOnly: '当前部署不允许修改配置。',
      unavailable: '该配置当前不可用。',
    }
    const EN = {
      summary: 'Global memory injected into every agent\'s system prompt.',
      label: 'Global memory',
      hint: 'This text is injected as one <<global-memory>> section into every agent\'s system prompt. Saving applies immediately.',
      overridden: 'Overridden',
      reset: 'Reset',
      invalid: 'This content cannot be saved',
      save: 'Save',
      saving: 'Saving…',
      saveFailed: 'Save failed, please retry',
      readOnly: 'This deployment does not accept configuration writes.',
      unavailable: 'This configuration is currently unavailable.',
    }

    const STYLES = `
.dsh-global-memory-field { display: flex; flex-direction: column; gap: 6px; padding: 12px 0; }
.dsh-global-memory-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.dsh-global-memory-label { color: var(--dsw-alias-label-primary); font-size: 13px; font-weight: 500; line-height: 1.5; }
.dsh-global-memory-badges { display: inline-flex; align-items: center; gap: 8px; }
.dsh-global-memory-badge { color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 1.5; }
.dsh-global-memory-reset { border: none; background: none; padding: 0; font: inherit; font-size: 12px; line-height: 1.5; color: var(--dsw-alias-label-secondary); cursor: pointer; }
.dsh-global-memory-reset:hover:not(:disabled) { color: var(--dsw-alias-label-primary); }
.dsh-global-memory-reset:disabled { cursor: default; }
.dsh-global-memory-textarea {
  min-height: 180px; padding: 8px 12px; resize: vertical;
  border: 0.5px solid var(--dsw-alias-border-l4); border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-label-primary);
  font: inherit; font-size: 13px; line-height: 1.6; tab-size: 2;
}
.dsh-global-memory-textarea:focus-visible { outline: none; border-color: var(--dsw-alias-state-business-primary); }
.dsh-global-memory-textarea:disabled { color: var(--dsw-alias-label-tertiary); cursor: default; }
.dsh-global-memory-textarea[aria-invalid='true'] { border-color: var(--dsw-alias-state-error-primary); }
.dsh-global-memory-hint { margin: 0; font-size: 12px; line-height: 1.5; color: var(--dsw-alias-label-tertiary); }
.dsh-global-memory-invalid { margin: 0; font-size: 12px; line-height: 1.5; color: var(--dsw-alias-state-error-primary); }
`

    /** Inject this plugin's stylesheet once; the host removes it with the row's own styles on reload. */
    function injectStyles() {
      if (typeof document === 'undefined') return
      if (document.querySelector(`style[data-plugin-css="${STYLE_ID}"]`) !== null) return
      const tag = document.createElement('style')
      tag.dataset.plugin = PACKAGE
      tag.dataset.pluginCss = STYLE_ID
      tag.textContent = STYLES
      document.head.appendChild(tag)
    }

    function apply(ctx) {
      injectStyles()
      ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), 'dsh-global-memory: dictionaries')
      ctx.inject(['configForms'], (child) => {
        const forms = child.configForms
        // The shared forms service is optional: a deployment without it simply
        // shows no configuration entry instead of a broken page.
        if (forms === undefined || typeof forms.get !== 'function' || typeof forms.whileServed !== 'function') return
        const model = new SettingsFormModel(forms.get(SETTINGS_NAMESPACE), [settingsTextField(FIELD)])
        child.effect(() => () => { model.dispose() }, 'dsh-global-memory: form model')
        const store = model.bind(() => {
          const shell = model.shell()
          return {
            available: shell.available,
            writable: shell.writable,
            dirty: shell.dirty,
            invalid: shell.invalid,
            saving: shell.saving,
            failed: shell.failed,
            memory: model.field(FIELD),
          }
        })
        const actions = model.actions()
        const face = () => ({
          hooks: { memoryCard: store },
          edit: actions.edit,
          resetField: actions.resetField,
          save: actions.save,
          discard: actions.discard,
        })
        child.effect(() => forms.whileServed([SETTINGS_NAMESPACE], () => child.slots.inject('plugins.bundle.config', () => child.slots.register({
          name: 'plugins.bundle.config',
          key: PACKAGE,
          locale: NS,
          inject: face,
        }, MemoryCard))), 'dsh-global-memory: Plugins page card')
      })
    }

    /**
     * The bundle's configuration entry on its Plugins page: a one-liner as the
     * card summary, and the staged memory form as the page body.
     * @param props - the view asked for, locale copy, the bound store hook, and the form actions.
     * @returns the summary text, or the form.
     */
    function MemoryCard(props) {
      const t = props.t
      const state = props.useMemoryCard(snapshot => snapshot)
      if (props.view === 'summary') return t('summary')
      return react.createElement(
        SettingsForm,
        {
          labels: {
            unavailable: t('unavailable'),
            readOnly: t('readOnly'),
            saveFailed: t('saveFailed'),
            save: t('save'),
            saving: t('saving'),
          },
          state,
          onSave: props.save,
          onDiscard: props.discard,
        },
        react.createElement(MemoryField, {
          label: t('label'),
          hint: t('hint'),
          overriddenLabel: t('overridden'),
          resetLabel: t('reset'),
          invalidLabel: t('invalid'),
          disabled: !state.writable,
          text: state.memory.text,
          overridden: state.memory.overridden,
          invalid: state.memory.invalid,
          onEdit: (text) => { props.edit(FIELD, text) },
          onReset: () => { props.resetField(FIELD) },
        }),
      )
    }

    /** The multiline memory control: label, override badge, staged textarea, and hint. */
    function MemoryField(props) {
      return react.createElement('div', { className: 'dsh-global-memory-field' },
        react.createElement('div', { className: 'dsh-global-memory-head' },
          react.createElement('label', { className: 'dsh-global-memory-label', htmlFor: 'dsh-global-memory-text' }, props.label),
          props.overridden
            ? react.createElement('span', { className: 'dsh-global-memory-badges' },
              react.createElement('span', { className: 'dsh-global-memory-badge' }, props.overriddenLabel),
              react.createElement('button', {
                type: 'button',
                className: 'dsh-global-memory-reset',
                disabled: props.disabled,
                onClick: props.onReset,
              }, props.resetLabel),
            )
            : null,
        ),
        react.createElement('textarea', {
          id: 'dsh-global-memory-text',
          className: 'dsh-global-memory-textarea',
          value: props.text,
          rows: 10,
          spellCheck: false,
          disabled: props.disabled,
          'aria-invalid': props.invalid ? 'true' : undefined,
          'aria-describedby': 'dsh-global-memory-message',
          onChange: (event) => { props.onEdit(event.target.value) },
        }),
        props.invalid
          ? react.createElement('p', { id: 'dsh-global-memory-message', className: 'dsh-global-memory-invalid', role: 'status' }, props.invalidLabel)
          : react.createElement('p', { id: 'dsh-global-memory-message', className: 'dsh-global-memory-hint' }, props.hint),
      )
    }

    return {
      name: 'global-memory-client',
      inject: ['slots', 'locale'],
      apply,
    }
  },
})
