# From an XState machine

`@statelyai/graph/xstate` turns an XState machine into a plain `Graph`: every reachable snapshot becomes a node, every `(snapshot, event)` step becomes an edge. Use it to compute test paths, coverage targets, or visualizations from a machine.

To draw the machine itself, or to create a machine from a diagram, see [State diagrams](#state-diagrams).

## Install

`xstate` is an optional peer dependency (v5 or v6 alpha):

```bash
npm install @statelyai/graph xstate
```

## Create the graph

```ts
import { createMachine } from 'xstate';
import { createGraphFromMachine } from '@statelyai/graph/xstate';

const machine = createMachine({
  id: 'toggle',
  initial: 'inactive',
  states: {
    inactive: { on: { TOGGLE: 'active' } },
    active: { on: { TOGGLE: 'inactive' } },
  },
});

const graph = createGraphFromMachine(machine);

graph.nodes.length; // 2
graph.edges.map((edge) => edge.data.eventType); // ['TOGGLE', 'TOGGLE']
```

Event types are enumerated from the machine's own event descriptors at each state and sent as bare `{ type }` objects. Provide the `events` option when a transition needs payload fields (see [Options](#options)). Transitions are taken by `xstate` itself, so the graph contains only behavior the machine can produce. Completed (`done`) snapshots are kept as nodes but not expanded, since a finished actor accepts no events. The resulting graph is `directed`, with `initialNodeId` set to the initial snapshot's id.

## What nodes and edges carry

Node `data` is a `MachineNodeData`:

| Field | Type | Meaning |
|---|---|---|
| `value` | `StateValue` | Snapshot state value (`'a'`, `{ a: 'b' }`, …) |
| `context` | `MachineContext \| undefined` | Snapshot context; `undefined` when empty |
| `stateIds` | `string[]` | Resolved ids of every active state node, document order |
| `statePaths` | `string[]` | Dotted paths of active atomic/final states, e.g. `['a.b', 'c']` |
| `tags` | `string[]` | Snapshot tags |
| `status` | `'active' \| 'done' \| 'error' \| 'stopped'` | Snapshot status |

Edge `data` is a `MachineEdgeData`:

| Field | Type | Meaning |
|---|---|---|
| `event` | `TEvent` | The event object sent to the machine |
| `eventType` | `string` | `event.type` |
| `sourceNodeId` | `string` | Graph node id of the source state (duplicate of `edge.sourceId`, for path consumers) |
| `guard` | `MachineGuardData \| undefined` | Guard text of the first selected transition, when `includeGuards` is on |
| `actions` | `string[]` | Action labels from every selected transition, in order |
| `transitions` | `MachineTransitionData[]` | The transition definitions XState selected for this `(state, event)` pair; empty for unhandled events |

Each `MachineTransitionData` carries `source`, `targets`, `reenter`, `guard`, and `actions`. Node `label` is the joined `statePaths`; edge `label` is the event type.

## Ids and stability

- Node id: JSON of `{ value, context, stateInputs, historyValue }`, omitting empty optional records. Exported as `getSerializedSnapshot`. History stores state-node IDs, not live node objects. Distinct state inputs and remembered history must remain distinct because they can change future transitions.
- Edge id: `` `${sourceId}|${serializedEvent}|${targetId}` ``, where the event is serialized with `JSON.stringify` by default.

These match the v6 snapshot identity used by `xstate/graph` after its input/history fix. Machines without inputs or history retain their previous IDs. Coverage and path reports keyed by these ids are diffable between commits.

## Find paths

The graph is an ordinary `Graph`, so every algorithm from `@statelyai/graph` applies:

```ts
import { getShortestPaths, getSimplePaths } from '@statelyai/graph';

const shortest = getShortestPaths(graph);
shortest.map((path) => path.steps.map((step) => step.edge.data.eventType));
// [['TOGGLE']]: one path, to the `active` state

const routes = getSimplePaths(graph, {
  from: graph.initialNodeId!,
  to: someNodeId,
});
```

Note the difference from `xstate/graph`: these path functions omit the zero-step path to the initial node. Every returned path has at least one step. Add the initial state explicitly if your runner needs it.

`getShortestPaths` also returns every tied shortest path to a node, where `xstate/graph` keeps one per state. Expect equal or higher path counts; use `getShortestPath` with `to` for one path per target.

## Coverage targets

`getCoverageTargets` maps directly onto model-based testing criteria:

```ts
import { getCoverageTargets } from '@statelyai/graph';

getCoverageTargets(graph, { kind: 'nodes' }); // state coverage
getCoverageTargets(graph, { kind: 'edges' }); // transition coverage
getCoverageTargets(graph, { kind: 'edge-pairs' }); // transition-pair coverage
```

| Kind | Target | MBT criterion |
|---|---|---|
| `'nodes'` | each node id | state coverage |
| `'edges'` | each edge id | transition coverage |
| `'edge-pairs'` | each adjacent edge pair | transition-pair coverage |

Because node and edge ids are stable, a run report listing covered targets can be diffed across runs to show what a change added or dropped.

## Options

`createGraphFromMachine(machine, options)`:

| Option | Default | Effect |
|---|---|---|
| `events` | `[]` | Event objects as an array, an event-type map of payload cases, or a function of the snapshot. Supplied cases replace defaults matching their event type. Other event types retain defaults. |
| `eventMode` | `'augmentDefaults'` | `'replaceDefaults'` explores only supplied cases. |
| `fromState` | n/a | Snapshot that seeds exploration. |
| `actorIdentity` | n/a | v5 actor `id` and `sessionId` for the isolated exploration actor. Pass the source actor when a starting snapshot depends on these strings. |
| `runtime` | Installed `xstate` | Matching runtime module. Required for an aliased v6 package. |
| `serializeState` | JSON including value/context, state inputs and history | Node id for a snapshot |
| `serializeEvent` | `JSON.stringify(event)` | Edge id component for an event |
| `includeGuards` | `true` | Attach guard text to edges |
| `filterEvents` | n/a | `(snapshot, event) => boolean`; skip an event at a state |
| `stopWhen` | n/a | `(snapshot) => boolean`; keep the node, do not explore its outgoing events |
| `limit` | `Infinity` | Max states to expand before throwing |
| `input` | n/a | Machine input for the initial snapshot |
| `id` | `machine.id` | Graph id |

```ts
const graph = createGraphFromMachine(machine, {
  events: [{ type: 'SET', value: 42 }],
  stopWhen: (snapshot) => snapshot.status === 'done',
  limit: 10_000,
});
```

## Data boundary

Node `context` and edge `event` values are stored as-is and the default ids `JSON.stringify` them, so machine context and events must be JSON-serializable (no `bigint`, cycles, functions, or class instances). Provide `serializeState` / `serializeEvent` and project the data yourself if your machine holds non-JSON values.

`transitions` includes the transitions selected throughout the macrostep, including eventless and raised-event transitions. Their event descriptors are available as `eventType`. Transition bodies and guards are not reevaluated for metadata. `actions` contains transition action labels; entry/exit effects are not listed. External effects are not executed.

## Guards

`xstate` evaluates guards during exploration. Only the branch the guard selected appears in the graph. Some tools instead stub guards out to explore every branch.

The `guard` on an edge is therefore a **label**, not a proof: `{ text, hypothesized: true }`. Use it to annotate reports; do not treat it as a verified predicate. To explore a branch the current context does not reach, change the context: supply `input`, or send events that move the machine there.

## Relationship to `xstate/graph`

The adapter has conformance fixtures against v5 and v6 path discovery, including v6 state inputs, history, and eventless microsteps. Its graph exposes the broader graph algorithms, layout adapters, and format exports. Path return shapes and event-array defaults differ as documented above; this does not claim that every `xstate/graph` option has the same signature.

## XState v6 and aliased runtimes

When `xstate` itself resolves to v6, the adapter uses that runtime's microstep
helpers. If a machine comes from an alias, pass the same runtime explicitly:

```ts
import * as runtime from 'xstate-v6';
import { createGraphFromMachine } from '@statelyai/graph/xstate';

const machine = runtime.createMachine({
  initial: 'idle',
  states: { idle: { on: { GO: { target: 'done' } } }, done: { type: 'final' } },
});
const graph = createGraphFromMachine(machine, { runtime });
```

Event maps such as `{ GO: [{ ok: true }, { ok: false }] }` and arrays retain
defaults for other event types. Supplied cases replace defaults for their type.
For synthetic v6 events, a supplied case must also match the transition's fields.
Supplying an `xstate.after` case suppresses all default `xstate.after` cases,
including delays that the supplied case does not match.
An applicable empty case list throws. Set `eventMode: 'replaceDefaults'` to
explore only supplied cases.
Wildcard descriptors require concrete event cases and are not sent as invented
literal wildcard events. Synthetic v6 actor events retain their match fields.

`fromState` seeds exploration from an existing snapshot. For v5 snapshots whose
behavior depends on actor identity strings, pass `actorIdentity: actor` alongside
`fromState: actor.getSnapshot()`. Exploration copies only `id` and `sessionId`
onto an isolated actor. It does not reuse the live actor or its system.
Reference equality, the original actor's `getSnapshot()`, and system lookups
are not preserved. `actorIdentity` is rejected for v6 machines.

Transition failures
include the source identity and event, with the original failure as `cause`.
`limit` bounds expanded active states; exceeding it throws. Terminal snapshots
are retained without expansion. The queue uses an index rather than shifting
its remaining frontier on every step.

`graph.data.exploration` reports its event-case scope, stop boundaries,
initial microstep transitions, and whether transition attribution was available.
These are observed behavioral edges for supplied event cases. Complete source
transition coverage additionally needs an independently extracted obligation
universe; a sampled graph cannot supply that denominator by itself.

## State diagrams

`fromMachine` and `toMachineJSON` convert between a machine and a state diagram graph, the kind that the [Mermaid](https://mermaid.js.org/syntax/stateDiagram.html) converter reads and writes. They convert the states and transitions as written and do not run the machine.

```ts
import { createMachine, machineFromJSON } from 'xstate'; // v6
import { fromMermaidState, toMermaidState } from '@statelyai/graph/mermaid';
import { fromMachine, toMachineJSON } from '@statelyai/graph/xstate';

const machine = createMachine({
  initial: 'idle',
  states: {
    idle: { on: { START: { target: 'running' } } },
    running: { after: { 1000: { target: 'idle' } } },
  },
});

const text = toMermaidState(fromMachine(machine));
// stateDiagram-v2
//     [*] --> idle
//     idle --> running : START
//     running --> idle : after 1000ms

const sameMachine = machineFromJSON(toMachineJSON(fromMermaidState(text)));
```

`fromMachine` accepts a v5 or v6 machine, its config, or machine JSON. `toMachineJSON` returns JSON for `machineFromJSON` in XState v6. Forks and joins need an XState version that has `type: 'fork'` and `type: 'join'`. The types of earlier v6 versions do not accept the result of `toMachineJSON`, so cast it there: `toMachineJSON(graph) as MachineJSON`.

| Mermaid | XState |
|---|---|
| `[*] --> a` | `initial: 'a'` |
| `a --> [*]`, the only transition of `a` | `type: 'final'` |
| `state a { … }` | nested `states` |
| `--` inside a composite state | regions of `type: 'parallel'` |
| `<<fork>>`, `<<join>>`, `<<choice>>` | `type: 'fork'`, `'join'`, `'choice'` |
| `state "H" as h`, `state "H*" as h` | shallow, deep `type: 'history'` |
| `a --> b : GO [isReady] / save` | event, guard and actions |
| `a --> b : GO {"valid":"yes"}` | `matches` |
| `a --> b : GO [isOver {"limit":3}] / log {"level":"info"}` | `params` of guards and actions |
| `a --> b : after 5s` | `after` |
| `a --> b : onDone(load)`, `onError(load)`, `onSnapshot(load)` | transition of the invoked actor `load` |
| `a --> b : onDone(load as first)` | the same, for the actor with `id: 'first'` |
| `a --> b : onTimeout(load) after 3s` | `timeout` and `onTimeout` of the invoked actor |
| `state app { … }` with `class app machineRoot` | the machine itself, when it has transitions or regions |
| `a --> b` | `always`, or done when `a` is a composite state |
| `a --> a : GO` | `reenter: true` |
| Note `Invokes load`, `Invokes load as first with {"id":1}` | an invoked actor and its `input` |
| Other notes | `description` |

A name in double quotes is always just a name. `fromMachine` adds the quotes where a name would mean something else, such as an event with the type `"onDone"` or a guard named `"else"`.

An alias such as `state "Waiting for payment" as waiting` becomes a `description`. It becomes the key of the state if it is a single word, or if the id was made from it, as in `state "not ready" as not_ready`.

Implement the guards, actions and actors by the names in the diagram:

```ts
const machine = machineFromJSON(json, {
  guards: { 'n < 0': ({ context }) => context.n < 0 },
});
```

A few diagrams need extra states or cannot be converted:

- A fork and join without drawn regions get a parallel state around the states between them. A fork that enters no regions and whose branches do not lead to one join throws.
- A choice that leads to a join goes through a state named `<choice>_to_<join>`, because a choice cannot target a join in XState.
- A choice with more than one branch without a label throws.

A diagram does not show everything about a machine. `fromMachine` leaves out context, entry and exit actions, tags, `reenter`, metadata, and `params` and `input` that are functions. A target that only a function returns is unknown, so the state gets a note such as `GO: the target is chosen in code`. Transitions without a target also become notes.
