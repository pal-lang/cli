/**
 * A made-up framework plugin for core's tests (no real framework's name or syntax): it reads components only, and
 * states no entries.
 *
 * - A `.zorb` file is a component: its `<code>` block is TypeScript, and each line `<event> -> <name>` of its
 *   `<view>` block is an event handler naming a routine of the code block.
 * - A comment `// wire: <event> -> <name>` in a TypeScript or JavaScript file is a component written in the language
 *   itself: an event handler naming a routine the file defines or imports.
 * - A comment `// wire-view: <file>` names a view file beside it: each of its lines `<event> -> <name>` is such a
 *   handler, written in that file (a component's template in its own file).
 */

/** One-based line and column of each offset of `text`. */
function locate(text) {
  const starts = [0];
  for (const match of text.matchAll(/\r\n|\n|\r/g)) starts.push(match.index + match[0].length);
  return (offset) => {
    let line = 0;
    while (line + 1 < starts.length && starts[line + 1] <= offset) line += 1;
    return { line: line + 1, col: offset - starts[line] + 1 };
  };
}

const HANDLER = /^[ \t]*(\w+)[ \t]*->[ \t]*([A-Za-z_$][\w$]*)[ \t]*$/gm;

export const format = {
  extensions: [".zorb"],
  guide: "Zorblet `.zorb` files: the `<code>` block is read as the language's code, and `<event> -> <name>`\nlines of the `<view>` block are event handlers.",
  blocks(text) {
    const open = text.indexOf("<code>\n");
    const close = text.indexOf("</code>");
    if (open < 0 || close < open) return [];
    const at = locate(text);
    const viewStart = text.indexOf("<view>");
    const viewEnd = text.indexOf("</view>");
    const view = viewStart < 0 || viewEnd < viewStart ? "" : text.slice(viewStart, viewEnd);
    const bindings = [...view.matchAll(HANDLER)].map((match) => ({
      name: match[2],
      label: `${match[1]} ->`,
      kind: "event",
      position: at(viewStart + match.index + match[0].lastIndexOf(match[2])),
    }));
    return [{ start: open + "<code>\n".length, end: close, extension: ".ts", ...(bindings.length ? { bindings } : {}) }];
  },
};

const WIRE = /\/\/[ \t]*wire:[ \t]*(\w+)[ \t]*->[ \t]*([A-Za-z_$][\w$]*)/g;

export const wiring = {
  guide: "Zorblet wiring: a `// wire: <event> -> <name>` comment is an event handler naming a routine of the file.",
  matches: (path, text) => /\.(?:ts|tsx|js)$/.test(path) && (text.includes("wire:") || text.includes("wire-view:")),
  references(path, text, scan, read) {
    const at = locate(text);
    const out = [];
    for (const [, name] of text.matchAll(/\/\/[ \t]*wire-view:[ \t]*\.\/([\w.-]+)/g)) {
      const file = `${path.slice(0, path.lastIndexOf("/") + 1)}${name}`;
      const view = read(file);
      if (view === null) continue;
      const where = locate(view);
      for (const match of view.matchAll(HANDLER)) {
        const symbols = scan.symbols.filter((symbol) => symbol.name === match[2] && symbol.parent === null);
        const position = where(match.index + match[0].lastIndexOf(match[2]));
        if (symbols.length === 1) out.push({ file, binding: { name: match[2], label: `${match[1]} ->`, kind: "event", position }, target: { symbol: symbols[0].id } });
      }
    }
    for (const match of text.matchAll(WIRE)) {
      const name = match[2];
      const binding = { name, label: `wire ${match[1]}`, kind: "event", position: at(match.index + match[0].lastIndexOf(name)) };
      const symbols = scan.symbols.filter((symbol) => symbol.name === name && symbol.parent === null);
      const imports = scan.imports.filter((one) => one.local === name);
      if (symbols.length === 1 && !imports.length) out.push({ binding, target: { symbol: symbols[0].id } });
      else if (imports.length === 1 && !symbols.length) out.push({ binding, target: { imported: imports[0] } });
    }
    return out;
  },
};

export default {
  components: [format],
  nativeComponents: [wiring],
  /** Says yes to every source: a plugin with no entries is never suggested for `frameworks`. */
  detectUse: () => true,
  topic: "# framework/zorblet: a made-up component plugin for core's tests\n\nIt reads `.zorb` files and `// wire:` comments; it states no entries.\n",
};
