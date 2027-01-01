---
'@statelyai/graph': minor
---

Unfinished Mermaid lines no longer become nodes. `a -->` used to add a node with an empty id, and `a[Open --> b` a node called `a[Open`. Flowchart, state, class, ER, sequence, block and mindmap lines that Mermaid cannot read are now kept in `graph.data.source.unknownStatements`, and the rest of the diagram is read as before.

Lines that were misread as extra nodes are now read correctly: `foo-->bar`, labels inside links (`a -- yes --- b`, `a == yes ==> b`, `a -. yes .-> b`), `a & b` without a link, `class A["Label"] {`, `A:::name`, `state a{`, and block links between shapes.

Flowchart nodes and requirements written without a label now have `label: null` instead of `''`, so DOT, GraphML and other exports show their id instead of an empty box. React Flow, Cytoscape.js and draw.io exports write the id as the label of any node without one, and DGML accepts such nodes. Flowchart ids that are Mermaid keywords, such as `end`, are written in a form Mermaid can read.

Flowchart and mindmap labels with brackets are written in quotes or escaped, since Mermaid refuses `a[Phase (draft)]`, and quoted subgraph titles are read without their quotes. An empty flowchart label is written as `a@{ label: "" }`, so it stays apart from a node without a label.
