import type { ApprovalSummary, ClassAndFacts, ToolContext, ToolDefinition } from '../../modules/agent-door/index.ts'
import type { Row, State } from '../model'
import { native, scopes, type DoorHost } from './native'
import { doorActor } from './people'

type Args = Record<string, unknown>
type WriteTool = Pick<ToolDefinition, 'name' | 'title' | 'description' | 'inputSchema' | 'clauses'> & {
  classes?: ToolDefinition['classes']
  classify?: (args: Args, ctx: ToolContext) => Promise<ClassAndFacts[]>
  measure?: (args: Args) => number
  summary: (args: Args, ctx: ToolContext) => Promise<ApprovalSummary>
  run: (args: Args, ctx: ToolContext) => Promise<unknown>
}

/** A tool that runs screen commands. Pier decides what is allowed when the command runs; the company's policy decides
 * whether the agent may run it alone. This wrapper adds no rule of its own. */
export function write({ env }: DoorHost, tool: WriteTool): ToolDefinition {
  const { measure, classify, summary, run, ...declared } = tool
  return { classes: ['standard'], ...declared, scope: scopes.write, readOnly: false, outputSchema: { type: 'object' }, untrusted: true,
    classify: async (args, ctx, completed) => {
      await doorActor(env, ctx)
      if (completed) return [...completed]
      return classify ? native(() => classify(args, ctx)) : [{ class: 'standard', facts: { measure: measure?.(args) ?? 1 } }]
    },
    summary: (args, ctx) => native(() => summary(args, ctx)),
    run: async (args, ctx) => ({ result: await native(() => run(args, ctx)) }),
  }
}

export const partyName = (s: State, id: unknown) => ({ id: String(id), name: s.parties.find(row => row.id === id)?.name ?? 'Unknown customer or supplier' })
export function itemLine(s: State, line: Row | Args) {
  const item = s.items.find(row => row.id === line.itemId)
  return `${line.quantity} × ${item ? `${item.sku} ${item.name}` : 'unknown item'}`
}
