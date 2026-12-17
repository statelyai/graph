import type { Graph, GraphNode, GraphFormatConverter } from '../../types';
import { createFormatConverter } from '../converter';
import { escapeMermaidId, unescapeMermaidId, getMermaidPreamble, escapeMermaidLabel, type MermaidSourceData } from './shared';
import { getMermaidProfile, getMermaidProfileGraph, getMermaidProfileOrderedNodes, getMermaidProfileText, toMermaidProfileText } from './profile-shared';

export interface KanbanNodeData {
  kind: 'column' | 'card';
  /** `@{ ticket }`, linked through `kanban.ticketBaseUrl`. */
  ticket?: string;
  /** `@{ assigned }`. */
  assigned?: string;
  /** `@{ priority }`: Mermaid draws `Very High`, `High`, `Low` and `Very Low`. */
  priority?: string;
}
export interface KanbanGraphData extends MermaidSourceData { diagramType: 'kanban' }
export type MermaidKanbanGraph = Graph<KanbanNodeData, null, KanbanGraphData>;

const FIELDS = ['ticket', 'assigned', 'priority'] as const;

function getKanbanFields(text: string): Partial<Record<typeof FIELDS[number], string>> {
  const fields: Partial<Record<typeof FIELDS[number], string>> = {};
  for (const part of text.split(/,(?=(?:[^"']*["'][^"']*["'])*[^"']*$)/)) {
    const field = part.match(/^\s*([A-Za-z]+)\s*:\s*("[^"\n]*"|'[^'\n]*'|[^"'\n]*?)\s*$/);
    if (!field || !(FIELDS as readonly string[]).includes(field[1]) || !field[2]) throw new Error(`Mermaid Kanban: unsupported item data ${part.trim()}`);
    const value = field[2];
    fields[field[1] as typeof FIELDS[number]] = value.startsWith('"') ? getMermaidProfileText(value) : value.startsWith("'") ? value.slice(1, -1) : value;
  }
  return fields;
}

/**
 * Parses Mermaid's `kanban` diagram: columns (items at the first item's indent)
 * and their cards (any deeper item, which belongs to the column before it),
 * with each card's `@{ ticket, assigned, priority }`. Columns are parent nodes.
 */
export function fromMermaidKanban(input: string): MermaidKanbanGraph {
  const { lines, source } = getMermaidProfile(input, /^kanban$/, 'Kanban');
  const nodes: GraphNode<KanbanNodeData>[] = [];
  let columnIndent: number | undefined; let column: string | undefined;
  for (const text of lines.slice(1)) {
    const indent = text.length - text.trimStart().length; const line = text.trim();
    const item = line.match(/^([A-Za-z0-9_]+)?(?:\[("[^"\n]*"|[^\]\n]*)\])?(?:\s*@\{([^}\n]*)\})?$/);
    if (!item || (item[1] === undefined && item[2] === undefined)) throw new Error(`Mermaid Kanban: unsupported statement ${line}`);
    columnIndent ??= indent;
    if (indent < columnIndent) throw new Error('Mermaid Kanban: an item is indented less than the first column');
    const label = item[2] === undefined ? null : getMermaidProfileText(item[2]);
    if (label === '') throw new Error('Mermaid Kanban: native empty labels are unsupported');
    const id = item[1] === undefined ? label! : unescapeMermaidId(item[1]);
    const fields = item[3] === undefined ? {} : getKanbanFields(item[3]);
    if (indent === columnIndent) {
      if (Object.keys(fields).length) throw new Error('Mermaid Kanban: columns take no item data');
      nodes.push({ type: 'node', id, parentId: null, initialNodeId: null, label, data: { kind: 'column' } }); column = id;
    } else {
      nodes.push({ type: 'node', id, parentId: column!, initialNodeId: null, label, data: { kind: 'card', ...fields } });
    }
  }
  return getMermaidProfileGraph(nodes, [], { diagramType: 'kanban' as const, ...(source && { source }) });
}

/** Writes a kanban graph (top-level column nodes with card children) as Mermaid `kanban` text. */
export function toMermaidKanban(graph: MermaidKanbanGraph): string {
  const lines = [...getMermaidPreamble(graph.data ?? {}), 'kanban'];
  if (graph.edges.length) throw new Error('Mermaid Kanban: boards have no links');
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  for (const node of getMermaidProfileOrderedNodes(graph.nodes)) {
    const column = node.parentId == null;
    if (!column && byId.get(node.parentId!)!.parentId != null) throw new Error('Mermaid Kanban: cards belong directly to a column');
    if ((node.data?.kind ?? (column ? 'column' : 'card')) !== (column ? 'column' : 'card')) throw new Error('Mermaid Kanban: columns are top-level and cards are their children');
    if (node.ports?.length) throw new Error('Mermaid Kanban: ports are unsupported');
    if (node.label === '') throw new Error('Mermaid Kanban: native empty labels are unsupported');
    const fields = FIELDS.filter((key) => node.data?.[key] !== undefined);
    if (column && fields.length) throw new Error('Mermaid Kanban: columns take no item data');
    const data = fields.length ? `@{ ${fields.map((key) => {
      const value = node.data[key]!;
      if (!value) throw new Error(`Mermaid Kanban: empty ${key}`);
      return `${key}: "${escapeMermaidLabel(value)}"`;
    }).join(', ')} }` : '';
    // An id-less item (`[text]`) takes its text as its id.
    const idless = node.label === node.id && escapeMermaidId(node.id) !== node.id;
    lines.push(`${column ? '  ' : '    '}${idless ? '' : escapeMermaidId(node.id)}${node.label != null ? `[${toMermaidProfileText(node.label)}]` : ''}${data}`);
  }
  const result = lines.join('\n'); fromMermaidKanban(result); return result;
}

export const mermaidKanbanConverter: GraphFormatConverter<string, KanbanNodeData, null, KanbanGraphData> = createFormatConverter(toMermaidKanban, fromMermaidKanban);
