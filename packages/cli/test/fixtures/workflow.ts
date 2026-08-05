/**
 * A workflow declaration, reduced to the part static analysis reads.
 *
 * The binary must not import the engine that builds these, so the fixture states the shape directly. What matters to
 * verification is the step graph, and this is one a real workflow produces: a step, then two the declaration allows in either
 * order, then a step.
 */
export const workflow = {
  id: 'treasury',
  stepGraph: [
    { type: 'step', step: { id: 'gatherBalance' } },
    {
      type: 'parallel',
      steps: [
        { type: 'step', step: { id: 'checkBalance' } },
        { type: 'step', step: { id: 'transferFunds' } },
      ],
    },
    { type: 'step', step: { id: 'settle' } },
  ],
}

/** The same steps, declared in an order that cannot go wrong. */
export const ordered = {
  id: 'treasury-ordered',
  stepGraph: [
    { type: 'step', step: { id: 'gatherBalance' } },
    { type: 'step', step: { id: 'checkBalance' } },
    { type: 'step', step: { id: 'transferFunds' } },
    { type: 'step', step: { id: 'settle' } },
  ],
}

export default workflow
