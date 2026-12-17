// @vitest-environment jsdom
import mermaid from 'mermaid';
import { describe, expect, it } from 'vitest';
import { fromMermaidArchitecture, toMermaidArchitecture } from '../../src/formats/mermaid/architecture';
import { fromMermaidRequirement, toMermaidRequirement } from '../../src/formats/mermaid/requirement';
import { fromMermaidSankey, toMermaidSankey } from '../../src/formats/mermaid/sankey';
import { fromMermaidGitGraph, toMermaidGitGraph } from '../../src/formats/mermaid/git-graph';
import { fromMermaidC4, toMermaidC4 } from '../../src/formats/mermaid/c4';
import { fromMermaidUseCase, toMermaidUseCase } from '../../src/formats/mermaid/use-case';
import { fromMermaidAgentflow, toMermaidAgentflow } from '../../src/formats/mermaid/agentflow';
import { fromMermaidKanban, toMermaidKanban } from '../../src/formats/mermaid/kanban';
import { fromMermaidTreeView, toMermaidTreeView } from '../../src/formats/mermaid/tree-view';
import { fromMermaidFlowchart, toMermaidFlowchart } from '../../src/formats/mermaid/flowchart';
mermaid.initialize({ startOnLoad: false, securityLevel: 'strict' });
import corpus from './fixtures/mermaid-expanded.json';
import { getNativeMermaidModel, getNativeMermaidPackageDirectory, getNativeMermaidSemantics, getNativeMermaidText } from './mermaid-decoder';
import packageJSON from '../../package.json';
const fixtures = Object.fromEntries(corpus.fixtures.map(({ format, source }) => [format, source]));
const codecs: Record<string, { from: (source: string) => any; to: (graph: any) => string }> = {
 architecture: { from: fromMermaidArchitecture, to: toMermaidArchitecture }, requirement: { from: fromMermaidRequirement, to: toMermaidRequirement }, sankey: { from: fromMermaidSankey, to: toMermaidSankey }, git: { from: fromMermaidGitGraph, to: toMermaidGitGraph }, c4: { from: fromMermaidC4, to: toMermaidC4 }, usecase: { from: fromMermaidUseCase, to: toMermaidUseCase },
 agentflow: { from: fromMermaidAgentflow, to: toMermaidAgentflow }, kanban: { from: fromMermaidKanban, to: toMermaidKanban }, treeview: { from: fromMermaidTreeView, to: toMermaidTreeView },
};
const getTreeViewSummary = (nodes: any[]): any[] => nodes.map((node) => [node.name, node.directory, node.depth, node.icon, node.cssClass, node.description, getTreeViewSummary(node.children)]);
function getNativeSummary(kind: string, model: any): any {
 switch (kind) {
  case 'architecture': return getNativeMermaidSemantics({ groups: model.groups, services: model.services, junctions: model.junctions, edges: model.edges });
  case 'requirement': return getNativeMermaidSemantics({ requirements: model.requirements, elements: model.elements, relations: model.relations });
  case 'sankey': return getNativeMermaidSemantics({ nodes: model.nodes, links: model.links });
  case 'git': return { commits: model.commits.map((commit: any) => [commit.id, commit.branch, commit.parents, commit.type, commit.tags]), branches: model.branches.map((branch: any) => branch.name) };
  case 'c4': return getNativeMermaidSemantics({ type: model.c4Type, elements: model.elements, boundaries: model.boundaries, relations: model.relations });
  case 'usecase': return getNativeMermaidSemantics({ actors: model.actors, usecases: model.useCases, boundaries: model.boundaries, relations: model.relationships });
  case 'agentflow': return {
   direction: model.direction,
   vertices: model.vertices.map((vertex: any) => [vertex.id, getNativeMermaidText(vertex.text), vertex.kind, vertex.parent ?? null]),
   edges: model.edges.map((edge: any) => [edge.start, edge.end, getNativeMermaidText(edge.text), edge.semantic]),
   flows: model.flows.map((flow: any) => [flow.id, getNativeMermaidText(flow.title), flow.parent ?? null]),
   connectors: model.connectors, globals: model.globals,
  };
  case 'kanban': return model.items.map((item: any) => [item.id, getNativeMermaidText(item.label), item.isColumn, item.parentId ?? null, item.ticket, item.assigned, item.priority]);
  case 'treeview': return { title: model.title, roots: getTreeViewSummary(model.roots) };
 }
}
const byKey = (entries: any[], key: string, value: string) => entries.find((entry) => entry[key] === value);
describe('Mermaid 13 expanded native grammar and models', () => {
 it('pins official-profile provenance to the installed independent oracle', () => {
  expect(corpus.oracle).toBe(`mermaid@${packageJSON.devDependencies.mermaid}`);
  expect(corpus.fixtures).toHaveLength(9);
 });
 it.each(Object.entries(fixtures))('%s accepts authored/emitted source and preserves native semantics', async (kind, source) => {
  const baseline = getNativeSummary(kind, await getNativeMermaidModel(source));
  const generated = codecs[kind].to(codecs[kind].from(source));
  const model = await getNativeMermaidModel(generated);
  expect(getNativeSummary(kind, model)).toEqual(baseline);
  switch (kind) {
   case 'architecture': expect(model.groups).toMatchObject([{ id: 'api', title: 'API' }]); expect(model.services).toMatchObject([{ id: 'db', in: 'api', icon: 'database' }, { id: 'web', in: 'api' }]); expect(model.junctions).toMatchObject([{ id: 'hub', in: 'api' }]); break;
   case 'requirement': expect(byKey(model.requirements, 'name', 'secure')).toMatchObject({ text: 'Secure 東京', risk: 'High', verifyMethod: 'Test' }); expect(model.relations[0]).toMatchObject({ kind: 'satisfies', src: 'app', dst: 'secure' }); break;
   case 'sankey': expect(model.links.map(({ source, target, value }: any) => ({ source, target, value }))).toEqual([{ source: 'Source', target: 'Store', value: 2.5 }, { source: 'Store', target: 'Target', value: 2 }]); break;
   case 'git': expect(byKey(model.commits, 'id', 'm')).toMatchObject({ branch: 'main', parents: ['c', 'b'], type: 'MERGE' }); break;
   case 'c4': expect(byKey(model.elements, 'alias', 'db')).toMatchObject({ alias: 'db', label: 'Store', techn: 'SQL' }); break;
   case 'usecase': expect(byKey(model.actors, 'id', 'User')).toMatchObject({ label: 'User' }); expect(byKey(model.useCases, 'id', 'Login')).toMatchObject({ parentId: 'app' }); expect(model.relationships[1]).toMatchObject({ type: 'include', source: 'Manage', target: 'Login' }); break;
   case 'agentflow': expect(byKey(model.vertices, 'id', 'q')).toMatchObject({ kind: 'input', parent: 'research' }); expect(byKey(model.vertices, 'id', 'r')).toMatchObject({ kind: 'refdoc' }); expect(model.edges.map((edge: any) => edge.semantic)).toEqual(['sequence', 'sequence', 'sequence', 'failure', 'reference', 'sequence']); expect(model.connectors).toEqual(['out']); expect(model.globals).toEqual(['g']); break;
   case 'kanban': expect(byKey(model.items, 'id', 't1')).toMatchObject({ parentId: 'todo', ticket: 'MC-1', assigned: 'david', priority: 'Very High' }); expect(byKey(model.items, 'id', 'Loose card')).toMatchObject({ parentId: 'todo', isColumn: false }); break;
   case 'treeview': expect(model.title).toBe('Repo'); expect(model.roots[0].children[1]).toMatchObject({ name: 'lib', directory: true, icon: 'folder' }); expect(model.roots[0].children[1].children[0]).toMatchObject({ name: 'util.ts', cssClass: 'highlight', icon: 'logos:typescript' }); break;
  }
 });
});


import { escapeMermaidId } from '../../src/formats/mermaid/shared';
import { mermaidArchitectureDocumentConverter, mermaidRequirementDocumentConverter, mermaidC4DocumentConverter, mermaidUseCaseDocumentConverter } from '../../src/formats/mermaid/document';
const unicodeText = '東京 "quoted" \\ slash [] () {} #quot;\nnext';
it.each(['architecture', 'requirement', 'git', 'c4', 'usecase'])('%s native display decodes exact Unicode/quotes/backslashes and line breaks', async (kind) => {
 const graph = codecs[kind].from(fixtures[kind as keyof typeof fixtures]);
 if (kind === 'architecture') graph.nodes.find((node: any) => node.id === 'db').label = unicodeText;
 if (kind === 'requirement') graph.nodes[0].label = unicodeText;
 if (kind === 'git') graph.nodes[1].data.tags = [unicodeText];
 if (kind === 'c4') graph.nodes.find((node: any) => node.id === 'web').label = unicodeText;
 if (kind === 'usecase') graph.nodes.find((node: any) => node.id === 'Login').label = unicodeText;
 const model = await getNativeMermaidModel(codecs[kind].to(graph));
 const actual = kind === 'architecture' ? byKey(model.services, 'id', 'db').title
  : kind === 'requirement' ? byKey(model.requirements, 'name', 'secure').text
  : kind === 'git' ? byKey(model.commits, 'id', 'b').tags[0]
  : kind === 'c4' ? byKey(model.elements, 'alias', 'web').label : byKey(model.useCases, 'id', 'Login').label;
 expect(await getNativeMermaidText(actual)).toBe(unicodeText);
});
it('Architecture native sides/arrowheads/group modifiers and align directives agree', async () => {
 const source = 'architecture-beta\ngroup g(cloud)[G]\nservice a(server)[A] in g\nservice b(database)[B]\na{group}:R <--> L:b\nalign row a b';
 const baseline = await getNativeMermaidModel(source);
 const expected = getNativeMermaidSemantics({ edges: baseline.edges, align: baseline.alignments });
 const model = await getNativeMermaidModel(toMermaidArchitecture(fromMermaidArchitecture(source)));
 expect(getNativeMermaidSemantics({ edges: model.edges, align: model.alignments })).toEqual(expected);
});
it('Requirement native classes/styles, types, directions and semantic relations survive', async () => {
 const source = 'requirementDiagram\ndirection LR\nfunctionalRequirement a:::blue {\nid: "R-東京"\nrisk: low\nverifymethod: inspection\n}\nphysicalRequirement b {\ntext: "Body"\nrisk: medium\nverifymethod: demonstration\n}\na - traces -> b\nclassDef blue fill:#eef\nstyle a stroke:#abc';
 const expected = getNativeSummary('requirement', await getNativeMermaidModel(source));
 const graph = fromMermaidRequirement(source);
 const model = await getNativeMermaidModel(toMermaidRequirement(graph));
 expect(getNativeSummary('requirement', model)).toEqual(expected);
 expect(model.direction).toBe('LR');
});
it('UseCase variants, stereotypes, explicit IDs/styles/animation, notes and JSON cells retain native semantics', async () => {
 const source = 'usecase-beta\nactor A("Actor")@{ type: hollow, business: true } <<Employee>>:::blue\nactor B\nCase["Case"]\nOther("Other")\nA use@-- "Starts" ---> Case\nCase ..> : extend Other\nA --|> B\nnote for A "Keep this"\njson Payload@{ "active": true, "none": null, "value": [1, false] }\nCase --> Payload\nuse@{ animation: fast }\nstyle use stroke:#06c\nclassDef blue fill:#eef\nclass Case blue';
 const summary = (model: any) => ({ ...getNativeSummary('usecase', model), ...getNativeMermaidSemantics({ notes: model.notes, json: model.jsonTables, classes: model.classDefs }) });
 const expected = summary(await getNativeMermaidModel(source));
 const model = await getNativeMermaidModel(toMermaidUseCase(fromMermaidUseCase(source)));
 expect(summary(model)).toEqual(expected);
 expect(model.relationships[0]).toMatchObject({ explicitId: true, minlen: 2, animate: true, animation: 'fast', styles: ['stroke:#06c'] });
});
it('GitGraph cherry-pick records both copy and current-parent dependencies', async () => {
 const source = 'gitGraph\ncommit id: "a"\nbranch feature\ncommit id: "b"\ncheckout main\ncommit id: "c"\ncherry-pick id: "b"';
 const graph = fromMermaidGitGraph(source); const last = graph.nodes.at(-1)!;
 expect(graph.edges.filter((edge) => edge.sourceId === last.id).map((edge) => edge.targetId)).toEqual(['c', 'b']);
 const model = await getNativeMermaidModel(toMermaidGitGraph(graph));
 expect(model.commits.at(-1)).toMatchObject({ parents: ['c', 'b'], type: 'CHERRY_PICK', tags: ['cherry-pick:b'] });
});
it('Sankey CSV grammar retains exact quoted Unicode names, zero and parallel weights', async () => {
 const source = 'sankey-beta\n"A,ASCII","B ""quoted"" \\ slash",0\n"A,ASCII","B ""quoted"" \\ slash",3e-2';
 const model = await getNativeMermaidModel(toMermaidSankey(fromMermaidSankey(source)));
 expect({ nodes: model.nodes.map(({ id }: any) => ({ id })), links: model.links.map(({ source, target, value }: any) => ({ source, target, value })) }).toEqual({ nodes: [{ id: 'A,ASCII' }, { id: 'B "quoted" \\ slash' }], links: [{ source: 'A,ASCII', target: 'B "quoted" \\ slash', value: 0 }, { source: 'A,ASCII', target: 'B "quoted" \\ slash', value: 0.03 }] });
});
it.each([
 ['architecture', mermaidArchitectureDocumentConverter, 'db'], ['requirement', mermaidRequirementDocumentConverter, 'secure'], ['c4', mermaidC4DocumentConverter, 'web'], ['usecase', mermaidUseCaseDocumentConverter, 'Login'],
] as const)('%s edited document output remains natively valid with untouched comments', async (kind, codec, id) => {
 const document = codec.from(`%% retained\n${fixtures[kind]}\n%% trailing\n`);
 document.graph!.nodes.find((node) => node.id === id)!.label = unicodeText;
 const result = codec.to(JSON.parse(JSON.stringify(document)) as any);
 expect(result.startsWith('%% retained\n')).toBe(true); expect(result.endsWith('%% trailing\n')).toBe(true);
 expect(await mermaid.parse(result)).toHaveProperty('diagramType');
});
it('Architecture IDs and UseCase numeric IDs remain native-safe without collisions', async () => {
 const raw = ['a b', '__stately_id_0061', '1', '東京', 'constructor', '__proto__'];
 const source = `architecture-beta\n${raw.map((id) => `service ${escapeMermaidId(id)}[Service]`).join('\n')}`;
 const model = await getNativeMermaidModel(toMermaidArchitecture(fromMermaidArchitecture(source)));
 expect(model.services.map((node: any) => node.id)).toEqual(raw.map(escapeMermaidId));
 const usecase = await getNativeMermaidModel('usecase-beta\nactor 1("One")\n3rd("Third")\n1 --> 3rd');
 expect(usecase.actors.map(({ id }: any) => id)).toEqual(['1']);
});
it('Sankey native whitespace is normalized and Unicode rejection is an explicit upstream control', async () => {
 const native = await getNativeMermaidModel('sankey-beta\n" A "," B ", 2 ');
 expect(native.nodes.map(({ id }: any) => id)).toEqual(['A', 'B']);
 expect(fromMermaidSankey('sankey-beta\n" A "," B ", 2 ').nodes.map((node) => node.id)).toEqual(['A', 'B']);
 await expect(mermaid.parse('sankey-beta\n東京,B,1')).rejects.toThrow();
});
it('Requirement omitted empty text is native-valid, unlike the upstream empty string token', async () => {
 await expect(mermaid.parse('requirementDiagram\nrequirement a {\ntext: ""\n}')).rejects.toThrow();
 const graph = fromMermaidRequirement('requirementDiagram\nrequirement a {\n}');
 const model = await getNativeMermaidModel(toMermaidRequirement(graph));
 expect(byKey(model.requirements, 'name', 'a').text).toBe('');
});
it('GitGraph native fresh and modified mainBranchName follow the live graph field', async () => {
 const graph = fromMermaidGitGraph('%%{init: {"gitGraph":{"mainBranchName":"trunk"}}}%%\ngitGraph\ncommit id: "a"');
 graph.data.mainBranch = 'live'; graph.nodes[0].data.branch = 'live';
 const generated = toMermaidGitGraph(graph);
 const config = (await mermaid.parse(generated)) as { config: any };
 expect(config.config.gitGraph.mainBranchName).toBe('live');
 // prepare() applies the directive config itself, so the model follows the main branch name.
 let model = await getNativeMermaidModel(generated);
 expect(byKey(model.commits, 'id', 'a').branch).toBe('live');
 graph.data = { diagramType: 'gitGraph', mainBranch: 'fresh', actions: [{ kind: 'commit', nodeId: 'a' }] }; graph.nodes[0].data.branch = 'fresh';
 const fresh = toMermaidGitGraph(graph);
 const freshConfig = (await mermaid.parse(fresh)) as { config: any };
 expect(freshConfig.config.gitGraph.mainBranchName).toBe('fresh');
 model = await getNativeMermaidModel(fresh);
 expect(model.branches.map(({ name }: any) => name)).toEqual(['fresh']);
});
it('native architecture and UseCase empty-ID aliases preserve group membership', async () => {
 const id = escapeMermaidId('');
 const architecture = fromMermaidArchitecture(`architecture-beta\ngroup ${id}[G]\nservice c[C] in ${id}`);
 const model = await getNativeMermaidModel(toMermaidArchitecture(architecture));
 expect(model.groups[0].id).toBe(id); expect(model.services[0].in).toBe(id);
 const usecase = fromMermaidUseCase(`usecase-beta\nsystemBoundary ${id}[G]\nC[C]\nend`);
 const useModel = await getNativeMermaidModel(toMermaidUseCase(usecase));
 expect(byKey(useModel.useCases, 'id', 'C').parentId).toBe(id);
});
it('native bulk/deep profiles preserve service counts and deployment hierarchy', async () => {
 const architecture = `architecture-beta\n${Array.from({ length: 2000 }, (_, index) => `service n${index}[Node]`).join('\n')}`;
 const model = await getNativeMermaidModel(toMermaidArchitecture(fromMermaidArchitecture(architecture)));
 expect(model.services).toHaveLength(2000);
 const c4 = `C4Deployment\n${Array.from({ length: 100 }, (_, index) => `Deployment_Node(g${index}, "Group") {`).join('\n')}\nContainer(leaf, "Leaf", "JS")\n${Array.from({ length: 100 }, () => '}').join('\n')}`;
 const c4Model = await getNativeMermaidModel(toMermaidC4(fromMermaidC4(c4)));
 expect(c4Model.boundaries[byKey(c4Model.elements, 'alias', 'leaf').parent].alias).toBe('g99');
});
it.each(['architecture', 'c4', 'usecase'])('%s native empty/null labels have an explicit valid output or rejection', async (kind) => {
 const graph = codecs[kind].from(fixtures[kind as keyof typeof fixtures]);
 graph.nodes[0].label = '';
 if (kind === 'architecture') expect(() => codecs[kind].to(graph)).toThrow('empty labels');
 else expect(await mermaid.parse(codecs[kind].to(graph))).toHaveProperty('diagramType');
 graph.nodes[0].label = null;
 expect(await mermaid.parse(codecs[kind].to(graph))).toHaveProperty('diagramType');
});

it('Architecture preserves native bracket whitespace and literal quotes', async () => {
 const source = 'architecture-beta\nservice a[  A  ]\nservice b["B"]';
 const model = await getNativeMermaidModel(source);
 expect(fromMermaidArchitecture(source).nodes.map((node) => node.label)).toEqual(model.services.map((node: any) => node.title));
});
it('native numeric display entities replace NUL and lone surrogates instead of preserving them', async () => {
 const nul = await getNativeMermaidModel('flowchart TD\nA["#0;"]');
 expect(await getNativeMermaidText(nul.vertices[0].text)).toBe('\ufffd');
 const surrogate = await getNativeMermaidModel('flowchart TD\nA["#55296;"]');
 expect(await getNativeMermaidText(surrogate.vertices[0].text)).toBe('\ufffd');
 expect(await getNativeMermaidText('Astral 😀')).toBe('Astral 😀');
 const graph = fromMermaidArchitecture(fixtures.architecture);
 for (const invalid of ['NUL\0value', 'A\ud800B']) { graph.nodes[0].label = invalid; expect(() => toMermaidArchitecture(graph)).toThrow('display'); }
});

it('C4 native reverse relation uses the start marker and canonical reverse Graph endpoints', async () => {
 const source = 'C4Context\nPerson(a,"A")\nPerson(b,"B")\nPerson(c,"C")\nRel_Back(a,b,"Back")\nRel_U(a,c,"Up")';
 const graph = fromMermaidC4(source);
 expect(graph.edges.map(({ sourceId, targetId }) => [sourceId, targetId])).toEqual([['b', 'a'], ['a', 'c']]);
 const model = await getNativeMermaidModel(toMermaidC4(graph));
 expect(model.relations).toMatchObject([{ from: 'a', to: 'b', kind: 'rel_b' }, { from: 'a', to: 'c', kind: 'rel_u' }]);
 // Characterize the pinned layout itself: its reverse relation has a start marker and no end marker.
 const { join } = await import('node:path');
 const { readFileSync } = await import('node:fs');
 const layout = readFileSync(join(getNativeMermaidPackageDirectory('@mermaid-js/diagram-c4'), 'dist/layout/layout.js'), 'utf8');
 expect(layout).toMatch(/const startArrow = rel\.kind === 'birel' \|\| rel\.kind === 'rel_b';/);
 expect(layout).toMatch(/const endArrow = rel\.kind !== 'rel_b';/);
});

describe('Mermaid 13 flowchart additions', () => {
 it('swimlane-beta keeps its header, lanes and links', async () => {
  const source = 'swimlane-beta LR\nsubgraph Sales\nA[Order]\nend\nsubgraph Ops\nB[Ship]\nend\nA --> B';
  const graph = fromMermaidFlowchart(source);
  expect(graph.data.swimlane).toBe(true);
  const model = await getNativeMermaidModel(toMermaidFlowchart(graph));
  expect(model.swimlane).toBe(true);
  expect(model.subgraphs.map((lane: any) => [lane.id, lane.nodes])).toEqual([['Sales', ['A']], ['Ops', ['B']]]);
  expect(model.edges.map((edge: any) => [edge.start, edge.end])).toEqual([['A', 'B']]);
 });
 it('embedded diagrams stay verbatim and remain embedded nodes', async () => {
  const body = '\n  sequenceDiagram\n    %% kept\n    Alice->>Bob: Hi {x}\n';
  const source = `flowchart TD\nA --> seq\nmermaid seq["Sequence 東京"]{${body}}`;
  const graph = fromMermaidFlowchart(source);
  expect(graph.nodes.find((node) => node.id === 'seq')).toMatchObject({ label: 'Sequence 東京', data: { embed: body } });
  const output = toMermaidFlowchart(graph);
  expect(output).toContain(`{${body}}`);
  const model = await getNativeMermaidModel(output);
  expect(byKey(model.vertices, 'id', 'seq')).toMatchObject({ type: 'embed', text: 'Sequence 東京' });
  expect(model.vertices.map((vertex: any) => vertex.id)).toEqual(['A', 'seq']);
 });
 it('embeds after `;`, hyphenated ids and comment braces match Mermaid', async () => {
  const source = 'flowchart TD\nA; mermaid build-step["Build"]{\n  flowchart LR\n    %% a } here\n    x["a}b"] --> y\n}\nA --> build-step';
  const graph = fromMermaidFlowchart(source);
  const native = await getNativeMermaidModel(source);
  expect(native.vertices.map((vertex: any) => [vertex.id, vertex.type ?? null])).toEqual([['A', null], ['build-step', 'embed']]);
  expect(graph.nodes.map((node) => [node.id, node.data.embed !== undefined])).toEqual([['A', false], ['build-step', true]]);
  // The writer escapes hyphenated ids, as it does for every flowchart node.
  const model = await getNativeMermaidModel(toMermaidFlowchart(graph));
  const embedId = model.vertices[1].id;
  expect(model.vertices.map((vertex: any) => vertex.type ?? null)).toEqual([null, 'embed']);
  expect(model.edges.map((edge: any) => [edge.start, edge.end])).toEqual([['A', embedId]]);
 });
 it('agentflow membership and quoted tree directories match Mermaid', async () => {
  const flow = 'agentflow\n  a --> b\n  flow f1\n    c --> a\n  end\n  flow f2\n    a\n    global\n      d\n    end\n  end\n  flow f3\n    d --> e\n  end';
  const native = await getNativeMermaidModel(flow);
  const graph = fromMermaidAgentflow(flow);
  const ours = Object.fromEntries(graph.nodes.filter((node) => node.data.kind !== 'flow').map((node) => [node.id, node.parentId ?? undefined]));
  expect(Object.fromEntries(native.vertices.map((vertex: any) => [vertex.id, vertex.parent]))).toEqual(ours);
  expect(native.globals).toEqual(graph.nodes.filter((node) => node.data.global).map((node) => node.id));
  const roundTrip = await getNativeMermaidModel(toMermaidAgentflow(graph));
  expect(Object.fromEntries(roundTrip.vertices.map((vertex: any) => [vertex.id, vertex.parent]))).toEqual(ours);
  const tree = fromMermaidTreeView('treeView-beta\n  "my dir/"\n    "x/y/"\n      c');
  const treeModel = await getNativeMermaidModel(toMermaidTreeView(tree));
  expect(treeModel.roots.map((root: any) => [root.name, root.directory, root.children[0].name, root.children[0].directory])).toEqual([['my dir', true, 'x/y', true]]);
 });
});
