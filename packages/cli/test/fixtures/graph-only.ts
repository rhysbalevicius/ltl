/** The same structure as a hand-written graph, for checking quantified rules with no workflow engine anywhere near. */
export const graph = {
  initial: 'n0',
  nodes: [
    { id: 'n0', kind: 'step', stepId: 'intake' },
    { id: 'n1', kind: 'step', stepId: 'riskCheck' },
    { id: 'n2', kind: 'fork' },
    { id: 'n3', kind: 'step', stepId: 'transfer' },
    { id: 'n4', kind: 'step', stepId: 'escalate' },
    { id: 'n5', kind: 'join' },
    { id: 'n6', kind: 'step', stepId: 'notify' },
  ],
  edges: [
    { from: 'n0', to: 'n1' },
    { from: 'n1', to: 'n2' },
    { from: 'n2', to: 'n3' },
    { from: 'n2', to: 'n4' },
    { from: 'n3', to: 'n5' },
    { from: 'n4', to: 'n5' },
    { from: 'n5', to: 'n6' },
  ],
}
