/**
 * A small checker for the Mermaid flowcharts views print (plan 056/003): no Mermaid dependency is added, so the test
 * checks what a renderer needs to draw the diagram. Each line is a comment, the header, a node, a subgraph or its
 * end, an edge, a class definition, a class use, or a link style; subgraphs are balanced; every edge's ids and every
 * class use's ids are declared nodes; every class used is defined; every link style names an existing link.
 */
export interface MermaidFacts { nodes: string[]; edges: [string, string][]; subgraphs: number; comments: string[]; classes: Map<string, string[]> }

const NODE = /^ *(n_\w+)\["((?:[^"\\]|#quot;)*)"\]$/;
const EDGE = /^ *(n_\w+) (-->|-\.->)(?:\|"([^"]*)"\|)? (n_\w+)$/;
const SUBGRAPH = /^ *subgraph (g_\w+)\["([^"]*)"\]$/;
const CLASSDEF = /^ *classDef (\w+) [\w:#,.\- ]+$/;
const CLASS = /^ *class ((?:n_\w+)(?:,n_\w+)*) (\w+)$/;
const LINKSTYLE = /^ *linkStyle (\d+(?:,\d+)*) [\w:#,.\- ]+$/;

export function checkMermaid(text: string): { problems: string[]; facts: MermaidFacts } {
  const problems: string[] = [];
  const lines = text.replace(/\n$/, "").split("\n");
  const nodes: string[] = [];
  const edges: [string, string][] = [];
  const comments: string[] = [];
  const defined = new Set<string>();
  const classes = new Map<string, string[]>();
  const styled: number[] = [];
  let depth = 0;
  let subgraphs = 0;
  let header = false;
  lines.forEach((line, index) => {
    const at = `line ${index + 1}: ${line}`;
    if (/^%%/.test(line)) { comments.push(line); return; }
    if (/^flowchart (LR|TD|BT|RL)$/.test(line)) { if (header) problems.push(`${at}: a second header`); header = true; return; }
    if (!header) { problems.push(`${at}: before the flowchart header`); return; }
    let match: RegExpExecArray | null;
    if ((match = NODE.exec(line))) {
      if (nodes.includes(match[1]!)) problems.push(`${at}: node declared twice`);
      nodes.push(match[1]!);
    } else if ((match = SUBGRAPH.exec(line))) { depth++; subgraphs++; }
    else if (/^ *end$/.test(line)) { depth--; if (depth < 0) problems.push(`${at}: end without subgraph`); }
    else if ((match = EDGE.exec(line))) edges.push([match[1]!, match[4]!]);
    else if ((match = CLASSDEF.exec(line))) defined.add(match[1]!);
    else if ((match = CLASS.exec(line))) classes.set(match[2]!, match[1]!.split(","));
    else if ((match = LINKSTYLE.exec(line))) styled.push(...match[1]!.split(",").map(Number));
    else problems.push(`${at}: not a statement the views print`);
  });
  if (depth !== 0) problems.push(`unbalanced subgraphs: ${depth} left open`);
  const declared = new Set(nodes);
  for (const [from, to] of edges) for (const id of [from, to]) if (!declared.has(id)) problems.push(`edge ${from} -> ${to}: ${id} is not declared`);
  for (const [name, members] of classes) {
    if (!defined.has(name)) problems.push(`class ${name} is used and not defined`);
    for (const id of members) if (!declared.has(id)) problems.push(`class ${name}: ${id} is not declared`);
  }
  for (const index of styled) if (index >= edges.length) problems.push(`linkStyle ${index}: there are ${edges.length} links`);
  return { problems, facts: { nodes, edges, subgraphs, comments, classes } };
}
