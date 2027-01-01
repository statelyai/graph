import { describe, expect, it } from 'vitest';
import { fromMermaidAgentflow, toMermaidAgentflow, type MermaidAgentflowGraph } from '../../../src/formats/mermaid/agentflow';
import { fromMermaidKanban, toMermaidKanban, type MermaidKanbanGraph } from '../../../src/formats/mermaid/kanban';
import { fromMermaidTreeView, toMermaidTreeView, type MermaidTreeViewGraph } from '../../../src/formats/mermaid/tree-view';
import { fromMermaidFlowchart, toMermaidFlowchart } from '../../../src/formats/mermaid/flowchart';
import { mermaidAgentflowDocumentConverter, mermaidKanbanDocumentConverter, mermaidTreeViewDocumentConverter } from '../../../src/formats/mermaid/document';
import { mermaidAgentflowConverter, mermaidKanbanConverter, mermaidTreeViewConverter } from '../../../src/formats/mermaid';

const agentflow = `agentflow LR
  flow research[Research]
    q@{ shape: input, label: "Question" }
    s[[Search]]
    d{Enough?}
    flow inner
      n(Note)
    end
  end
  connector out
  r@{ shape: refdoc, label: "Report" }
  act{{Publish}}
  bare
  global
    g[Guard]
    connector gc
  end
  q --> s --> d
  d -->|yes| r
  d --x q
  r -.- out
  r --> act`;

describe('Mermaid agentflow', () => {
  it('maps vertex kinds, flows, connectors, globals and link semantics', () => {
    const graph = fromMermaidAgentflow(agentflow);
    expect(graph.direction).toBe('right');
    const node = (id: string) => graph.nodes.find((entry) => entry.id === id)!;
    expect(node('research')).toMatchObject({ label: 'Research', parentId: null, data: { kind: 'flow' } });
    expect(node('inner')).toMatchObject({ label: null, parentId: 'research', data: { kind: 'flow' } });
    expect(node('q')).toMatchObject({ label: 'Question', parentId: 'research', data: { kind: 'input' } });
    expect(node('s').data.kind).toBe('tool');
    expect(node('d').data.kind).toBe('decision');
    expect(node('n')).toMatchObject({ label: 'Note', parentId: 'inner', data: { kind: 'task' } });
    expect(node('r').data.kind).toBe('refdoc');
    expect(node('act').data.kind).toBe('action');
    expect(node('bare')).toMatchObject({ label: null, data: { kind: 'task' } });
    expect(node('out')).toMatchObject({ label: null, data: { kind: 'connector' } });
    expect(node('g')).toMatchObject({ parentId: null, data: { kind: 'task', global: true } });
    expect(node('gc').data).toEqual({ kind: 'connector', global: true });
    expect(graph.edges.map((edge) => [edge.sourceId, edge.targetId, edge.label, edge.mode, edge.data.semantic])).toEqual([
      ['q', 's', null, 'directed', 'sequence'], ['s', 'd', null, 'directed', 'sequence'], ['d', 'r', 'yes', 'directed', 'sequence'],
      ['d', 'q', null, 'directed', 'failure'], ['r', 'out', null, 'undirected', 'reference'], ['r', 'act', null, 'directed', 'sequence'],
    ]);
    expect(fromMermaidAgentflow(toMermaidAgentflow(graph))).toEqual(graph);
    expect(mermaidAgentflowConverter.from(mermaidAgentflowConverter.to(graph))).toEqual(graph);
  });

  it('reads aliases, data shapes, top-level direction and labels later mentions give', () => {
    const graph = fromMermaidAgentflow('agentflow-beta\n  direction BT\n  a@{ shape: subroutine }\n  b@{ label: "Only label" }\n  a --> c[Late]\n  c\n  a -->|"q #quot;x#quot;"| b');
    expect(graph.direction).toBe('up');
    expect(graph.nodes.map((node) => [node.id, node.label, node.data.kind])).toEqual([['a', 'a', 'tool'], ['b', 'Only label', 'task'], ['c', 'Late', 'task']]);
    expect(graph.edges[1].label).toBe('q "x"');
    expect(fromMermaidAgentflow(toMermaidAgentflow(graph))).toEqual(graph);
  });

  it('escapes labels and writes every kind', () => {
    const graph = fromMermaidAgentflow('agentflow\n  a[A]\n  b[[B]]\n  c[/C/]\n  d{D}\n  e{{E}}\n  f@{ shape: refdoc, label: "F" }');
    for (const node of graph.nodes) node.label = `x/[y] (z) "q" #1 ${node.id}`;
    graph.edges.push({ type: 'edge', id: 'e', sourceId: 'a', targetId: 'b', label: 'a|b', data: { semantic: 'failure' } });
    const text = toMermaidAgentflow(graph);
    expect(text).toContain('c[/x#47;#91;y#93; #40;z#41; #quot;q#quot; #35;1 c/]');
    expect(text).toContain('a --x|a#124;b| b');
    expect(fromMermaidAgentflow(text).nodes.map((node) => node.label)).toEqual(graph.nodes.map((node) => node.label));
  });

  it.each([
    ['flow end', 'agentflow\n  end'],
    ['unclosed', 'agentflow\n  flow a\n  b'],
    ['statement', 'agentflow\n  style a fill:red'],
    ['shape', 'agentflow\n  a@{ shape: cylinder }'],
    ['data key', 'agentflow\n  a@{ icon: x }'],
    ['vertex', 'agentflow\n  a((round))'],
    ['bad vertex', 'agentflow\n  a --> !b'],
    ['reserved', 'agentflow\n  connectors'],
    ['flow reuse', 'agentflow\n  a\n  flow a\n  end'],
    ['connector reuse', 'agentflow\n  a\n  connector a'],
    ['connector shape', 'agentflow\n  connector a\n  a[Label]'],
    ['nested direction', 'agentflow\n  flow f\n    direction LR\n  end'],
    ['header', 'agentflow TX'],
  ])('rejects unsupported %s', (_name, source) => {
    expect(() => fromMermaidAgentflow(source)).toThrow(/Mermaid Agentflow/);
  });

  it.each<[string, (graph: MermaidAgentflowGraph) => void]>([
    ['reserved ids', (graph) => { graph.nodes[0].id = 'end'; }],
    ['ports', (graph) => { graph.nodes[0].ports = [{ name: 'p', direction: 'inout', data: null }]; }],
    ['non-flow parents', (graph) => { graph.nodes[1].parentId = 'b'; }],
    ['global children', (graph) => { graph.nodes[1].data.global = true; }],
    ['connector labels', (graph) => { graph.nodes[2].label = 'other'; }],
    ['empty labels', (graph) => { graph.nodes[1].label = ''; }],
    ['invalid kinds', (graph) => { (graph.nodes[1].data as any).kind = 'cylinder'; graph.nodes[1].label = 'x'; }],
    ['missing endpoints', (graph) => { graph.edges[0].targetId = 'missing'; }],
    ['links to flows', (graph) => { graph.edges[0].targetId = 'f'; }],
    ['link ports', (graph) => { graph.edges[0].sourcePort = 'p'; }],
    ['bidirectional links', (graph) => { graph.edges[0].mode = 'bidirectional'; }],
  ])('refuses to write %s', (_name, mutate) => {
    const graph = fromMermaidAgentflow('agentflow\n  flow f\n    a[A]\n  end\n  connector c\n  b\n  a --> b');
    mutate(graph);
    expect(() => toMermaidAgentflow(graph)).toThrow(/Mermaid/);
  });

  it('assigns flow and global membership the way Mermaid does', () => {
    const parents = (source: string) => Object.fromEntries(fromMermaidAgentflow(source).nodes.map((node) => [node.id, [node.parentId, node.data.global ?? false]]));
    // A top-level mention does not stop a later flow from owning the vertex.
    expect(parents('agentflow\n  a --> b\n  flow f\n    a\n  end')).toMatchObject({ a: ['f', false], b: [null, false] });
    // The first flow that mentions a vertex owns it.
    expect(parents('agentflow\n  flow f1\n    b --> a\n  end\n  flow f2\n    a[Declared]\n  end')).toMatchObject({ a: ['f1', false] });
    // A mention inside a global block makes the vertex global and flowless, before or after flows.
    expect(parents('agentflow\n  flow f\n    a --> b\n  end\n  global\n    a\n  end')).toMatchObject({ a: [null, true], b: ['f', false] });
    expect(parents('agentflow\n  global\n    a\n  end\n  flow f\n    a --> b\n  end')).toMatchObject({ a: [null, true], b: ['f', false] });
    expect(parents('agentflow\n  flow f\n    global\n      a\n    end\n  end')).toMatchObject({ a: [null, true] });
  });

  it('keeps unsupported agentflow source in documents', () => {
    const source = 'agentflow\n  a --> b\n  style a fill:red';
    const document = mermaidAgentflowDocumentConverter.from(source);
    expect(document.graph).toBeNull();
    expect(mermaidAgentflowDocumentConverter.to(document)).toBe(source);
    expect(mermaidAgentflowDocumentConverter.from(agentflow).graph).not.toBeNull();
  });
});

const kanban = `kanban
  todo[Todo]
    t1[Write spec]@{ ticket: MC-1, assigned: 'david', priority: "Very High" }
    [Loose card]
    plain
  done
    t2[Ship it]`;

describe('Mermaid kanban', () => {
  it('maps columns, cards and item data', () => {
    const graph = fromMermaidKanban(kanban);
    expect(graph.nodes.map((node) => [node.id, node.label, node.parentId, node.data])).toEqual([
      ['todo', 'Todo', null, { kind: 'column' }],
      ['t1', 'Write spec', 'todo', { kind: 'card', ticket: 'MC-1', assigned: 'david', priority: 'Very High' }],
      ['Loose card', 'Loose card', 'todo', { kind: 'card' }],
      ['plain', null, 'todo', { kind: 'card' }],
      ['done', null, null, { kind: 'column' }],
      ['t2', 'Ship it', 'done', { kind: 'card' }],
    ]);
    const text = toMermaidKanban(graph);
    expect(text).toContain('    [Loose card]');
    expect(fromMermaidKanban(text)).toEqual(graph);
    expect(mermaidKanbanConverter.from(mermaidKanbanConverter.to(graph))).toEqual(graph);
  });

  it.each([
    ['statement', 'kanban\n  a[A] extra'],
    ['outdent', 'kanban\n    a\n  b'],
    ['empty label', 'kanban\n  a[]'],
    ['column data', 'kanban\n  a@{ ticket: x }'],
    ['data key', 'kanban\n  a\n    b@{ icon: x }'],
    ['empty data', 'kanban\n  a\n    b@{ ticket: }'],
    ['duplicate', 'kanban\n  a\n  a'],
  ])('rejects unsupported %s', (_name, source) => {
    expect(() => fromMermaidKanban(source)).toThrow(/Mermaid/);
  });

  it.each<[string, (graph: MermaidKanbanGraph) => void]>([
    ['links', (graph) => { graph.edges.push({ type: 'edge', id: 'e', sourceId: 'a', targetId: 'b', data: null }); }],
    ['nested cards', (graph) => { graph.nodes.push({ type: 'node', id: 'c', parentId: 'b', data: { kind: 'card' } }); }],
    ['kind mismatch', (graph) => { graph.nodes[0].data.kind = 'card'; }],
    ['ports', (graph) => { graph.nodes[1].ports = [{ name: 'p', direction: 'inout', data: null }]; }],
    ['empty labels', (graph) => { graph.nodes[1].label = ''; }],
    ['column data', (graph) => { graph.nodes[0].data.ticket = 'x'; }],
    ['empty data', (graph) => { graph.nodes[1].data.assigned = ''; }],
  ])('refuses to write %s', (_name, mutate) => {
    const graph = fromMermaidKanban('kanban\n  a\n    b');
    mutate(graph);
    expect(() => toMermaidKanban(graph)).toThrow(/Mermaid Kanban/);
  });

  it('keeps unsupported kanban source in documents', () => {
    const source = 'kanban\n  a\n    b@{ icon: x }';
    const document = mermaidKanbanDocumentConverter.from(source);
    expect(document.graph).toBeNull();
    expect(mermaidKanbanDocumentConverter.to(document)).toBe(source);
  });
});

const treeView = `treeView-beta
  title Repo
  src/
    index.ts ## entry point
    lib/ icon(folder)
      util.ts icon(logos:typescript) :::highlight
      empty.ts icon() ##
  "my notes.md"
  'it''s'`;

describe('Mermaid tree view', () => {
  it('maps rows to a path-id tree with annotations', () => {
    const graph = fromMermaidTreeView(treeView.replace("\n  'it''s'", "\n  'single'"));
    expect(graph.data.title).toBe('Repo');
    expect(graph.nodes.map((node) => [node.id, node.label, node.parentId, node.data])).toEqual([
      ['src', 'src', null, { directory: true }],
      ['src/index.ts', 'index.ts', 'src', { description: 'entry point' }],
      ['src/lib', 'lib', 'src', { directory: true, icon: 'folder' }],
      ['src/lib/util.ts', 'util.ts', 'src/lib', { icon: 'logos:typescript', className: 'highlight' }],
      ['src/lib/empty.ts', 'empty.ts', 'src/lib', { icon: 'none' }],
      ['my notes.md', 'my notes.md', null, {}],
      ['single', 'single', null, {}],
    ]);
    expect(fromMermaidTreeView(toMermaidTreeView(graph))).toEqual(graph);
    expect(mermaidTreeViewConverter.from(mermaidTreeViewConverter.to(graph))).toEqual(graph);
  });

  it('quotes names that would read as syntax', () => {
    const graph = fromMermaidTreeView('treeView-beta\n  a');
    graph.nodes[0].label = 'a/b ## not a description';
    const text = toMermaidTreeView(graph);
    expect(text).toContain('"a/b ## not a description"');
    expect(fromMermaidTreeView(text).nodes[0].label).toBe('a/b ## not a description');
  });

  it('keeps a quoted directory slash inside the quotes', () => {
    const graph = fromMermaidTreeView('treeView-beta\n  "my dir/"\n    "a/b"\n    "x/y/"\n      c');
    expect(graph.nodes.map((node) => [node.id, node.label, node.data.directory ?? false])).toEqual([
      ['my dir', 'my dir', true], ['my dir/a/b', 'a/b', false], ['my dir/x/y', 'x/y', true], ['my dir/x/y/c', 'c', false],
    ]);
    const text = toMermaidTreeView(graph);
    expect(text).toContain('"x/y/"');
    expect(text).toContain('"a/b"');
    expect(fromMermaidTreeView(text)).toEqual(graph);
    expect(() => fromMermaidTreeView('treeView-beta\n  "my dir"/')).toThrow(/inside/);
    graph.nodes[1].label = 'trailing/';
    expect(() => toMermaidTreeView(graph)).toThrow(/trailing slash/);
  });

  it.each([
    ['box drawing', 'treeView-beta\n  ├── a'],
    ['accessibility', 'treeView-beta\n  accTitle: x'],
    ['empty name', 'treeView-beta\n  /'],
    ['annotation', 'treeView-beta\n  a :::'],
    ['duplicate', 'treeView-beta\n  a\n  a'],
  ])('rejects unsupported %s', (_name, source) => {
    expect(() => fromMermaidTreeView(source)).toThrow(/Mermaid/);
  });

  it.each<[string, (graph: MermaidTreeViewGraph) => void]>([
    ['links', (graph) => { graph.edges.push({ type: 'edge', id: 'e', sourceId: 'a', targetId: 'a/b', data: null }); }],
    ['multi-line titles', (graph) => { graph.data.title = 'a\nb'; }],
    ['ports', (graph) => { graph.nodes[0].ports = [{ name: 'p', direction: 'inout', data: null }]; }],
    ['quoted names', (graph) => { graph.nodes[0].label = 'a"b'; }],
    ['invalid icons', (graph) => { graph.nodes[0].data.icon = 'a b'; }],
    ['invalid classes', (graph) => { graph.nodes[0].data.className = 'a b'; }],
    ['multi-line descriptions', (graph) => { graph.nodes[0].data.description = 'a\nb'; }],
  ])('refuses to write %s', (_name, mutate) => {
    const graph = fromMermaidTreeView('treeView-beta\n  a/\n    b');
    mutate(graph);
    expect(() => toMermaidTreeView(graph)).toThrow(/Mermaid TreeView/);
  });

  it('keeps unsupported tree view source in documents', () => {
    const source = 'treeView-beta\n  ├── a';
    const document = mermaidTreeViewDocumentConverter.from(source);
    expect(document.graph).toBeNull();
    expect(mermaidTreeViewDocumentConverter.to(document)).toBe(source);
  });
});

describe('Mermaid 13 flowchart additions', () => {
  it('reads and writes swimlane headers', () => {
    const graph = fromMermaidFlowchart('swimlane-beta LR\n  subgraph Sales\n    A[Order]\n  end\n  A --> B');
    expect(graph).toMatchObject({ direction: 'right', data: { swimlane: true } });
    expect(toMermaidFlowchart(graph).split('\n')[0]).toBe('swimlane-beta LR');
    expect(fromMermaidFlowchart('swimlane\n  A').direction).toBe('down');
    expect(fromMermaidFlowchart('flowchart TD\n  A').data.swimlane).toBeUndefined();
    expect(() => fromMermaidFlowchart('flowchart\n  A')).toThrow(/header/);
  });

  it('keeps embedded diagram bodies verbatim', () => {
    const body = '\n    sequenceDiagram\n      %% a comment\n      Alice->>Bob: "}" {x}\n  ';
    const source = `flowchart TD\n  A --> seq\n  mermaid seq["Sequence"]{${body}}\n  mermaid bare{\n    pie\n  }`;
    const graph = fromMermaidFlowchart(source);
    expect(graph.nodes.map((node) => [node.id, node.label, node.data.embed])).toEqual([
      ['A', null, undefined], ['seq', 'Sequence', body], ['bare', null, '\n    pie\n  '],
    ]);
    expect(graph.data.source).toBeUndefined();
    const text = toMermaidFlowchart(graph);
    expect(text).toContain(`mermaid seq["Sequence"]{${body}}`);
    expect(fromMermaidFlowchart(text)).toEqual(graph);
  });

  it('finds embeds after `;` and with hyphenated ids, closing them line by line like Mermaid', () => {
    const body = '\n    flowchart LR\n      %% a } in a comment\n      x["a}b"] --> y{dec}\n      mermaid inner{\n        pie\n      }\n  ';
    const graph = fromMermaidFlowchart(`flowchart TD\n  A; mermaid build-step["Build"]{${body}}\n  A --> build-step`);
    expect(graph.nodes.map((node) => [node.id, node.label, node.data.embed])).toEqual([
      ['A', null, undefined], ['build-step', 'Build', body],
    ]);
    expect(graph.edges.map((edge) => [edge.sourceId, edge.targetId])).toEqual([['A', 'build-step']]);
    expect(fromMermaidFlowchart(toMermaidFlowchart(graph))).toEqual(graph);
    // Comment lines never open or close a block.
    expect(fromMermaidFlowchart('flowchart TD\n  %% mermaid x{\n  A').nodes.map((node) => node.id)).toEqual(['A']);
    expect(() => fromMermaidFlowchart('flowchart TD\n  mermaid c{\n    pie\n  } ; c --> D')).toThrow(/own line/);
  });

  it('rejects unclosed or unbalanced embedded diagrams', () => {
    expect(() => fromMermaidFlowchart('flowchart TD\n  mermaid a{\n  pie')).toThrow(/unclosed embedded/);
    const graph = fromMermaidFlowchart('flowchart TD\n  mermaid a{\n  pie\n}');
    graph.nodes[0].data.embed = '\n  pie }';
    expect(() => toMermaidFlowchart(graph)).toThrow(/embedded diagram/);
    graph.nodes[0].data.embed = '  ';
    expect(() => toMermaidFlowchart(graph)).toThrow(/embedded diagram/);
  });
});
