// Run node bench/core-workloads.mjs from the root of a built checkout.
// Each row reports milliseconds per workload after one warmup.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const {
  addEdge, addEntities, addNode, createGraph, createVisualGraph, genBFS,
  getRelativeDistanceMap, getShortestPaths, updateNode,
} = await import(pathToFileURL(resolve('dist/index.mjs')));
const { drawioDocumentConverter, fromDrawio, toDrawio } = await import(
  pathToFileURL(resolve('dist/formats/drawio/index.mjs'))
);

const nodeCount = 16_000;
const nodes = Array.from({ length: nodeCount }, (_, i) => ({ id: 'n' + i }));
const edges = nodes.slice(1).flatMap(({ id }, i) => [
  { id: 'chain' + i, sourceId: nodes[i].id, targetId: id },
  { id: 'star' + i, sourceId: 'n0', targetId: id },
]);
const config = { nodes, edges, initialNodeId: 'n0' };
const graph = createGraph(config);
const visualConfig = {
  ...config,
  nodes: nodes.map(node => ({ ...node, x: 20, ports: [{ name: 'p' }] })),
};

function getVisitCount(g) {
  let count = 0;
  for (const node of genBFS(g, 'n0')) {
    if (node.id.length > 0) count++;
  }
  return count;
}

function getTiming(name, repetitions, expected, fn) {
  assert.equal(fn(), expected, name);
  const start = performance.now();
  const cpuStart = process.cpuUsage();
  let total = 0;
  for (let i = 0; i < repetitions; i++) total += fn();
  const cpu = process.cpuUsage(cpuStart);
  const wallMs = (performance.now() - start) / repetitions;
  const cpuMs = (cpu.user + cpu.system) / (1000 * repetitions);
  assert.equal(total, expected * repetitions, name);
  return [name, { wallMs, cpuMs }];
}

function getEditorResult() {
  const g = createGraph();
  for (let i = 0; i < 2500; i++) {
    addNode(g, nodes[i]);
    if (i) addEdge(g, edges[2 * (i - 1)]);
  }
  for (let i = 0; i < 2500; i++) updateNode(g, nodes[i].id, { label: 'edited' });
  return getVisitCount(g) + g.nodes.filter(n => n.label === 'edited').length;
}

function getBatchResult() {
  const g = createGraph(config);
  for (let i = 0; i < 100; i++) {
    const parentId = 'parent' + i;
    const childId = 'child' + i;
    addEntities(g, { nodes: [{ id: childId, parentId }, { id: parentId }] });
  }
  return g.nodes.length;
}

function getPathsResult() {
  let steps = 0;
  for (let i = 1; i <= 64; i++) {
    const [path] = getShortestPaths(graph, { from: nodes[i].id, to: nodes[i + 1].id });
    assert.equal(path.steps[0].node.id, nodes[i + 1].id);
    steps += path.steps.length;
  }
  return steps;
}

function getDrawioResult() {
  const original = createGraph({ nodes: nodes.slice(0, 1200) });
  const document = drawioDocumentConverter.from(toDrawio(original));
  for (const node of document.graph.nodes) node.label = node.id;
  const restored = fromDrawio(drawioDocumentConverter.to(document));
  return restored.nodes.filter(node => node.label === node.id).length;
}

console.log(JSON.stringify(Object.fromEntries([
  getTiming('build, edit and traverse', 2, 5000, getEditorResult),
  getTiming('100 small batches', 2, nodeCount + 200, getBatchResult),
  getTiming('create visual graph', 6, nodeCount * 2 + edges.length, () => {
    const g = createVisualGraph(visualConfig);
    return g.nodes.length + g.edges.length + g.nodes.filter(n => n.x === 20 && n.ports[0].width === 0).length;
  }),
  getTiming('draw.io label round trip', 1, 1200, getDrawioResult),
  getTiming('create and traverse', 6, nodeCount, () => getVisitCount(createGraph(config))),
  getTiming('warm traversal', 30, nodeCount, () => getVisitCount(graph)),
  getTiming('64 nearby path queries', 3, 64, getPathsResult),
  getTiming('wide sibling distances', 4, nodeCount - 1, () =>
    Object.values(getRelativeDistanceMap(graph, null)).reduce((a, b) => a + b, 0)),
])));
