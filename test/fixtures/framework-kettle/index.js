/**
 * A made-up framework plugin for core's tests (no real framework's name or syntax): it reads components only, states no
 * entries, and needs the made-up template engine `tpl-engine/murmel`, to which it hands each template as a region. With
 * the engine missing or not trusted it reads no template, and a component's code still reads as code.
 *
 * - A `.ktl` file is a component: its `<code>` block is TypeScript; its `<view>` block, from just after `<view>`, is a
 *   template handed to the engine, inside the file (a region at a later line and column).
 * - A TypeScript or JavaScript file that holds a `<<` tag is a template as a whole: the whole file is the region.
 * - A comment `// kettle-view: <path>` names a template file of its own, read as a region of the component that names
 *   it: its uses are said in that file.
 */
import { posix } from "node:path";

const ENGINE = "tpl-engine/murmel";

/** The uses a region writes, through the engine's region reader; none without the engine. */
function uses(needed, region) {
  const reader = needed?.regionReader(ENGINE) ?? null;
  return reader ? reader.read(region) : [];
}

/** A use as a binding of a component: the framework's own reading keeps none of the engine's members. */
const binding = ({ member: _member, ...one }) => one;

export const format = {
  extensions: [".ktl"],
  guide: "Kettle `.ktl` files: the `<code>` block is read as the language's code, and the `<view>` block is a\ntemplate read by tpl-engine/murmel.",
  blocks(text, path, needed) {
    const open = text.indexOf("<code>\n");
    const close = text.indexOf("</code>");
    if (open < 0 || close < open) return [];
    const viewStart = text.indexOf("<view>");
    const viewEnd = text.indexOf("</view>");
    const start = viewStart + "<view>".length;
    const bindings = viewStart < 0 || viewEnd < start ? [] : uses(needed, { text: text.slice(start, viewEnd), path, file: text, start }).map(binding);
    return [{ start: open + "<code>\n".length, end: close, extension: ".ts", ...(bindings.length ? { bindings } : {}) }];
  },
};

const VIEW = /\/\/[ \t]*kettle-view:[ \t]*(\S+)/g;

/** A component reference for a use, by the name the file defines or imports; none when it names neither, or both. */
function reference(use, scan, file) {
  const symbols = scan.symbols.filter((symbol) => symbol.name === use.name && symbol.parent === null);
  const imports = scan.imports.filter((one) => one.local === use.name);
  const target = symbols.length === 1 && !imports.length ? { symbol: symbols[0].id } : imports.length === 1 && !symbols.length ? { imported: imports[0] } : null;
  return target ? [{ ...(file ? { file } : {}), binding: binding(use), target }] : [];
}

export const views = {
  guide: "Kettle views: a TypeScript file with `<<` tags is a template, and a `// kettle-view: <path>` comment names\nits template file; both are read by tpl-engine/murmel.",
  matches: (path, text) => /\.(?:ts|js)$/.test(path) && (text.includes("<<") || text.includes("kettle-view:")),
  references(path, text, scan, read, needed) {
    const out = text.includes("<<") ? uses(needed, { text, path }).flatMap((use) => reference(use, scan, null)) : [];
    for (const match of text.matchAll(VIEW)) {
      const file = posix.join(posix.dirname(path), match[1]);
      const template = read(file);
      if (template !== null) out.push(...uses(needed, { text: template, path: file }).flatMap((use) => reference(use, scan, file)));
    }
    return out;
  },
};

export default {
  components: [format],
  nativeComponents: [views],
  componentOrder: 50,
  topic: "# framework/kettle: a made-up component plugin for core's tests\n\nIt reads `.ktl` files and kettle views; their templates are read by tpl-engine/murmel, which it needs.\nWithout the engine it reads no template: no use a template writes reaches refs.\n",
};
