/**
 * Injects one global-memory block into the system prompt of every agent.
 *
 * The text comes from this row's own `memory` config field, edited on the
 * package's page in the Plugins manager. The field is declared volatile, so a
 * save from that page updates the running row without restarting DSH and the
 * section always reads the current value.
 *
 * @module dsh-global-memory
 */
import Schema from '@deepseek-ai/schemastery'

export const name = 'global-memory'
export const inject = ['systemPrompt']

/** Sort position of the injected section; lower orders come earlier. */
const SECTION_ORDER = 30

/** The one editable field this row exposes; the settings form addresses it by this name. */
const MEMORY_FIELD = 'memory'

export const Config = Schema.object({
  [MEMORY_FIELD]: Schema.string().default('').volatile(),
})

export function apply(ctx, config) {
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'memory:global',
    order: SECTION_ORDER,
    // Memory is verbatim prose, not a prompt template: every `{{...}}` it
    // contains must survive untouched.
    interpolate: false,
    text: () => sectionText(config),
  }), `${name}: systemPrompt section`)
}

/**
 * Read the configured memory and wrap it as the injected section.
 * @param config - the row's resolved config, whose volatile field carries the
 * live value; a snapshot read keeps one prompt assembly self-consistent.
 * @returns the wrapped section text, or an empty string when nothing is
 * configured — an empty section is dropped at render.
 */
function sectionText(config) {
  const field = config?.[MEMORY_FIELD]
  const value = field !== null && typeof field === 'object' && typeof field.get === 'function'
    ? field.get()
    : field
  const trimmed = typeof value === 'string' ? value.trim() : ''
  return trimmed.length === 0 ? '' : `<<${name}>>\n${trimmed}\n\n<</${name}>>`
}
