/** Line-preserving edits to `pal.toml`: one key in one table, every other line kept as written. */

function headerPattern(table: string): RegExp {
  return new RegExp(`^\\s*\\[\\s*${table.replaceAll(".", "\\.")}\\s*\\]\\s*(#.*)?$`);
}

/** Sets `<key> = <value>` in the table `[<table>]`, added before the first source when missing; every other line is kept as written. */
export function writeTableEntry(text: string, table: string, key: string, value: string): string {
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const entry = `${key} = ${value}`;
  const header = lines.findIndex((line) => headerPattern(table).test(line));
  if (header < 0) {
    const sources = lines.findIndex((line) => /^\s*\[\[\s*sources\s*\]\]/.test(line));
    const at = sources < 0 ? lines.length : sources;
    const block = [`[${table}]`, entry, ""];
    if (at > 0 && lines[at - 1]!.trim() !== "") block.unshift("");
    lines.splice(at, 0, ...block);
    return lines.join(newline);
  }
  let end = header + 1;
  while (end < lines.length && !/^\s*\[/.test(lines[end]!)) end += 1;
  const keyPattern = new RegExp(`^\\s*("?)${key}\\1\\s*=`);
  const existing = lines.slice(header + 1, end).findIndex((line) => keyPattern.test(line));
  if (existing >= 0) lines[header + 1 + existing] = entry;
  else {
    let last = end;
    while (last > header + 1 && lines[last - 1]!.trim() === "") last -= 1;
    lines.splice(last, 0, entry);
  }
  return lines.join(newline);
}

/** Removes `<key> = …` from `[<table>]`, and the table when it is left empty; `null` when the key is not there. */
export function removeTableEntry(text: string, table: string, key: string): string | null {
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const header = lines.findIndex((line) => headerPattern(table).test(line));
  if (header < 0) return null;
  let end = header + 1;
  while (end < lines.length && !/^\s*\[/.test(lines[end]!)) end += 1;
  const keyPattern = new RegExp(`^\\s*("?)${key}\\1\\s*=`);
  const at = lines.slice(header + 1, end).findIndex((line) => keyPattern.test(line));
  if (at < 0) return null;
  lines.splice(header + 1 + at, 1);
  end -= 1;
  if (lines.slice(header + 1, end).every((line) => line.trim() === "")) {
    lines.splice(header, end - header);
    if (header > 0 && lines[header - 1]?.trim() === "" && (lines[header]?.trim() ?? "") === "") lines.splice(header - 1, 1);
  }
  const out = lines.join(newline);
  // A file that ended with a newline still does when the removed table was its last.
  return text.endsWith(newline) && !out.endsWith(newline) ? `${out.replace(/(?:\r?\n)+$/, "")}${newline}` : out;
}

/**
 * Rewrites keys an older `pal-cli` wrote to today's, keeping every other line as written: `language = "x"` in a
 * `[[sources]]` table becomes `languages = ["x"]` (and `incoming_references = "x"` becomes `analyzers = ["x"]`),
 * `[languages]` becomes `[plugins.lang]`, and `[caps.<kind>]`
 * becomes `[plugins.<kind>]`. Text already in today's form is returned unchanged.
 */
export function migrateConfig(text: string): string {
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  let table: string | null = null;
  return text.split(/\r?\n/).map((line) => {
    const header = /^(\s*)\[(\[?)\s*([\w."-]+)\s*\]\]?(\s*(?:#.*)?)$/.exec(line);
    if (header) {
      table = header[2] ? `[${header[3]}]` : header[3]!;
      if (!header[2] && header[3] === "languages") return `${header[1]}[plugins.lang]${header[4]}`;
      const caps = !header[2] ? /^caps\.(.+)$/.exec(header[3]!) : null;
      if (caps) return `${header[1]}[plugins.${caps[1]}]${header[4]}`;
      return line;
    }
    const single = table === "[sources]" ? /^(\s*)(language|incoming_references)(\s*)=(\s*)("(?:[^"\\]|\\.)*")(\s*(?:#.*)?)$/.exec(line) : null;
    return single ? `${single[1]}${single[2] === "language" ? "languages" : "analyzers"}${single[3]}=${single[4]}[${single[5]}]${single[6]}` : line;
  }).join(newline);
}
