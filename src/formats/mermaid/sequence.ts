import type { Graph, GraphNode, GraphEdge, GraphFormatConverter } from '../../types';
import { createFormatConverter } from '../converter';
import { getEdgeMode } from '../../mode';
import {
  validateInput,
  prepareLines,
  getMermaidPreamble,
  type MermaidSourceData,
  getMermaidProperties,
  escapeMermaidLabel,
  unescapeMermaidLabel,
  generateEdgeId,
} from './shared';

// --- Types ---

export interface SequenceNote {
  /** Stable identity for ordered events; shared by convenience copies on participants. */
  id?: string;
  position: 'left' | 'right' | 'over';
  text: string;
  over?: string[];
}

export interface SequenceNodeData {
  actorType: 'participant' | 'actor' | 'boundary' | 'control' | 'entity' | 'database' | 'collections' | 'queue';
  alias?: string;
  created?: boolean;
  destroyed?: boolean;
  notes?: SequenceNote[];
  box?: { title?: string; color?: string };
  configuration?: Record<string, string | number | boolean>;
}

export type SequenceEvent = (
  | { kind: 'note'; nodeId: string; noteId?: string; /** Legacy documents only. */ noteIndex?: number }
  | { kind: 'create'; nodeId: string }
  | { kind: 'destroy'; nodeId: string }
) & { beforeEdgeId?: string; afterEdgeId?: string; placement?: 'after'; beforeBlockOpen?: boolean };

export interface SequenceEdgeData {
  kind: 'message' | 'activation' | 'deactivation';
  stroke?: 'solid' | 'dotted';
  arrowType?:
    | 'filled'
    | 'open'
    | 'cross'
    | 'async'
    | 'half-top'
    | 'half-bottom'
    | 'half-reverse-top'
    | 'half-reverse-bottom'
    | 'stick-half-top'
    | 'stick-half-bottom'
    | 'stick-half-reverse-top'
    | 'stick-half-reverse-bottom';
  bidirectional?: boolean;
  centralSource?: boolean;
  centralTarget?: boolean;
  sequenceNumber?: number;
}

/**
 * Control-flow blocks (loop/alt/par/opt/critical/break/rect).
 * Not graph topology — they describe ordering constraints.
 * Stored in `graphData.blocks` for round-trip fidelity.
 */
export type SequenceBlock =
  | { type: 'loop'; label: string; edgeIds: string[] }
  | {
      type: 'alt';
      label: string;
      branches: { label?: string; edgeIds: string[] }[];
    }
  | { type: 'opt'; label: string; edgeIds: string[] }
  | {
      type: 'par';
      branches: { label: string; edgeIds: string[] }[];
    }
  | {
      type: 'critical';
      label: string;
      edgeIds: string[];
      options?: { label: string; edgeIds: string[] }[];
    }
  | { type: 'break'; label: string; edgeIds: string[] }
  | { type: 'rect'; color: string; edgeIds: string[] };

export interface SequenceGraphData extends MermaidSourceData {
  diagramType: 'sequence';
  autonumber?: boolean;
  autonumberStart?: number;
  autonumberIncrement?: number;
  /** Events refer to live graph entities, never frozen message snapshots. */
  events?: SequenceEvent[];
  blocks?: SequenceBlock[];
  // TODO: actor links/menus (link Alice: Dashboard @ url) not yet supported
  // TODO: rect background highlighting partially supported via blocks
}

export type MermaidSequenceGraph = Graph<SequenceNodeData, SequenceEdgeData, SequenceGraphData>;
type SequenceNode = GraphNode<SequenceNodeData>;
type SequenceEdge = GraphEdge<SequenceEdgeData>;

// --- Arrow parsing ---

interface ArrowInfo {
  stroke: 'solid' | 'dotted';
  arrowType: NonNullable<SequenceEdgeData['arrowType']>;
  bidirectional: boolean;
}

// Ordered longest-first so greedy match works
const ARROW_PATTERNS: [string, ArrowInfo][] = [
  ['<<-->>', { stroke: 'dotted', arrowType: 'filled', bidirectional: true }],
  ['<<->>', { stroke: 'solid', arrowType: 'filled', bidirectional: true }],
  ['-->>', { stroke: 'dotted', arrowType: 'filled', bidirectional: false }],
  ['-->', { stroke: 'dotted', arrowType: 'open', bidirectional: false }],
  ['--x', { stroke: 'dotted', arrowType: 'cross', bidirectional: false }],
  ['--)', { stroke: 'dotted', arrowType: 'async', bidirectional: false }],
  ['--|\\', { stroke: 'dotted', arrowType: 'half-top', bidirectional: false }],
  ['--|/', { stroke: 'dotted', arrowType: 'half-bottom', bidirectional: false }],
  ['/|--', { stroke: 'dotted', arrowType: 'half-reverse-top', bidirectional: false }],
  ['\\|--', { stroke: 'dotted', arrowType: 'half-reverse-bottom', bidirectional: false }],
  ['--\\\\', { stroke: 'dotted', arrowType: 'stick-half-top', bidirectional: false }],
  ['--//', { stroke: 'dotted', arrowType: 'stick-half-bottom', bidirectional: false }],
  ['//--', { stroke: 'dotted', arrowType: 'stick-half-reverse-top', bidirectional: false }],
  ['\\\\--', { stroke: 'dotted', arrowType: 'stick-half-reverse-bottom', bidirectional: false }],
  ['->>', { stroke: 'solid', arrowType: 'filled', bidirectional: false }],
  ['->', { stroke: 'solid', arrowType: 'open', bidirectional: false }],
  ['-x', { stroke: 'solid', arrowType: 'cross', bidirectional: false }],
  ['-)', { stroke: 'solid', arrowType: 'async', bidirectional: false }],
  ['-|\\', { stroke: 'solid', arrowType: 'half-top', bidirectional: false }],
  ['-|/', { stroke: 'solid', arrowType: 'half-bottom', bidirectional: false }],
  ['/|-', { stroke: 'solid', arrowType: 'half-reverse-top', bidirectional: false }],
  ['\\|-', { stroke: 'solid', arrowType: 'half-reverse-bottom', bidirectional: false }],
  ['-\\\\', { stroke: 'solid', arrowType: 'stick-half-top', bidirectional: false }],
  ['-//', { stroke: 'solid', arrowType: 'stick-half-bottom', bidirectional: false }],
  ['//-', { stroke: 'solid', arrowType: 'stick-half-reverse-top', bidirectional: false }],
  ['\\\\-', { stroke: 'solid', arrowType: 'stick-half-reverse-bottom', bidirectional: false }],
];

function getEscapedRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getParsedArrow(arrow: string): ArrowInfo | undefined {
  for (const [pattern, info] of ARROW_PATTERNS) {
    if (arrow === pattern) return info;
  }
  return undefined;
}

const ARROW_PATTERN_SOURCE = ARROW_PATTERNS
  .map(([pattern]) => getEscapedRegExp(pattern))
  .join('|');

// Regex to match a message line: Actor arrow Actor: message
// Captures: [1] source (may end with +/-), [2] arrow, [3] target-center marker, [4] target (may start with +/-), [5] message
const MESSAGE_RE = new RegExp(
  `^(\\S+?)\\s*(${ARROW_PATTERN_SOURCE})(\\(\\))?\\s*(\\S+?)\\s*:\\s*(.*)$`,
);

// --- Parser ---

/** Whether text can name a participant; anything else is a piece of an unfinished statement. */
function isParticipantId(text: string): boolean {
  return /^[^<>,;]+$/.test(text);
}

/**
 * Parses a Mermaid sequence diagram string into a Graph.
 *
 * @example
 * const graph = fromMermaidSequence(`
 * sequenceDiagram
 *     participant Alice
 *     participant Bob
 *     Alice->>Bob: Hello
 *     Bob-->>Alice: Hi back
 * `);
 */
export function fromMermaidSequence(input: string): MermaidSequenceGraph {
  validateInput(input, 'Mermaid sequence');
  const prepared = prepareLines(input);
  const { lines } = prepared;
  let source = prepared.source;

  // Validate header
  const header = lines[0]?.trim();
  if (!header || !header.startsWith('sequenceDiagram')) {
    throw new Error('Mermaid sequence: expected "sequenceDiagram" header');
  }

  const nodeMap = new Map<string, SequenceNode>();
  const edges: SequenceEdge[] = [];
  const blocks: SequenceBlock[] = [];
  const events: SequenceEvent[] = [];
  const pendingEvents: SequenceEvent[] = [];
  const eventScopes = new Map<SequenceEvent, string>();
  const edgeScopes = new Map<string, string>();
  let autonumber = false;
  let autonumberStart: number | undefined;
  let autonumberIncrement: number | undefined;
  let edgeCounter = 0;
  let noteCounter = 0;
  let seqNum = 0;
  let currentBox: { title?: string; color?: string } | null = null;

  // Block nesting stack
  const blockStack: {
    type: string;
    label: string;
    edgeIds: string[];
    branches?: { label?: string; edgeIds: string[] }[];
    options?: { label: string; edgeIds: string[] }[];
    color?: string;
  }[] = [];

  function ensureNode(
    id: string,
    actorType: SequenceNodeData['actorType'] = 'participant',
  ): void {
    if (!nodeMap.has(id)) {
      nodeMap.set(id, {
        type: 'node',
        id,
        parentId: null,
        initialNodeId: null,
        label: id,
        data: { actorType },
      });
    }
  }

  function addUnknownStatement(line: string): void {
    ((source ??= {}).unknownStatements ??= []).push(line);
  }

  function addEdge(edge: SequenceEdge): void {
    const scope = getSequenceScope();
    edgeScopes.set(edge.id, scope);
    for (const event of pendingEvents.splice(0)) {
      event.beforeEdgeId = edge.id;
      const eventScope = eventScopes.get(event);
      if (eventScope !== scope) {
        if (event.afterEdgeId && eventScope === edgeScopes.get(event.afterEdgeId)) event.placement = 'after';
        else event.beforeBlockOpen = true;
      }
    }
    edges.push(edge);
    // Add to current block if inside one
    if (blockStack.length > 0) {
      const top = blockStack[blockStack.length - 1];
      if (top.branches && top.branches.length > 0) {
        top.branches[top.branches.length - 1].edgeIds.push(edge.id);
      } else if (top.options && top.options.length > 0) {
        top.options[top.options.length - 1].edgeIds.push(edge.id);
      } else {
        top.edgeIds.push(edge.id);
      }
    }
  }

  function addEvent(event: SequenceEvent): void {
    if (edges.length) event.afterEdgeId = edges[edges.length - 1].id;
    events.push(event);
    pendingEvents.push(event);
    eventScopes.set(event, getSequenceScope());
  }

  function getSequenceScope(): string {
    return blockStack.map((block) => `${block.type}:${block.label}:${block.branches?.length ?? 0}:${block.options?.length ?? 0}`).join('/');
  }

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    // autonumber
    const autonumberMatch = line.match(/^autonumber(?:\s+([\d.]+)(?:\s+([\d.]+))?)?$/);
    if (autonumberMatch) {
      autonumber = true;
      if (autonumberMatch[1]) { autonumberStart = Number(autonumberMatch[1]); seqNum = autonumberStart - (autonumberMatch[2] ? Number(autonumberMatch[2]) : 1); }
      if (autonumberMatch[2]) autonumberIncrement = Number(autonumberMatch[2]);
      continue;
    }

    // participant / actor / boundary / control / entity / database / collections / queue declaration
    const participantMatch = line.match(
      /^(participant|actor|boundary|control|entity|database|collections|queue)\s+([^\s@]+)(?:@\{([\s\S]+)\})?(?:\s+as\s+(.+))?$/,
    );
    if (participantMatch && isParticipantId(participantMatch[2])) {
      const configuration = participantMatch[3] ? getMermaidProperties(participantMatch[3]) : undefined;
      const configuredType = configuration?.type;
      const actorType = (typeof configuredType === 'string' && ['participant', 'actor', 'boundary', 'control', 'entity', 'database', 'collections', 'queue'].includes(configuredType) ? configuredType : participantMatch[1]) as SequenceNodeData['actorType'];
      const id = participantMatch[2];
      const alias = participantMatch[4]?.trim() ?? (configuration?.alias === undefined ? undefined : String(configuration.alias));
      ensureNode(id, actorType);
      const node = nodeMap.get(id)!;
      node.data.actorType = actorType;
      if (configuration) node.data.configuration = configuration;
      if (alias) {
        node.data.alias = unescapeMermaidLabel(alias);
        node.label = unescapeMermaidLabel(alias);
      }
      // Apply current box if inside one
      if (currentBox) {
        node.data.box = { ...currentBox };
      }
      continue;
    }

    const createMatch = line.match(/^create\s+(participant|actor|boundary|control|entity|database|collections|queue)\s+(\S+?)(?:\s+as\s+(.+))?$/);
    if (createMatch && isParticipantId(createMatch[2])) {
      const actorType = createMatch[1] as SequenceNodeData['actorType'];
      const id = createMatch[2];
      const alias = createMatch[3]?.trim();
      ensureNode(id, actorType);
      const node = nodeMap.get(id)!;
      node.data.created = true;
      if (alias) {
        node.data.alias = alias;
        node.label = alias;
      }
      addEvent({ kind: 'create', nodeId: id });
      continue;
    }

    const destroyMatch = line.match(/^destroy\s+(\S+)$/);
    if (destroyMatch && isParticipantId(destroyMatch[1])) {
      const id = destroyMatch[1];
      ensureNode(id);
      nodeMap.get(id)!.data.destroyed = true;
      addEvent({ kind: 'destroy', nodeId: id });
      continue;
    }

    // activate / deactivate → self-edge
    const activateMatch = line.match(/^(activate|deactivate)\s+(\S+)$/);
    if (activateMatch && isParticipantId(activateMatch[2])) {
      const kind = activateMatch[1] === 'activate' ? 'activation' : 'deactivation';
      const actorId = activateMatch[2];
      ensureNode(actorId);
      const edgeId = generateEdgeId(actorId, actorId, edgeCounter++);
      addEdge({
        type: 'edge',
        id: edgeId,
        sourceId: actorId,
        targetId: actorId,
        label: '',
        data: {
          kind: kind as 'activation' | 'deactivation',
          ...(autonumber && { sequenceNumber: seqNum += autonumberIncrement ?? 1 }),
        },
      });
      continue;
    }

    // Box grouping: box [color] [title] ... end
    const boxMatch = line.match(/^box\s*(.*)?$/);
    if (boxMatch) {
      const rest = (boxMatch[1] ?? '').trim();
      // Parse optional color (e.g. "rgb(200,200,200)" or "#hex" or named color) and title
      let color: string | undefined;
      let title: string | undefined;
      // Color can be: rgb(...), #hex, or a known CSS color name
      const colorTitleMatch = rest.match(/^(rgb\([^)]*\)|#[a-fA-F0-9]+|[a-zA-Z]+)?\s*(.*)$/);
      if (colorTitleMatch) {
        color = colorTitleMatch[1]?.trim() || undefined;
        title = colorTitleMatch[2]?.trim() || undefined;
      }
      currentBox = { ...(color && { color }), ...(title && { title }) };
      continue;
    }

    // Block keywords: loop, alt, else, opt, par, and, critical, option, break, rect, end
    if (/^(loop|alt|opt|par|critical|break)\s+/.test(line) || line.startsWith('rect ')) {
      const spaceIdx = line.indexOf(' ');
      const keyword = line.slice(0, spaceIdx);
      const label = line.slice(spaceIdx + 1).trim();
      if (keyword === 'alt' || keyword === 'par' || keyword === 'critical') {
        blockStack.push({
          type: keyword,
          label,
          edgeIds: [],
          branches:
            keyword === 'par'
              ? [{ label, edgeIds: [] }]
              : keyword === 'alt'
                ? [{ label, edgeIds: [] }]
                : undefined,
          options: keyword === 'critical' ? [] : undefined,
        });
      } else if (keyword === 'rect') {
        blockStack.push({ type: 'rect', label: '', edgeIds: [], color: label });
      } else {
        blockStack.push({ type: keyword, label, edgeIds: [] });
      }
      continue;
    }

    if (line.startsWith('else') || line === 'else') {
      if (blockStack.length > 0) {
        const top = blockStack[blockStack.length - 1];
        if (top.branches) {
          const elseLabel = line.length > 4 ? line.slice(5).trim() : undefined;
          top.branches.push({ label: elseLabel, edgeIds: [] });
        }
      }
      continue;
    }

    if (line.startsWith('and ')) {
      if (blockStack.length > 0) {
        const top = blockStack[blockStack.length - 1];
        if (top.branches) {
          top.branches.push({ label: line.slice(4).trim(), edgeIds: [] });
        }
      }
      continue;
    }

    if (line.startsWith('option ')) {
      if (blockStack.length > 0) {
        const top = blockStack[blockStack.length - 1];
        if (top.options) {
          top.options.push({ label: line.slice(7).trim(), edgeIds: [] });
        }
      }
      continue;
    }

    if (line === 'end') {
      // Close box if inside one and no block is open
      if (currentBox && blockStack.length === 0) {
        currentBox = null;
        continue;
      }
      if (blockStack.length > 0) {
        const finished = blockStack.pop()!;
        const block = buildBlock(finished);
        if (block) {
          // If nested, add to parent; otherwise add to top-level
          if (blockStack.length > 0) {
            // Merge edge IDs into parent
            const parent = blockStack[blockStack.length - 1];
            parent.edgeIds.push(
              ...finished.edgeIds,
              ...(finished.branches?.flatMap((b) => b.edgeIds) ?? []),
              ...(finished.options?.flatMap((o) => o.edgeIds) ?? []),
            );
          }
          blocks.push(block);
        }
      }
      continue;
    }

    // Note → store on actor node data
    const noteMatch = line.match(/^Note\s+(left of|right of|over)\s+([^:]+):\s*(.*)$/i);
    const actorIds = noteMatch?.[2].split(',').map((s) => s.trim());
    if (noteMatch && actorIds?.every(isParticipantId)) {
      const posRaw = noteMatch[1].toLowerCase();
      const position: 'left' | 'right' | 'over' = posRaw === 'left of' ? 'left' : posRaw === 'right of' ? 'right' : 'over';
      const text = unescapeMermaidLabel(noteMatch[3].trim());
      const noteId = `note_${noteCounter++}`;

      // Store note on each referenced actor
      for (const actorId of actorIds) {
        ensureNode(actorId);
        const node = nodeMap.get(actorId)!;
        if (!node.data.notes) node.data.notes = [];
        node.data.notes.push({
          id: noteId,
          position,
          text,
          ...(position === 'over' && actorIds.length > 1 ? { over: actorIds } : {}),
        });
      }
      addEvent({ kind: 'note', nodeId: actorIds[0], noteId });
      continue;
    }

    // Message line
    const msgMatch = line.match(MESSAGE_RE);
    if (msgMatch) {
      let sourceId = msgMatch[1];
      const arrowStr = msgMatch[2];
      const centralTarget = msgMatch[3] === '()';
      let targetId = msgMatch[4];
      const messageText = msgMatch[5].trim();

      let centralSource = false;
      if (sourceId.endsWith('()')) {
        centralSource = true;
        sourceId = sourceId.slice(0, -2);
      }

      // Handle activation shorthand: +/- suffix on target
      let activationOnTarget: 'activation' | 'deactivation' | null = null;
      if (targetId.startsWith('+')) {
        activationOnTarget = 'activation';
        targetId = targetId.slice(1);
      } else if (targetId.startsWith('-')) {
        activationOnTarget = 'deactivation';
        targetId = targetId.slice(1);
      }
      // Also check source suffix (less common but valid)
      let activationOnSource: 'activation' | 'deactivation' | null = null;
      if (sourceId.endsWith('+')) {
        activationOnSource = 'activation';
        sourceId = sourceId.slice(0, -1);
      } else if (sourceId.endsWith('-')) {
        activationOnSource = 'deactivation';
        sourceId = sourceId.slice(0, -1);
      }

      const arrowInfo = getParsedArrow(arrowStr);
      if (!arrowInfo || !isParticipantId(sourceId) || !isParticipantId(targetId)) {
        addUnknownStatement(line);
        continue;
      }
      ensureNode(sourceId);
      ensureNode(targetId);

      const edgeId = generateEdgeId(sourceId, targetId, edgeCounter++);
      const data: SequenceEdgeData = {
        kind: 'message',
        stroke: arrowInfo.stroke,
        arrowType: arrowInfo.arrowType,
        ...(arrowInfo.bidirectional && { bidirectional: true }),
        ...(centralSource && { centralSource: true }),
        ...(centralTarget && { centralTarget: true }),
        ...(autonumber && { sequenceNumber: seqNum += autonumberIncrement ?? 1 }),
      };

      addEdge({
        type: 'edge',
        id: edgeId,
        sourceId,
        targetId,
        label: unescapeMermaidLabel(messageText),
        mode: arrowInfo.bidirectional ? 'bidirectional' : 'directed',
        data,
      });

      // Emit activation self-edges from shorthand
      if (activationOnTarget) {
        const actEdgeId = generateEdgeId(targetId, targetId, edgeCounter++);
        addEdge({
          type: 'edge',
          id: actEdgeId,
          sourceId: targetId,
          targetId: targetId,
          label: '',
          data: { kind: activationOnTarget },
        });
      }
      if (activationOnSource) {
        const actEdgeId = generateEdgeId(sourceId, sourceId, edgeCounter++);
        addEdge({
          type: 'edge',
          id: actEdgeId,
          sourceId: sourceId,
          targetId: sourceId,
          label: '',
          data: { kind: activationOnSource },
        });
      }
      continue;
    }

    addUnknownStatement(line);
  }

  return {
    id: '',
    mode: 'directed',
    initialNodeId: null,
    nodes: Array.from(nodeMap.values()),
    edges,
    data: {
      diagramType: 'sequence',
      ...(source && { source }),
      ...(autonumber && { autonumber: true }),
      ...(autonumberStart !== undefined && { autonumberStart }),
      ...(autonumberIncrement !== undefined && { autonumberIncrement }),
      ...(events.length && { events }),
      ...(blocks.length > 0 && { blocks }),
    },
  };
}

interface RawBlock {
  type: string;
  label: string;
  edgeIds: string[];
  branches?: { label?: string; edgeIds: string[] }[];
  options?: { label: string; edgeIds: string[] }[];
  color?: string;
}

function buildBlock(raw: RawBlock): SequenceBlock | null {
  switch (raw.type) {
    case 'loop':
      return { type: 'loop', label: raw.label, edgeIds: raw.edgeIds };
    case 'alt':
      return {
        type: 'alt',
        label: raw.label,
        branches: raw.branches ?? [{ edgeIds: raw.edgeIds }],
      };
    case 'opt':
      return { type: 'opt', label: raw.label, edgeIds: raw.edgeIds };
    case 'par':
      return {
        type: 'par',
        branches: (raw.branches ?? []).map((b) => ({
          label: b.label ?? '',
          edgeIds: b.edgeIds,
        })),
      };
    case 'critical':
      return {
        type: 'critical',
        label: raw.label,
        edgeIds: raw.edgeIds,
        ...(raw.options &&
          raw.options.length > 0 && { options: raw.options }),
      };
    case 'break':
      return { type: 'break', label: raw.label, edgeIds: raw.edgeIds };
    case 'rect':
      return {
        type: 'rect',
        color: raw.color ?? '',
        edgeIds: raw.edgeIds,
      };
    default:
      return null;
  }
}

// --- Serializer ---

const ARROW_MAP: Record<string, Record<string, string>> = {
  solid: {
    open: '->',
    filled: '->>',
    cross: '-x',
    async: '-)',
    'half-top': '-|\\',
    'half-bottom': '-|/',
    'half-reverse-top': '/|-',
    'half-reverse-bottom': '\\|-',
    'stick-half-top': '-\\\\',
    'stick-half-bottom': '-//',
    'stick-half-reverse-top': '//-',
    'stick-half-reverse-bottom': '\\\\-',
  },
  dotted: {
    open: '-->',
    filled: '-->>',
    cross: '--x',
    async: '--)',
    'half-top': '--|\\',
    'half-bottom': '--|/',
    'half-reverse-top': '/|--',
    'half-reverse-bottom': '\\|--',
    'stick-half-top': '--\\\\',
    'stick-half-bottom': '--//',
    'stick-half-reverse-top': '//--',
    'stick-half-reverse-bottom': '\\\\--',
  },
};

/**
 * Converts a sequence diagram Graph to a Mermaid sequence diagram string.
 *
 * @example
 * const mermaid = toMermaidSequence(graph);
 * // "sequenceDiagram\n    participant Alice\n    ..."
 */
export function toMermaidSequence(graph: MermaidSequenceGraph): string {
  const lines: string[] = [...getMermaidPreamble(graph.data ?? {}), 'sequenceDiagram'];
  const gd = graph.data;

  if (gd?.autonumber) {
    lines.push(`    autonumber${gd.autonumberStart !== undefined ? ` ${gd.autonumberStart}` : ''}${gd.autonumberIncrement !== undefined ? ` ${gd.autonumberIncrement}` : ''}`);
  }

  const events = gd?.events;
  const eventNodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const eventCreates = new Set(events?.filter((event) => event.kind === 'create').map((event) => event.nodeId));
  const eventDestroys = new Set(events?.filter((event) => event.kind === 'destroy').map((event) => event.nodeId));

  function getParticipantText(node: typeof graph.nodes[0]): string {
    const d = node.data;
    const actorType = d?.actorType ?? 'participant';
    const keyword = actorType === 'actor' ? 'actor' : 'participant';
    const configuration = { ...(d?.configuration ?? {}) };
    if (actorType !== 'participant' && actorType !== 'actor') configuration.type = actorType;
    else delete configuration.type;
    // Canonical label edits take precedence over the original JSON alias.
    delete configuration.alias;
    const aliasLabel = node.label != null && node.label !== node.id ? node.label : d?.alias;
    const alias = aliasLabel ? ` as ${escapeMermaidLabel(aliasLabel)}` : '';
    const config = Object.keys(configuration).length ? `@{ ${JSON.stringify(configuration).slice(1, -1)} }` : '';
    return `${keyword} ${node.id}${config}${alias}`;
  }

  // Consecutive groups preserve native participant order.
  let activeBox = '';
  for (const node of graph.nodes) {
    if (eventCreates.has(node.id)) continue;
    const boxKey = node.data?.box ? JSON.stringify(node.data.box) : '';
    if (boxKey !== activeBox) {
      if (activeBox) lines.push('    end');
      activeBox = boxKey;
      if (node.data?.box) lines.push(`    box${node.data.box.color ? ` ${node.data.box.color}` : ''}${node.data.box.title ? ` ${node.data.box.title}` : ''}`);
    }
    const participantIndent = activeBox ? '        ' : '    ';
    // Legacy Graphs containing lifecycle flags but no ordered events.
    lines.push(`${participantIndent}${node.data?.created ? 'create ' : ''}${getParticipantText(node)}`);
  }
  if (activeBox) lines.push('    end');

  function addNote(nodeId: string, note: NonNullable<SequenceNodeData['notes']>[number], noteIndent: string): void {
    const participants = note.position === 'over' && note.over?.length ? note.over : [nodeId];
    if (participants.some((id) => !eventNodes.has(id))) throw new Error('Mermaid sequence: note references a missing participant');
    const position = note.position === 'left' ? 'left of' : note.position === 'right' ? 'right of' : 'over';
    lines.push(`${noteIndent}Note ${position} ${participants.join(',')}: ${escapeMermaidLabel(note.text)}`);
  }

  if (!events) {
    const spanningOwners = new Map<string, string>();
    for (const node of graph.nodes) {
      for (const note of node.data?.notes ?? []) {
        if (note.over?.length) {
          const key = JSON.stringify(note);
          const owner = spanningOwners.get(key);
          if (owner && owner !== node.id) continue;
          spanningOwners.set(key, node.id);
        }
        addNote(node.id, note, '    ');
      }
    }
  }

  const liveEdgeIds = new Set(graph.edges.map((edge) => edge.id));
  const eventsBefore = new Map<string, SequenceEvent[]>();
  const eventsAfter = new Map<string, SequenceEvent[]>();
  const leadingEvents: SequenceEvent[] = [];
  for (const event of events ?? []) {
    if (!eventNodes.has(event.nodeId)) throw new Error(`Mermaid sequence: event participant "${event.nodeId}" not found`);
    if (event.placement !== 'after' && event.beforeEdgeId && liveEdgeIds.has(event.beforeEdgeId)) {
      const list = eventsBefore.get(event.beforeEdgeId) ?? [];
      list.push(event);
      eventsBefore.set(event.beforeEdgeId, list);
    } else if (event.afterEdgeId && liveEdgeIds.has(event.afterEdgeId)) {
      const list = eventsAfter.get(event.afterEdgeId) ?? [];
      list.push(event);
      eventsAfter.set(event.afterEdgeId, list);
    } else if (event.beforeEdgeId || event.afterEdgeId) {
      throw new Error('Mermaid sequence: event anchors no longer exist; update graph.data.events');
    } else leadingEvents.push(event);
  }

  function addSequenceEvent(event: SequenceEvent, eventIndent: string): void {
    const node = eventNodes.get(event.nodeId)!;
    if (event.kind === 'create') {
      if (node.data?.created !== false) lines.push(`${eventIndent}create ${getParticipantText(node)}`);
    } else if (event.kind === 'destroy') {
      if (node.data?.destroyed !== false) lines.push(`${eventIndent}destroy ${node.id}`);
    } else {
      const note = event.noteId ? node.data?.notes?.find((entry) => entry.id === event.noteId)
        : event.noteIndex === undefined ? undefined : node.data?.notes?.[event.noteIndex];
      if (!note) throw new Error('Mermaid sequence: ordered note no longer exists; update graph.data.events');
      addNote(node.id, note, eventIndent);
    }
  }
  for (const event of leadingEvents) addSequenceEvent(event, '    ');

  // Build edge-to-block index for reconstructing block nesting
  const blocks = gd?.blocks ?? [];
  // Collect all edgeIds claimed by blocks (in order) so we can interleave
  // block open/close markers with edge emission.
  const edgeIdSet = new Set(graph.edges.map((e) => e.id));

  // Build an ordered schedule: for each edge, track which blocks open before
  // it and which blocks close after it.
  interface BlockEvent {
    type: 'open' | 'close' | 'branch';
    block: SequenceBlock;
    branchIndex?: number;
    label?: string;
  }
  // Map edgeId → events that fire *before* that edge is emitted
  const beforeEdge = new Map<string, BlockEvent[]>();
  // Map edgeId → events that fire *after* that edge is emitted
  const afterEdge = new Map<string, BlockEvent[]>();

  for (const block of blocks) {
    if (block.type === 'alt') {
      // First branch opens the alt
      const firstEdge = block.branches[0]?.edgeIds[0];
      if (firstEdge && edgeIdSet.has(firstEdge)) {
        const events = beforeEdge.get(firstEdge) ?? [];
        events.push({ type: 'open', block });
        beforeEdge.set(firstEdge, events);
      }
      // Subsequent branches emit "else"
      for (let bi = 1; bi < block.branches.length; bi++) {
        const branchFirstEdge = block.branches[bi]?.edgeIds[0];
        if (branchFirstEdge && edgeIdSet.has(branchFirstEdge)) {
          const events = beforeEdge.get(branchFirstEdge) ?? [];
          events.push({ type: 'branch', block, branchIndex: bi, label: block.branches[bi].label });
          beforeEdge.set(branchFirstEdge, events);
        }
      }
      // Close after last edge of last branch
      const lastBranch = block.branches[block.branches.length - 1];
      const lastEdge = lastBranch?.edgeIds[lastBranch.edgeIds.length - 1];
      if (lastEdge && edgeIdSet.has(lastEdge)) {
        const events = afterEdge.get(lastEdge) ?? [];
        events.push({ type: 'close', block });
        afterEdge.set(lastEdge, events);
      }
    } else if (block.type === 'par') {
      // First branch opens the par
      const firstEdge = block.branches[0]?.edgeIds[0];
      if (firstEdge && edgeIdSet.has(firstEdge)) {
        const events = beforeEdge.get(firstEdge) ?? [];
        events.push({ type: 'open', block });
        beforeEdge.set(firstEdge, events);
      }
      // Subsequent branches emit "and"
      for (let bi = 1; bi < block.branches.length; bi++) {
        const branchFirstEdge = block.branches[bi]?.edgeIds[0];
        if (branchFirstEdge && edgeIdSet.has(branchFirstEdge)) {
          const events = beforeEdge.get(branchFirstEdge) ?? [];
          events.push({ type: 'branch', block, branchIndex: bi, label: block.branches[bi].label });
          beforeEdge.set(branchFirstEdge, events);
        }
      }
      // Close after last edge of last branch
      const lastBranch = block.branches[block.branches.length - 1];
      const lastEdge = lastBranch?.edgeIds[lastBranch.edgeIds.length - 1];
      if (lastEdge && edgeIdSet.has(lastEdge)) {
        const events = afterEdge.get(lastEdge) ?? [];
        events.push({ type: 'close', block });
        afterEdge.set(lastEdge, events);
      }
    } else if (block.type === 'critical') {
      // Open before first edge
      const firstEdge = block.edgeIds[0];
      if (firstEdge && edgeIdSet.has(firstEdge)) {
        const events = beforeEdge.get(firstEdge) ?? [];
        events.push({ type: 'open', block });
        beforeEdge.set(firstEdge, events);
      }
      // Options emit "option" before their first edge
      if (block.options) {
        for (const opt of block.options) {
          const optFirstEdge = opt.edgeIds[0];
          if (optFirstEdge && edgeIdSet.has(optFirstEdge)) {
            const events = beforeEdge.get(optFirstEdge) ?? [];
            events.push({ type: 'branch', block, label: opt.label });
            beforeEdge.set(optFirstEdge, events);
          }
        }
      }
      // Close after last edge (of options if present, else of main edgeIds)
      const allEdgeIds = [
        ...block.edgeIds,
        ...(block.options?.flatMap((o) => o.edgeIds) ?? []),
      ];
      const lastEdge = allEdgeIds[allEdgeIds.length - 1];
      if (lastEdge && edgeIdSet.has(lastEdge)) {
        const events = afterEdge.get(lastEdge) ?? [];
        events.push({ type: 'close', block });
        afterEdge.set(lastEdge, events);
      }
    } else {
      // Simple blocks: loop, opt, break, rect
      const edgeIds = block.edgeIds;
      const firstEdge = edgeIds[0];
      const lastEdge = edgeIds[edgeIds.length - 1];
      if (firstEdge && edgeIdSet.has(firstEdge)) {
        const events = beforeEdge.get(firstEdge) ?? [];
        events.push({ type: 'open', block });
        beforeEdge.set(firstEdge, events);
      }
      if (lastEdge && edgeIdSet.has(lastEdge)) {
        const events = afterEdge.get(lastEdge) ?? [];
        events.push({ type: 'close', block });
        afterEdge.set(lastEdge, events);
      }
    }
  }

  // Track indent depth for nested blocks
  let depth = 1;
  const indent = () => '    '.repeat(depth);

  for (const edge of graph.edges) {
    for (const event of eventsBefore.get(edge.id) ?? []) {
      if (event.beforeBlockOpen) addSequenceEvent(event, indent());
    }
    // Emit block-open / branch events before this edge
    const befores = beforeEdge.get(edge.id);
    if (befores) {
      for (const ev of befores) {
        if (ev.type === 'open') {
          const b = ev.block;
          if (b.type === 'alt') {
            lines.push(`${indent()}alt ${b.label}`);
          } else if (b.type === 'par') {
            lines.push(`${indent()}par ${b.branches[0].label}`);
          } else if (b.type === 'critical') {
            lines.push(`${indent()}critical ${b.label}`);
          } else if (b.type === 'rect') {
            lines.push(`${indent()}rect ${b.color}`);
          } else if (b.type === 'loop' || b.type === 'opt' || b.type === 'break') {
            lines.push(`${indent()}${b.type} ${b.label}`);
          }
          depth++;
        } else if (ev.type === 'branch') {
          depth--;
          const b = ev.block;
          if (b.type === 'alt') {
            lines.push(`${indent()}else${ev.label ? ` ${ev.label}` : ''}`);
          } else if (b.type === 'par') {
            lines.push(`${indent()}and ${ev.label ?? ''}`);
          } else if (b.type === 'critical') {
            lines.push(`${indent()}option ${ev.label ?? ''}`);
          }
          depth++;
        }
      }
    }

    for (const event of eventsBefore.get(edge.id) ?? []) {
      if (!event.beforeBlockOpen) addSequenceEvent(event, indent());
    }

    const d = edge.data ?? { kind: 'message' as const };

    if (d.kind === 'activation') {
      lines.push(`${indent()}activate ${edge.sourceId}`);
    } else if (d.kind === 'deactivation') {
      lines.push(`${indent()}deactivate ${edge.sourceId}`);
    } else {
      // Message
      const stroke = d.stroke ?? 'solid';
      const arrowType = d.arrowType ?? 'filled';
      let arrow: string;
      const mode = edge.mode ?? (graph.mode !== 'directed' ? getEdgeMode(graph, edge) : d.bidirectional ? 'bidirectional' : getEdgeMode(graph, edge));
      if (mode === 'undirected') throw new Error('Mermaid sequence: undirected messages cannot be represented');
      if (mode === 'bidirectional') {
        arrow = stroke === 'dotted' ? '<<-->>' : '<<->>';
      } else {
        arrow = ARROW_MAP[stroke]?.[arrowType] ?? '->>';
      }
      if (d.centralTarget) {
        arrow += '()';
      }

      const label = edge.label ? `: ${escapeMermaidLabel(edge.label)}` : ':';
      lines.push(
        `${indent()}${edge.sourceId}${d.centralSource ? '()' : ''}${arrow}${edge.targetId}${label}`,
      );
    }

    for (const event of eventsAfter.get(edge.id) ?? []) addSequenceEvent(event, indent());

    // Emit block-close events after this edge
    const afters = afterEdge.get(edge.id);
    if (afters) {
      for (const _ev of afters) {
        depth--;
        lines.push(`${indent()}end`);
      }
    }
  }

  for (const node of graph.nodes) {
    if (node.data?.destroyed && !eventDestroys.has(node.id)) lines.push(`    destroy ${node.id}`);
  }
  return lines.join('\n');
}

/**
 * Bidirectional converter for Mermaid sequence diagram format.
 *
 * @example
 * const graph = mermaidSequenceConverter.from(`
 * sequenceDiagram
 *     Alice->>Bob: Hello
 * `);
 * const str = mermaidSequenceConverter.to(graph);
 */
export const mermaidSequenceConverter: GraphFormatConverter<
  string, SequenceNodeData, SequenceEdgeData, SequenceGraphData
> = createFormatConverter(toMermaidSequence, fromMermaidSequence);
