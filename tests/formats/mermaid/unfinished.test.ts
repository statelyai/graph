import mermaid from 'mermaid';
import { describe, expect, it } from 'vitest';
import type { Graph } from '../../../src';
import { toCytoscapeJSON } from '../../../src/formats/cytoscape';
import { toD2 } from '../../../src/formats/d2';
import { fromDGML, toDGML } from '../../../src/formats/dgml';
import { toDOT } from '../../../src/formats/dot';
import { fromDrawio, toDrawio } from '../../../src/formats/drawio';
import { toELK } from '../../../src/formats/elk';
import { toGEXF } from '../../../src/formats/gexf';
import { toGML } from '../../../src/formats/gml';
import { toGraphML } from '../../../src/formats/graphml';
import { toGraphvizJSON } from '../../../src/formats/graphviz-json';
import { toJGF } from '../../../src/formats/jgf';
import { toPlantUML } from '../../../src/formats/plantuml';
import { toTGF } from '../../../src/formats/tgf';
import { fromXYFlow, toXYFlow } from '../../../src/formats/xyflow';
import {
  fromMermaidBlock, fromMermaidClass, fromMermaidER, fromMermaidFlowchart, fromMermaidMindmap,
  fromMermaidRequirement, fromMermaidSequence, fromMermaidState,
  toMermaidBlock, toMermaidFlowchart, toMermaidMindmap, toMermaidState,
} from '../../../src/formats/mermaid';

const ids = (graph: Graph) => graph.nodes.map((node) => node.id);
const links = (graph: Graph) => graph.edges.map((edge) => [edge.sourceId, edge.label, edge.targetId]);
const unknown = (graph: Graph) => graph.data?.source?.unknownStatements;

/** For each diagram: a header, and lines Mermaid refuses that used to become nodes. */
const UNFINISHED: Array<[string, (source: string) => Graph, string, string[]]> = [
  ['flowchart', fromMermaidFlowchart, 'flowchart LR', [
    'a -->', '--> b', 'a --> b -->', 'a ---', 'a ==', 'a -.-', 'a -- text', 'a -- text -->', 'a -->|x', 'a -->|x|',
    'a[Open --> b', 'a --> b[Open', 'a --> b["x', 'a["x] --> b', 'a[(x) --> b', 'a --> b{', 'a --> b --> c[', 'a) --> b', 'a --> b]',
    'a & --> b', 'a --> & b', 'a --> b &', 'a --> b c', 'a --> b[x]c', 'a:::', 'a --> b:::', 'a --> b@{ shape: rect', 'a --> "b"', 'style', 'class',
  ]],
  ['state diagram', fromMermaidState, 'stateDiagram-v2', [
    'a -->', '--> b', 'a-->b-->c', 'a --> b{', 'a{ --> b', 'a --> :', 'a --> b:::', 'a::: --> b', 'note right of a:', 'note right of a',
  ]],
  ['class diagram', fromMermaidClass, 'classDiagram', [
    'A -->', '<|-- B', 'A --* ', 'A --|>', 'A --> B --> C', 'A --> "1', 'A "1 --> B', 'A "1" --> "2"',
    'class A["x', 'class A[', 'class A~T', 'A~T --> B', 'class A:::', 'A[x] --> B', 'A:::foo --> B',
  ]],
  ['ER diagram', fromMermaidER, 'erDiagram', [
    'A ||--o{', 'A ||--|| B[ : x', 'A[x ||--o{ B : x', 'A::: ||--o{ B : x', 'A }--{ B : x', '["x"] {',
  ]],
  ['sequence diagram', fromMermaidSequence, 'sequenceDiagram', [
    'A->>: x', 'A->>+: x', 'A->>B->>C: x', 'Note over A,: x', 'Note over ,A: x', 'participant A->>B', 'activate A->>',
  ]],
  ['block diagram', fromMermaidBlock, 'block-beta', ['a[ ', 'block:', 'a::2']],
  ['mindmap', fromMermaidMindmap, 'mindmap', ['a[', 'a(x', '((x', '["x', '{{x', '::icon(']],
];

describe.each(UNFINISHED)('unfinished lines in a %s', (_name, from, header, lines) => {
  it.each(lines)('%s is kept as text, not read as nodes', async (line) => {
    const source = `${header}\n  ${line}\n`;
    await expect(mermaid.parse(source)).rejects.toThrow();
    const graph = from(source);
    expect(ids(graph)).toEqual([]);
    expect(graph.edges).toEqual([]);
    expect(unknown(graph)).toEqual([line.trim()]);
  });
});

describe('lines around an unfinished one', () => {
  it('keeps the rest of a flowchart, in the right groups', () => {
    const graph = fromMermaidFlowchart('flowchart LR\n subgraph one\n  subgraph two[Open\n   a --> b\n  end\n  c -->\n  d\n end\n e; f[; g');
    expect(graph.nodes.map((node) => [node.id, node.parentId])).toEqual([['one', null], ['a', 'one'], ['b', 'one'], ['d', 'one'], ['e', null]]);
    expect(unknown(graph)).toEqual(['subgraph two[Open', 'c -->', 'f[; g']);
  });
  it('keeps the rest of a state diagram, in the right states', () => {
    const graph = fromMermaidState('stateDiagram-v2\n state one {\n  state "two {\n   a --> b\n  }\n  c\n }\n note left of c\n d --> e:');
    expect(graph.nodes.map((node) => [node.id, node.parentId])).toEqual([['one', null], ['a', 'one'], ['b', 'one'], ['c', 'one'], ['d', null], ['e', null]]);
    expect(links(graph)).toEqual([['a', '', 'b'], ['d', '', 'e']]);
  });
  it('gives the members of an unfinished class to no other class', () => {
    const graph = fromMermaidClass('classDiagram\n namespace N {\n  class A["x {\n   id : int\n  }\n  class B\n }\n class C');
    expect(graph.nodes.map((node) => [node.id, node.parentId])).toEqual([['N', null], ['B', 'N'], ['C', null]]);
  });
  it('keeps the blocks of a row that can be read', () => {
    const graph = fromMermaidBlock('block-beta\n a["A"] space b[\n block:\n  c\n end\n d');
    expect(graph.nodes.map((node) => [node.id, node.parentId])).toEqual([['a', null], ['c', null], ['d', null]]);
    expect(unknown(graph)).toEqual(['a["A"] space b[', 'block:']);
  });
});

describe('complete lines that used to be misread as extra nodes', () => {
  it.each([
    ['foo-->box', [['foo', '', 'box']]],
    ['a x--x b', [['a', '', 'b']]],
    ['a-- yes -->b', [['a', 'yes', 'b']]],
    ['a -- yes --- b', [['a', 'yes', 'b']]],
    ['a == yes ==> b -. no .-> c', [['a', 'yes', 'b'], ['b', 'no', 'c']]],
    ['a -- "x --> y" --> b', [['a', '"x --> y"', 'b']]],
    ['a <-- both --> b', [['a', 'both', 'b']]],
    ['a["x:::y"] --> b[x --> y]', [['a', '', 'b']]],
    ['a[x]@{ shape: circle } --> b', [['a', '', 'b']]],
  ])('flowchart %s', async (line, expected) => {
    await mermaid.parse(`flowchart LR\n${line}`);
    const graph = fromMermaidFlowchart(`flowchart LR\n${line}`);
    expect(links(graph)).toEqual(expected);
    expect(graph.nodes).toHaveLength(expected.length + 1);
    expect(links(fromMermaidFlowchart(toMermaidFlowchart(graph)))).toEqual(expected);
  });
  it('reads `a & b` without a link', () => {
    expect(ids(fromMermaidFlowchart('flowchart LR\n a & b[B]'))).toEqual(['a', 'b']);
  });
  it('gives the id of a fan of links to one link', () => {
    const graph = fromMermaidFlowchart('flowchart LR\n a & b e1@--> c & d');
    expect(graph.edges.map((edge) => edge.id)).toEqual(['a-c-0', 'a-d-1', 'e1', 'b-d-3']);
  });
  it('reads class labels and styles in the declaration', () => {
    const graph = fromMermaidClass('classDiagram\n class A["Label"]:::hot {\n  +int id\n }\n class B:::hot');
    expect(graph.nodes.map((node) => [node.id, node.label, node.data.classes])).toEqual([['A', 'Label', ['hot']], ['B', 'B', ['hot']]]);
    expect(graph.nodes[0].data.members).toHaveLength(1);
  });
  it('reads a styled ER entity as the entity', () => {
    const graph = fromMermaidER('erDiagram\n A:::hot ||--o{ B:::hot : has\n C:::hot {\n  int id\n }\n D["Dee"]:::hot');
    expect(links(graph)).toEqual([['A', 'has', 'B']]);
    expect(ids(graph)).toEqual(['A', 'B', 'C', 'D']);
  });
  it('reads `state a{` and block links between shapes', () => {
    expect(ids(fromMermaidState('stateDiagram-v2\n state a{\n  b\n }'))).toEqual(['a', 'b']);
    const graph = fromMermaidBlock('block-beta\n a["A a"] -- "x" --> b("B")');
    expect(graph.nodes.map((node) => [node.id, node.label])).toEqual([['a', 'A a'], ['b', 'B']]);
    expect(links(graph)).toEqual([['a', 'x', 'b']]);
  });
});

it('writes ids that are Mermaid keywords so that they can be read back', async () => {
  const graph = fromMermaidFlowchart('flowchart LR\n a --> b');
  graph.nodes[0].id = graph.edges[0].sourceId = 'class';
  graph.nodes[1].id = graph.edges[0].targetId = 'end';
  const source = toMermaidFlowchart(graph);
  await mermaid.parse(source);
  expect(ids(fromMermaidFlowchart(source))).toEqual(['class', 'end']);
  const state = fromMermaidState('stateDiagram-v2\n a');
  state.nodes[0].id = state.nodes[0].label = 'state';
  expect(ids(fromMermaidState(toMermaidState(state)))).toEqual(['state']);
});

describe('nodes written without a label', () => {
  const graph = fromMermaidFlowchart('flowchart LR\n a --> b[B]') as any;

  it('have none, unlike boxes that are blank on purpose', () => {
    expect(graph.nodes.map((node: any) => node.label)).toEqual([null, 'B']);
    const blank = fromMermaidFlowchart('flowchart LR\n a[ ]');
    expect(blank.nodes[0].label).toBe(' ');
    expect(fromMermaidFlowchart(toMermaidFlowchart(blank)).nodes[0].label).toBe(' ');
    expect(toMermaidFlowchart(graph)).toContain('\n    a\n');
  });
  it('are named in other diagram types too', () => {
    const block = fromMermaidBlock('block-beta\n a b:2');
    expect(block.nodes.map((node) => node.label)).toEqual(['a', 'b']);
    expect(toMermaidBlock(block)).toBe('block-beta\n    a\n    b:2');
    expect(fromMermaidRequirement('requirementDiagram\nrequirement r {\n}').nodes[0].label).toBeNull();
  });
  it.each<[string, (graph: any) => unknown]>([
    ['DOT', toDOT], ['GraphML', toGraphML], ['GEXF', toGEXF], ['GML', toGML], ['JGF', toJGF], ['ELK', toELK], ['Graphviz JSON', toGraphvizJSON], ['D2', toD2],
  ])('%s leaves the label out, so that readers fall back to the id', (_name, to) => {
    const output = to({ ...graph, edges: [] });
    const text = typeof output === 'string' ? output : JSON.stringify(output, (key, value) => (key === '__statelyai' ? undefined : value));
    expect(text).not.toMatch(/label\s*[=:]?\s*""|"(?:label|text)"\s*:\s*""/i);
  });
  it('tools that draw only the label get the id', () => {
    expect(toXYFlow(graph).nodes[0].data.label).toBe('a');
    expect(toCytoscapeJSON(graph).elements.nodes[0].data.label).toBe('a');
    expect(toDrawio(graph)).toContain('label="a"');
    expect(toPlantUML(graph)).toContain('"a"');
    expect(toTGF(graph)).toMatch(/^a\b/);
    const { data: _data, direction: _direction, ...plain } = graph;
    expect(fromDGML(toDGML({ ...plain, edges: [] })).nodes[0].label).toBe('a');
  });
  it('still have no label after a round trip through those tools', () => {
    expect(fromXYFlow(toXYFlow(graph)).nodes[0].label).toBeNull();
    expect(fromDrawio(toDrawio(graph)).nodes[0].label).toBeNull();
  });
});

describe('labels and links that are written out read back the same', () => {
  it.each([
    'a["Phase (draft"]', 'a["Phase (draft"] --> b["x] y"]', 'a{{"x )y{"}}', 'subgraph g["p (q"]\n b\n end', 'a@{ label: "" }',
    'A --> B id@x--x C', 'A --> B id@o--o C', 'A id@--o C',
  ])('flowchart %j', async (line) => {
    const graph = fromMermaidFlowchart(`flowchart TD\n ${line}`);
    expect(unknown(graph)).toBeUndefined();
    const output = toMermaidFlowchart(graph);
    await mermaid.parse(output);
    const reread = fromMermaidFlowchart(output);
    expect(reread.nodes).toEqual(graph.nodes);
    expect(reread.edges.map((edge) => [edge.id, edge.data])).toEqual(graph.edges.map((edge) => [edge.id, edge.data]));
  });

  it('keeps an empty label apart from no label', async () => {
    const graph = fromMermaidFlowchart('flowchart TD\n a[""] --> b');
    expect(graph.nodes.map((node) => node.label)).toEqual(['', null]);
    const output = toMermaidFlowchart(graph);
    await mermaid.parse(output);
    expect(fromMermaidFlowchart(output).nodes.map((node) => node.label)).toEqual(['', null]);
  });

  it('reads subgraph titles without their quotes', () => {
    expect(fromMermaidFlowchart('flowchart TD\n subgraph g["One"]\n b\n end').nodes[0].label).toBe('One');
  });

  it.each(['Notes #40;optional', 'b["Notes (optional"]', '#93; x'])('mindmap %j', async (line) => {
    const graph = fromMermaidMindmap(`mindmap\n root\n  ${line}`);
    expect(ids(graph)).toHaveLength(2);
    const output = toMermaidMindmap(graph);
    await mermaid.parse(output);
    expect(fromMermaidMindmap(output).nodes).toEqual(graph.nodes);
  });
});

it('does not join neighboring blocks into one end of a link', () => {
  const graph = fromMermaidBlock('block-beta\n a[A] b[B] --> c[C]');
  expect(graph.nodes.map((node) => [node.id, node.label])).toEqual([['a', 'A'], ['b', 'B'], ['c', 'C']]);
  expect(graph.edges).toEqual([]);
  expect(unknown(graph)).toEqual(['a[A] b[B] --> c[C]']);
});

it('reads a large state diagram without notes in linear time', () => {
  const transitions = Array.from({ length: 20_000 }, (_, i) => `s${i} --> s${i + 1}`);
  const start = performance.now();
  expect(fromMermaidState(`stateDiagram-v2\n${transitions.join('\n')}`).edges).toHaveLength(20_000);
  expect(performance.now() - start).toBeLessThan(2_000);
});
