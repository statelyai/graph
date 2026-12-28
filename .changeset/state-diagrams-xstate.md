---
'@statelyai/graph': minor
---

Convert XState machines to and from Mermaid state diagrams, including forks, joins, choices, history states and parallel regions. `fromMachine()` in `@statelyai/graph/xstate` turns a v5 or v6 machine into a state diagram graph, and `toMachineJSON()` turns a state diagram graph into JSON for XState v6's `machineFromJSON()`.

```ts
import { fromMermaidState, toMermaidState } from '@statelyai/graph/mermaid';
import { fromMachine, toMachineJSON } from '@statelyai/graph/xstate';

const text = toMermaidState(fromMachine(machine));
const json = toMachineJSON(fromMermaidState(text));
```

`toMermaidState()` now writes transitions between two composite states at the top level, so Mermaid no longer draws their states in the wrong block. Transitions between parallel regions are no longer dropped, and notes that contain a colon are valid.
