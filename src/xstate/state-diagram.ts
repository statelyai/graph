import type {
  MermaidStateGraph,
  StateNodeData,
} from '../formats/mermaid/state';
import type { GraphEdge, GraphNode } from '../types';

/** A named guard or action in {@link StateMachineJSON}. */
export interface StateSourceJSON {
  type: string;
  params?: unknown;
  /** Fields of a built-in action, such as the `event` of `@xstate.raise`. */
  [field: string]: unknown;
}

/** A transition in {@link StateMachineJSON}. */
export interface StateTransitionJSON {
  target?: string;
  guard?: StateSourceJSON;
  actions?: StateSourceJSON[];
  reenter?: boolean;
  /** Event fields that must match, such as the id of a completed state. */
  matches?: Record<string, unknown>;
}

export type StateTransitionsJSON = StateTransitionJSON | StateTransitionJSON[];

/** An invoked actor in {@link StateMachineJSON}. */
export interface StateInvokeJSON {
  id?: string;
  src: string;
  input?: unknown;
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
  choice?: Array<{ when?: StateSourceJSON; target: string }>;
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

/** Sets an own property, also for keys such as `__proto__`. */
function setEntry(record: object, key: string, value: unknown): void {
  Object.defineProperty(record, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

// --- Transition labels ---
//
// `EVENT {"field":"value"} [guard] / action1, action2`, after the UML label.
//
// - JSON after a name is the data of that name: fields that the event must
//   match, or the parameters of a guard or action.
// - A name that would read as something else is written as a JSON string.

/** A name in a label, with the JSON that follows it. */
interface LabelTerm {
  name: string;
  /** Whether the name was a JSON string, which has no special meaning. */
  isQuoted: boolean;
  json?: unknown;
}

const QUOTED = /"(?:[^"\\]|\\.)*"/y;
const SCALAR = /-?\d[\d.eE+-]*|true|false|null|"(?:[^"\\]|\\.)*"/y;

function parseJSON(text: string): { value: unknown } | undefined {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return undefined;
  }
}

/** The object or array that starts at `start`, up to its closing bracket. */
function getBracketed(text: string, start: number): string | undefined {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      QUOTED.lastIndex = i;
      const string = QUOTED.exec(text)?.[0];
      if (!string) return undefined;
      i += string.length - 1;
    } else if (char === '{' || char === '[') depth++;
    else if ((char === '}' || char === ']') && --depth === 0) {
      return text.slice(start, i + 1);
    }
  }
  return undefined;
}

/**
 * Replaces the JSON in a label with placeholders, so that its punctuation is
 * not read as part of the label.
 */
function maskJSON(label: string) {
  const values: Array<{ raw: string; value: unknown }> = [];
  let text = '';
  let isAfterName = false;
  for (let i = 0; i < label.length; ) {
    const char = label[i];
    let raw: string | undefined;
    let kind = 'j';
    if (i === 0 || /[\s[(,]/.test(label[i - 1])) {
      if (isAfterName) {
        SCALAR.lastIndex = i;
        raw = SCALAR.exec(label)?.[0];
        if (raw && !/^[\s\],)]?$/.test(label[i + raw.length] ?? '')) {
          raw = undefined;
        }
      } else if (char === '"') {
        QUOTED.lastIndex = i;
        raw = QUOTED.exec(label)?.[0];
        kind = 'q';
      }
      if (char === '{' || (char === '[' && isAfterName)) {
        raw = getBracketed(label, i);
      }
    }
    const parsed = raw === undefined ? undefined : parseJSON(raw);
    if (parsed) {
      text += `\0${kind}${values.length}\0`;
      values.push({ raw: raw!, value: parsed.value });
      i += raw!.length;
      // An event has a guard after it, and only an object as its data.
      isAfterName = kind === 'q' && /[[/]/.test(text);
    } else {
      text += char;
      i++;
      isAfterName &&= /\s/.test(char);
    }
  }
  const unmask = (masked: string) =>
    masked.replace(/\0[qj](\d+)\0/g, (_, index) => values[index].raw);
  const getTerm = (masked: string): LabelTerm => {
    const match = masked
      .trim()
      .match(/^(?:\0q(\d+)\0|([^\0]*?))\s*(?:\0j(\d+)\0)?$/s);
    if (!match) return { name: unmask(masked.trim()), isQuoted: false };
    const [, quoted, name, json] = match;
    return {
      name: quoted ? (values[+quoted].value as string) : name,
      isQuoted: quoted !== undefined,
      ...(json && { json: values[+json].value }),
    };
  };
  return { text, getTerm };
}

/** The meaning of the event part of a label. */
type LabelEvent =
  | { type: 'none' | 'always' | 'onDone' | 'onError' | 'onTimeout' }
  | { type: 'event'; name: string }
  | { type: 'after'; delay: string }
  | { type: 'actor'; key: ActorKey; src: string; id?: string; delay?: string };

type ActorKey = 'onDone' | 'onError' | 'onSnapshot' | 'onTimeout';

function getLabelParts(label: string) {
  const { text, getTerm } = maskJSON(label.trim());
  const [, eventText = '', guardText, actionsText] =
    text.match(/^(.*?)\s*(?:\[(.+)\])?\s*(?:(?:^|\s)\/\s+(.+))?$/s) ?? [];
  const { name, isQuoted, json: matches } = getTerm(eventText);

  let event: LabelEvent;
  const actor = eventText.match(
    /^(onDone|onError|onSnapshot|onTimeout)\((.+?)(?: as (.+))?\)(?: after (.+))?$/s,
  );
  const after = eventText.match(/^after\s+(.+)$/s);
  const getDelay = (delay: string) => {
    const term = getTerm(delay);
    return term.isQuoted ? term.name : getDelayKey(term.name);
  };
  if (actor) {
    const [, key, src, id, delay] = actor;
    event = {
      type: 'actor',
      key: key as ActorKey,
      src: getTerm(src).name,
      ...(id !== undefined && { id: getTerm(id).name }),
      ...(delay !== undefined && { delay: getDelay(delay) }),
    };
  } else if (after) {
    event = { type: 'after', delay: getDelay(after[1]) };
  } else if (isQuoted) {
    event = { type: 'event', name };
  } else if (!name) {
    event = { type: 'none' };
  } else if (
    name === 'always' ||
    name === 'onDone' ||
    name === 'onError' ||
    name === 'onTimeout'
  ) {
    event = { type: name };
  } else {
    event = { type: 'event', name };
  }
  return {
    event,
    matches: matches as Record<string, unknown> | undefined,
    guard: guardText === undefined ? undefined : getTerm(guardText),
    actions: actionsText
      ?.split(',')
      .filter((action) => action.trim())
      .map(getTerm),
  };
}

/** `[condition]`, `condition` or `else` on a branch of a choice. */
function getBranchTerm(label: string): LabelTerm | undefined {
  const { text, getTerm } = maskJSON(label.trim());
  const term = getTerm(text.replace(/^\[(.*)\]$/s, '$1'));
  return !term.isQuoted && (term.name === '' || term.name === 'else')
    ? undefined
    : term;
}

/** Writes a name as is if `isRead` finds it again in a label, else as JSON. */
function quoteUnless(isRead: boolean, name: string): string {
  return isRead && !name.includes('"') ? name : JSON.stringify(name);
}

const isSameTerm = (term: LabelTerm | undefined, name: string) =>
  term?.name === name && !term.isQuoted && term.json === undefined;

function getEventText(name: string): string {
  return quoteUnless(
    [name, `${name} [g] / a`].every((label, index) => {
      const { event, matches, guard, actions } = getLabelParts(label);
      return (
        event.type === 'event' &&
        event.name === name &&
        !matches &&
        guard?.name === (index ? 'g' : undefined) &&
        actions?.length === (index || undefined)
      );
    }),
    name,
  );
}

function getActorText(src: string, id: string | undefined): string {
  const write = (name: string) => {
    const { event } = getLabelParts(`onDone(${name} as ${name}) [g] / a`);
    return quoteUnless(
      event.type === 'actor' && event.src === name && event.id === name,
      name,
    );
  };
  return id === undefined ? write(src) : `${write(src)} as ${write(id)}`;
}

function getDelayText(delay: number | string): string {
  const name = String(delay);
  if (/^\d+$/.test(name)) return `after ${name}ms`;
  const { event } = getLabelParts(`after ${name} [g] / a`);
  return `after ${quoteUnless(event.type === 'after' && event.delay === name, name)}`;
}

/** The name of a string, `{ type }` or named-function source. */
function getSourceName(source: any): string | undefined {
  if (typeof source === 'string') return source;
  if (typeof source === 'function') return source.name || undefined;
  return typeof source?.type === 'string' ? source.type : undefined;
}

/** Writes a name with its data, which a function cannot describe. */
function getTermText(name: string, plainName: string, data: unknown): string {
  const json = JSON.stringify(data);
  if (json === undefined) return plainName;
  // Only an object can follow a name that is not quoted.
  return `${json.startsWith('{') ? plainName : JSON.stringify(name)} ${json}`;
}

function getSourceData(source: any): unknown {
  if (typeof source !== 'object' || !source) return undefined;
  if (!isBuiltIn(source.type)) return source.params;
  const { type: _, ...fields } = source;
  return Object.keys(fields).length > 0 ? fields : undefined;
}

/** Built-in actions and guards have fields of their own beside `type`. */
function isBuiltIn(type: unknown): boolean {
  return typeof type === 'string' && type.startsWith('@xstate.');
}

function getSourceJSON({ name, json }: LabelTerm): StateSourceJSON {
  if (json === undefined) return { type: name };
  return isBuiltIn(name) && typeof json === 'object'
    ? { ...json, type: name }
    : { type: name, params: json };
}

function getGuardText(guard: any): string {
  const name = getSourceName(guard) ?? 'guard';
  const isRead =
    [`e [${name}]`, `e [${name}] / a`].every((label) =>
      isSameTerm(getLabelParts(label).guard, name),
    ) && isSameTerm(getBranchTerm(`[${name}]`), name);
  return `[${getTermText(name, quoteUnless(isRead, name), getSourceData(guard))}]`;
}

function getActionText(action: any): string | undefined {
  const name = getSourceName(action);
  if (name === undefined) return undefined;
  const isRead = [`e / ${name}`, `e [g] / ${name}, a`, `e [g] / a, ${name}`].every(
    (label, index) => {
      const { event, guard, actions = [] } = getLabelParts(label);
      return (
        event.type === 'event' &&
        event.name === 'e' &&
        guard?.name === (index ? 'g' : undefined) &&
        actions.length === (index ? 2 : 1) &&
        isSameTerm(actions[index === 2 ? 1 : 0], name)
      );
    },
  );
  return getTermText(name, quoteUnless(isRead, name), getSourceData(action));
}

// A text that would read as something else is written with quotes around it.

/** Matches `H` and `H*`, which mark a history state, with any quotes. */
const HISTORY_TEXT = /^("*)H\*?\1$/;

function getAliasText(key: string): string {
  return HISTORY_TEXT.test(key) ? `"${key}"` : key;
}

/** The text of a state without the quotes from {@link getAliasText}. */
function getStateText(node: StateNode | undefined): string | undefined {
  const text = node?.data?.description;
  return text?.startsWith('"') && HISTORY_TEXT.test(text)
    ? text.slice(1, -1)
    : text;
}

function getDescriptionNote(text: string): string {
  return isActorNoteLike(text) ? JSON.stringify(text) : text;
}

function parseDescriptionNote(note: string): string {
  const text = note.startsWith('"') ? parseJSON(note)?.value : undefined;
  return typeof text === 'string' && isActorNoteLike(text) ? text : note;
}

function isActorNoteLike(text: string): boolean {
  return (
    parseActorNote(text) !== undefined || parseDescriptionNote(text) !== text
  );
}

/** The note that says what a state invokes, if no transition can say it. */
function getActorNote({ src, id, text, invoke }: MachineActor): string {
  const isPlain = !/[\s"]/.test(`${src}${id ?? ''}`);
  const plainText = isPlain
    ? text
    : [src, id]
        .filter((name) => name !== undefined)
        .map((name) => JSON.stringify(name))
        .join(' as ');
  // A function has no JSON.
  const json = JSON.stringify(invoke.input);
  return `Invokes ${plainText}${json === undefined ? '' : ` with ${json}`}`;
}

function parseActorNote(note: string): StateInvokeJSON | undefined {
  const name = String.raw`([^\s"]+|"(?:[^"\\]|\\.)*")`;
  const match = note.match(
    new RegExp(`^Invokes ${name}(?: as ${name})?(?: with (.+))?$`, 's'),
  );
  if (!match) return undefined;
  const [src, id] = [match[1], match[2]].map((text) =>
    text?.startsWith('"')
      ? (parseJSON(text)?.value as string | undefined)
      : text,
  );
  const input = match[3] === undefined ? undefined : parseJSON(match[3]);
  if (src === undefined || (match[3] !== undefined && !input)) return undefined;
  return {
    ...(id !== undefined && { id }),
    src,
    ...(input && { input: input.value }),
  };
}

interface MachineEdge {
  /** Event part of the label. Empty for an eventless transition. */
  event: string;
  /** Whether it is `xstate.done.state`, which can be of any state. */
  isDoneEvent?: boolean;
  transition: any;
}

function getMachineEdges(config: any): MachineEdge[] {
  const edges: MachineEdge[] = [];
  const add = (event: string, transitions: any, isDoneEvent = false) => {
    for (const transition of toArray<any>(transitions ?? undefined)) {
      edges.push({
        event,
        isDoneEvent,
        transition:
          typeof transition === 'string' ? { target: transition } : transition,
      });
    }
  };
  for (const [event, transitions] of Object.entries(config.on ?? {})) {
    add(getEventText(event), transitions, event === DONE_STATE_EVENT);
  }
  for (const [delay, transitions] of Object.entries(config.after ?? {})) {
    add(getDelayText(delay), transitions);
  }
  for (const { text: name, invoke } of getActors(config)) {
    for (const key of ['onDone', 'onError', 'onSnapshot']) {
      add(`${key}(${name})`, invoke[key]);
    }
    add(
      `onTimeout(${name})${isStaticDelay(invoke.timeout) ? ` ${getDelayText(invoke.timeout)}` : ''}`,
      invoke.onTimeout,
    );
  }
  add('onDone', config.onDone);
  add('onError', config.onError);
  add(
    isStaticDelay(config.timeout) ? getDelayText(config.timeout) : 'onTimeout',
    config.onTimeout,
  );
  // Unlabeled, a transition from a composite state means that it is done.
  add(config.states ? 'always' : '', config.always);
  return edges;
}

function isStaticDelay(delay: unknown): delay is number | string {
  return typeof delay === 'number' || typeof delay === 'string';
}

interface MachineActor {
  src: string;
  id: string | undefined;
  /** `src` or `src as id`, which is unique in the state. */
  text: string;
  invoke: any;
}

const ACTOR_KEYS = ['onDone', 'onError', 'onSnapshot', 'onTimeout'] as const;

function getActors(config: any): MachineActor[] {
  const actors = new Map<string, MachineActor>();
  const invokes = toArray<any>(config.invoke);
  const usedIds = new Set<string>(invokes.map((invoke) => invoke.id));
  for (const invoke of invokes) {
    const src =
      typeof invoke.src === 'string' ? invoke.src : (invoke.id ?? 'actor');
    let id: string | undefined = invoke.id;
    let text = getActorText(src, id);
    if (actors.has(text)) {
      usedIds.add(src);
      id = getUniqueId(src, usedIds);
      text = getActorText(src, id);
    }
    actors.set(text, { src, id, text, invoke });
  }
  return [...actors.values()];
}

function getEdgeLabel(event: string, transition: any): string {
  const actions = toArray<any>(transition.actions)
    .map(getActionText)
    .filter(Boolean);
  const { matches } = transition;
  return [
    event,
    matches && Object.keys(matches).length > 0 && JSON.stringify(matches),
    transition.guard && getGuardText(transition.guard),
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
        // XState v6 escapes the dots in a key, too.
        (state, key) =>
          state?.children.find(
            (child) => child.key.replace(/\\\./g, '.') === key,
          ),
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

  /** `initial` is a key of the state itself, unlike other targets. */
  const getInitialStates = (state: MachineState) => {
    const { initial } = state.config;
    return toArray<string>(
      typeof initial === 'object' ? initial?.target : initial,
    ).map(
      (target) =>
        state.children.find((child) => child.key === target) ??
        getTargetState(state, /^[.#]/.test(target) ? target : `.${target}`),
    );
  };
  /** The targets that a fork, join, history or choice state declares. */
  const getOwnTargets = ({ config: { type, target, choice } }: MachineState) =>
    type === 'fork' || type === 'join' || type === 'history'
      ? toArray<string>(target)
      : type === 'choice' && Array.isArray(choice)
        ? choice.flatMap((branch) => toArray<string>(branch.target))
        : [];

  // Mermaid has nowhere to draw what belongs to the diagram itself.
  const isRootDrawn =
    config.type === 'parallel' ||
    config.type === 'final' ||
    config.invoke !== undefined ||
    getMachineEdges(config).length > 0 ||
    states.some((state) =>
      [
        ...getOwnTargets(state),
        ...getMachineEdges(state.config).flatMap(({ transition }) =>
          toArray<string>(transition?.target),
        ),
      ].some((target) => getTargetState(state, target) === root),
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

  /** Whether Mermaid can draw the state as a region, which has no name. */
  const isPlainRegion = (state: MachineState) =>
    state.children.length > 0 &&
    state.config.type !== 'parallel' &&
    state.config.description === undefined &&
    state.config.invoke === undefined &&
    getMachineEdges(state.config).length === 0;

  // Region markers use the ids that the Mermaid converter reads and writes, so
  // other states make room for them. A new id can move the regions of its state.
  const parallelStates = drawn.filter(
    (state) => state.config.type === 'parallel',
  );
  const statesByDiagramId = new Map(drawn.map((state) => [state.id!, state]));
  for (const state of parallelStates) {
    state.children.forEach((child, index) => {
      const regionId = `${state.id}_region_${index}`;
      const other = statesByDiagramId.get(regionId);
      if (other && !(other === child && isPlainRegion(child))) {
        statesByDiagramId.delete(regionId);
        other.id = getUniqueId(regionId, usedIds);
        statesByDiagramId.set(other.id, other);
        if (other.config.type === 'parallel') parallelStates.push(other);
      }
      usedIds.add(regionId);
    });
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
    sourceId: string,
    targets: MachineState[],
    label: string,
    parentId: string | null,
  ) => {
    const ids = targets.map((target) => target.id);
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

  /** `onDone` stands for the event of the state itself. */
  const getDoneEdge = (
    state: MachineState,
    { event, transition }: MachineEdge,
  ): MachineEdge => {
    if (transition?.matches?.stateId === undefined) return { event, transition };
    const { stateId, ...matches } = transition.matches;
    const doneState = statesById.get(stateId);
    return doneState === state
      ? { event: 'onDone', transition: { ...transition, matches } }
      : {
          event,
          transition: {
            ...transition,
            matches: { ...matches, stateId: doneState?.id ?? stateId },
          },
        };
  };

  const parentIds = new Map<MachineState, string | null>();
  for (const state of drawn) {
    const parentId = parentIds.get(state) ?? null;
    if (state.config.type === 'parallel') {
      state.children.forEach((child, index) => {
        const regionId = `${state.id}_region_${index}`;
        parentIds.set(child, child.id === regionId ? state.id! : regionId);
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
    const label =
      history ?? (state.key === state.id ? state.key : getAliasText(state.key));
    const node = addNode(state.id!, parentId, label, {
      ...((history || label !== state.id) && { description: label }),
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
      const targets = getInitialStates(state);
      if (targets.length > 0) {
        const startId = `[*]_start_${startCount++}`;
        addNode(startId, id ?? null, '[*]', { isStart: true }).shape =
          'start';
        const targetId = addTargets(startId, targets, '', id ?? null);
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
    if (type !== 'choice') {
      for (const target of getOwnTargets(state)) {
        addStateEdge(id, getTargetState(state, target).id!);
      }
    }
    if (type === 'choice') {
      if (Array.isArray(state.config.choice)) {
        for (const branch of state.config.choice) {
          addTargets(
            id,
            toArray<string>(branch.target).map((target) =>
              getTargetState(state, target),
            ),
            branch.when ? getGuardText(branch.when) : '',
            parentId,
          );
        }
      } else {
        notes.push('The branch is chosen in code');
      }
    }
    for (const machineEdge of getMachineEdges(state.config)) {
      const { event, transition } = machineEdge.isDoneEvent
        ? getDoneEdge(state, machineEdge)
        : machineEdge;
      const targets = toArray<string>(transition?.target).map((target) =>
        getTargetState(state, target),
      );
      if (targets.length > 0) {
        addTargets(id, targets, getEdgeLabel(event, transition), parentId);
      } else if (typeof (transition?.to ?? transition) === 'function') {
        notes.push(`${event || 'always'}: the target is chosen in code`);
      } else {
        const label = getEdgeLabel(event, transition ?? {});
        notes.push(`${label || 'always'}: no state change`);
      }
    }
    const actors = getActors(state.config);
    // One note for each actor keeps them in order.
    if (
      actors.some(
        ({ invoke }) =>
          (invoke.input !== undefined && typeof invoke.input !== 'function') ||
          !ACTOR_KEYS.some((key) => toArray(invoke[key]).length > 0),
      )
    ) {
      notes.push(...actors.map(getActorNote));
    }
    if (state.config.description) {
      notes.unshift(getDescriptionNote(state.config.description));
    }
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
    graph.nodes.flatMap((node) => [node.id, getStateText(node) ?? node.id]),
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
  const rooted = new Set([root]);
  for (const state of rooted) {
    for (const child of state.children) rooted.add(child);
  }
  for (const state of states.values()) {
    if (!rooted.has(state)) {
      throw new Error(
        `State "${state.id}" is inside a composite state that is inside itself`,
      );
    }
  }
  const machineState = root.children.find(
    (state) => state.node?.data?.classes?.includes(MACHINE_CLASS),
  );
  if (machineState && root.children.length === 1) {
    for (const [id, node] of starts) if (!node.parentId) starts.delete(id);
    root = machineState;
    root.parent = undefined;
    root.json.id = getStateText(root.node) ?? root.id;
  }
  const initialNodeId =
    root === machineState ? root.node?.initialNodeId : graph.initialNodeId;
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
    if (source === root && !end.parentId && source.children.length === 0) {
      source.kind = 'final';
      edges.splice(edges.indexOf(edge), 1);
      continue;
    }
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
    const existing = Object.hasOwn(record, key)
      ? toArray<StateTransitionJSON>(record[key])
      : [];
    setEntry(
      record,
      key,
      existing.length > 0 ? [...existing, transition] : transition,
    );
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
      const branches = outgoing.map((edge) => ({
        when: getBranchTerm(edge.label),
        targetId: edge.targetId,
      }));
      // The branch without a condition is taken when no other one is.
      const otherwise = branches.filter((branch) => !branch.when);
      if (otherwise.length > 1) {
        throw new Error(
          `Choice "${id}" has ${otherwise.length} branches without a condition. Label all but one.`,
        );
      }
      json.choice = [
        ...branches.filter((branch) => branch.when),
        ...otherwise,
      ].map(({ when, targetId }) => ({
        ...(when && { when: getSourceJSON(when) }),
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
      ...(guard && { guard: getSourceJSON(guard) }),
      ...(actions && { actions: actions.map(getSourceJSON) }),
      // A drawn self-transition leaves the state and enters it again.
      ...(edge.targetId === state.id && { reenter: true }),
    };
    if (
      event.type === 'onTimeout' ||
      (event.type === 'actor' && event.key === 'onTimeout' && !event.delay)
    ) {
      throw new Error(
        `Transition "${edge.label}" of state "${state.id}" needs a delay, such as "${event.type === 'onTimeout' ? '' : `${edge.label} `}after 1000ms"`,
      );
    }
    switch (event.type) {
      case 'none':
        // UML: an unlabeled transition leaves a composite state when it is done.
        if (state.children.length > 0) addDoneTransition(state, transition);
        else addTransition(json, 'always', transition);
        break;
      case 'actor': {
        const { key, src, id, delay } = event;
        json.invoke ??= [];
        let actor = json.invoke.find(
          (other) => other.src === src && other.id === id,
        );
        if (!actor) {
          actor = { ...(id !== undefined && { id }), src };
          json.invoke.push(actor);
        }
        if (key === 'onTimeout') {
          actor.timeout = /^\d+$/.test(delay!) ? Number(delay) : delay;
        }
        addTransition(actor, key, transition);
        break;
      }
      case 'after':
        addTransition((json.after ??= {}), event.delay, transition);
        break;
      case 'onDone':
        addDoneTransition(state, transition);
        break;
      case 'always':
      case 'onError':
        addTransition(json, event.type, transition);
        break;
      case 'event': {
        const doneState =
          event.name === DONE_STATE_EVENT
            ? states.get(matches?.stateId as string)
            : undefined;
        if (doneState) {
          doneState.json.id ??= doneState.id;
          transition.matches = { ...matches, stateId: doneState.json.id };
        }
        addTransition((json.on ??= {}), event.name, transition);
      }
    }
  }

  function setInitial(state: DiagramState) {
    if (state.children.length === 0 || state.kind === 'parallel') return;
    const start = [...starts.values()].find((node) => getScope(node) === state);
    const targetId =
      (start && getOutgoing(start.id)[0]?.targetId) ??
      (state === root ? initialNodeId : state.node?.initialNodeId) ??
      undefined;
    const target =
      targetId !== undefined && states.has(targetId)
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
  // Other text describes it, unless the id was made from that text.
  const isKey = (name: string, id: string) =>
    /^\w[\w-]*$/.test(name) ||
    [id, id.replace(/_\d+$/, '')].some((base) =>
      `_${base}`.endsWith(`_${name.replace(/\W+/g, '_')}`),
    );
  for (const { children } of new Set([root, ...states.values()])) {
    const names = new Map<DiagramState, string>();
    for (const child of children) {
      const name = getStateText(child.node);
      if (
        name !== undefined &&
        child.kind !== 'history' &&
        isKey(name, child.id)
      ) {
        names.set(child, name);
      }
    }
    // A state that loses its name takes its id, which can be a sibling's name.
    let hasConflict = names.size > 0;
    while (hasConflict) {
      hasConflict = false;
      const counts = new Map<string, number>();
      for (const child of children) {
        const key = names.get(child) ?? child.key;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      for (const [child, name] of names) {
        if (counts.get(name)! > 1) {
          names.delete(child);
          hasConflict = true;
        }
      }
    }
    for (const [child, name] of names) child.key = name;
  }

  const actorNotes = new Set<unknown>();
  for (const { node, json } of states.values()) {
    for (const note of node?.data?.notes ?? []) {
      const actor = parseActorNote(note.text);
      if (!actor) continue;
      actorNotes.add(note);
      (json.invoke ??= []).push(actor);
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
      getStateText(state.node) !== state.key
        ? getStateText(state.node)
        : undefined,
      ...(data?.notes ?? [])
        .filter((note) => !actorNotes.has(note))
        .map((note) => parseDescriptionNote(note.text)),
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
      setEntry(json.states!, child.key, childJSON);
      pending.push([child, childJSON]);
    }
  }
  return machine;
}
