import type { Graph, GraphNode, GraphEdge, GraphFormatConverter } from '../../types';
import { createFormatConverter } from '../converter';
import { getEdgeMode } from '../../mode';
import {
  validateInput,
  prepareLines,
  getMermaidPreamble,
  type MermaidSourceData,
  getMermaidProperties,
  getMermaidStyle,
  isMermaidEscaped,
  toMermaidProperties,
  escapeMermaidLabel, getMermaidShapeLabel,
  getMermaidIdDisplay,
  unescapeMermaidLabel,
  escapeMermaidId,
  getEncodedMermaidId,
  unescapeMermaidId,
  generateEdgeId,
  MERMAID_TO_DIRECTION,
  DIRECTION_TO_MERMAID,
  directiveToString,
} from './shared';

// --- Types ---

/**
 * Structured form of a Mermaid `click` interaction.
 * Mermaid supports two kinds: a hyperlink (`click X href "url" "tip" _target`)
 * and a callback (`click X call fn() "tip"` / `click X fn "tip"`). Both forms
 * are captured losslessly so emit reproduces the original.
 */
export interface FlowchartClick {
  kind: 'href' | 'callback';
  /** URL for `href` clicks, or callback function name/expression for `call` clicks. */
  target: string;
  tooltip?: string;
  /** Link target attribute for `href` clicks (e.g. `_blank`). */
  linkTarget?: string;
  /** True when the callback form used the explicit `call` keyword. */
  explicitCall?: boolean;
}

export interface FlowchartNodeData {
  properties?: Record<string, string | number | boolean>;
  classes?: string[];
  /** @deprecated Legacy hyperlink field. New parses populate `click` instead. */
  link?: string;
  tooltip?: string;
  direction?: 'up' | 'down' | 'left' | 'right';
  /** Structured `click` interaction, preserved round-trip. */
  click?: FlowchartClick;
  /**
   * Body of a Mermaid 13 embedded diagram (`mermaid id["Title"]{ … }`): the
   * exact text between its braces, re-emitted verbatim. The node's label is
   * the title.
   */
  embed?: string;
}

export interface FlowchartEdgeData {
  properties?: Record<string, string | number | boolean>;
  explicitId?: boolean;
  arrowToken?: string;
  stroke: 'normal' | 'dotted' | 'thick' | 'invisible';
  arrowType: 'arrow' | 'none';
  endMarker?: 'arrow' | 'circle' | 'cross';
  startMarker?: 'arrow' | 'circle' | 'cross';
  bidirectional?: boolean;
  /**
   * Inline `linkStyle` properties resolved onto this edge at parse time.
   * Storing the style on the edge (rather than a positional index) keeps it
   * attached across graph mutation; emit recomputes the `linkStyle N` index
   * from the edge's current position.
   */
  linkStyle?: Record<string, string>;
}

export interface FlowchartGraphData extends MermaidSourceData {
  diagramType: 'flowchart';
  classDefs?: Record<string, Record<string, string>>;
  /** Default `linkStyle default ...` applied to all edges, preserved verbatim. */
  defaultLinkStyle?: Record<string, string>;
  /**
   * Preserved `%%{init: ...}%%` directives, re-emitted at the top of the output.
   * JSON-serializable; parsed by {@link stripDirectives}.
   */
  init?: Record<string, any>;
  /**
   * Written with the `swimlane-beta` (or `swimlane`) header: flowchart syntax
   * whose top-level subgraphs are drawn as lanes.
   */
  swimlane?: true;
}

export type MermaidFlowchartGraph = Graph<FlowchartNodeData, FlowchartEdgeData, FlowchartGraphData>;
type FlowchartNode = GraphNode<FlowchartNodeData>;
type FlowchartEdge = GraphEdge<FlowchartEdgeData>;

// --- Shape parsing ---

// Shape: opening bracket pattern → shape name
// Order matters: try longest/most-specific first
const SHAPE_OPENERS: [string, string, string][] = [
  // [opener, closer, shapeName]
  ['(((', ')))', 'double-circle'],
  ['((', '))', 'circle'],
  ['([', '])', 'stadium'],
  ['[(', ')]', 'cylinder'],
  ['[[', ']]', 'subroutine'],
  ['{{', '}}', 'hexagon'],
  ['[/', '/]', 'parallelogram'],
  ['[\\', '\\]', 'parallelogram-alt'],
  ['[/', '\\]', 'trapezoid'],
  ['[\\', '/]', 'trapezoid-alt'],
  ['(', ')', 'rounded'],
  ['{', '}', 'diamond'],
  ['>', ']', 'asymmetric'],
  ['[', ']', 'rectangle'],
];

const SHAPE_TO_BRACKETS: Record<string, [string, string]> = {};
for (const [opener, closer, name] of SHAPE_OPENERS) {
  SHAPE_TO_BRACKETS[name] = [opener, closer];
}

// Characters Mermaid's grammar keeps for shapes, links and labels. An id that
// contains one is a fragment of an unfinished statement, not a node.
const FLOWCHART_ID = /^(?!.*:::)[^\s[\](){}<>|@"~^=]+$/;

// Words Mermaid never reads as a node id.
const FLOWCHART_KEYWORDS = new Set(['graph', 'subgraph', 'end', 'style', 'linkStyle', 'classDef', 'class', 'click', 'direction']);

function getFlowchartId(id: string): string {
  return FLOWCHART_KEYWORDS.has(id) ? getEncodedMermaidId(id) : escapeMermaidId(id);
}

interface FlowchartNodeDeclaration {
  id: string;
  label?: string;
  shape?: string;
  properties?: Record<string, string | number | boolean>;
  className?: string;
}

/** Reads one node reference, or returns `undefined` when the text is not a complete one. */
function getParsedNodeDeclaration(text: string): FlowchartNodeDeclaration | undefined {
  // Strip :::className suffix
  const classMatch = text.match(/^([\s\S]*?):::([^\s[\](){}<>|"]+)$/);
  const className = classMatch?.[2];
  if (classMatch) text = classMatch[1];

  // @{ shape: ..., label: ... } expanded syntax, optionally after a shape
  const atMatch = text.match(/^([^@]+)@\{([\s\S]+)\}$/);
  if (atMatch) {
    const base = getParsedNodeDeclaration(atMatch[1]);
    if (!base) return undefined;
    const properties = getMermaidProperties(atMatch[2].trim());
    return { ...base, ...(properties.label !== undefined && { label: String(properties.label) }),
      ...(properties.shape !== undefined && { shape: String(properties.shape) }), properties, ...(className && { className }) };
  }

  // Try each shape pattern
  for (const [opener, closer, shapeName] of SHAPE_OPENERS) {
    const opIdx = text.indexOf(opener);
    if (opIdx < 0) continue;
    const id = text.slice(0, opIdx);
    const labelEnd = text.length - closer.length;
    if (!FLOWCHART_ID.test(id) || labelEnd < opIdx + opener.length || !text.endsWith(closer)) continue;
    const label = text.slice(opIdx + opener.length, labelEnd);
    return { id, label: getDecodedNodeLabel(label), shape: shapeName, ...(className && { className }) };
  }
  return FLOWCHART_ID.test(text) ? { id: text, ...(className && { className }) } : undefined;
}

function getDecodedNodeLabel(text: string): string {
  const label = text.trim();
  // `a[ ]` is how Mermaid writes a box that is blank on purpose.
  if (!label && text) return ' ';
  const unquoted = label.length > 1 && label.startsWith('"') && label.endsWith('"')
    ? label.slice(1, -1)
    : label;
  return unescapeMermaidLabel(unquoted);
}

/** Split delimiters outside quoted labels and node shapes. Empty parts are kept. */
function getTopLevelParts(input: string, separator: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (char === '"' && !isMermaidEscaped(input, i)) quoted = !quoted;
    if (!quoted) {
      if ('[({'.includes(char)) depth++;
      if ('])}'.includes(char)) depth = Math.max(0, depth - 1);
      const entityTerminator = separator === ';' && /#(?:quot|\d+)$/i.test(input.slice(0, i));
      if (depth === 0 && !entityTerminator && input.startsWith(separator, i)) {
        parts.push(input.slice(start, i).trim());
        i += separator.length - 1;
        start = i + 1;
      }
    }
  }
  parts.push(input.slice(start).trim());
  return parts;
}

// --- Edge parsing ---

interface EdgeArrowInfo {
  stroke: 'normal' | 'dotted' | 'thick' | 'invisible';
  arrowType: 'arrow' | 'none';
  endMarker: 'arrow' | 'circle' | 'cross';
  startMarker?: 'arrow' | 'circle' | 'cross';
  bidirectional: boolean;
  label: string;
  arrowToken?: string;
  edgeId?: string;
}

function getFlowchartArrowInfo(arrow: string): Omit<EdgeArrowInfo, 'label'> | undefined {
  const original = EDGE_ARROWS.find(([pattern]) => pattern.test(arrow));
  if (original) return { ...original[1], arrowToken: arrow };
  if (!/^(?:[<ox])?(?:-{2,}[>ox]?|-\.+-[>ox]?|={2,}[>ox]?|~{3,})$/.test(arrow)) return undefined;
  return { stroke: arrow.includes('~') ? 'invisible' : arrow.includes('=') ? 'thick' : arrow.includes('.') ? 'dotted' : 'normal',
    arrowType: /[>ox]$/.test(arrow) ? 'arrow' : 'none', endMarker: arrow.endsWith('o') ? 'circle' : arrow.endsWith('x') ? 'cross' : 'arrow',
    ...(arrow.startsWith('o') ? { startMarker: 'circle' as const } : arrow.startsWith('x') ? { startMarker: 'cross' as const } : arrow.startsWith('<') ? { startMarker: 'arrow' as const } : {}),
    bidirectional: arrow.startsWith('<') && arrow.endsWith('>'), arrowToken: arrow };
}

// Arrow patterns ordered longest-first for greedy match
const EDGE_ARROWS: [RegExp, Omit<EdgeArrowInfo, 'label'>][] = [
  // Bidirectional
  [/^<===>$/, { stroke: 'thick', arrowType: 'arrow', endMarker: 'arrow', startMarker: 'arrow', bidirectional: true }],
  [/^<==>$/, { stroke: 'thick', arrowType: 'arrow', endMarker: 'arrow', startMarker: 'arrow', bidirectional: true }],
  [/^<-.->$/, { stroke: 'dotted', arrowType: 'arrow', endMarker: 'arrow', startMarker: 'arrow', bidirectional: true }],
  [/^<-->$/, { stroke: 'normal', arrowType: 'arrow', endMarker: 'arrow', startMarker: 'arrow', bidirectional: true }],
  // Thick
  [/^===>$/, { stroke: 'thick', arrowType: 'arrow', endMarker: 'arrow', bidirectional: false }],
  [/^==>$/, { stroke: 'thick', arrowType: 'arrow', endMarker: 'arrow', bidirectional: false }],
  [/^===$/,  { stroke: 'thick', arrowType: 'none', endMarker: 'arrow', bidirectional: false }],
  // Dotted
  [/^-\.->$/, { stroke: 'dotted', arrowType: 'arrow', endMarker: 'arrow', bidirectional: false }],
  [/^\.-\.>$/, { stroke: 'dotted', arrowType: 'arrow', endMarker: 'arrow', bidirectional: false }],
  [/^-\.-$/, { stroke: 'dotted', arrowType: 'none', endMarker: 'arrow', bidirectional: false }],
  // Normal with markers
  [/^---o$/, { stroke: 'normal', arrowType: 'arrow', endMarker: 'circle', bidirectional: false }],
  [/^--o$/,  { stroke: 'normal', arrowType: 'arrow', endMarker: 'circle', bidirectional: false }],
  [/^---x$/, { stroke: 'normal', arrowType: 'arrow', endMarker: 'cross', bidirectional: false }],
  [/^--x$/,  { stroke: 'normal', arrowType: 'arrow', endMarker: 'cross', bidirectional: false }],
  // Normal
  [/^--->$/, { stroke: 'normal', arrowType: 'arrow', endMarker: 'arrow', bidirectional: false }],
  [/^-->$/,  { stroke: 'normal', arrowType: 'arrow', endMarker: 'arrow', bidirectional: false }],
  [/^---$/,  { stroke: 'normal', arrowType: 'none', endMarker: 'arrow', bidirectional: false }],
  [/^--$/,   { stroke: 'normal', arrowType: 'none', endMarker: 'arrow', bidirectional: false }],
  // Invisible
  [/^~~~$/, { stroke: 'invisible', arrowType: 'none', endMarker: 'arrow', bidirectional: false }],
];

// A complete link, and the start of one whose label comes before its end
// (`-- text -->`). Mermaid reads a leading `o` or `x` as a marker only where a
// link can start, so `foo-->bar` links `foo`.
const LINK = /[<ox]?(?:-{2,}[->ox]|={2,}[=>ox]|-\.+-[>ox]?|\.-\.>|~{3,})/y;
const LINK_START = /([<ox]?)(--|==|-\.)/y;
const LINK_ENDS: Record<string, { text: string; end: RegExp }> = {
  '--': { text: '--', end: /-{2,}[->ox]/y },
  '==': { text: '==', end: /={2,}[=>ox]/y },
  '-.': { text: '.-', end: /\.+-[>ox]?/y },
};

interface FlowchartChain {
  /** Node references between links; `a & b` is one group of two. */
  groups: FlowchartNodeDeclaration[][];
  links: EdgeArrowInfo[];
}

/**
 * Reads a whole `a & b -->|label| c --> d` statement, or a list of nodes
 * without links. Returns `undefined` if any part of it is missing or
 * unfinished, so that its pieces never become nodes.
 */
function getParsedChain(line: string): FlowchartChain | undefined {
  const texts: string[] = [];
  const links: EdgeArrowInfo[] = [];
  let start = 0;
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"' && !isMermaidEscaped(line, i)) { quoted = !quoted; continue; }
    if (quoted) continue;
    if ('[({'.includes(char)) { depth++; continue; }
    if ('])}'.includes(char)) { depth = Math.max(0, depth - 1); continue; }
    if (depth > 0 || !'<ox-=.~'.includes(char)) continue;
    if ((char === 'o' || char === 'x') && !(i > start && /[\s\])}@]/.test(line[i - 1]) && line.slice(start, i).trim())) continue;

    const link = getParsedLink(line, i);
    if (link === null) continue;
    if (!link) return undefined;
    texts.push(line.slice(start, i).trim());
    links.push(link.info);
    start = link.end;
    i = link.end - 1;
  }
  if (quoted || depth > 0) return undefined;
  texts.push(line.slice(start).trim());

  const groups: FlowchartNodeDeclaration[][] = [];
  for (const [index, text] of texts.entries()) {
    const edgeId = index < links.length ? text.match(/^([\s\S]*\S)\s+([^\s@]+)@$/) : null;
    if (edgeId) links[index].edgeId = edgeId[2];
    const nodes = getTopLevelParts(edgeId ? edgeId[1] : text, '&').map(getParsedNodeDeclaration);
    if (!nodes.every((node) => node !== undefined)) return undefined;
    groups.push(nodes);
  }
  return { groups, links };
}

/** The link at `start`: `null` if there is none, `undefined` if it is unfinished. */
function getParsedLink(line: string, start: number): { info: EdgeArrowInfo; end: number } | null | undefined {
  LINK.lastIndex = start;
  const arrow = LINK.exec(line)?.[0];
  if (arrow) {
    const info = getFlowchartArrowInfo(arrow);
    if (!info) return undefined;
    const end = start + arrow.length;
    const pipe = line.slice(end).match(/^\s*\|/);
    if (!pipe) return { info: { ...info, label: '' }, end };
    const labelStart = end + pipe[0].length;
    const labelEnd = getUnquotedIndex(line, '|', labelStart);
    if (labelEnd < 0) return undefined;
    return { info: { ...info, label: line.slice(labelStart, labelEnd).trim() }, end: labelEnd + 1 };
  }

  LINK_START.lastIndex = start;
  const opening = LINK_START.exec(line);
  if (!opening) return null;
  const { text, end: ending } = LINK_ENDS[opening[2]];
  const labelStart = start + opening[0].length;
  const labelEnd = getUnquotedIndex(line, text, labelStart);
  if (labelEnd < 0) return undefined;
  ending.lastIndex = labelEnd;
  const close = ending.exec(line)?.[0];
  const label = line.slice(labelStart, labelEnd).trim();
  if (!close || !label) return undefined;
  const info = getFlowchartArrowInfo(`${opening[1]}${opening[2] === '-.' ? '-' : ''}${close}`);
  return info && { info: { ...info, label }, end: labelEnd + close.length };
}

function getUnquotedIndex(text: string, search: string, start: number): number {
  let quoted = false;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '"' && !isMermaidEscaped(text, i)) quoted = !quoted;
    else if (!quoted && text.startsWith(search, i)) return i;
  }
  return -1;
}

// --- Click parsing ---

/**
 * Parse the tail of a `click` statement (everything after the node id) into a
 * structured {@link FlowchartClick}. Handles:
 *   - `href "url" "tip" _blank`
 *   - `"url" "tip" _blank`   (implicit href)
 *   - `call fn() "tip"`
 *   - `fn "tip"`             (implicit callback)
 */
function parseClick(rest: string): FlowchartClick | undefined {
  // href form (explicit or implicit via leading quote)
  let m = rest.match(/^href\s+"([^"]*)"(?:\s+"([^"]*)")?(?:\s+(\S+))?\s*$/);
  if (!m) m = rest.match(/^"([^"]*)"(?:\s+"([^"]*)")?(?:\s+(\S+))?\s*$/);
  if (m) {
    return {
      kind: 'href',
      target: unescapeMermaidLabel(m[1]),
      ...(m[2] && { tooltip: unescapeMermaidLabel(m[2]) }),
      ...(m[3] && { linkTarget: m[3] }),
    };
  }
  // callback form: `call fn(args)` or bare `fn`
  const callMatch = rest.match(/^call\s+(.+?)(?:\s+"([^"]*)")?\s*$/);
  if (callMatch) {
    return {
      kind: 'callback',
      target: callMatch[1].trim(),
      explicitCall: true,
      ...(callMatch[2] && { tooltip: unescapeMermaidLabel(callMatch[2]) }),
    };
  }
  const bareMatch = rest.match(/^(\S+)(?:\s+"([^"]*)")?\s*$/);
  if (bareMatch) {
    return {
      kind: 'callback',
      target: bareMatch[1],
      ...(bareMatch[2] && { tooltip: unescapeMermaidLabel(bareMatch[2]) }),
    };
  }
  return undefined;
}

// --- Parser ---

/**
 * Parses a Mermaid flowchart string into a Graph.
 *
 * @example
 * const graph = fromMermaidFlowchart(`
 * flowchart TD
 *     A[Start] --> B{Decision}
 *     B -->|Yes| C[End]
 * `);
 */
export function fromMermaidFlowchart(input: string): MermaidFlowchartGraph {
  validateInput(input, 'Mermaid flowchart');
  const embeds = getFlowchartEmbeds(input);
  const prepared = prepareLines(embeds.text);
  const { lines, directives } = prepared;
  let source = prepared.source;

  // Parse header
  const header = lines[0]?.trim();
  const headerMatch = header?.match(/^(?:(graph|flowchart)\s+|(swimlane(?:-beta)?)(?:\s+|$))(TD|TB|BT|LR|RL)?\s*$/);
  if (!headerMatch || (headerMatch[1] && !headerMatch[3])) {
    throw new Error(
      'Mermaid flowchart: expected "graph <direction>" or "flowchart <direction>" header',
    );
  }
  const swimlane = headerMatch[2] !== undefined;
  const direction = MERMAID_TO_DIRECTION[headerMatch[3] ?? 'TB'] ?? 'down';
  let embedIndex = 0;

  const nodeMap = new Map<string, FlowchartNode>();
  const edges: FlowchartEdge[] = [];
  const edgeProperties = new Map<string, Record<string, string | number | boolean>>();
  const classDefs: Record<string, Record<string, string>> = {};
  const classAssignments: Record<string, string[]> = {};
  // linkStyle lines collected during the pass, resolved against edges afterwards
  // (a linkStyle may reference an edge index declared later in the source).
  const linkStyles: { indices: number[] | 'default'; props: Record<string, string> }[] = [];
  let defaultLinkStyle: Record<string, string> | undefined;

  // Subgraph stack for tracking parentId
  const parentStack: (string | null)[] = [null];

  function addUnknownStatement(line: string): void {
    ((source ??= {}).unknownStatements ??= []).push(line);
  }

  function ensureNode(id: string, label?: string, shape?: string, className?: string): FlowchartNode {
    if (!nodeMap.has(id)) {
      nodeMap.set(id, {
        type: 'node',
        id,
        parentId: parentStack[parentStack.length - 1],
        initialNodeId: null,
        // No label: Mermaid shows the id. An empty string would be a blank box.
        label: label ?? null,
        data: {},
        ...(shape && shape !== 'rectangle' && { shape }),
      });
    }
    const node = nodeMap.get(id)!;
    // Update label/shape if provided and node was auto-created
    if (label !== undefined) node.label = label;
    if (shape) {
      if (shape === 'rectangle' || shape === 'rect') delete node.shape;
      else node.shape = shape;
    }
    // Apply ::: inline class
    if (className) {
      if (!classAssignments[id]) classAssignments[id] = [];
      if (!classAssignments[id].includes(className)) classAssignments[id].push(className);
    }
    return node;
  }

  function ensureDeclaredNode({ id, label, shape, className, properties }: FlowchartNodeDeclaration): void {
    const node = ensureNode(id, label, shape, className);
    if (properties) node.data.properties = { ...node.data.properties, ...properties };
  }

  const statements = lines.slice(1).flatMap((line) => getTopLevelParts(line, ';'));
  for (const statement of statements) {
    const line = statement.trim();
    if (!line) continue;
    const propertyMatch = line.match(/^([^\s@]+)@\{([\s\S]+)\}$/);
    const propertyEdge = propertyMatch && edges.find((edge) => edge.id === propertyMatch[1]);
    if (propertyEdge && propertyMatch) {
      propertyEdge.data.properties = { ...propertyEdge.data.properties, ...getMermaidProperties(propertyMatch[2]) };
      continue;
    }
    if (propertyMatch) {
      const properties = getMermaidProperties(propertyMatch[2]);
      if (Object.keys(properties).some((key) => ['animate', 'animation', 'curve'].includes(key))) {
        edgeProperties.set(propertyMatch[1], { ...edgeProperties.get(propertyMatch[1]), ...properties });
        continue;
      }
    }

    // Mermaid 13 embedded diagram, its body set aside by getFlowchartEmbeds
    const embedMatch = line.match(/^mermaid\s+([A-Za-z0-9_][\w.-]*)\s*(?:\[\s*("[^"\n]*"|[^\]\n]*?)\s*\])?\s*\{\}$/);
    if (embedMatch && embedIndex < embeds.bodies.length) {
      const title = embedMatch[2];
      const node = ensureNode(embedMatch[1], title === undefined ? undefined : unescapeMermaidLabel(title.replace(/^"([\s\S]*)"$/, '$1')));
      node.data.embed = embeds.bodies[embedIndex++];
      continue;
    }

    // subgraph
    if (/^subgraph(?:\s|$)/.test(line)) {
      const subgraphMatch = line.match(/^subgraph\s+(\S+?)(?:\s*\[(.+)\])?\s*$/);
      const subId = subgraphMatch?.[1];
      if (subId === undefined || !(FLOWCHART_ID.test(subId) || /^"[^"]+"$/.test(subId))) {
        // Keep its statements in the enclosing group, and its `end` paired.
        parentStack.push(parentStack[parentStack.length - 1]);
        addUnknownStatement(line);
        continue;
      }
      ensureNode(subId, subgraphMatch![2] === undefined ? unescapeMermaidId(subId) : getDecodedNodeLabel(subgraphMatch![2]));
      parentStack.push(subId);
      continue;
    }

    // direction inside subgraph — store on parent node
    const dirMatch = line.match(/^direction\s+(TD|TB|BT|LR|RL)\s*$/);
    if (dirMatch) {
      const parentId = parentStack[parentStack.length - 1];
      if (parentId) {
        const parentNode = nodeMap.get(parentId);
        if (parentNode) {
          parentNode.data.direction = MERMAID_TO_DIRECTION[dirMatch[1]];
        }
      }
      continue;
    }

    if (line === 'end') {
      if (parentStack.length > 1) parentStack.pop();
      continue;
    }

    // classDef
    const classDefMatch = line.match(
      /^classDef\s+(\S+)\s+(.+)$/,
    );
    if (classDefMatch) {
      const className = classDefMatch[1];
      const propsStr = classDefMatch[2];
      const props = getMermaidStyle(propsStr);
      classDefs[className] = props;
      continue;
    }

    // class assignment: class A,B className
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

    // style directive
    const styleMatch = line.match(/^style\s+(\S+)\s+(.+)$/);
    if (styleMatch && FLOWCHART_ID.test(styleMatch[1])) {
      const nodeId = styleMatch[1];
      const propsStr = styleMatch[2];
      ensureNode(nodeId);
      const node = nodeMap.get(nodeId)!;
      const style = getMermaidStyle(propsStr);
      if (style.fill) node.color = style.fill;
      if (Object.keys(style).length > 0) {
        (node as any).style = { ...((node as any).style ?? {}), ...style };
      }
      continue;
    }

    // linkStyle <indices|default> prop:val,prop:val
    // Resolved onto edges after the full pass so recomputed indices stay
    // correct across later graph mutation.
    const linkStyleMatch = line.match(/^linkStyle\s+(default|[\d,\s]+)\s+(.+)$/);
    if (linkStyleMatch) {
      const props = getMermaidStyle(linkStyleMatch[2]);
      if (linkStyleMatch[1].trim() === 'default') {
        linkStyles.push({ indices: 'default', props });
      } else {
        const indices = linkStyleMatch[1]
          .split(',')
          .map((s) => parseInt(s.trim(), 10))
          .filter((n) => !Number.isNaN(n));
        linkStyles.push({ indices, props });
      }
      continue;
    }

    // click <nodeId> ["url"|call fn()|fn] ["tooltip"] [_target]
    // Two Mermaid forms: hyperlink and callback. Both captured structurally.
    const clickMatch = line.match(/^click\s+(\S+)\s+(.+)$/);
    if (clickMatch && FLOWCHART_ID.test(clickMatch[1])) {
      const nodeId = clickMatch[1];
      const rest = clickMatch[2].trim();
      const click = parseClick(rest);
      if (click) {
        ensureNode(nodeId);
        const node = nodeMap.get(nodeId)!;
        node.data.click = click;
        if (click.tooltip) node.data.tooltip = click.tooltip;
        // Populate legacy `link` field for href clicks (backward compatible).
        if (click.kind === 'href') node.data.link = click.target;
        continue;
      }
    }

    // Nodes, alone or linked: `A`, `A & B`, `A --> B & C --> D`
    const chain = FLOWCHART_KEYWORDS.has(line) ? undefined : getParsedChain(line);
    if (!chain) {
      addUnknownStatement(line);
      continue;
    }
    if (!chain.links.length) for (const node of chain.groups[0]) ensureDeclaredNode(node);
    for (const [index, { edgeId, ...info }] of chain.links.entries()) {
      const sources = chain.groups[index];
      const targets = chain.groups[index + 1];
      for (const [sourceIndex, source] of sources.entries()) {
        ensureDeclaredNode(source);
        for (const [targetIndex, target] of targets.entries()) {
          ensureDeclaredNode(target);
          const sourceId = source.id;
          const targetId = target.id;
          // Like Mermaid, an id on a fan of links names the last source's first link.
          const explicitId = sourceIndex === sources.length - 1 && targetIndex === 0 ? edgeId : undefined;
          edges.push({
            type: 'edge',
            id: explicitId ?? generateEdgeId(sourceId, targetId, edges.length),
            sourceId,
            targetId,
            label: info.label ? unescapeMermaidLabel(info.label) : '',
            mode: info.bidirectional ? 'bidirectional' : info.arrowType === 'none' ? 'undirected' : 'directed',
            data: {
              ...(explicitId && { explicitId: true }),
              ...(info.arrowToken && { arrowToken: info.arrowToken }),
              stroke: info.stroke,
              arrowType: info.arrowType,
              ...(info.endMarker !== 'arrow' && { endMarker: info.endMarker }),
              ...(info.startMarker && { startMarker: info.startMarker }),
              ...(info.bidirectional && { bidirectional: true }),
            },
          });
        }
      }
    }
  }

  // Apply class assignments to node data
  for (const [nodeId, classes] of Object.entries(classAssignments)) {
    const node = nodeMap.get(nodeId);
    if (node) {
      node.data.classes = classes;
      // Apply classDef styles to node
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

  // Resolve linkStyle lines onto edges. Index refers to edge declaration order.
  for (const ls of linkStyles) {
    if (ls.indices === 'default') {
      defaultLinkStyle = { ...(defaultLinkStyle ?? {}), ...ls.props };
      continue;
    }
    for (const idx of ls.indices) {
      const edge = edges[idx];
      if (edge) {
        edge.data.linkStyle = { ...(edge.data.linkStyle ?? {}), ...ls.props };
      }
    }
  }

  // Ids were kept entity-encoded throughout the pass so every internal
  // reference (node map keys, parentId, edge endpoints, class targets) stayed
  // mutually consistent. Decode them once here, at the boundary, back to their
  // raw form (e.g. `#40;root#41;` → `(root)`).
  const decodedNodes = Array.from(nodeMap.values()).map((node) => ({
    ...node,
    id: unescapeMermaidId(node.id),
    parentId: node.parentId == null ? node.parentId : unescapeMermaidId(node.parentId),
  }));
  for (const [id, properties] of edgeProperties) {
    const edge = edges.find((entry) => entry.id === id);
    if (edge) edge.data.properties = { ...edge.data.properties, ...properties };
    else ((source ??= {}).unknownStatements ??= []).push(`${id}@{ ${toMermaidProperties(properties)} }`);
  }
  const decodedEdges = edges.map((edge, index) => ({
    ...edge,
    id: edge.data.explicitId ? unescapeMermaidId(edge.id) : generateEdgeId(unescapeMermaidId(edge.sourceId), unescapeMermaidId(edge.targetId), index),
    sourceId: unescapeMermaidId(edge.sourceId),
    targetId: unescapeMermaidId(edge.targetId),
  }));

  return {
    id: '',
    mode: 'directed',
    initialNodeId: null,
    nodes: decodedNodes,
    edges: decodedEdges,
    data: {
      diagramType: 'flowchart',
      ...(swimlane && { swimlane: true as const }),
      ...(source && { source }),
      ...(Object.keys(classDefs).length > 0 && { classDefs }),
      ...(defaultLinkStyle && { defaultLinkStyle }),
      ...(directives.init && { init: directives.init }),
    },
    direction,
  };
}

// --- Embedded diagrams ---

/**
 * Sets aside Mermaid 13 embedded diagrams (`mermaid id["Title"]{ … }`) so
 * their bodies, which are other diagram types, are never read as flowchart
 * statements. Each block becomes `mermaid id["Title"]{}` in `text`; `bodies`
 * holds the exact text between each block's braces, in source order.
 *
 * Like Mermaid, blocks are line-based: an opener ends its line (it may follow
 * a `;`), and the block closes at the first line whose first non-blank
 * character is `}`, outside `%%` comment lines and nested blocks.
 */
function getFlowchartEmbeds(input: string): { text: string; bodies: string[] } {
  const bodies: string[] = [];
  const lines = input.split('\n');
  const output: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    const opener = getEmbedOpener(lines[index]);
    if (!opener) {
      output.push(lines[index]);
      continue;
    }
    let depth = 1;
    let close = index + 1;
    for (; close < lines.length; close++) {
      if (getEmbedOpener(lines[close])) depth++;
      else if (lines[close].trimStart().startsWith('}') && --depth === 0) break;
    }
    if (depth > 0) throw new Error('Mermaid flowchart: unclosed embedded diagram');
    const closing = lines[close];
    const brace = closing.indexOf('}');
    if (closing.slice(brace + 1).trim()) {
      throw new Error('Mermaid flowchart: an embedded diagram must end with `}` on its own line');
    }
    bodies.push([lines[index].slice(opener.length), ...lines.slice(index + 1, close), closing.slice(0, brace)].join('\n'));
    output.push(`${opener}}`);
    index = close;
  }
  return { text: output.join('\n'), bodies };
}

/** Whether `body` written as `mermaid id{body}` reads back as exactly that body. */
function isFlowchartEmbedBody(body: string): boolean {
  if (/^\s*$/.test(body)) return false;
  try {
    const { text, bodies } = getFlowchartEmbeds(`mermaid x{${body}}`);
    return text === 'mermaid x{}' && bodies.length === 1 && bodies[0] === body;
  } catch {
    return false;
  }
}

/** The opener of an embedded diagram block (`[A; ]mermaid id["T"]{`) on this line, without trailing blanks. */
function getEmbedOpener(line: string): string | undefined {
  if (line.trimStart().startsWith('%%')) return undefined;
  return line.match(EMBED_OPENER)?.[0];
}

const EMBED_OPENER = /^(?:[^;"%]*;)*\s*mermaid[ \t]+[A-Za-z0-9_][\w.-]*[ \t]*(?:\[[ \t]*(?:"[^"\n]*"|[^\]\n]*?)[ \t]*\])?[ \t]*\{(?=[ \t]*$)/;

// --- Serializer ---

/**
 * Converts a flowchart Graph to a Mermaid flowchart string.
 *
 * @example
 * const mermaid = toMermaidFlowchart(graph);
 * // "flowchart TD\n    A[Start] --> B{Decision}\n    ..."
 */
export function toMermaidFlowchart(graph: MermaidFlowchartGraph): string {
  const dir = DIRECTION_TO_MERMAID[graph.direction ?? 'down'] ?? 'TD';
  const gd = graph.data;

  const lines: string[] = getMermaidPreamble(graph.data ?? {});
  // Preserved %%{init}%% directives re-emitted at the very top.
  const initLine = directiveToString('init', gd?.init);
  if (initLine) lines.push(initLine);
  lines.push(`${gd?.swimlane ? 'swimlane-beta' : 'flowchart'} ${dir}`);

  // Emit classDefs
  if (gd?.classDefs) {
    for (const [name, props] of Object.entries(gd.classDefs)) {
      const propsStr = Object.entries(props)
        .map(([k, v]) => `${k}:${v}`)
        .join(',');
      lines.push(`    classDef ${name} ${propsStr}`);
    }
  }

  // Build children map for subgraph nesting
  const childrenMap = new Map<string | null, FlowchartNode[]>();
  for (const node of graph.nodes) {
    const pid = node.parentId ?? null;
    if (!childrenMap.has(pid)) childrenMap.set(pid, []);
    childrenMap.get(pid)!.push(node);
  }

  // Track which nodes are subgraph parents
  const isParent = new Set<string>();
  for (const node of graph.nodes) {
    if (childrenMap.has(node.id)) isParent.add(node.id);
  }

  // Recursive node/subgraph writer
  const stack: Array<{ node?: FlowchartNode; indent: string }> = (childrenMap.get(null) ?? []).slice().reverse().map((node) => ({ node, indent: '    ' }));
  while (stack.length) {
    const { node, indent } = stack.pop()!;
    if (!node) { lines.push(`${indent}end`); continue; }
    const mermaidId = getFlowchartId(node.id);
    const displayLabel = node.label || (mermaidId === node.id ? '' : getMermaidIdDisplay(node.id));
    if (isParent.has(node.id)) {
      const label = displayLabel ? `[${getMermaidShapeLabel(displayLabel)}]` : '';
      lines.push(`${indent}subgraph ${mermaidId}${label}`);
      if (node.data?.direction) lines.push(`${indent}    direction ${DIRECTION_TO_MERMAID[node.data.direction] ?? 'TD'}`);
      stack.push({ indent });
      for (const child of (childrenMap.get(node.id) ?? []).slice().reverse()) stack.push({ node: child, indent: indent + '    ' });
    } else if (node.data?.embed !== undefined) {
      if (!isFlowchartEmbedBody(node.data.embed)) {
        throw new Error('Mermaid flowchart: embedded diagram body must be a balanced, non-empty block');
      }
      lines.push(`${indent}mermaid ${mermaidId}${node.label ? `["${escapeMermaidLabel(node.label)}"]` : ''}{${node.data.embed}}`);
    } else {
      const shape = node.shape ?? 'rectangle';
      // Mermaid refuses `a[""]`, and a bare `a` has no label instead of an empty one.
      if (node.data?.properties || !SHAPE_TO_BRACKETS[shape] || node.label === '') {
        const properties = { ...(node.data?.properties ?? {}),
          ...((node.shape || node.data?.properties?.shape !== undefined) && { shape }), label: node.label ?? getMermaidIdDisplay(node.id) };
        lines.push(`${indent}${mermaidId}@{ ${toMermaidProperties(properties)} }`);
      } else {
        const brackets = SHAPE_TO_BRACKETS[shape] ?? ['[', ']'];
        const label = displayLabel ? `${brackets[0]}${getMermaidShapeLabel(displayLabel)}${brackets[1]}` : '';
        lines.push(`${indent}${mermaidId}${label}`);
      }
    }
  }

  for (const node of graph.nodes) {
    if (node.style && Object.keys(node.style).length) lines.push(`    style ${getFlowchartId(node.id)} ${Object.entries(node.style).map(([key, value]) => `${key}:${value}`).join(',')}`);
  }

  // Emit edges
  for (const edge of graph.edges) {
    const d = edge.data;
    let arrow: string;
    const mode = edge.mode ?? (graph.mode !== 'directed' ? getEdgeMode(graph, edge) : d?.bidirectional ? 'bidirectional' : d?.arrowType === 'none' ? 'undirected' : getEdgeMode(graph, edge));
    if (mode === 'undirected') arrow = d?.stroke === 'thick' ? '===' : d?.stroke === 'dotted' ? '-.-' : d?.stroke === 'invisible' ? '~~~' : '---';
    else if (mode === 'bidirectional') arrow = d?.stroke === 'thick' ? '<==>' : d?.stroke === 'dotted' ? '<-.->' : '<-->';
    else if (d?.stroke === 'invisible') {
      arrow = '~~~';
    } else if (d?.stroke === 'thick') {
      arrow = '==>';
    } else if (d?.stroke === 'dotted') {
      arrow = '-.->';
    } else {
      // Start marker prefix
      let prefix = '';
      if (d?.startMarker === 'circle') prefix = 'o';
      else if (d?.startMarker === 'cross') prefix = 'x';

      if (d?.endMarker === 'circle') arrow = `${prefix}--o`;
      else if (d?.endMarker === 'cross') arrow = `${prefix}--x`;
      else arrow = `${prefix}-->`;
    }
    if (d?.arrowToken) {
      const authored = getFlowchartArrowInfo(d.arrowToken);
      const authoredMode = authored?.bidirectional ? 'bidirectional' : authored?.arrowType === 'none' ? 'undirected' : 'directed';
      if (authoredMode === mode && authored?.stroke === d.stroke
        && authored.arrowType === d.arrowType && authored.endMarker === (d.endMarker ?? 'arrow')
        && authored.startMarker === d.startMarker) arrow = d.arrowToken;
    }

    let labelStr = '';
    if (edge.label) {
      labelStr = `|${escapeMermaidLabel(edge.label)}|`;
    }
    lines.push(
      `    ${getFlowchartId(edge.sourceId)} ${d?.explicitId ? `${getFlowchartId(edge.id)}@` : ''}${arrow}${labelStr} ${getFlowchartId(edge.targetId)}`,
    );
    if (d?.properties) lines.push(`    ${getFlowchartId(edge.id)}@{ ${toMermaidProperties(d.properties)} }`);
  }

  // Emit class assignments
  const classAssignments = new Map<string, string[]>();
  for (const node of graph.nodes) {
    if (node.data?.classes) {
      for (const cls of node.data.classes) {
        if (!classAssignments.has(cls)) classAssignments.set(cls, []);
        classAssignments.get(cls)!.push(node.id);
      }
    }
  }
  for (const [cls, nodeIds] of classAssignments) {
    lines.push(`    class ${nodeIds.map(getFlowchartId).join(',')} ${cls}`);
  }

  // Emit linkStyle directives with recomputed indices. Group edges that share
  // an identical style so multi-index `linkStyle 0,2 ...` lines round-trip.
  if (gd?.defaultLinkStyle) {
    const propsStr = Object.entries(gd.defaultLinkStyle)
      .map(([k, v]) => `${k}:${v}`)
      .join(',');
    lines.push(`    linkStyle default ${propsStr}`);
  }
  const styleGroups = new Map<string, number[]>();
  graph.edges.forEach((edge, idx) => {
    const ls = edge.data?.linkStyle;
    if (ls && Object.keys(ls).length > 0) {
      const key = Object.entries(ls)
        .map(([k, v]) => `${k}:${v}`)
        .join(',');
      if (!styleGroups.has(key)) styleGroups.set(key, []);
      styleGroups.get(key)!.push(idx);
    }
  });
  for (const [propsStr, indices] of styleGroups) {
    lines.push(`    linkStyle ${indices.join(',')} ${propsStr}`);
  }

  // Emit click directives (structured form; falls back to legacy `link` field).
  for (const node of graph.nodes) {
    const click = node.data?.click;
    if (click) {
      const tip = click.tooltip
        ? ` "${escapeMermaidLabel(click.tooltip)}"`
        : '';
      if (click.kind === 'href') {
        const target = click.linkTarget ? ` ${click.linkTarget}` : '';
        lines.push(
          `    click ${getFlowchartId(node.id)} href "${escapeMermaidLabel(click.target)}"${tip}${target}`,
        );
      } else {
        const kw = click.explicitCall ? 'call ' : '';
        lines.push(`    click ${getFlowchartId(node.id)} ${kw}${click.target}${tip}`);
      }
    } else if (node.data?.link) {
      const tip = node.data.tooltip ? ` "${escapeMermaidLabel(node.data.tooltip)}"` : '';
      lines.push(`    click ${getFlowchartId(node.id)} "${escapeMermaidLabel(node.data.link)}"${tip}`);
    }
  }

  return lines.join('\n');
}

/**
 * Bidirectional converter for Mermaid flowchart format.
 *
 * @example
 * const graph = mermaidFlowchartConverter.from(`
 * flowchart TD
 *     A --> B
 * `);
 * const str = mermaidFlowchartConverter.to(graph);
 */
export const mermaidFlowchartConverter: GraphFormatConverter<
  string, FlowchartNodeData, FlowchartEdgeData, FlowchartGraphData
> = createFormatConverter(toMermaidFlowchart, fromMermaidFlowchart);
