/**
 * A template engine's region reader (`NeededPlugins.regionReader`): a framework's component reader hands an engine it
 * needs a text and its place in a file; the engine answers at offsets of the text (`readRegion`), and this maps them to
 * the file's lines and columns. Generic: no template syntax, only offsets.
 */
import type { NeededPlugins } from "@pal-lang/sdk";
import type { Position } from "@pal-lang/sdk/lang";
import type { RegionReader, RegionUse, TemplateEngineSpec, TemplateRegion } from "@pal-lang/sdk/tpl-engine";

/** 1-based line and column of each offset of `text`: a line ends at `\n`, `\r\n` or `\r`; columns count UTF-16 units. */
export function positionsOf(text: string): (offset: number) => Position {
  const starts = [0];
  for (const newline of text.matchAll(/\r\n|\n|\r/g)) starts.push(newline.index + newline[0].length);
  return (offset) => {
    let lo = 0;
    let hi = starts.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (starts[mid]! <= offset) lo = mid;
      else hi = mid;
    }
    return { line: lo + 1, col: offset - starts[lo]! + 1 };
  };
}

const offsetIn = (value: unknown, length: number): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) < length;

/**
 * The region as the framework wrote it, checked: its text, the file it is in, where it starts, and where each of its
 * characters is written. `null` for one that cannot be placed (a start or a written offset outside the file).
 */
function placed(region: TemplateRegion): { text: string; path: string; file: string; start: number; written: readonly number[] | null } | null {
  if (typeof region?.text !== "string" || typeof region.path !== "string") return null;
  const file = region.file ?? region.text;
  const start = region.start ?? 0;
  if (typeof file !== "string" || !Number.isInteger(start) || start < 0 || start > file.length) return null;
  const written = region.written ?? null;
  if (written !== null && !(Array.isArray(written) && written.length === region.text.length && written.every((one) => Number.isInteger(one) && one >= 0 && start + one < file.length))) return null;
  if (written === null && start + region.text.length > file.length) return null;
  return { text: region.text, path: region.path, file, start, written };
}

/**
 * Reads a region with an engine's `readRegion`: each use at its line and column of the file, in the engine's order. An
 * engine that throws, a region that cannot be placed, or a use with no name, no label or a place outside the text gives
 * nothing for it.
 */
export function readRegion(spec: Pick<TemplateEngineSpec, "readRegion">, region: TemplateRegion): RegionUse[] {
  const where = placed(region);
  if (where === null || typeof spec.readRegion !== "function") return [];
  let scan: unknown;
  try {
    scan = spec.readRegion(where.text, where.path);
  } catch {
    return [];
  }
  const bindings = (scan as { bindings?: unknown } | null)?.bindings;
  if (!Array.isArray(bindings)) return [];
  const at = positionsOf(where.file);
  const position = (offset: number) => at(where.start + (where.written ? where.written[offset]! : offset));
  const out: RegionUse[] = [];
  for (const one of bindings as Record<string, unknown>[]) {
    if (typeof one !== "object" || one === null || typeof one["name"] !== "string" || !one["name"] || typeof one["label"] !== "string") continue;
    if (!offsetIn(one["offset"], where.text.length)) continue;
    const kind = one["kind"];
    if (kind !== undefined && kind !== "event" && kind !== "binding") continue;
    const aliases = Array.isArray(one["aliases"]) ? (one["aliases"] as unknown[]).filter((alias): alias is string => typeof alias === "string" && alias !== "") : [];
    const member = typeof one["member"] === "string" && one["member"] ? one["member"] : undefined;
    const declaration = offsetIn(one["declaration"], where.text.length) ? position(one["declaration"]) : undefined;
    out.push({
      name: one["name"],
      ...(aliases.length ? { aliases } : {}),
      label: one["label"],
      position: position(one["offset"]),
      ...(kind !== undefined ? { kind } : {}),
      ...(declaration ? { declaration } : {}),
      ...(member !== undefined ? { member } : {}),
    });
  }
  return out;
}

/** The region reader of a template engine's spec (a plugin's default export); `null` when it reads no region. */
export function regionReaderOf(exported: unknown): RegionReader | null {
  const spec = exported as Partial<TemplateEngineSpec> | null | undefined;
  if (typeof spec !== "object" || spec === null || typeof spec.readRegion !== "function") return null;
  return { read: (region) => readRegion(spec, region) };
}

/**
 * What a framework's readers are told when the plugins it needs are given as specs, by `"<kind>/<id>"` (the framework
 * kit's `needs`): each is there, and a template engine among them gives its region reader.
 */
export function givenNeeds(specs: Readonly<Record<string, unknown>>): NeededPlugins {
  const there = (plugin: string) => Object.hasOwn(specs, plugin);
  return { has: there, regionReader: (plugin) => (plugin.startsWith("tpl-engine/") && there(plugin) ? regionReaderOf(specs[plugin]) : null) };
}
