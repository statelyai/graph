import type {
  MermaidStateGraph,
  StateNodeData,
} from '../formats/mermaid/state';
import type { GraphEdge, GraphNode } from '../types';

/** A transition in {@link StateMachineJSON}. */
export interface StateTransitionJSON {
  target?: string;
  guard?: { type: string };
  actions?: Array<{ type: string }>;
  reenter?: boolean;
  /** Event fields that must match, such as the id of a completed state. */
  matches?: Record<string, unknown>;
}

export type StateTransitionsJSON = StateTransitionJSON | StateTransitionJSON[];

/** An invoked actor in {@link StateMachineJSON}. */
export interface StateInvokeJSON {
  id?: string;
  src: string;
  timeout?: number | string;
  onTimeout?: StateTransitionsJSON;
  onDone?: StateTransitionsJSON;
  onError?: StateTransitionsJSON;
  onSnapshot?: StateTransitionsJSON;
}

/** A state in {@link StateMachineJSON}. */
export interface StateJSON {
  id?: string;
  type?: 'parallel' | 'final' | 'history' | 'choice' | 'fork' | 'join';
  description?: string;
  initial?: string;
  states?: Record<string, StateJSON>;
  on?: Record<string, StateTransitionsJSON>;
  after?: Record<string, StateTransitionsJSON>;
  always?: StateTransitionsJSON;
  onError?: StateTransitionsJSON;
  invoke?: StateInvokeJSON[];
  choice?: Array<{ when?: { type: string }; target: string }>;
  history?: 'shallow' | 'deep';
  target?: string | string[];
}

/** The part of XState v6 machine JSON that a state diagram can describe. */
export interface StateMachineJSON extends StateJSON {}

/** A machine, or the config or JSON that creates one. */
export type StateMachineSource = { config: object; id?: string } | object;

type StateNode = GraphNode<StateNodeData>;
type StateEdge = GraphEdge<any>;

interface MachineState {
  key: string;
  path: string[];
  config: any;
  parent: MachineState | undefined;
  children: MachineState[];
  /** Diagram id. Undefined for a root that is not drawn. */
  id: string | undefined;
}

/** Machine JSON has no `onDone`, so this event with the id of the state is used. */
const DONE_STATE_EVENT = 'xstate.done.state';

/** Marks the composite state that stands for the machine itself. */
const MACHINE_CLASS = 'machineRoot';

/** Words that Mermaid state diagrams read as syntax instead of a state id. */
const RESERVED_IDS = new Set([
  'as',
  'class',
  'classdef',
  'default',
  'direction',
  'end',
  'hide',
  'note',
  'scale',
  'state',
  'style',
]);

function toArray<T>(value: T | readonly T[] | undefined): T[] {
  return value === undefined
    ? []
    : Array.isArray(value)
      ? [...value]
      : [value as T];
}

function getUniqueId(base: string, used: Set<string>): string {
  let id = base;
  for (let i = 2; used.has(id); i++) id = `${base}_${i}`;
  used.add(id);
  return id;
}

function getDiagramId(text: string): string {
  const id = text.replace(/\W+/g, '_');
  return /^\d/.test(id) || RESERVED_IDS.has(id.toLowerCase()) ? `_${id}` : id;
}

/** The name of a string, `{ type }` or named-function source. */
function getSourceName(source: any): string | undefined {
  if (typeof source === 'string') return source;
  if (typeof source === 'function') return source.name || undefined;
  return typeof source?.type === 'string' ? source.type : undefined;
}

interface MachineEdge {
  /** Event part of the label. Empty for an eventless transition. */
  event: string;
  transition: any;
}

function getMachineEdges(config: any): MachineEdge[] {
  const edges: MachineEdge[] = [];
  const add = (event: string, transitions: any) => {
    for (const transition of toArray<any>(transitions ?? undefined)) {
      edges.push({
        event,
        transition:
          typeof transition === 'string' ? { target: transition } : transition,
      });
    }
  };
  for (const [event, transitions] of Object.entries(config.on ?? {})) {
    add(event === DONE_STATE_EVENT ? 'onDone' : event, transitions);
  }
  for (const [delay, transitions] of Object.entries(config.after ?? {})) {
    add(getDelayLabel(delay), transitions);
  }
  for (const [name, invoke] of getActors(config)) {
    for (const key of ['onDone', 'onError', 'onSnapshot']) {
      add(`${key}(${name})`, invoke[key]);
    }
    add(
      `onTimeout(${name})${isStaticDelay(invoke.timeout) ? ` ${getDelayLabel(invoke.timeout)}` : ''}`,
      invoke.onTimeout,
    );
  }
  add('onDone', config.onDone);
  add('onError', config.onError);
  add(
    isStaticDelay(config.timeout) ? getDelayLabel(config.timeout) : 'onTimeout',
    config.onTimeout,
  );
  // Unlabeled, a transition from a composite state means that it is done.
  add(config.states ? 'always' : '', config.always);
  return edges;
}

function isStaticDelay(delay: unknown): delay is number | string {
  return typeof delay === 'number' || typeof delay === 'string';
}

function getDelayLabel(delay: number | string): string {
  return `after ${/^\d+$/.test(String(delay)) ? `${delay}ms` : delay}`;
}

/** Invoked actors by a name that is unique in their state: `src` or `src as id`. */
function getActors(config: any): Map<string, any> {
  const actors = new Map<string, any>();
  for (const invoke of toArray<any>(config.invoke)) {
    const src =
      typeof invoke.src === 'string' ? invoke.src : (invoke.id ?? 'actor');
    const id = invoke.id === src ? undefined : invoke.id;
    let name = id === undefined ? src : `${src} as ${id}`;
    for (let i = 2; actors.has(name); i++) name = `${src} as ${src}_${i}`;
    actors.set(name, invoke);
  }
  return actors;
}

function getEdgeLabel(event: string, transition: any): string {
  const guard = transition.guard && (getSourceName(transition.guard) ?? 'guard');
  const actions = toArray<any>(transition.actions)
    .map(getSourceName)
    .filter(Boolean);
  // The id that an `onDone` event must match is implied by its label.
  const matches =
    event !== 'onDone' && transition.matches
      ? JSON.stringify(transition.matches)
      : undefined;
  return [
    event,
    matches,
    guard && `[${guard}]`,
    actions.length > 0 && `/ ${actions.join(', ')}`,
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * Converts the states and transitions of an XState machine to a state diagram
 * graph, which `toMermaidState()` writes as Mermaid. Unlike
 * `createGraphFromMachine()`, it does not run the machine.
 *
 * Targets that only a function returns are unknown, so they become notes.
 *
 * @example
 * const mermaid = toMermaidState(fromMachine(machine));
 */
export function fromMachine(source: StateMachineSource): MermaidStateGraph {
  const { config = source, id }: { config?: any; id?: string } = source;
  const machineId: string = id ?? config.id ?? '';

  const states: MachineState[] = [];
  const root: MachineState = {
    key: machineId || 'machine',
    path: [],
    config,
    parent: undefined,
    children: [],
    id: undefined,
  };
  // `states` grows while it is read, parents first.
  states.push(root);
  for (const state of states) {
    for (const [key, childConfig] of Object.entries(
      state.config.states ?? {},
    )) {
      const child: MachineState = {
        key,
        path: [...state.path, key],
        config: childConfig ?? {},
        parent: state,
        children: [],
        id: undefined,
      };
      state.children.push(child);
      states.push(child);
    }
  }

  const statesById = new Map<string, MachineState>();
  for (const state of states) {
    statesById.set([machineId || '(machine)', ...state.path].join('.'), state);
  }
  for (const state of states) {
    if (state.config.id !== undefined) statesById.set(state.config.id, state);
  }

  const getStateByPath = (from: MachineState | undefined, path: string) =>
    path
      .split(/(?<!\\)\./)
      .map((key) => key.replace(/\\\./g, '.'))
      .reduce<MachineState | undefined>(
        (state, key) => state?.children.find((child) => child.key === key),
        from,
      );

  const getTargetState = (state: MachineState, target: string) => {
    let result: MachineState | undefined;
    if (target.startsWith('#')) {
      const id = target.slice(1);
      result = statesById.get(id);
      // `#id.child`: the longest prefix that is an id, then a path below it.
      for (
        let dot = id.lastIndexOf('.');
        !result && dot > 0;
        dot = id.lastIndexOf('.', dot - 1)
      ) {
        const base = statesById.get(id.slice(0, dot));
        if (base) result = getStateByPath(base, id.slice(dot + 1));
      }
    } else {
      result = target.startsWith('.')
        ? getStateByPath(state, target.slice(1))
        : getStateByPath(state.parent ?? state, target);
    }
    if (!result) {
      throw new Error(
        `Machine state "${state.path.join('.') || state.key}" targets "${target}", which does not exist`,
      );
    }
    return result;
  };

  // Mermaid has nowhere to draw regions or transitions of the diagram itself.
  const isRootDrawn =
    config.type === 'parallel' ||
    config.invoke !== undefined ||
    getMachineEdges(config).length > 0 ||
    states.some((state) =>
      getMachineEdges(state.config).some(({ transition }) =>
        toArray<string>(transition?.target).some(
          (target) => getTargetState(state, target) === root,
        ),
      ),
    );
  const drawn = isRootDrawn ? states : states.slice(1);

  const keyCounts = new Map<string, number>();
  for (const { key } of drawn) {
    const id = getDiagramId(key);
    keyCounts.set(id, (keyCounts.get(id) ?? 0) + 1);
  }
  const usedIds = new Set<string>();
  // States with a key of their own keep it, whatever other ids are built.
  for (const state of drawn) {
    const id = getDiagramId(state.key);
    if (keyCounts.get(id) === 1) state.id = getUniqueId(id, usedIds);
  }
  for (const state of drawn) {
    state.id ??= getUniqueId(
      getDiagramId(state.path.join('_') || state.key),
      usedIds,
    );
  }

  const nodes: StateNode[] = [];
  const nodesById = new Map<string, StateNode>();
  const edges: StateEdge[] = [];
  let startCount = 0;
  let endCount = 0;

  const addNode = (
    id: string,
    parentId: string | null,
    label: string,
    data: StateNodeData,
  ) => {
    const node: StateNode = {
      type: 'node',
      id,
      parentId,
      initialNodeId: null,
      label,
      data,
    };
    nodes.push(node);
    nodesById.set(id, node);
    return node;
  };
  const addStateEdge = (sourceId: string, targetId: string, label = '') => {
    edges.push({
      type: 'edge',
      id: `${sourceId}-${targetId}-${edges.length}`,
      sourceId,
      targetId,
      label,
      data: {},
    });
  };
  // Leaving for several regions at once is a fork in a diagram.
  const addTargets = (
    state: MachineState,
    sourceId: string,
    targets: string[],
    label: string,
    parentId: string | null,
  ) => {
    const ids = targets.map((target) => getTargetState(state, target).id);
    if (ids.length === 1) {
      addStateEdge(sourceId, ids[0]!, label);
      return ids[0];
    }
    const forkId = getUniqueId(`${getDiagramId(sourceId)}_fork`, usedIds);
    addNode(forkId, parentId, forkId, { stateType: 'fork' }).shape =
      'fork';
    addStateEdge(sourceId, forkId, label);
    for (const id of ids) addStateEdge(forkId, id!);
    return forkId;
  };

  /** Whether Mermaid can draw the state as a region, which has no name. */
  const isPlainRegion = (state: MachineState) =>
    state.children.length > 0 &&
    state.config.type !== 'parallel' &&
    state.config.description === undefined &&
    state.config.invoke === undefined &&
    getMachineEdges(state.config).length === 0;

  const parentIds = new Map<MachineState, string | null>();
  for (const state of drawn) {
    const parentId = parentIds.get(state) ?? null;
    if (state.config.type === 'parallel') {
      // Region markers use the ids that the Mermaid converter reads and writes.
      state.children.forEach((child, index) => {
        const regionId = `${state.id}_region_${index}`;
        if (child.id === regionId && isPlainRegion(child)) {
          parentIds.set(child, state.id!);
          return;
        }
        if (usedIds.has(regionId)) {
          for (const other of drawn) {
            if (other.id === regionId) other.id = getUniqueId(regionId, usedIds);
          }
        }
        usedIds.add(regionId);
        parentIds.set(child, regionId);
      });
    } else {
      for (const child of state.children) parentIds.set(child, state.id!);
    }

    const { type } = state.config;
    const history =
      type === 'history' || state.config.history
        ? state.config.history === 'deep'
          ? 'H*'
          : 'H'
        : undefined;
    const label = history ?? state.key;
    const node = addNode(state.id!, parentId, label, {
      ...(label !== state.id && { description: label }),
      ...(['choice', 'fork', 'join', 'parallel'].includes(type) && {
        stateType: type,
      }),
      ...(state === root && { classes: [MACHINE_CLASS] }),
    });
    if (['choice', 'fork', 'join'].includes(type)) {
      node.shape = type;
    }
    if (type === 'parallel') {
      state.children.forEach((child, index) => {
        const regionId = `${state.id}_region_${index}`;
        if (child.id !== regionId) addNode(regionId, state.id!, regionId, {});
      });
    }
  }

  for (const state of states) {
    const id = state.id;
    const { type } = state.config;
    if (state.children.length > 0 && type !== 'parallel') {
      const initial =
        typeof state.config.initial === 'object'
          ? state.config.initial?.target
          : state.config.initial;
      const targets = toArray<string>(initial);
      if (targets.length > 0) {
        const startId = `[*]_start_${startCount++}`;
        addNode(startId, id ?? null, '[*]', { isStart: true }).shape =
          'start';
        // `initial` is a key of the state itself, unlike other targets.
        const targetId = addTargets(
          state,
          startId,
          targets.map((target) =>
            /^[.#]/.test(target) ? target : `.${target}`,
          ),
          '',
          id ?? null,
        );
        if (id) nodesById.get(id)!.initialNodeId = targetId!;
      }
    }
    if (!id) continue;
    const parentId = parentIds.get(state) ?? null;
    const notes: string[] = [];

    if (type === 'final') {
      const endId = `[*]_end_${endCount++}`;
      addNode(endId, parentId, '[*]', { isEnd: true }).shape =
        'end';
      addStateEdge(id, endId);
    }
    // A fork, join or history state declares its targets directly.
    if (type === 'fork' || type === 'join' || type === 'history') {
      for (const target of toArray<string>(state.config.target)) {
        addStateEdge(id, getTargetState(state, target).id!);
      }
    }
    if (type === 'choice') {
      if (Array.isArray(state.config.choice)) {
        for (const branch of state.config.choice) {
          const guard = branch.when && (getSourceName(branch.when) ?? 'guard');
          addTargets(
            state,
            id,
            toArray<string>(branch.target),
            guard ? `[${guard}]` : '',
            parentId,
          );
        }
      } else {
        notes.push('The branch is chosen in code');
      }
    }
    const machineEdges = getMachineEdges(state.config);
    for (const { event, transition } of machineEdges) {
      const targets = toArray<string>(transition?.target);
      if (targets.length > 0) {
        addTargets(
          state,
          id,
          targets,
          getEdgeLabel(event, transition),
          parentId,
        );
      } else if (typeof (transition?.to ?? transition) === 'function') {
        notes.push(`${event || 'always'}: the target is chosen in code`);
      } else {
        const label = getEdgeLabel(event, transition ?? {});
        notes.push(`${label || 'always'}: no state change`);
      }
    }
    for (const name of getActors(state.config).keys()) {
      if (!machineEdges.some(({ event }) => event.includes(`(${name})`))) {
        notes.push(`Invokes ${name}`);
      }
    }
    if (state.config.description) notes.unshift(state.config.description);
    if (notes.length > 0) {
      nodesById.get(id)!.data.notes = notes.map((text) => ({
        position: 'right',
        text,
        format: text.includes('\n') ? 'block' : 'inline',
      }));
    }
  }

  const start = nodes.find((node) => node.data.isStart && !node.parentId);
  if (isRootDrawn) {
    const startId = `[*]_start_${startCount++}`;
    addNode(startId, null, '[*]', { isStart: true }).shape =
      'start';
    addStateEdge(startId, root.id!);
  }
  return {
    id: machineId,
    mode: 'directed',
    initialNodeId: isRootDrawn
      ? root.id!
      : (edges.find((edge) => edge.sourceId === start?.id)?.targetId ?? null),
    nodes,
    edges,
    data: { diagramType: 'stateDiagram' },
  };
}

// --- State diagram to machine ---

interface DiagramState {
  id: string;
  node: StateNode | undefined;
  parent: DiagramState | undefined;
  children: DiagramState[];
  kind: StateJSON['type'];
  /** Key in the `states` of its parent. */
  key: string;
  json: StateJSON;
}

/** `EVENT {"field":"value"} [guard] / action1, action2`, after the UML label. */
function getLabelParts(label: string) {
  let text = label.trim();
  let matches: Record<string, unknown> | undefined;
  const start = text.search(/(?:^|\s)\{/);
  // The first `}` that completes the JSON ends it.
  for (
    let end = start < 0 ? -1 : text.indexOf('}', start);
    end >= 0 && !matches;
    end = text.indexOf('}', end + 1)
  ) {
    try {
      matches = JSON.parse(text.slice(start, end + 1));
      text = `${text.slice(0, start)} ${text.slice(end + 1)}`.trim();
    } catch {
      // Not complete yet, or a plain label with braces.
    }
  }
  const match = text.match(
    /^(.*?)\s*(?:\[(.+)\])?\s*(?:(?:^|\s)\/\s+(.+))?$/s,
  );
  return {
    event: match?.[1]?.trim() ?? '',
    matches,
    guard: match?.[2]?.trim(),
    actions: match?.[3]
      ?.split(',')
      .map((action) => action.trim())
      .filter(Boolean),
  };
}

function getDelayKey(text: string): string {
  const [, amount, unit] = text.match(/^(\d+(?:\.\d+)?)\s*(ms|s)?$/) ?? [];
  if (amount === undefined) return text;
  return String(Number(amount) * (unit === 's' ? 1000 : 1));
}

/**
 * Converts a state diagram graph, such as one from `fromMermaidState()`, to
 * XState v6 machine JSON for `machineFromJSON()`.
 *
 * Guards, actions and invoked actors are named after their text in the diagram.
 * Provide their implementations to `machineFromJSON()`.
 *
 * @example
 * const machine = machineFromJSON(toMachineJSON(fromMermaidState(text)));
 */
export function toMachineJSON(graph: MermaidStateGraph): StateMachineJSON {
  let root: DiagramState = {
    id: '',
    node: undefined,
    parent: undefined,
    children: [],
    kind: undefined,
    key: '',
    json: {},
  };
  const states = new Map<string, DiagramState>();
  const starts = new Map<string, StateNode>();
  const ends = new Map<string, StateNode>();
  const usedIds = new Set(
    graph.nodes.flatMap((node) => [node.id, node.data?.description ?? node.id]),
  );

  for (const node of graph.nodes) {
    if (node.data?.isStart) starts.set(node.id, node);
    else if (node.data?.isEnd) ends.set(node.id, node);
    else {
      states.set(node.id, {
        id: node.id,
        node,
        parent: undefined,
        children: [],
        kind: node.data?.stateType,
        key: node.id,
        json: {},
      });
    }
  }
  const getScope = (node: StateNode) =>
    node.parentId ? (states.get(node.parentId) ?? root) : root;
  for (const state of states.values()) setParent(state, getScope(state.node!));
  const machineState = root.children.find(
    (state) => state.node?.data?.classes?.includes(MACHINE_CLASS),
  );
  if (machineState && root.children.length === 1) {
    for (const [id, node] of starts) if (!node.parentId) starts.delete(id);
    root = machineState;
    root.parent = undefined;
    root.json.id = root.node?.data?.description ?? root.id;
  }
  const edges = graph.edges.map((edge) => ({
    sourceId: edge.sourceId,
    targetId: edge.targetId,
    label: edge.label ?? '',
  }));

  function setParent(state: DiagramState, parent: DiagramState) {
    if (state.parent) {
      state.parent.children = state.parent.children.filter(
        (child) => child !== state,
      );
    }
    state.parent = parent;
    parent.children.push(state);
  }
  function createState(
    id: string,
    parent: DiagramState,
    kind?: DiagramState['kind'],
  ) {
    const state: DiagramState = {
      id: getUniqueId(id, usedIds),
      node: undefined,
      parent: undefined,
      children: [],
      kind,
      key: '',
      json: {},
    };
    state.key = state.id;
    states.set(state.id, state);
    setParent(state, parent);
    return state;
  }
  const getOutgoing = (id: string) =>
    edges.filter((edge) => edge.sourceId === id);

  // A region that only wraps one composite state is that state.
  for (const state of [...states.values()]) {
    if (state.kind !== 'parallel') continue;
    for (const region of [...state.children]) {
      const isMarker =
        region.id.startsWith(`${state.id}_region_`) &&
        ![...starts.values(), ...ends.values()].some(
          (node) => node.parentId === region.id,
        );
      const [child] = region.children;
      // A region needs a state of its own to be in while it waits at a join.
      const isRegion =
        child?.children.length > 0 ||
        !getOutgoing(child?.id).some(
          (edge) => states.get(edge.targetId)?.kind === 'join',
        );
      if (
        isMarker &&
        isRegion &&
        region.children.length === 1 &&
        (!child.kind || child.kind === 'parallel')
      ) {
        child.parent = state;
        state.children[state.children.indexOf(region)] = child;
        states.delete(region.id);
      }
    }
  }

  for (const state of states.values()) {
    const text = state.node?.data?.description;
    if (state.kind || state.children.length > 0) continue;
    if (text === 'H' || text === 'H*') state.kind = 'history';
  }

  // A state that only leads to the end of its own block is a final state. Any
  // other edge to an end needs a final state to go to.
  const endStates = new Map<DiagramState, DiagramState>();
  for (const edge of [...edges]) {
    const end = ends.get(edge.targetId);
    if (!end) continue;
    const scope = getScope(end);
    const source = states.get(edge.sourceId);
    if (
      source &&
      !source.kind &&
      !edge.label &&
      source.children.length === 0 &&
      source.parent === scope &&
      getOutgoing(source.id).length === 1
    ) {
      source.kind = 'final';
      edges.splice(edges.indexOf(edge), 1);
      continue;
    }
    let endState = endStates.get(scope);
    if (!endState) {
      endState = createState(scope === root ? 'final' : `${scope.id}_final`, scope, 'final');
      endStates.set(scope, endState);
    }
    edge.targetId = endState.id;
  }

  for (const state of [...states.values()]) {
    if (state.kind === 'fork') inferRegions(state);
  }
  for (const state of states.values()) {
    if (state.kind === 'join') placeJoin(state);
  }

  /** `fork --> A; fork --> B; A --> join; B --> join` without drawn regions. */
  function inferRegions(fork: DiagramState) {
    const branches = getOutgoing(fork.id).map(
      (edge) => states.get(edge.targetId)!,
    );
    if (branches.length < 2) {
      // Not a fork, but still a step that is left at once.
      fork.kind = undefined;
      return;
    }
    const parallel = getCommonAncestor(branches);
    if (parallel?.kind === 'parallel') return;

    const getReached = (from: string, stop?: string, isBackward = false) => {
      const seen = new Set([from]);
      for (const id of seen) {
        for (const edge of edges) {
          const [source, target] = isBackward
            ? [edge.targetId, edge.sourceId]
            : [edge.sourceId, edge.targetId];
          if (source === id && target !== stop && states.has(target)) {
            seen.add(target);
          }
        }
      }
      return seen;
    };
    const reached = branches.map((branch) => getReached(branch.id));
    const join = [...states.values()].find(
      (state) =>
        state.kind === 'join' && reached.every((ids) => ids.has(state.id)),
    );
    if (!join) {
      throw new Error(
        `Cannot find the parallel regions that fork "${fork.id}" enters. Draw them in a composite state, separated by "--", or lead every branch to one join.`,
      );
    }
    const leadsToJoin = getReached(join.id, fork.id, true);
    const regions = branches.map((branch) =>
      [...getReached(branch.id, join.id)].filter((id) => leadsToJoin.has(id)),
    );
    const members = regions.flat();
    const shared = members.find((id, index) => members.indexOf(id) !== index);
    if (shared) {
      throw new Error(
        `State "${shared}" is on more than one branch of fork "${fork.id}", so it cannot be placed in a region.`,
      );
    }
    const parent = createState(`${fork.id}_regions`, fork.parent!, 'parallel');
    regions.forEach((ids, index) => {
      const region = createState(`${parent.id}_${index}`, parent);
      for (const id of ids) {
        const state = states.get(id)!;
        // States nested in a member already move with it.
        if (state.parent === fork.parent) setParent(state, region);
      }
    });
  }

  function getAncestors(state: DiagramState): DiagramState[] {
    const ancestors: DiagramState[] = [];
    for (let at = state.parent; at; at = at.parent) ancestors.push(at);
    return ancestors;
  }
  function getCommonAncestor(of: DiagramState[]): DiagramState | undefined {
    const [first, ...rest] = of.map(getAncestors);
    return first?.find((state) => rest.every((path) => path.includes(state)));
  }

  /** XState needs a join beside the parallel state that it leaves. */
  function placeJoin(join: DiagramState) {
    const sources = edges
      .filter((edge) => edge.targetId === join.id)
      .map((edge) => states.get(edge.sourceId))
      .filter((state) => state !== undefined);
    const parallel = getCommonAncestor(sources);
    if (
      parallel?.kind === 'parallel' &&
      parallel.parent &&
      join.parent !== parallel.parent
    ) {
      setParent(join, parallel.parent);
    }
  }

  function getTarget(source: DiagramState, targetId: string): string {
    const target = states.get(targetId)!;
    if (target.parent === source.parent && /^\w[\w-]*$/.test(target.key)) {
      return target.key;
    }
    target.json.id ??= target.id;
    return `#${target.json.id}`;
  }

  function addTransition(
    record: Record<string, any>,
    key: string,
    transition: StateTransitionJSON,
  ) {
    const existing = record[key] as StateTransitionsJSON | undefined;
    record[key] = existing
      ? [...toArray<StateTransitionJSON>(existing), transition]
      : transition;
  }

  function setEdges(state: DiagramState) {
    const { json, id } = state;
    const outgoing = getOutgoing(id);
    if (state.kind === 'final') {
      if (outgoing.length > 0) {
        throw new Error(`Final state "${id}" cannot have transitions`);
      }
    } else if (state.kind === 'fork') {
      json.target = outgoing.map((edge) => getTarget(state, edge.targetId));
    } else if (state.kind === 'join' || state.kind === 'history') {
      if (outgoing.length > 1 || (state.kind === 'join' && !outgoing.length)) {
        throw new Error(
          `${state.kind === 'join' ? 'Join' : 'History state'} "${id}" must lead to one state. To enter several regions, lead to a fork.`,
        );
      }
      if (outgoing[0]) json.target = getTarget(state, outgoing[0].targetId);
      if (state.kind === 'history') {
        json.history =
          state.node?.data?.description === 'H*' ? 'deep' : 'shallow';
      }
    } else if (state.kind === 'choice') {
      const branches = outgoing.map((edge) => {
        const text = edge.label.trim().replace(/^\[(.*)\]$/s, '$1');
        return { text: text === 'else' ? '' : text, targetId: edge.targetId };
      });
      // The branch without a condition is taken when no other one is.
      const otherwise = branches.filter((branch) => !branch.text);
      if (otherwise.length > 1) {
        throw new Error(
          `Choice "${id}" has ${otherwise.length} branches without a condition. Label all but one.`,
        );
      }
      json.choice = [
        ...branches.filter((branch) => branch.text),
        ...otherwise,
      ].map(({ text, targetId }) => ({
        ...(text && { when: { type: text } }),
        target: getTarget(state, getBranchTarget(state, targetId)),
      }));
    } else {
      for (const edge of outgoing) setTransition(state, edge);
    }
  }

  /** A choice cannot lead into a join, so a state between them does. */
  function getBranchTarget(choice: DiagramState, targetId: string): string {
    if (states.get(targetId)!.kind !== 'join') return targetId;
    const step = createState(`${choice.id}_to_${targetId}`, choice.parent!);
    step.json.always = { target: getTarget(step, targetId) };
    return step.id;
  }

  function addDoneTransition(
    { id, json }: DiagramState,
    transition: StateTransitionJSON,
  ) {
    json.id ??= id;
    addTransition((json.on ??= {}), DONE_STATE_EVENT, {
      ...transition,
      matches: { ...transition.matches, stateId: json.id },
    });
  }

  function setTransition(state: DiagramState, edge: (typeof edges)[number]) {
    const { json } = state;
    const { event, matches, guard, actions } = getLabelParts(edge.label);
    const transition: StateTransitionJSON = {
      target: getTarget(state, edge.targetId),
      ...(matches && { matches }),
      ...(guard && { guard: { type: guard } }),
      ...(actions && { actions: actions.map((type) => ({ type })) }),
      // A drawn self-transition leaves the state and enters it again.
      ...(edge.targetId === state.id && { reenter: true }),
    };
    const invoke = event.match(
      /^(onDone|onError|onSnapshot|onTimeout)\((.+?)(?: as (.+))?\)(?: after (.+))?$/,
    );
    if (event === 'onTimeout' || (invoke?.[1] === 'onTimeout' && !invoke[4])) {
      throw new Error(
        `Transition "${edge.label}" of state "${state.id}" needs a delay, such as "${event === 'onTimeout' ? '' : `${event} `}after 1000ms"`,
      );
    }
    const after = event.match(/^after\s+(.+)$/);
    if (!event) {
      // UML: an unlabeled transition leaves a composite state when it is done.
      if (state.children.length > 0) addDoneTransition(state, transition);
      else addTransition(json, 'always', transition);
    } else if (invoke) {
      json.invoke ??= [];
      const [, key, src, id, delay] = invoke;
      let actor = json.invoke.find(
        (other) => other.src === src && other.id === id,
      );
      if (!actor) {
        actor = { ...(id !== undefined && { id }), src };
        json.invoke.push(actor);
      }
      if (key === 'onTimeout') {
        const timeout = getDelayKey(delay);
        actor.timeout = /^\d+$/.test(timeout) ? Number(timeout) : timeout;
      }
      addTransition(actor, key, transition);
    } else if (after) {
      addTransition((json.after ??= {}), getDelayKey(after[1]), transition);
    } else if (event === 'always') {
      addTransition(json, 'always', transition);
    } else if (event === 'onDone') {
      addDoneTransition(state, transition);
    } else if (event === 'onError') {
      addTransition(json, event, transition);
    } else {
      addTransition((json.on ??= {}), event, transition);
    }
  }

  function setInitial(state: DiagramState) {
    if (state.children.length === 0 || state.kind === 'parallel') return;
    const start = [...starts.values()].find((node) => getScope(node) === state);
    const targetId = start && getOutgoing(start.id)[0]?.targetId;
    const target =
      targetId !== undefined
        ? states.get(targetId)
        : // Without a drawn start: where a fork enters, or else the first state.
          (state.children.find((child) =>
            edges.some(
              (edge) =>
                edge.targetId === child.id &&
                states.get(edge.sourceId)?.kind === 'fork',
            ),
          ) ??
          state.children.find(
            (child) => child.kind !== 'join' && child.kind !== 'history',
          ));
    // A start can point below a direct child, which is then entered on the way.
    const child =
      target &&
      [target, ...getAncestors(target)].find((at) => at.parent === state);
    if (!child) {
      throw new Error(
        `The initial state of ${state.id ? `"${state.id}"` : 'the diagram'} must be inside it`,
      );
    }
    if (child !== target) {
      const step = createState(`${state.id || 'machine'}_start`, state);
      step.json.always = { target: getTarget(step, target!.id) };
      state.json.initial = step.key;
    } else {
      state.json.initial = child.key;
    }
  }

  // `state "loading" as s1` names a state, unless a sibling has the same name.
  for (const { children } of new Set([root, ...states.values()])) {
    for (const child of children) {
      const name = child.node?.data?.description;
      if (
        name !== undefined &&
        child.kind !== 'history' &&
        /^\w[\w-]*$/.test(name) &&
        children.every(
          (other) =>
            other === child ||
            (other.key !== name &&
              other.id !== name &&
              other.node?.data?.description !== name),
        )
      ) {
        child.key = name;
      }
    }
  }

  // Later steps can create states, which already have their own transitions.
  for (const state of [...states.values()]) setEdges(state);
  for (const state of new Set([root, ...states.values()])) setInitial(state);
  // XState needs a target for when there is no history yet.
  for (const { kind, json, parent } of states.values()) {
    if (kind === 'history' && parent) json.target ??= parent.json.initial;
  }

  const getJSON = (state: DiagramState): StateJSON => {
    const { id, ...json } = state.json;
    const data = state.node?.data;
    const description = [
      state.kind !== 'history' &&
      state !== root &&
      data?.description !== state.key
        ? data?.description
        : undefined,
      ...(data?.notes ?? []).map((note) => note.text),
    ]
      .filter(Boolean)
      .join('\n');
    return {
      ...(id !== undefined && { id }),
      ...(state.kind && { type: state.kind }),
      ...(description && { description }),
      ...json,
      ...(state.children.length > 0 && { states: {} }),
    };
  };
  const machine: StateMachineJSON = {
    ...(graph.id && { id: graph.id }),
    ...getJSON(root),
  };
  // A list instead of recursion, so that depth is not limited by the stack.
  const pending: Array<[DiagramState, StateJSON]> = [[root, machine]];
  for (const [state, json] of pending) {
    for (const child of state.children) {
      const childJSON = getJSON(child);
      json.states![child.key] = childJSON;
      pending.push([child, childJSON]);
    }
  }
  return machine;
}
