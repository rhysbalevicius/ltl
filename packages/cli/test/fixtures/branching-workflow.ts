/**
 * The worked branching workflow as a committed declaration: intake, riskCheck, a branch to transfer or escalate, the arms
 * rejoining, then notify. Stated as the shape a committed workflow exposes, since the binary must not import the engine.
 */
export const workflow = {
  id: 'worked-example',
  stepGraph: [
    { type: 'step', step: { id: 'intake' } },
    { type: 'step', step: { id: 'riskCheck' } },
    {
      type: 'conditional',
      steps: [
        { type: 'step', step: { id: 'transfer' } },
        { type: 'step', step: { id: 'escalate' } },
      ],
    },
    { type: 'step', step: { id: 'notify' } },
  ],
}
