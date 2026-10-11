/**
 * Injects one global-memory block into the system prompt of every agent.
 *
 * The text comes from `$DSH_HOME/MEMORY.md`, re-read on each prompt
 * assembly so edits to the file apply to the next turn without restarting DSH.
 * The row takes no config: the path and its section order are fixed here.
 *
 * @module dsh-global-memory
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export const name = 'global-memory'
export const inject = ['systemPrompt']

/** Sort position of the injected section; lower orders come earlier. */
const SECTION_ORDER = 30

/** Memory file path, relative to the resolved harness home. */
const MEMORY_PATH = ['MEMORY.md']

export function apply(ctx) {
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'memory:global',
    order: SECTION_ORDER,
    // Memory files are verbatim prose, not prompt templates: every `{{...}}`
    // they contain must survive untouched.
    interpolate: false,
    text: () => readMemory(ctx),
  }), `${name}: systemPrompt section`)
}

/**
 * Read the memory file and wrap it as the injected section.
 * @returns the wrapped section text, or an empty string when the file is
 * absent, empty, or unreadable — none of which should break the caller's
 * request, because an empty section is dropped at render.
 */
function readMemory(ctx) {
  const path = join(resolveDshHome(), ...MEMORY_PATH)
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    // An absent or non-file MEMORY.md is the normal empty case.
    if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR' && error?.code !== 'EISDIR') {
      ctx.logger.warn(`${name}: cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`)
    }
    return ''
  }
  const trimmed = text.trim()
  return trimmed.length === 0 ? '' : `<<${name}>>\n${trimmed}\n\n<</${name}>>`
}

/**
 * Resolve the harness home the way the harness does: a non-blank `$DSH_HOME`
 * wins, otherwise `~/.dsh`.
 * @returns the normalized absolute harness home.
 */
function resolveDshHome() {
  const env = process.env.DSH_HOME
  const selected = env !== undefined && env.trim().length > 0 ? env : join(homedir(), '.dsh')
  return resolve(expandHome(selected))
}

/** Expand a leading `~` against the operating-system home. */
function expandHome(path) {
  if (path === '~') return homedir()
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(homedir(), path.slice(2))
  return path
}
