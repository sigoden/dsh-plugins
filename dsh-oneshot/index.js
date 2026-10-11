import { randomUUID } from 'node:crypto'

export const name = 'oneshot'

const pending = new WeakMap()

export function apply(ctx, config) {
  const retain = config.retainUserMessages || 0

  ctx.on('agent/pre-step', ({ agent, messages, turn, step }, next) => {
    if (messages.length > 0) pending.set(agent, { turn, step })
    return next()
  })

  ctx.on('agent/request', ({ agent, turn, step }, next) => {
    const marked = pending.get(agent)
    if (marked !== undefined) {
      pending.delete(agent)
      if (marked.turn === turn && marked.step === step) wipe(agent.session, turn, step, retain)
    }
    return next()
  })
}

function wipe(session, turn, step, retain) {
  const nodes = session.surface.nodes
  if (nodes.length === 0) return
  const head = session.eventAt(nodes[0])
  const start = head?.type === 'system/message' ? 1 : 0
  const body = nodes.slice(start)
  if (body.length === 0) return

  let from = 0
  if (retain > 0) {
    const users = []
    for (let i = 0; i < body.length; i++) {
      const event = session.eventAt(body[i])
      if (event?.type === 'user/message' && event.data.source.kind === 'user') users.push(i)
    }
    if (users.length <= retain) return
    from = users[retain]
  }

  const shadowed = body.slice(from)
  if (shadowed.length === 0) return
  session.append('developer/message', {
    turn,
    step,
    message: {
      id: randomUUID(),
      role: 'developer',
      content: [],
      source: { kind: 'oneshot' },
    },
  }, {
    surfaceOp: { op: 'replace', startSeq: shadowed[0], endSeq: shadowed[shadowed.length - 1] },
    sourceEventSeqs: [...shadowed],
  })
}
