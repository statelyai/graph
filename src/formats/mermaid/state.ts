import type { Graph, GraphNode, GraphEdge, GraphFormatConverter } from '../../types';
import { createFormatConverter } from '../converter';
import {
  validateInput,
  prepareLines,
  getMermaidPreamble,
  type MermaidSourceData,
  escapeMermaidLabel,
  unescapeMermaidLabel,
  generateEdgeId,
  MERMAID_TO_DIRECTION,
  DIRECTION_TO_MERMAID,
} from './shared';

// --- Types ---

export interface StateNodeData {
  description?: string;
  stateType?: 'choice' | 'fork' | 'join' | 'parallel';
  notes?: Array<{
    position: 'left' | 'right';
    text: string;
    format?: 'inline' | 'block';
  }>;
  isStart?: boolean;
  isEnd?: boolean;
  classes?: string[];
  direction?: 'up' | 'down' | 'left' | 'right';
}

export interface StateEdgeData {}

export interface StateGraphData extends MermaidSourceData {
  diagramType: 'stateDiagram';
  classDefs?: Record<string, Record<string, string>>;
}

export type MermaidStateGraph = Graph<StateNodeData, StateEdgeData, StateGraphData>;
type StateNode = GraphNode<StateNodeData>;
type StateEdge = GraphEdge<StateEdgeData>;

/**
 * Whether a node is a parallel-region marker. Region nodes are generated with
 * the exact id `${parentId}_region_${integer}`, so a node only counts when its
 * id matches that structure for its *actual* parent and that parent is a
 * parallel state. User ids that merely contain `_region_` (e.g.
 * `foo_region_bar`) are ordinary states.
 */
function isParallelRegionNode(
  node: StateNode | undefined,
  nodesById: Map<string, StateNode>,
): boolean {
  if (!node || !node.parentId) return false;
  const parent = nodesById.get(node.parentId);
  if (parent?.data?.stateType !== 'parallel') return false;
  const prefix = `${node.parentId}_region_`;
  return (
    node.id.startsWith(prefix) && /^\d+$/.test(node.id.slice(prefix.length))
  );
}

// --- Parser ---

/** Whether text can name a state; anything else is a piece of an unfinished statement. */
function isStateId(text: string): boolean {
  return text === '[*]' || (text !== '[*' && /^[^\s:{}]+$/.test(text) && !text.includes('-->'));
}

/**
 * Parses a Mermaid state diagram string into a Graph.
 *
 * @example
 * const graph = fromMermaidState(`
 * stateDiagram-v2
 *     [*] --> Idle
 *     Idle --> Running : start
 *     Running --> [*]
 * `);
 */
export function fromMermaidState(input: string): MermaidStateGraph {
  validateInput(input, 'Mermaid state');
  const prepared = prepareLines(input);
  const { lines } = prepared;
  let source = prepared.source;

  const header = lines[0]?.trim();
  if (
    !header ||
    (!header.startsWith('stateDiagram-v2') && !header.startsWith('stateDiagram'))
  ) {
    throw new Error(
      'Mermaid state: expected "stateDiagram" or "stateDiagram-v2" header',
    );
  }

  const nodeMap = new Map<string, StateNode>();
  const edges: StateEdge[] = [];
  let edgeCounter = 0;
  let startCounter = 0;
  let endCounter = 0;

  let graphDirection: MermaidStateGraph['direction'] | undefined;
  let initialNodeId: string | null = null;
  const classDefs: Record<string, Record<string, string>> = {};
  const classAssignments: Record<string, string[]> = Object.create(null);

  // Parent stack for composite states
  const parentStack: (string | null)[] = [null];
  // Depths at which a block opened whose first line could not be read. Its
  // states stay in the enclosing block, and its `}` closes nothing else.
  const unreadBlocks: number[] = [];

  function addUnknownStatement(line: string): void {
    if (line.endsWith('{')) unreadBlocks.push(parentStack.length);
    ((source ??= {}).unknownStatements ??= []).push(line);
  }

  // Track parallel region counters per composite parent
  const regionCounters = new Map<string, number>();

  function ensureNode(id: string): StateNode {
    const parentId = parentStack[parentStack.length - 1];
    const existing = nodeMap.get(id);
    if (existing) {
      if (parentId && existing.parentId === null && existing.id !== parentId) {
        existing.parentId = parentId;
      }
      return existing;
    }

    nodeMap.set(id, {
      type: 'node',
      id,
      parentId,
      initialNodeId: null,
      label: id, // stateId IS the label
      data: {},
    });
    return nodeMap.get(id)!;
  }

  // Resolve [*] to a start or end pseudo-node depending on position
  function resolveStarNode(position: 'source' | 'target'): string {
    if (position === 'source') {
      const id = `[*]_start_${startCounter++}`;
      const node = ensureNode(id);
      node.label = '[*]';
      node.data.isStart = true;
      (node as any).shape = 'start';
      return id;
    } else {
      const id = `[*]_end_${endCounter++}`;
      const node = ensureNode(id);
      node.label = '[*]';
      node.data.isEnd = true;
      (node as any).shape = 'end';
      return id;
    }
  }

  const lastNoteEnd = lines.findLastIndex((line) => /^\s*end\s+note$/i.test(line));
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    // direction
    const dirMatch = line.match(/^direction\s+(TD|TB|BT|LR|RL)\s*$/);
    if (dirMatch) {
      const dir = MERMAID_TO_DIRECTION[dirMatch[1]];
      const currentParent = parentStack[parentStack.length - 1];
      if (currentParent) {
        // Inside composite state — store on the parent node
        const parentNode = nodeMap.get(currentParent);
        if (parentNode) parentNode.data.direction = dir;
      } else {
        // Top-level
        graphDirection = dir;
      }
      continue;
    }

    // Composite state: state stateId {
    const compositeMatch = line.match(/^state\s+([^\s{}":]+)\s*\{$/);
    if (compositeMatch) {
      const stateId = compositeMatch[1];
      ensureNode(stateId);
      parentStack.push(stateId);
      continue;
    }

    // Composite state with description: state "description" as stateId {
    const compositeStateAsMatch = line.match(
      /^state\s+"([^"]+)"\s+as\s+(\S+)\s*\{\s*$/,
    );
    if (compositeStateAsMatch) {
      const description = unescapeMermaidLabel(compositeStateAsMatch[1]);
      const stateId = compositeStateAsMatch[2];
      const node = ensureNode(stateId);
      node.data.description = description;
      node.label = description;
      parentStack.push(stateId);
      continue;
    }

    // The editor emits quoted aliases with the stereotype on the same line.
    const aliasedStereotypeMatch = line.match(
      /^state\s+"([^"]+)"\s+as\s+(\S+)\s+<<(choice|fork|join)>>\s*$/,
    );
    if (aliasedStereotypeMatch) {
      const [, description, stateId, stateType] = aliasedStereotypeMatch;
      const node = ensureNode(stateId);
      node.data.description = unescapeMermaidLabel(description);
      node.label = node.data.description;
      node.data.stateType = stateType as 'choice' | 'fork' | 'join';
      (node as any).shape = stateType;
      continue;
    }

    // State with stereotype: state stateId <<choice>>
    const stereotypeMatch = line.match(
      /^state\s+(\S+)\s+<<(choice|fork|join)>>\s*$/,
    );
    if (stereotypeMatch) {
      const stateId = stereotypeMatch[1];
      const stateType = stereotypeMatch[2] as 'choice' | 'fork' | 'join';
      const node = ensureNode(stateId);
      node.data.stateType = stateType;
      (node as any).shape = stateType;
      continue;
    }

    // State with description: state "description" as stateId
    const stateAsMatch = line.match(/^state\s+"([^"]+)"\s+as\s+(\S+)\s*$/);
    if (stateAsMatch) {
      const description = unescapeMermaidLabel(stateAsMatch[1]);
      const stateId = stateAsMatch[2];
      const node = ensureNode(stateId);
      node.data.description = description;
      node.label = description;
      continue;
    }

    // End of composite state
    if (line === '}' || line === 'end') {
      if (unreadBlocks.at(-1) === parentStack.length) {
        unreadBlocks.pop();
        continue;
      }
      if (parentStack.length > 1) {
        // If we're inside a region, pop the region first
        const top = parentStack[parentStack.length - 1];
        if (top && isParallelRegionNode(nodeMap.get(top), nodeMap)) {
          parentStack.pop();
        }
        parentStack.pop();
      }
      continue;
    }

    // Concurrent region separator: -- or ---
    if (/^-{2,}$/.test(line)) {
      const compositeParent = (() => {
        // Find the composite parent (skip region nodes)
        for (let s = parentStack.length - 1; s >= 0; s--) {
          const id = parentStack[s];
          if (id && !isParallelRegionNode(nodeMap.get(id), nodeMap)) return id;
        }
        return null;
      })();

      if (compositeParent) {
        const parentNode = nodeMap.get(compositeParent)!;
        parentNode.data.stateType = 'parallel';

        const regionIndex = regionCounters.get(compositeParent) ?? 0;

        if (regionIndex === 0) {
          // First `--`: retroactively create region_0 and reparent existing children
          const region0Id = `${compositeParent}_region_0`;
          const region0: StateNode = {
            type: 'node',
            id: region0Id,
            parentId: compositeParent,
            initialNodeId: null,
            label: region0Id,
            data: {},
          };
          nodeMap.set(region0Id, region0);

          // Reparent all existing children of compositeParent to region_0
          for (const node of nodeMap.values()) {
            if (node.parentId === compositeParent && node.id !== region0Id) {
              node.parentId = region0Id;
            }
          }

          // Pop the composite parent from stack, push region_1
          // (region_0 is already closed by the separator)
          const region1Id = `${compositeParent}_region_1`;
          const region1: StateNode = {
            type: 'node',
            id: region1Id,
            parentId: compositeParent,
            initialNodeId: null,
            label: region1Id,
            data: {},
          };
          nodeMap.set(region1Id, region1);

          // If top of stack is compositeParent, replace with region1
          if (parentStack[parentStack.length - 1] === compositeParent) {
            parentStack.push(region1Id);
          }

          regionCounters.set(compositeParent, 2);
        } else {
          // Subsequent `--`: pop current region, create next
          const top = parentStack[parentStack.length - 1];
          if (top && isParallelRegionNode(nodeMap.get(top), nodeMap)) {
            parentStack.pop();
          }

          const nextRegionId = `${compositeParent}_region_${regionIndex}`;
          const nextRegion: StateNode = {
            type: 'node',
            id: nextRegionId,
            parentId: compositeParent,
            initialNodeId: null,
            label: nextRegionId,
            data: {},
          };
          nodeMap.set(nextRegionId, nextRegion);
          parentStack.push(nextRegionId);

          regionCounters.set(compositeParent, regionIndex + 1);
        }
      }
      continue;
    }

    // Note — position + text + format all preserved for round-trip.
    const noteMatch = line.match(
      /^note\s+(left|right)\s+of\s+([^\s:]+)\s*(?::\s*(.*))?$/i,
    );
    // Without text or an `end note`, the rest of the diagram is not its text.
    const isNote = noteMatch?.[3]?.trim() || i < lastNoteEnd;
    if (noteMatch && isNote) {
      const position = noteMatch[1].toLowerCase() as 'left' | 'right';
      const stateId = noteMatch[2];
      const inlineText = noteMatch[3]?.trim();
      const text =
        inlineText && inlineText.length > 0
          ? inlineText
          : (() => {
              const content: string[] = [];
              while (i + 1 < lines.length) {
                i++;
                const noteLine = lines[i].trim();
                if (/^end\s+note$/i.test(noteLine)) {
                  break;
                }
                content.push(noteLine);
              }
              return content.join('\n').trim();
            })();
      const node = ensureNode(stateId);
      if (!node.data.notes) node.data.notes = [];
      node.data.notes.push({
        position,
        text: unescapeMermaidLabel(text),
        format: inlineText && inlineText.length > 0 ? 'inline' : 'block',
      });
      continue;
    }

    // Transition: A --> B or A --> B : label or [*] --> A or A:::cls --> B
    const transMatch = line.match(
      /^(\S+?)(?::::([\w]+))?\s*-->\s*(\S+?)(?::::([\w]+))?\s*(?::(?!:)\s*(.*))?$/,
    );
    if (transMatch && isStateId(transMatch[1]) && isStateId(transMatch[3])) {
      let sourceId = transMatch[1];
      const sourceClass = transMatch[2];
      let targetId = transMatch[3];
      const targetClass = transMatch[4];
      const label = transMatch[5]?.trim() ?? '';

      // Handle [*]
      const isTopLevelStart =
        sourceId === '[*]' && parentStack[parentStack.length - 1] === null;
      if (sourceId === '[*]') {
        sourceId = resolveStarNode('source');
      } else {
        ensureNode(sourceId);
        if (sourceClass) {
          if (!classAssignments[sourceId]) classAssignments[sourceId] = [];
          classAssignments[sourceId].push(sourceClass);
        }
      }

      if (targetId === '[*]') {
        targetId = resolveStarNode('target');
      } else {
        ensureNode(targetId);
        if (targetClass) {
          if (!classAssignments[targetId]) classAssignments[targetId] = [];
          classAssignments[targetId].push(targetClass);
        }
        if (isTopLevelStart && initialNodeId === null) {
          initialNodeId = targetId;
        }
      }

      const edgeId = generateEdgeId(sourceId, targetId, edgeCounter++);
      edges.push({
        type: 'edge',
        id: edgeId,
        sourceId,
        targetId,
        label: label ? unescapeMermaidLabel(label) : '',
        data: {},
      });
      continue;
    }

    // Simple state with description: stateId : description
    // Use [^:] after first colon to avoid matching ::: syntax
    const descMatch = line.match(/^([a-zA-Z_][\w]*)\s*:\s*([^:].*)$/);
    if (descMatch) {
      const stateId = descMatch[1];
      const description = descMatch[2].trim();
      const node = ensureNode(stateId);
      node.data.description = description;
      continue;
    }

    // classDef: classDef className fill:#f00,stroke:#333
    const classDefMatch = line.match(/^classDef\s+(\S+)\s+(.+)$/);
    if (classDefMatch) {
      const className = classDefMatch[1];
      const propsStr = classDefMatch[2];
      const props: Record<string, string> = {};
      for (const pair of propsStr.split(',')) {
        const [k, v] = pair.split(':').map((s) => s.trim());
        if (k && v) props[k] = v;
      }
      classDefs[className] = props;
      continue;
    }

    // class assignment: class s1,s2 className
    const classAssignMatch = line.match(/^class\s+(.+)\s+(\S+)\s*$/);
    if (classAssignMatch) {
      const nodeIds = classAssignMatch[1].split(',').map((s) => s.trim());
      const className = classAssignMatch[2];
      for (const nid of nodeIds) {
        if (!classAssignments[nid]) classAssignments[nid] = [];
        classAssignments[nid].push(className);
      }
      continue;
    }

    // Bare state name (with optional :::className)
    const bareMatch = line.match(/^([\p{L}\p{M}\p{N}_][\p{L}\p{M}\p{N}_.-]*)(?::::([\w]+))?$/u);
    if (bareMatch && line !== 'state') {
      const node = ensureNode(bareMatch[1]);
      if (bareMatch[2]) {
        if (!classAssignments[node.id]) classAssignments[node.id] = [];
        classAssignments[node.id].push(bareMatch[2]);
      }
      continue;
    }
    addUnknownStatement(line);
  }

  // Apply class assignments to node data
  for (const [nodeId, classes] of Object.entries(classAssignments)) {
    const node = nodeMap.get(nodeId);
    if (node) {
      node.data.classes = classes;
      for (const cls of classes) {
        const def = classDefs[cls];
        if (def) {
          if (def.fill) (node as any).color = def.fill;
          const style: Record<string, string | number> = {};
          for (const [k, v] of Object.entries(def)) {
            style[k] = v;
          }
          if (Object.keys(style).length > 0) {
            (node as any).style = { ...((node as any).style ?? {}), ...style };
          }
        }
      }
    }
  }

  return {
    id: '',
    mode: 'directed',
    initialNodeId,
    nodes: Array.from(nodeMap.values()),
    edges,
    data: {
      diagramType: 'stateDiagram',
      ...(source && { source }),
      ...(Object.keys(classDefs).length > 0 && { classDefs }),
    },
    direction: graphDirection,
  };
}

// --- Serializer ---

/**
 * Converts a state diagram Graph to a Mermaid state diagram string.
 *
 * @example
 * const mermaid = toMermaidState(graph);
 * // "stateDiagram-v2\n    [*] --> Idle\n    ..."
 */
export function toMermaidState(graph: MermaidStateGraph): string {
  const lines: string[] = [...getMermaidPreamble(graph.data ?? {}), 'stateDiagram-v2'];

  // Top-level direction
  if (graph.direction) {
    const mDir = DIRECTION_TO_MERMAID[graph.direction];
    if (mDir) lines.push(`    direction ${mDir}`);
  }

  const nodesById = new Map<string, StateNode>(
    graph.nodes.map((node) => [node.id, node]),
  );

  // Build children map
  const childrenMap = new Map<string | null, StateNode[]>();
  for (const node of graph.nodes) {
    const pid = node.parentId ?? null;
    if (!childrenMap.has(pid)) childrenMap.set(pid, []);
    childrenMap.get(pid)!.push(node);
  }

  const isParent = new Set<string>();
  for (const node of graph.nodes) {
    if (childrenMap.has(node.id)) isParent.add(node.id);
  }

  // Nodes that an edge written in their own block mentions. An edge in an outer
  // block does not say where the state belongs, so other nodes are declared.
  const referencedByEdge = new Set<string>();
  if (graph.initialNodeId && !nodesById.get(graph.initialNodeId)?.parentId) {
    referencedByEdge.add(graph.initialNodeId);
  }

  const acyclic = new Set<string>();
  const topLevelSources = new Set<string>();
  const edgesByScope = new Map<string | null, StateEdge[]>();
  for (const { id } of graph.nodes) {
    const visited = new Set<string>();
    for (let at = nodesById.get(id); at?.parentId; at = nodesById.get(at.parentId)) {
      if (acyclic.has(at.id)) break;
      if (visited.has(at.id)) throw new Error('Mermaid state: cyclic hierarchy cannot be emitted');
      visited.add(at.id);
    }
    for (const visitedId of visited) acyclic.add(visitedId);
  }
  // An edge to the end of a block has to stay in it. So if an edge of the same
  // state leaves the block before that, it is written before the block, as are
  // the edges ahead of it. Mermaid cannot keep the place of an edge that leaves
  // between two ends.
  const leaving = new Map<string, StateEdge>();
  const lastEarlyEdges = new Map<string, StateEdge>();
  for (const edge of graph.edges) {
    const scope = nodesById.get(edge.sourceId)?.parentId ?? null;
    const target = nodesById.get(edge.targetId);
    if (scope === null) continue;
    if (!target?.data?.isEnd) {
      if ((target?.parentId ?? null) !== scope) leaving.set(edge.sourceId, edge);
    } else if (target.parentId === scope) {
      const leavingEdge = leaving.get(edge.sourceId);
      if (leavingEdge) lastEarlyEdges.set(edge.sourceId, leavingEdge);
    }
  }
  const earlyEdges: StateEdge[] = [];
  for (const edge of graph.edges) {
    const source = nodesById.get(edge.sourceId);
    const target = nodesById.get(edge.targetId);
    const lastEarlyEdge = lastEarlyEdges.get(edge.sourceId);
    if (lastEarlyEdge && !target?.data?.isEnd) {
      earlyEdges.push(edge);
      if (edge === lastEarlyEdge) lastEarlyEdges.delete(edge.sourceId);
      continue;
    }
    const sourceScope = source?.parentId ?? null;
    const targetScope = target?.parentId ?? null;
    // Mermaid draws a state in the last block that mentions it, except for the
    // top level. So an edge between blocks is written there, unless it has a
    // `[*]`, which means the start or end of the block it is written in.
    const scope = source?.data?.isStart
      ? sourceScope
      : target?.data?.isEnd
        ? targetScope
        : sourceScope === targetScope && !topLevelSources.has(edge.sourceId)
          ? sourceScope
          : null;
    // Top-level edges come last, so later edges of the same state follow them
    // there. The order decides which of several guarded transitions is taken.
    if (scope === null) topLevelSources.add(edge.sourceId);
    const entries = edgesByScope.get(scope) ?? [];
    entries.push(edge);
    edgesByScope.set(scope, entries);
    if (sourceScope === scope) referencedByEdge.add(edge.sourceId);
    if (targetScope === scope) referencedByEdge.add(edge.targetId);
  }
  // Description is authoritative; a distinct label falls back to the
  // description form so it is not dropped on emit.
  const getDescription = (node: StateNode) =>
    node.data?.description ??
    (node.label && node.label !== node.id ? node.label : undefined);

  // Without a start, the first state is where the block starts. So its states
  // are declared if its edges mention them in another order.
  for (const [parentId, nodes] of childrenMap) {
    const children = nodes.filter(
      (node) => !node.data?.isEnd && !isParallelRegionNode(node, nodesById),
    );
    if (
      children.some((node) => node.data?.isStart) ||
      (parentId === null && graph.initialNodeId)
    ) {
      continue;
    }
    const mentioned = new Set<string>();
    for (const node of children) {
      const isDeclared =
        isParent.has(node.id) ||
        getDescription(node) ||
        (node.data?.stateType && node.data.stateType !== 'parallel');
      if (isDeclared || !referencedByEdge.has(node.id)) mentioned.add(node.id);
    }
    for (const edge of edgesByScope.get(parentId) ?? []) {
      mentioned.add(edge.sourceId).add(edge.targetId);
    }
    const ids = new Set(children.map((node) => node.id));
    const order = [...mentioned].filter((id) => ids.has(id));
    if (children.some((node, index) => node.id !== order[index])) {
      for (const { id } of children) referencedByEdge.delete(id);
    }
  }
  function writeEdges(edges: StateEdge[] = [], indent: string) {
    for (const edge of edges) {
      const sourceNode = nodesById.get(edge.sourceId);
      const targetNode = nodesById.get(edge.targetId);
      const sourceId = sourceNode?.data?.isStart ? '[*]' : edge.sourceId;
      const targetId = targetNode?.data?.isEnd ? '[*]' : edge.targetId;
      const label = edge.label ? ` : ${escapeMermaidLabel(edge.label)}` : '';
      lines.push(`${indent}${sourceId} --> ${targetId}${label}`);
    }
  }

  function writeNodes(parentId: string | null, indent: string) {
    const children = childrenMap.get(parentId) ?? [];
    for (const node of children) {
      // Skip start/end pseudo-nodes (emitted inline in transitions)
      if (node.data?.isStart || node.data?.isEnd) continue;

      // Skip region nodes (emitted by their parallel parent)
      if (isParallelRegionNode(node, nodesById)) continue;

      const description = getDescription(node);

      let declared = false;
      if (node.data?.stateType && node.data.stateType !== 'parallel') {
        lines.push(`${indent}state ${node.id} <<${node.data.stateType}>>`);
        declared = true;
      }

      if (isParent.has(node.id)) {
        const stateDecl = description
          ? `state "${escapeMermaidLabel(description)}" as ${node.id} {`
          : `state ${node.id} {`;
        lines.push(`${indent}${stateDecl}`);
        if (node.data?.direction) {
          const mDir = DIRECTION_TO_MERMAID[node.data.direction];
          if (mDir) lines.push(`${indent}    direction ${mDir}`);
        }
        if (node.data?.stateType === 'parallel') {
          // Emit region children separated by --
          const regions = (childrenMap.get(node.id) ?? []).filter((r) =>
            isParallelRegionNode(r, nodesById),
          );
          for (let ri = 0; ri < regions.length; ri++) {
            if (ri > 0) lines.push(`${indent}    --`);
            writeNodes(regions[ri].id, indent + '    ');
          }
        } else {
          writeNodes(node.id, indent + '    ');
        }
        lines.push(`${indent}}`);
        declared = true;
      } else if (description || node.id === 'state') {
        lines.push(
          `${indent}state "${escapeMermaidLabel(description ?? node.id)}" as ${node.id}`,
        );
        declared = true;
      }

      // Isolated plain states would otherwise never appear in the output
      if (!declared && !referencedByEdge.has(node.id)) {
        lines.push(`${indent}${node.id}`);
      }
    }
    if (parentId !== null) {
      writeEdges(edgesByScope.get(parentId), indent);
      writeNotes(parentId, indent);
    }
  }

  // Mermaid 11 cannot draw a note on a state that is only mentioned after it.
  function writeNotes(parentId: string | null, indent: string) {
    for (const node of childrenMap.get(parentId) ?? []) {
      if (node.data?.notes) {
        for (const note of node.data.notes) {
          if (note.format === 'block' || /[\n:]/.test(note.text)) {
            lines.push(`${indent}note ${note.position} of ${node.id}`);
            for (const noteLine of note.text.split('\n')) {
              lines.push(`${indent}    ${escapeMermaidLabel(noteLine)}`);
            }
            lines.push(`${indent}end note`);
          } else {
            lines.push(
              `${indent}note ${note.position} of ${node.id} : ${escapeMermaidLabel(note.text)}`,
            );
          }
        }
      }
    }
  }

  // The first mention of a state decides its shape, and its place among others.
  for (const node of earlyEdges.length > 0 ? graph.nodes : []) {
    const { isStart, isEnd, stateType } = node.data ?? {};
    if (isStart || isEnd || isParallelRegionNode(node, nodesById)) continue;
    lines.push(
      stateType && stateType !== 'parallel'
        ? `    state ${node.id} <<${stateType}>>`
        : `    ${node.id}`,
    );
  }
  writeEdges(earlyEdges, '    ');
  writeNodes(null, '    ');

  // Synthesize a top-level initial transition from graph.initialNodeId,
  // unless a top-level start pseudo-node already emits one via its edges
  const hasTopLevelStart = graph.nodes.some(
    (n) => n.data?.isStart && (n.parentId ?? null) === null,
  );
  if (graph.initialNodeId && !hasTopLevelStart) {
    lines.push(`    [*] --> ${graph.initialNodeId}`);
  }

  // Root transitions stay outside composite declarations.
  writeEdges(edgesByScope.get(null), '    ');
  writeNotes(null, '    ');

  // Emit classDefs
  const gd = graph.data;
  if (gd?.classDefs) {
    for (const [name, props] of Object.entries(gd.classDefs)) {
      const propsStr = Object.entries(props)
        .map(([k, v]) => `${k}:${v}`)
        .join(',');
      lines.push(`    classDef ${name} ${propsStr}`);
    }
  }

  // Emit class assignments
  const classMap = new Map<string, string[]>();
  for (const node of graph.nodes) {
    if (node.data?.classes?.length) {
      for (const cls of node.data.classes) {
        if (!classMap.has(cls)) classMap.set(cls, []);
        classMap.get(cls)!.push(node.id);
      }
    }
  }
  for (const [cls, nodeIds] of classMap) {
    lines.push(`    class ${nodeIds.join(',')} ${cls}`);
  }

  return lines.join('\n');
}

/**
 * Bidirectional converter for Mermaid state diagram format.
 *
 * @example
 * const graph = mermaidStateConverter.from(`
 * stateDiagram-v2
 *     [*] --> Active
 * `);
 * const str = mermaidStateConverter.to(graph);
 */
export const mermaidStateConverter: GraphFormatConverter<
  string, StateNodeData, StateEdgeData, StateGraphData
> = createFormatConverter(toMermaidState, fromMermaidState);
