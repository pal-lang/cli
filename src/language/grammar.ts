import { fileURLToPath } from "node:url";
import { Language, type Node, Parser, type Point, Query } from "web-tree-sitter";
import type { Grammar, Range } from "./contract.js";
import { COMMENT_NODES } from "@pal-lang/sdk/lang";

let runtime: Promise<void> | null = null;

const byPath = new Map<string, Promise<Grammar>>();

/**
 * Loads a grammar compiled to WebAssembly; tree-sitter's runtime is initialised
 * once per process, and a grammar file is loaded once (the TypeScript and
 * JavaScript adapters share theirs).
 */
export function loadGrammar(wasm: string | URL | Uint8Array): Promise<Grammar> {
  if (wasm instanceof Uint8Array) return load(wasm);
  const path = wasm instanceof URL ? fileURLToPath(wasm) : wasm;
  let grammar = byPath.get(path);
  if (grammar === undefined) {
    grammar = load(path);
    byPath.set(path, grammar);
    grammar.catch(() => byPath.delete(path));
  }
  return grammar;
}

async function load(wasm: string | Uint8Array): Promise<Grammar> {
  runtime ??= Parser.init();
  await runtime;
  const language = await Language.load(wasm);
  const parser = new Parser();
  parser.setLanguage(language);
  return {
    language,
    parse(text) {
      const tree = parser.parse(text);
      if (tree === null) throw new Error("tree-sitter returned no tree");
      return tree;
    },
    query: (source) => new Query(language, source),
  };
}

/** A node's 1-based range; it ends at its last code, never at a comment (one of the grammar's `comments`) that closes it. */
export function range(node: Node, comments: readonly string[] = COMMENT_NODES): Range {
  const end = contentEnd(node, comments);
  return {
    start: { line: node.startPosition.row + 1, col: node.startPosition.column + 1 },
    end: { line: end.row + 1, col: end.column + 1 },
  };
}

function contentEnd(node: Node, comments: readonly string[]): Point {
  const children = node.children;
  for (let index = children.length - 1; index >= 0; index -= 1) {
    const child = children[index];
    if (!child || comments.includes(child.type)) continue;
    return index === children.length - 1 || child.isNamed ? contentEnd(child, comments) : child.endPosition;
  }
  return node.endPosition;
}
