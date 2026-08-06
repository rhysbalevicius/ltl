import { Handle, Position } from '@xyflow/react'
import type { Node, NodeProps } from '@xyflow/react'
import type { DefinitionNode } from './scenario.js'
import type { NodeRun } from './runState.js'

export type StepNodeData = {
  node: DefinitionNode
  run: NodeRun
  /** The rule ids that named this node and are not currently satisfied. */
  flagged: readonly string[]
  /** True while a rule chip is focused and this node is not one it talks about. */
  muted: boolean
  width: number
  height: number
}

export type StepFlowNode = Node<StepNodeData, 'step'>

/**
 * Execution state is carried by weight and outline; verdict colour is reserved for the lattice.
 *
 * A node that has run is not green — it is simply lit. Green, amber and red mean satisfied, pending and violated everywhere
 * else in this library, and spending them on "this step happened" would leave nothing to say a rule broke here.
 */
const SHELL: Readonly<Record<NodeRun['state'], string>> = {
  idle: 'border-edge bg-rail/40 text-dim',
  skipped: 'border-edge/60 border-dashed bg-transparent text-dim/60',
  active: 'border-ink bg-rail text-ink shadow-[0_0_0_3px_color-mix(in_oklab,var(--color-ink)_18%,transparent)]',
  done: 'border-ink/40 bg-rail text-ink',
  refused: 'border-violated bg-violated/10 text-violated',
  suspended: 'border-pending bg-pending/10 text-pending',
  failed: 'border-violated bg-rail text-violated torn',
}

const BADGE: Readonly<Partial<Record<NodeRun['state'], string>>> = {
  refused: 'refused',
  suspended: 'waiting',
  failed: 'no result',
  skipped: 'not taken',
}

function Ports({ kind }: { kind: DefinitionNode['kind'] }) {
  const hidden = { opacity: 0, width: 1, height: 1, minWidth: 1, minHeight: 1, border: 'none' }
  return (
    <>
      <Handle type="target" id="left" position={Position.Left} style={hidden} isConnectable={false} />
      <Handle type="source" id="right" position={Position.Right} style={hidden} isConnectable={false} />
      <Handle type="source" id="left" position={Position.Left} style={{ ...hidden, top: '68%' }} isConnectable={false} />
      <Handle type="target" id="right" position={Position.Right} style={{ ...hidden, top: '68%' }} isConnectable={false} />
      <Handle type="source" id="top" position={Position.Top} style={{ ...hidden, left: '32%' }} isConnectable={false} />
      <Handle type="target" id="top" position={Position.Top} style={{ ...hidden, left: '68%' }} isConnectable={false} />
      <Handle type="source" id="bottom" position={Position.Bottom} style={hidden} isConnectable={false} />
      <Handle
        type="target"
        id="bottom"
        position={Position.Bottom}
        style={{ ...hidden, left: kind === 'decision' ? '50%' : '40%' }}
        isConnectable={false}
      />
    </>
  )
}

export function StepNode({ data }: NodeProps<StepFlowNode>) {
  const { node, run, flagged, muted, width, height } = data
  const badge = BADGE[run.state]
  const rounded = node.kind === 'decision' || node.kind === 'entry' || node.kind === 'terminal'

  return (
    <div
      className={`relative flex flex-col justify-center border px-3 transition-opacity ${SHELL[run.state]} ${
        rounded ? 'rounded-full items-center' : ''
      } ${muted ? 'opacity-25' : ''}`}
      style={{ width, height }}
      title={node.note ?? node.label}
    >
      <Ports kind={node.kind} />

      <span className={`truncate ${node.kind === 'decision' ? 'silkscreen text-ink' : 'text-rule leading-none'}`}>
        {node.label}
      </span>

      {node.kind !== 'decision' && node.note !== undefined && (
        <span className="truncate text-micro text-dim">{node.note}</span>
      )}

      {run.visits > 1 && (
        <span className="absolute -top-2 -left-2 rounded-full border border-ink/50 bg-panel px-1 text-micro text-ink">
          ×{run.visits}
        </span>
      )}

      {badge !== undefined && (
        <span className="silkscreen absolute -bottom-2 left-2 bg-panel px-1 text-current">{badge}</span>
      )}

      {flagged.length > 0 && (
        <span className="absolute -top-2 right-2 bg-panel px-1 text-micro text-violated">{flagged.join(' ')}</span>
      )}
    </div>
  )
}

export const nodeTypes = { step: StepNode }
