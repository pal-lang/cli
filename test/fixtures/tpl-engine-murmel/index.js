/**
 * A made-up template engine for core's tests (no real engine's name or syntax): it states no extension, so no file is
 * walked as one of its templates; it reads only the regions a framework that needs it hands it (`readRegion`).
 *
 * Its syntax is a tag `<<...>>` anywhere in a text:
 *
 * - `<<print name>>`, `<<print name.member>>`: a use of `name`;
 * - `<<attr key=name>>`: a use of `name`, labelled `key`;
 * - `<<each local of name>>` … `<<end>>`: a use of `name`; `local` is the template's own name until `<<end>>`;
 * - `<<on event -> name>>`, `<<on event -> name(…)>>`: an event handler naming `name`;
 * - `<<use Name.Member>>`: a use of `Name`, reading its member `Member`;
 * - `<<tag kebab-name>>`: a component tag, its name in PascalCase with its camelCase spelling;
 * - `<<let name = …>>`: a declaration; a later use of `name` says where it starts.
 */

const TAG = /<<\s*(\w+)\s*([^\n]*?)\s*>>/g;
const NAME = /^[A-Za-z_$][\w$]*/;

/** The uses a region writes, at offsets of its text. */
function readRegion(text) {
  const bindings = [];
  const locals = [];
  const declared = new Map();
  for (const tag of text.matchAll(TAG)) {
    const [whole, word, rest] = tag;
    const restAt = tag.index + whole.indexOf(rest, word.length + 2);
    const use = (name, at, label, kind, extra = {}) => {
      if (locals.includes(name)) return;
      const declaration = declared.get(name);
      bindings.push({ name, label, kind, offset: at, ...(declaration !== undefined ? { declaration } : {}), ...extra });
    };
    if (word === "print") {
      const name = NAME.exec(rest)?.[0];
      if (name) use(name, restAt, "print", "binding");
    } else if (word === "attr") {
      const match = /^(\w+)=([A-Za-z_$][\w$]*)$/.exec(rest);
      if (match) use(match[2], restAt + match[1].length + 1, match[1], "binding");
    } else if (word === "each") {
      const match = /^(\w+) of ([A-Za-z_$][\w$]*)$/.exec(rest);
      if (match) {
        use(match[2], restAt + rest.lastIndexOf(match[2]), "each", "binding");
        locals.push(match[1]);
      }
    } else if (word === "end") locals.pop();
    else if (word === "on") {
      const match = /^(\w+) -> ([A-Za-z_$][\w$]*)/.exec(rest);
      if (match) use(match[2], restAt + match[0].length - match[2].length, `on ${match[1]}`, "event");
    } else if (word === "use") {
      const match = /^([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)$/.exec(rest);
      if (match) use(match[1], restAt, `<${rest}>`, "binding", { member: match[2] });
    } else if (word === "tag") {
      if (/^[a-z]+(?:-[a-z]+)+$/.test(rest)) {
        const camel = rest.replace(/-(\w)/g, (_, char) => char.toUpperCase());
        use(camel[0].toUpperCase() + camel.slice(1), restAt, `<${rest}>`, "binding", { aliases: [camel] });
      }
    } else if (word === "let") {
      const name = NAME.exec(rest)?.[0];
      if (name) declared.set(name, tag.index);
    }
  }
  return { bindings };
}

export default {
  readRegion,
  topic: "# tpl-engine/murmel: a made-up template engine for core's tests\n\nIt reads `<<...>>` tags in the regions a framework hands it; it walks no file.\n",
};
