import type { Graph, GraphNode, GraphEdge, GraphFormatConverter } from '../../types';
import { createFormatConverter } from '../converter';
import { getEdgeMode } from '../../mode';
import {
  validateInput,
  prepareLines,
  getMermaidPreamble,
  type MermaidSourceData,
  getMermaidTokens,
  escapeMermaidLabel,
  unescapeMermaidLabel,
  generateEdgeId,
} from './shared';

// --- Types ---

export interface BlockNodeData {
  span?: number;
  columns?: number;
}

export interface BlockEdgeData {
  /**
   * Stroke style of the connector, mapped from the arrow token.
   * `'thick'` ← `==>`, `'dotted'` ← `-.->`, otherwise `'normal'`.
   */
  stroke?: 'normal' | 'thick' | 'dotted';
  /** `'arrow'` when the connector has an arrowhead (`-->`), `'none'` for `---`. */
  arrowType?: 'arrow' | 'none';
  /**
   * The original arrow token (e.g. `-->`, `-.->`), preserved so emit is exact
   * even when the mapping to stroke/arrowType is approximate.
   */
  arrowToken?: string;
}

export interface BlockGraphData extends MermaidSourceData {
  diagramType: 'block';
  columns?: number;
}

export type MermaidBlockGraph = Graph<BlockNodeData, BlockEdgeData, BlockGraphData>;
type BlockNode = GraphNode<BlockNodeData>;

// --- Parser ---

// Block shape patterns (subset of flowchart)
const BLOCK_SHAPES: [string, string, string][] = [
  ['((', '))', 'circle'],
  ['([', '])', 'stadium'],
  ['[(', ')]', 'cylinder'],
  ['(', ')', 'rounded'],
  ['{{', '}}', 'hexagon'],
  ['{', '}', 'diamond'],
  ['[[', ']]', 'subroutine'],
  ['[', ']', 'rectangle'],
];

// `space` leaves a gap, and the rest only start statements.
const BLOCK_KEYWORDS = new Set(['space', 'columns', 'style', 'classDef', 'class', 'end']);
const BLOCK_ID = /^(?!.*--)[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u;

function parseBlockNode(text: string): { id: string; label?: string; shape?: string; span?: number } | null {
  const spanMatch = text.match(/:(\d+)$/);
  const span = spanMatch ? Number(spanMatch[1]) : undefined;
  if (spanMatch) text = text.slice(0, spanMatch.index);
  for (const [opener, closer, shapeName] of BLOCK_SHAPES) {
    const idx = text.indexOf(opener);
    if (idx < 0) continue;
    const id = text.slice(0, idx).trim();
    if (!BLOCK_ID.test(id)) continue;
    if (!text.endsWith(closer) || text.length < idx + opener.length + closer.length) continue;
    const label = text.slice(idx + opener.length, text.length - closer.length).trim();
    if (isClosedEarly(label, opener.at(-1)!, closer[0])) return null;
    return { id, label: unescapeMermaidLabel(label.replace(/^"([\s\S]*)"$/, '$1')), shape: shapeName, ...(span !== undefined && { span }) };
  }
  const id = text.trim();
  if (BLOCK_ID.test(id) && !BLOCK_KEYWORDS.has(id)) {
    return { id, ...(span !== undefined && { span }) };
  }
  return null;
}

/** Whether the shape ends before the last closer, as in `a[A] b[B]`. */
function isClosedEarly(label: string, opener: string, closer: string): boolean {
  let depth = 0;
  for (const char of label.replace(/"[^"]*"/g, '')) {
    if (char === opener) depth++;
    else if (char === closer && --depth < 0) return true;
  }
  return false;
}

const BLOCK_ARROW = /<-->|-->|---|==>|-\.->/g;

/** Reads `a --> b`; each side must be a whole block, so an arrow inside a label is skipped. */
function getParsedBlockEdge(line: string) {
  for (const arrow of line.matchAll(BLOCK_ARROW)) {
    const labeled = line.slice(0, arrow.index).match(/^(.*\S)\s*--\s*"([^"]*)"\s*$/);
    const piped = line.slice(arrow.index + arrow[0].length).match(/^\s*(?:\|([^|]*)\|)?([\s\S]*)$/)!;
    const source = parseBlockNode((labeled ? labeled[1] : line.slice(0, arrow.index)).trim());
    const target = parseBlockNode(piped[2].trim());
    if (source && target) return { source, target, token: arrow[0], label: (labeled?.[2] ?? piped[1])?.trim() };
  }
  return undefined;
}

/**
 * Parses a Mermaid block diagram string into a Graph.
 *
 * @example
 * const graph = fromMermaidBlock(`
 * block-beta
 *     columns 2
 *     a["Task A"] b["Task B"]
 *     a --> b
 * `);
 */
export function fromMermaidBlock(input: string): MermaidBlockGraph {
  validateInput(input, 'Mermaid block');
  const prepared = prepareLines(input);
  const { lines } = prepared;
  let source = prepared.source;

  const header = lines[0]?.trim();
  if (!header || !header.startsWith('block-beta')) {
    throw new Error('Mermaid block: expected "block-beta" header');
  }

  const nodeMap = new Map<string, BlockNode>();
  const edges: GraphEdge<BlockEdgeData>[] = [];
  let columns: number | undefined;

  // Parent stack for nested blocks
  const parentStack: (string | null)[] = [null];
  let blockCounter = 0;

  function ensureNode(id: string, label?: string, shape?: string): BlockNode {
    if (!nodeMap.has(id)) {
      nodeMap.set(id, {
        type: 'node',
        id,
        parentId: parentStack[parentStack.length - 1],
        initialNodeId: null,
        label: label ?? id,
        data: {},
        ...(shape && { shape }),
      });
    }
    const node = nodeMap.get(id)!;
    if (label !== undefined) node.label = label;
    if (shape) node.shape = shape;
    return node;
  }

  function ensureParsedNode({ id, label, shape, span }: NonNullable<ReturnType<typeof parseBlockNode>>): void {
    const node = ensureNode(id, label, shape);
    if (span !== undefined) node.data.span = span;
  }

  function addUnknownStatement(line: string): void {
    ((source ??= {}).unknownStatements ??= []).push(line);
  }

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const styleMatch = line.match(/^style\s+(\S+)\s+(.+)$/);
    if (styleMatch && BLOCK_ID.test(styleMatch[1])) {
      const style: Record<string, string> = Object.create(null);
      for (const property of styleMatch[2].split(',')) {
        const index = property.indexOf(':');
        if (index >= 0) style[property.slice(0, index).trim()] = property.slice(index + 1).trim();
      }
      ensureNode(styleMatch[1]).style = style;
      continue;
    }
    if (/^(?:columns(?:\s+(?!\d)|$)|(?:style|classDef|class)(?:\s|$))/.test(line)) {
      addUnknownStatement(line);
      continue;
    }

    // columns N
    const colsMatch = line.match(/^columns\s+(\d+)\s*$/);
    if (colsMatch) {
      const parentId = parentStack[parentStack.length - 1];
      if (parentId) nodeMap.get(parentId)!.data.columns = Number(colsMatch[1]);
      else columns = Number(colsMatch[1]);
      continue;
    }

    // block (anonymous nested)
    if (line === 'block' || line.startsWith('block:')) {
      const blockId = line.includes(':')
        ? line.split(':')[1].trim()
        : `__block_${blockCounter++}`;
      if (!BLOCK_ID.test(blockId)) {
        // Keep its blocks in the enclosing one, and its `end` paired.
        parentStack.push(parentStack[parentStack.length - 1]);
        addUnknownStatement(line);
        continue;
      }
      ensureNode(blockId);
      parentStack.push(blockId);
      continue;
    }

    if (line === 'end') {
      if (parentStack.length > 1) parentStack.pop();
      continue;
    }

    // Edge: A --> B, A --- B, A ==> B, A -.-> B, optionally with a label:
    // A -->|label| B or A -- "label" --> B
    const edge = getParsedBlockEdge(line);
    if (edge) {
      const { source: from, target: to, token, label } = edge;
      ensureParsedNode(from);
      ensureParsedNode(to);
      edges.push({
        type: 'edge',
        id: generateEdgeId(from.id, to.id, edges.length),
        sourceId: from.id,
        targetId: to.id,
        label: label ? unescapeMermaidLabel(label) : '',
        mode: token === '---' ? 'undirected' : token === '<-->' ? 'bidirectional' : 'directed',
        data: {
          stroke:
            token === '==>' ? 'thick' : token === '-.->' ? 'dotted' : 'normal',
          arrowType: token === '---' ? 'none' : 'arrow',
          arrowToken: token,
        },
      });
      continue;
    }

    // Space-separated node declarations on one line
    // (block-beta allows `a b c` on one line to declare multiple nodes)
    let isComplete = true;
    for (const part of getMermaidTokens(line, ' ', false)) {
      const parsed = parseBlockNode(part);
      if (parsed) ensureParsedNode(parsed);
      else isComplete = false;
    }
    if (!isComplete) addUnknownStatement(line);
  }

  return {
    id: '',
    mode: 'directed',
    initialNodeId: null,
    nodes: Array.from(nodeMap.values()),
    edges,
    data: {
      diagramType: 'block',
      ...(source && { source }),
      ...(columns !== undefined && { columns }),
    },
  };
}

// --- Serializer ---

/**
 * Converts a block diagram Graph to a Mermaid block diagram string.
 *
 * @example
 * const mermaid = toMermaidBlock(graph);
 * // "block-beta\n    columns 2\n    a[\"Task A\"]\n    ..."
 */
export function toMermaidBlock(graph: MermaidBlockGraph): string {
  const lines: string[] = [...getMermaidPreamble(graph.data ?? {}), 'block-beta'];

  if (graph.data?.columns) {
    lines.push(`    columns ${graph.data.columns}`);
  }

  // Build children map
  const childrenMap = new Map<string | null, BlockNode[]>();
  for (const node of graph.nodes) {
    const pid = node.parentId ?? null;
    if (!childrenMap.has(pid)) childrenMap.set(pid, []);
    childrenMap.get(pid)!.push(node);
  }

  const isParent = new Set<string>();
  for (const node of graph.nodes) {
    if (childrenMap.has(node.id)) isParent.add(node.id);
  }

  const stack: Array<{ node?: BlockNode; indent: string }> = (childrenMap.get(null) ?? []).slice().reverse().map((node) => ({ node, indent: '    ' }));
  while (stack.length) {
    const { node: child, indent } = stack.pop()!;
    if (!child) { lines.push(`${indent}end`); continue; }
    if (isParent.has(child.id)) {
      lines.push(`${indent}block:${child.id}`);
      if (child.data?.columns !== undefined) lines.push(`${indent}    columns ${child.data.columns}`);
      stack.push({ indent });
      for (const node of (childrenMap.get(child.id) ?? []).slice().reverse()) stack.push({ node, indent: indent + '    ' });
    } else {
      const shape = BLOCK_SHAPES.find((entry) => entry[2] === child.shape) ?? ['[', ']', 'rectangle'];
      const label = child.label && (child.label !== child.id || child.shape)
        ? `${shape[0]}"${escapeMermaidLabel(child.label)}"${shape[1]}` : '';
      const span = child.data?.span ? `:${child.data.span}` : '';
      lines.push(`${indent}${child.id}${label}${span}`);
    }
  }

  for (const node of graph.nodes) {
    if (node.style) lines.push(`    style ${node.id} ${Object.entries(node.style).map(([key, value]) => `${key}:${value}`).join(',')}`);
  }

  // Emit edges. Prefer the preserved original token so approximate mappings
  // round-trip exactly; otherwise derive from stroke/arrowType.
  for (const edge of graph.edges) {
    const d = edge.data;
    let arrow = d?.arrowToken;
    const mode = edge.mode ?? (graph.mode !== 'directed' ? getEdgeMode(graph, edge) : d?.arrowToken === '---' || d?.arrowType === 'none' ? 'undirected'
      : d?.arrowToken === '<-->' ? 'bidirectional' : getEdgeMode(graph, edge));
    const tokenMode = arrow === '---' ? 'undirected' : arrow === '<-->' ? 'bidirectional' : 'directed';
    if (arrow && tokenMode !== mode) arrow = undefined;
    if (!arrow) {
      if (mode === 'undirected') arrow = '---';
      else if (mode === 'bidirectional') arrow = '<-->';
      else if (d?.stroke === 'thick') arrow = '==>';
      else if (d?.stroke === 'dotted') arrow = '-.->';
      else arrow = d?.arrowType === 'none' ? '---' : '-->';
    }
    const label = edge.label ? `|${escapeMermaidLabel(edge.label)}| ` : '';
    lines.push(`    ${edge.sourceId} ${arrow} ${label}${edge.targetId}`);
  }

  return lines.join('\n');
}

/**
 * Bidirectional converter for Mermaid block diagram format.
 *
 * @example
 * const graph = mermaidBlockConverter.from(`
 * block-beta
 *     columns 2
 *     a b
 * `);
 * const str = mermaidBlockConverter.to(graph);
 */
export const mermaidBlockConverter: GraphFormatConverter<
  string, BlockNodeData, BlockEdgeData, BlockGraphData
> = createFormatConverter(toMermaidBlock, fromMermaidBlock);
