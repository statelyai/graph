import type { Graph, GraphNode, GraphFormatConverter } from '../../types';
import { createFormatConverter } from '../converter';
import { getMermaidPreamble, type MermaidSourceData } from './shared';
import { getMermaidProfile, getMermaidProfileGraph, getMermaidProfileOrderedNodes } from './profile-shared';

export interface TreeViewNodeData {
  /** Written with a trailing `/`. */
  directory?: true;
  /** `icon(…)`: an icon name such as `folder` or `logos:react`, or `none`. */
  icon?: string;
  /** `:::name`. */
  className?: string;
  /** `## …`. */
  description?: string;
}
export interface TreeViewGraphData extends MermaidSourceData { diagramType: 'treeView'; title?: string }
export type MermaidTreeViewGraph = Graph<TreeViewNodeData, null, TreeViewGraphData>;

const ANNOTATION = /^\s+(?::::([A-Za-z0-9_-]+)|icon\(([^()\n]*)\)|##(.*))/;

/**
 * Parses Mermaid 13's `treeView-beta` diagram: one indented name per row
 * (a trailing `/` marks a directory), each under the nearest earlier row
 * indented less, with optional `icon(…)`, `:::class` and `## description`.
 * Node ids are paths (`src/lib/util.ts`); labels are names.
 */
export function fromMermaidTreeView(input: string): MermaidTreeViewGraph {
  const { lines, source } = getMermaidProfile(input, /^treeView-beta$/, 'TreeView');
  const nodes: GraphNode<TreeViewNodeData>[] = [];
  const stack: Array<{ level: number; id: string }> = [];
  let title: string | undefined;
  for (const text of lines.slice(1)) {
    const level = text.length - text.trimStart().length; const line = text.trim();
    const titleMatch = line.match(/^title\s+(.+)$/);
    if (titleMatch) { title = titleMatch[1].trim(); continue; }
    if (/^[│├└─┬┼|`+\\-]/.test(line) || /^acc(?:Title|Descr)\b/.test(line)) throw new Error(`Mermaid TreeView: unsupported statement ${line}`);
    let rest: string; let name: string;
    const quoted = line.match(/^("([^"\n]*)"|'([^'\n]*)')/);
    if (quoted) {
      // Mermaid reads a directory slash only inside the quotes (`"my dir/"`).
      if (line[quoted[0].length] === '/') throw new Error('Mermaid TreeView: put a quoted directory slash inside the quotes ("name/")');
      name = quoted[2] ?? quoted[3]; rest = line.slice(quoted[0].length);
    }
    else {
      const end = line.search(/\s+(?::::|icon\(|##)/);
      name = end < 0 ? line : line.slice(0, end); rest = end < 0 ? '' : line.slice(end);
    }
    const directory = name.endsWith('/'); if (directory) name = name.slice(0, -1);
    if (!name) throw new Error('Mermaid TreeView: empty names are unsupported');
    const data: TreeViewNodeData = { ...(directory && { directory: true as const }) };
    while (rest.trim()) {
      const annotation = rest.match(ANNOTATION);
      if (!annotation) throw new Error(`Mermaid TreeView: unsupported annotation ${rest.trim()}`);
      if (annotation[1] !== undefined) data.className = annotation[1];
      else if (annotation[2] !== undefined) data.icon = annotation[2].trim() || 'none';
      else { const description = annotation[3].trim(); if (description) data.description = description; else delete data.description; rest = ''; continue; }
      rest = rest.slice(annotation[0].length);
    }
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
    const parentId = stack.length ? stack[stack.length - 1].id : null;
    const id = parentId === null ? name : `${parentId}/${name}`;
    nodes.push({ type: 'node', id, parentId, initialNodeId: null, label: name, data });
    stack.push({ level, id });
  }
  return getMermaidProfileGraph(nodes, [], { diagramType: 'treeView' as const, ...(title && { title }), ...(source && { source }) });
}

function toTreeViewName(name: string, directory: boolean): string {
  if (!name || /["\n\r]/.test(name) || name.endsWith('/')) throw new Error('Mermaid TreeView: names must be non-empty, without quotes, line breaks or a trailing slash');
  const text = directory ? `${name}/` : name;
  // Quote names Mermaid would misread; a directory's slash goes inside the quotes.
  return /^\s|\s$|^['│├└─┬┼|`+\\-]|\/|\s(?::::|icon\(|##)|^title\s/.test(name) ? `"${text}"` : text;
}

/** Writes a tree graph (no links) as Mermaid 13 `treeView-beta` text. */
export function toMermaidTreeView(graph: MermaidTreeViewGraph): string {
  const lines = [...getMermaidPreamble(graph.data ?? {}), 'treeView-beta'];
  if (graph.edges.length) throw new Error('Mermaid TreeView: trees have no links');
  if (graph.data?.title) {
    if (/[\n\r]/.test(graph.data.title) || !graph.data.title.trim()) throw new Error('Mermaid TreeView: invalid title');
    lines.push(`    title ${graph.data.title.trim()}`);
  }
  const depth = new Map<string, number>();
  for (const node of getMermaidProfileOrderedNodes(graph.nodes)) {
    if (node.ports?.length) throw new Error('Mermaid TreeView: ports are unsupported');
    const level = node.parentId == null ? 0 : depth.get(node.parentId)! + 1; depth.set(node.id, level);
    const data = node.data ?? {};
    let line = `${'    '.repeat(level + 1)}${toTreeViewName(node.label ?? node.id, Boolean(data.directory))}`;
    if (data.icon !== undefined) { if (!/^[A-Za-z0-9_:.-]+$/.test(data.icon)) throw new Error('Mermaid TreeView: invalid icon'); line += ` icon(${data.icon})`; }
    if (data.className !== undefined) { if (!/^[A-Za-z0-9_-]+$/.test(data.className)) throw new Error('Mermaid TreeView: invalid class'); line += ` :::${data.className}`; }
    if (data.description) { if (/[\n\r]/.test(data.description)) throw new Error('Mermaid TreeView: descriptions are one line'); line += ` ## ${data.description.trim()}`; }
    lines.push(line);
  }
  const result = lines.join('\n'); fromMermaidTreeView(result); return result;
}

export const mermaidTreeViewConverter: GraphFormatConverter<string, TreeViewNodeData, null, TreeViewGraphData> = createFormatConverter(toMermaidTreeView, fromMermaidTreeView);
