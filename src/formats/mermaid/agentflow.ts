import type { Graph, GraphNode, GraphEdge, GraphFormatConverter } from '../../types';
import { getEdgeMode } from '../../mode';
import { createFormatConverter } from '../converter';
import { escapeMermaidId, unescapeMermaidId, generateEdgeId, getMermaidPreamble, escapeMermaidLabel, MERMAID_TO_DIRECTION, DIRECTION_TO_MERMAID, type MermaidSourceData } from './shared';
import { getMermaidProfile, getMermaidProfileGraph, getMermaidProfileOrderedNodes, getMermaidProfileText, toMermaidProfileText } from './profile-shared';

/** Agentflow vertex kinds, plus `flow` for `flow … end` containers. */
export type AgentflowNodeKind = 'flow' | 'task' | 'tool' | 'input' | 'decision' | 'refdoc' | 'action' | 'connector';
export interface AgentflowNodeData {
  kind: AgentflowNodeKind;
  /** Declared in a `global … end` block (belongs to no flow). */
  global?: true;
}
/** `-->` sequence, `--x` failure, `-.-` reference. */
export interface AgentflowEdgeData { semantic: 'sequence' | 'failure' | 'reference' }
export interface AgentflowGraphData extends MermaidSourceData { diagramType: 'agentflow' }
export type MermaidAgentflowGraph = Graph<AgentflowNodeData, AgentflowEdgeData, AgentflowGraphData>;

const ID = '[A-Za-z0-9_]+';
const RESERVED = new Set(['end', 'flow', 'global', 'connector', 'connectors', 'direction', 'subgraph', 'graph', 'flowchart', 'agentflow', 'style', 'class', 'classDef', 'click', 'linkStyle', 'call', 'default']);
/** Bracket shapes, longest opener first, and the kind each draws. */
const SHAPES: Array<[string, string, Exclude<AgentflowNodeKind, 'flow' | 'connector'>]> = [
  ['[[', ']]', 'tool'], ['{{', '}}', 'action'], ['[/', '/]', 'input'], ['[', ']', 'task'], ['(', ')', 'task'], ['{', '}', 'decision'],
];
/** `@{ shape }` names (after Mermaid's aliases) and the kind each draws. */
const DATA_SHAPES: Record<string, Exclude<AgentflowNodeKind, 'flow' | 'connector'>> = {
  task: 'task', roundedRect: 'task', rect: 'task', round: 'task', tool: 'tool', subroutine: 'tool', subprocess: 'tool', subproc: 'tool', 'framed-rectangle': 'tool',
  input: 'input', 'lean-right': 'input', lean_right: 'input', decision: 'decision', diamond: 'decision', refdoc: 'refdoc', 'lin-doc': 'refdoc', 'lined-document': 'refdoc',
  action: 'action', hexagon: 'action', hex: 'action',
};
const OPERATORS: Record<string, AgentflowEdgeData['semantic']> = { '-->': 'sequence', '--x': 'failure', '-.-': 'reference' };
const LINK = /^\s*(-->|--x|-\.-)(?:\|([^|]*)\|)?\s*/;

interface Vertex { id: string; kind?: AgentflowNodeKind; label?: string }

function getVertex(text: string): Vertex {
  const match = text.match(new RegExp(`^(${ID})([\\s\\S]*)$`));
  if (!match) throw new Error(`Mermaid Agentflow: unsupported vertex ${text}`);
  const id = unescapeMermaidId(match[1]); const rest = match[2].trim();
  if (!rest) return { id };
  const data = rest.match(/^@\{([\s\S]*)\}$/);
  if (data) {
    const fields: Record<string, string> = {};
    for (const part of data[1].split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)) {
      const field = part.match(/^\s*(shape|label)\s*:\s*("[^"\n]*"|[^"\n]*?)\s*$/);
      if (!field) throw new Error(`Mermaid Agentflow: unsupported vertex data ${part.trim()}`);
      fields[field[1]] = field[2].replace(/^"([\s\S]*)"$/, '$1');
    }
    const kind = fields.shape === undefined ? 'task' : DATA_SHAPES[fields.shape];
    if (!kind) throw new Error(`Mermaid Agentflow: unsupported shape ${fields.shape}`);
    return { id, kind, ...(fields.label !== undefined && { label: getMermaidProfileText(`"${fields.label}"`) }) };
  }
  // Shapes agentflow removed (circle, stadium, cylinder, …) draw as tasks with a warning: reject them.
  if (/^(?:\(\(|\(\[|\[\(|>|\[\\)/.test(rest)) throw new Error(`Mermaid Agentflow: unsupported shape ${text}`);
  for (const [open, close, kind] of SHAPES) {
    if (rest.startsWith(open) && rest.endsWith(close) && rest.length >= open.length + close.length) {
      return { id, kind, label: getMermaidProfileText(rest.slice(open.length, rest.length - close.length)) };
    }
  }
  throw new Error(`Mermaid Agentflow: unsupported vertex ${text}`);
}

/** Splits `A --> B -->|x| C` into vertices and links, outside brackets and quotes. */
function getChain(line: string): { vertices: string[]; links: Array<{ operator: string; label?: string }> } | undefined {
  const vertices: string[] = []; const links: Array<{ operator: string; label?: string }> = [];
  let depth = 0; let quote = false; let start = 0;
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    if (char === '"') quote = !quote;
    if (quote) continue;
    if ('[({'.includes(char)) depth++;
    if (')]}'.includes(char)) depth--;
    if (depth !== 0 || !/\s/.test(char)) continue;
    const link = line.slice(index).match(LINK);
    if (!link) continue;
    vertices.push(line.slice(start, index).trim());
    links.push({ operator: link[1], ...(link[2] !== undefined && { label: getMermaidProfileText(link[2]) }) });
    index += link[0].length - 1; start = index + 1;
  }
  if (!links.length) return undefined;
  vertices.push(line.slice(start).trim());
  return { vertices, links };
}

/**
 * Parses Mermaid 13's `agentflow` diagram: task/tool/input/decision/refdoc/action
 * vertices, `connector`s, `flow … end` containers (as parent nodes), `global … end`
 * blocks and `-->` / `--x` / `-.-` links. Unsupported statements reject.
 */
export function fromMermaidAgentflow(input: string): MermaidAgentflowGraph {
  const { lines, source } = getMermaidProfile(input, /^agentflow(?:-beta)?(?:\s+(?:TB|TD|BT|LR|RL))?$/, 'Agentflow');
  const header = lines[0].trim().split(/\s+/);
  let direction = header[1] ? MERMAID_TO_DIRECTION[header[1]] : undefined;
  const nodes = new Map<string, GraphNode<AgentflowNodeData>>(); const edges: GraphEdge<AgentflowEdgeData>[] = [];
  const stack: Array<{ kind: 'flow' | 'global'; id?: string }> = [];
  const getParent = () => { for (let index = stack.length - 1; index >= 0; index--) if (stack[index].kind === 'flow') return stack[index].id!; return null; };
  const getNode = (vertex: Vertex) => {
    if (RESERVED.has(vertex.id)) throw new Error(`Mermaid Agentflow: reserved id ${vertex.id}`);
    let node = nodes.get(vertex.id);
    if (!node) {
      node = { type: 'node', id: vertex.id, parentId: null, initialNodeId: null, label: null, data: { kind: 'task' } };
      nodes.set(vertex.id, node);
    }
    if (node.data.kind === 'flow' || node.data.kind === 'connector') {
      if (vertex.kind || vertex.label !== undefined) throw new Error(`Mermaid Agentflow: ${node.data.kind} ${vertex.id} cannot take a shape`);
      return node;
    }
    // Like Mermaid: any mention inside a global block makes the vertex global (and
    // flowless); otherwise the first flow that mentions it owns it, wherever it
    // was mentioned first.
    if (stack.some((entry) => entry.kind === 'global')) { node.data.global = true; node.parentId = null; }
    else if (!node.data.global && node.parentId === null) node.parentId = getParent();
    if (vertex.kind) node.data.kind = vertex.kind;
    if (vertex.label !== undefined) node.label = vertex.label;
    return node;
  };
  for (const text of lines.slice(1)) {
    const line = text.trim();
    if (line === 'end') { if (!stack.pop()) throw new Error('Mermaid Agentflow: unmatched end'); continue; }
    if (line === 'global') { stack.push({ kind: 'global' }); continue; }
    const flow = line.match(new RegExp(`^flow\\s+(${ID})(?:\\s*\\[([^\\]\\n]*)\\])?$`));
    if (flow) {
      const id = unescapeMermaidId(flow[1]);
      if (RESERVED.has(id) || nodes.has(id)) throw new Error(`Mermaid Agentflow: flow ${id} reuses an id`);
      nodes.set(id, { type: 'node', id, parentId: getParent(), initialNodeId: null, label: flow[2] === undefined ? null : getMermaidProfileText(flow[2]), data: { kind: 'flow' } });
      stack.push({ kind: 'flow', id }); continue;
    }
    const connector = line.match(new RegExp(`^connector\\s+(${ID})$`));
    if (connector) {
      const id = unescapeMermaidId(connector[1]);
      if (RESERVED.has(id) || nodes.has(id)) throw new Error(`Mermaid Agentflow: connector ${id} reuses an id`);
      nodes.set(id, { type: 'node', id, parentId: getParent(), initialNodeId: null, label: null, data: { kind: 'connector', ...(stack.some((entry) => entry.kind === 'global') && { global: true as const }) } }); continue;
    }
    const dir = line.match(/^direction\s+(TB|TD|BT|LR|RL)$/);
    if (dir && !stack.length) { direction = MERMAID_TO_DIRECTION[dir[1]]; continue; }
    const chain = getChain(line);
    if (chain) {
      const ends = chain.vertices.map((vertex) => getNode(getVertex(vertex)));
      chain.links.forEach((link, index) => {
        const sourceId = ends[index].id; const targetId = ends[index + 1].id; const semantic = OPERATORS[link.operator];
        edges.push({ type: 'edge', id: generateEdgeId(sourceId, targetId, edges.length), sourceId, targetId, label: link.label ?? null, mode: semantic === 'reference' ? 'undirected' : 'directed', data: { semantic } });
      });
      continue;
    }
    if (/^[A-Za-z0-9_]/.test(line) && !/^(?:style|class|classDef|click|linkStyle|call|accTitle|accDescr|direction)\b/.test(line)) { getNode(getVertex(line)); continue; }
    throw new Error(`Mermaid Agentflow: unsupported statement ${line}`);
  }
  if (stack.length) throw new Error('Mermaid Agentflow: unclosed flow or global block');
  for (const node of nodes.values()) if (node.data.kind !== 'flow' && node.data.kind !== 'connector' && node.label === null && node.data.kind !== 'task') node.label = node.id;
  const graph = getMermaidProfileGraph([...nodes.values()], edges, { diagramType: 'agentflow' as const, ...(source && { source }) });
  return direction ? { ...graph, direction } : graph;
}

function toVertex(node: GraphNode<AgentflowNodeData>): string {
  const id = escapeMermaidId(node.id);
  const kind = node.data?.kind ?? 'task';
  if (kind === 'task' && node.label == null) return id;
  const label = node.label ?? node.id;
  switch (kind) {
    case 'task': return `${id}[${toMermaidProfileText(label)}]`;
    case 'tool': return `${id}[[${toMermaidProfileText(label)}]]`;
    case 'input': return `${id}[/${toMermaidProfileText(label).replace(/\//g, '#47;')}/]`;
    case 'decision': return `${id}{${toMermaidProfileText(label)}}`;
    case 'action': return `${id}{{${toMermaidProfileText(label)}}}`;
    case 'refdoc': return `${id}@{ shape: refdoc, label: "${escapeMermaidLabel(label)}" }`;
    default: throw new Error(`Mermaid Agentflow: invalid node kind ${String(kind)}`);
  }
}

/** Writes an agentflow graph as Mermaid 13 `agentflow` text. */
export function toMermaidAgentflow(graph: MermaidAgentflowGraph): string {
  const direction = graph.direction ? DIRECTION_TO_MERMAID[graph.direction] : undefined;
  const lines = [...getMermaidPreamble(graph.data ?? {}), `agentflow${direction ? ` ${direction}` : ''}`];
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  for (const node of graph.nodes) {
    if (RESERVED.has(node.id)) throw new Error(`Mermaid Agentflow: reserved id ${node.id}`);
    if (node.ports?.length) throw new Error('Mermaid Agentflow: ports are unsupported');
    if (node.parentId != null && byId.get(node.parentId)?.data?.kind !== 'flow') throw new Error('Mermaid Agentflow: only flows can contain nodes');
    if (node.data?.global && (node.parentId != null || node.data.kind === 'flow')) throw new Error('Mermaid Agentflow: global vertices belong to no flow');
    if (node.data?.kind === 'connector' && node.label != null && node.label !== node.id) throw new Error('Mermaid Agentflow: connectors are labeled by their id');
    if (node.label === '') throw new Error('Mermaid Agentflow: native empty labels are unsupported');
  }
  const ordered = getMermaidProfileOrderedNodes(graph.nodes.filter((node) => !node.data?.global));
  const open: string[] = [];
  const close = (parentId: string | null) => { while (open.length && open[open.length - 1] !== parentId) { open.pop(); lines.push(`${'    '.repeat(open.length + 1)}end`); } };
  for (const node of ordered) {
    close(node.parentId ?? null);
    const indent = '    '.repeat(open.length + 1);
    if (node.data?.kind === 'flow') {
      lines.push(`${indent}flow ${escapeMermaidId(node.id)}${node.label != null ? `[${toMermaidProfileText(node.label)}]` : ''}`);
      open.push(node.id);
    } else if (node.data?.kind === 'connector') lines.push(`${indent}connector ${escapeMermaidId(node.id)}`);
    else lines.push(`${indent}${toVertex(node)}`);
  }
  close(null);
  const globals = graph.nodes.filter((node) => node.data?.global);
  if (globals.length) {
    lines.push('    global');
    for (const node of globals) lines.push(`        ${node.data.kind === 'connector' ? `connector ${escapeMermaidId(node.id)}` : toVertex(node)}`);
    lines.push('    end');
  }
  for (const edge of graph.edges) {
    if (!byId.has(edge.sourceId) || !byId.has(edge.targetId)) throw new Error(`Mermaid Agentflow: missing endpoint for ${edge.id}`);
    if ([edge.sourceId, edge.targetId].some((id) => byId.get(id)!.data?.kind === 'flow')) throw new Error('Mermaid Agentflow: links connect vertices, not flows');
    if (edge.sourcePort || edge.targetPort) throw new Error('Mermaid Agentflow: ports are unsupported');
    const mode = getEdgeMode(graph, edge);
    if (mode === 'bidirectional') throw new Error('Mermaid Agentflow: bidirectional links are unsupported');
    const operator = mode === 'undirected' ? '-.-' : edge.data?.semantic === 'failure' ? '--x' : '-->';
    const label = edge.label ? `|${toMermaidProfileText(edge.label)}|` : '';
    lines.push(`    ${escapeMermaidId(edge.sourceId)} ${operator}${label} ${escapeMermaidId(edge.targetId)}`);
  }
  const result = lines.join('\n'); fromMermaidAgentflow(result); return result;
}

export const mermaidAgentflowConverter: GraphFormatConverter<string, AgentflowNodeData, AgentflowEdgeData, AgentflowGraphData> = createFormatConverter(toMermaidAgentflow, fromMermaidAgentflow);
