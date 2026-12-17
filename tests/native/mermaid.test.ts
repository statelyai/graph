// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import mermaid from 'mermaid';
import { getNativeMermaidModel, getNativeMermaidText } from './mermaid-decoder';
import corpus from './fixtures/mermaid-profiles.json';
import packageJSON from '../../package.json';
import { mermaidFlowchartConverter, mermaidSequenceConverter, mermaidStateConverter, mermaidClassConverter, mermaidERConverter, mermaidBlockConverter, mermaidMindmapConverter, mermaidIshikawaConverter, mermaidFlowchartDocumentConverter } from '../../src/formats/mermaid';
import type { GraphFormatConverter } from '../../src/types';

const converters: Record<string, GraphFormatConverter<string>> = {
  flowchart: mermaidFlowchartConverter, sequence: mermaidSequenceConverter, state: mermaidStateConverter,
  class: mermaidClassConverter, er: mermaidERConverter, block: mermaidBlockConverter,
  mindmap: mermaidMindmapConverter, ishikawa: mermaidIshikawaConverter,
};
mermaid.initialize({ startOnLoad: false, securityLevel: 'strict' });

function getNativeVertexText(model: any, id: string): string {
  return model.vertices.find((vertex: any) => vertex.id === id).text;
}

/** Native block model entries by id, including nested composite children. */
function getNativeBlocks(blocks: any[]): Map<string, any> {
  const byId = new Map<string, any>();
  const pending = [...blocks];
  while (pending.length) { const block = pending.shift(); byId.set(block.id, block); pending.push(...block.children); }
  return byId;
}

/** The native mindmap's flat node list (children are indexes) as a tree. */
function getNativeMindmap(model: any): any {
  const nodes = model.nodes.map((node: any) => ({ ...node, children: [] as any[] }));
  model.nodes.forEach((node: any, index: number) => { nodes[index].children = node.children.map((child: number) => nodes[child]); });
  return nodes.find((node: any) => node.parent === undefined);
}

describe(`native Mermaid ${corpus.oracle}`, () => {
  it('uses the exact oracle version recorded by the fixture corpus', () => {
    expect(corpus.oracle).toBe(`mermaid@${packageJSON.devDependencies['mermaid']}`);
  });

  it.each(corpus.fixtures)('$format validates independently authored and emitted profile syntax', async (fixture) => {
    expect(await mermaid.parse(fixture.source)).toHaveProperty('diagramType');
    const graph = converters[fixture.format].from(fixture.source);
    expect(graph.nodes.length).toBeGreaterThan(0);
    const emitted = converters[fixture.format].to(graph);
    expect(await mermaid.parse(emitted)).toHaveProperty('diagramType');
  });


  it.each(corpus.fixtures)('$format preserves selected native model semantics after emit', async (fixture) => {
    const emitted = converters[fixture.format].to(converters[fixture.format].from(fixture.source));
    // Pinned native parser models are the independent semantic oracle.
    const model = await getNativeMermaidModel(emitted);
    switch (fixture.format) {
      case 'flowchart': {
        const vertex = (id: string) => model.vertices.find((vertex: any) => vertex.id === id);
        expect(vertex('A').text).toBe('Start 東京');
        expect(vertex('C').type).toBe('cloud');
        expect(vertex('Isolated').text).toBe('No edges');
        expect(model.edges.map((edge: any) => [edge.start, edge.end, edge.stroke])).toEqual([['A', 'B', 'normal'], ['B', 'C', 'dotted']]);
        break;
      }
      case 'sequence':
        expect(model.participants.map((actor: any) => [actor.id, actor.label, actor.kind])).toEqual([['A', 'Client', 'participant'], ['B', 'Store', 'database']]);
        expect(model.statements).toMatchObject([
          { kind: 'autonumber', start: 10, step: 5, visible: true },
          { kind: 'message', from: 'A', to: 'B', text: 'Save 東京', arrow: 'solid' },
          { kind: 'note', placement: 'over', participants: ['A', 'B'], text: 'Keep this note' },
          { kind: 'message', from: 'B', to: 'A', text: 'Saved', arrow: 'dotted' },
        ]);
        break;
      case 'class': {
        const customer = model.classes.find((entry: any) => entry.id === 'Customer');
        expect(customer.parent).toBe('Domain');
        expect(customer.attributes.map((member: any) => [member.name, member.visibility])).toEqual([['String name', '+']]);
        expect(customer.methods.map((method: any) => [method.name, method.visibility])).toEqual([['save', '+']]);
        expect(model.relations).toMatchObject([{ start: { id: 'Customer', multiplicity: '1' }, end: { id: 'Order', multiplicity: 'many' }, label: 'places' }]);
        break;
      }
      case 'er':
        expect(model.entities.map((entity: any) => entity.name)).toEqual(['CUSTOMER', 'ORDER', 'ISOLATED']);
        expect(model.entities[0].attributes.map(({ id, ...attribute }: any) => attribute)).toEqual([{ type: 'string', name: 'id', keys: ['PK', 'UK'], comment: 'Identity' }, { type: 'string', name: 'name', keys: [], comment: '' }]);
        expect(model.relationships).toMatchObject([{ label: 'places', from: { name: 'CUSTOMER', cardinality: 'onlyOne' }, to: { name: 'ORDER', cardinality: 'zeroOrMore' }, identifying: true }]);
        break;
      case 'state': {
        const state = (id: string) => model.states.find((entry: any) => entry.id === id);
        expect(state('Idle').descriptions).toEqual(['Idle 東京']);
        expect(model.transitions).toContainEqual(expect.objectContaining({ from: 'Idle', to: 'Running', label: 'start' }));
        expect(model.transitions).toContainEqual(expect.objectContaining({ from: 'Inner1', to: 'Inner2', label: 'nested' }));
        expect([state('Inner1').parent, state('Inner2').parent]).toEqual(['Group', 'Group']);
        break;
      }
      case 'block': {
        const blocks = getNativeBlocks(model.blocks);
        expect(model.columns).toBe(3);
        expect(blocks.get('group').columns).toBe(2);
        expect(blocks.get('B')).toMatchObject({ label: 'Second block', type: 'circle' });
        expect(blocks.get('D')).toMatchObject({ label: 'Nested one' });
        expect(model.edges).toMatchObject([{ start: 'A', end: 'B' }]);
        break;
      }
      case 'mindmap':
        expect(getNativeMindmap(model)).toMatchObject({ id: 'root', label: 'Root 東京', shape: 'circle', children: [{ id: 'a', label: 'First child', shape: 'rect', children: [{ label: 'Deep child' }] }, { id: 'b', label: 'Second child', shape: 'rounded' }] });
        break;
      case 'ishikawa': {
        const tree = (cause: any): any => ({ text: cause.text, children: cause.causes.map(tree) });
        expect({ text: model.effect.text, children: model.causes.map(tree) }).toEqual({ text: 'Effect 東京', children: [{ text: 'People', children: [{ text: 'Training', children: [] }] }, { text: 'Process', children: [{ text: 'Review', children: [] }] }] });
        break;
      }
    }
  });
  it('native flow model retains labels, parallel edges and isolated nodes', async () => {
    const source = 'flowchart LR\nA["東京 #quot;quoted#quot;"]\nB[Target]\nIsolated[Alone]\nA --> B\nA -.-> B\n';
    const emitted = mermaidFlowchartConverter.to(mermaidFlowchartConverter.from(source));
    const model = await getNativeMermaidModel(emitted) as { vertices: Array<{ id: string; text: string }>; edges: Array<{ start: string; end: string; stroke: string }> };
    expect(model.vertices).toHaveLength(3);
    expect(model.vertices.find((vertex) => vertex.id === 'A')?.text).toContain('東京');
    expect(model.edges.map((edge) => [edge.start, edge.end])).toEqual([['A', 'B'], ['A', 'B']]);
    expect(model.edges[1].stroke).toBe('dotted');
  });

  it('native parser validates edited document output while no-op preserves unsupported annotations exactly', async () => {
    const source = '---\ntitle: Native\n---\n%% retained\nflowchart TD\nA[Before]\n%% trailing\n';
    expect(await mermaid.parse(source)).toHaveProperty('diagramType');
    const document = mermaidFlowchartDocumentConverter.from(source);
    expect(mermaidFlowchartDocumentConverter.to(JSON.parse(JSON.stringify(document)))).toBe(source);
    document.graph!.nodes[0].label = 'After 東京 "quoted" \\';
    const patched = mermaidFlowchartDocumentConverter.to(document);
    expect(patched).toContain('%% trailing');
    expect(await mermaid.parse(patched)).toHaveProperty('diagramType');
  });


  it('native entity decoding preserves exact Unicode, quotes and literal backslash counts', async () => {
    const label = '東京 "quoted" \\ \\\\ # ; | < >';
    const source = 'flowchart TD\nA[Before]';
    const graph = mermaidFlowchartConverter.from(source);
    graph.nodes[0].label = label;
    const model = await getNativeMermaidModel(mermaidFlowchartConverter.to(graph));
    expect(await getNativeMermaidText(getNativeVertexText(model, 'A'))).toBe(label);
  });


  it('preserves native literal backslashes without interpreting them as a private escape convention', async () => {
    const source = 'flowchart TD\nA["Path\\\\"]';
    const before = await getNativeMermaidText(getNativeVertexText(await getNativeMermaidModel(source), 'A'));
    const graph = mermaidFlowchartConverter.from(source);
    expect(graph.nodes[0].label).toBe(before);
    const emitted = await getNativeMermaidModel(mermaidFlowchartConverter.to(graph));
    expect(await getNativeMermaidText(getNativeVertexText(emitted, 'A'))).toBe(before);
  });

  it('keeps adjacent native block labels ending in literal backslashes distinct', async () => {
    const source = 'block-beta\nA["Path\\"] B["Second"]';
    const before = await getNativeMermaidModel(source);
    expect(before.blocks).toHaveLength(2);
    const graph = mermaidBlockConverter.from(source);
    expect(graph.nodes.map((node) => node.label)).toEqual(before.blocks.map((block: any) => block.label));
    const after = getNativeBlocks((await getNativeMermaidModel(mermaidBlockConverter.to(graph))).blocks);
    expect(await getNativeMermaidText(after.get('A').label)).toBe('Path\\');
    expect(after.get('B').label).toBe('Second');
  });
  it('native parser handles a larger chain and bounded deeply nested tree profile', async () => {
    const chain = `flowchart LR\n${Array.from({ length: 250 }, (_, index) => `n${index} --> n${index + 1}`).join('\n')}`;
    const flow = await getNativeMermaidModel(mermaidFlowchartConverter.to(mermaidFlowchartConverter.from(chain)));
    expect(flow.vertices).toHaveLength(251);
    expect(flow.edges).toHaveLength(250);
    const tree = `mindmap\n${Array.from({ length: 50 }, (_, index) => `${'  '.repeat(index + 1)}Level ${index}`).join('\n')}`;
    let node = getNativeMindmap(await getNativeMermaidModel(mermaidMindmapConverter.to(mermaidMindmapConverter.from(tree))));
    let count = 0;
    while (node) { count++; node = node.children[0]; }
    expect(count).toBe(50);
  });
  it('the oracle rejects malformed syntax rather than accepting the converter output blindly', async () => {
    await expect(mermaid.parse('flowchart TD\nA[unterminated')).rejects.toThrow();
    await expect(mermaid.parse('sequenceDiagram\nA->>')).rejects.toThrow();
  });
});
