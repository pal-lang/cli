/**
 * `pal-cli calls <symbol>`: every call inside one real-code symbol,
 * in source order, with its target, match, PAL declaration and stage
 * spelling.
 */
import type { LanguageAdapter } from "../language/contract.js";
import { elideLiterals } from "../language/literals.js";
import { calleeOf } from "../language/names.js";
import { type ListedCall, listCalls, signatureCalls } from "../engine/calls.js";
import { codeFile, moduleId } from "../engine/ids.js";
import { resolveSymbol, targetKey } from "../engine/targets.js";
import { type CommandOptions, loadMapping, targetText } from "./load.js";
import { resolveBatch } from "./batch.js";
import { columns, type CommandResult, stopped } from "./output.js";
import { WIDTH } from "./render.js";

/** The longest call text the text output prints whole. */
export const CALL_TEXT_WIDTH = 54;

export async function calls(symbol: string | readonly string[], options: CommandOptions & { withNameOnly?: boolean }): Promise<CommandResult> {
  const loaded = await loadMapping(options);
  if ("errors" in loaded) return stopped("calls", [], loaded.errors);
  const mapping = loaded.mapping;
  const inputs = typeof symbol === "string" ? [symbol] : symbol;
  if (!inputs.length) return stopped("calls", ["Give at least one symbol."]);
  const resolved = resolveBatch<Extract<ReturnType<typeof resolveSymbol>, { kind: "symbol" }>>(inputs, (input) => resolveSymbol(mapping, targetText(input, options)), targetKey);
  if ("problem" in resolved) return stopped("calls", [resolved.problem]);
  const results = resolved.map((found) => {
    const file = codeFile(mapping, found.path);
    const range: [number, number] = [found.symbol.range.start.line, found.symbol.range.end.line];
    const sites = listCalls(mapping, found.path, found.symbol.id, options.withNameOnly === true);
    const signature = mapping.catalog.get(found.path) ? signatureCalls(mapping.index, mapping.catalog.get(found.path)!, found.symbol.id) : [];
    const header = { id: `${file}::${found.symbol.id}`, file, range };
    return { fields: { symbol: { ...header, id: `${moduleId(mapping, file)}::${found.symbol.id}` }, sites, counts: countsOf(sites), ...(signature.length ? { signature_calls: signature } : {}) },
      text: callsText(header, sites, signature, options.withNameOnly === true, mapping.index.adapterFor(found.path)) };
  });
  return {
    command: "calls",
    base: null,
    fields: inputs.length === 1 ? results[0]!.fields : { results: results.map(({ fields }) => fields) },
    errors: [],
    warnings: [],
    text: `calls: ${[...inputs, ...(options.withNameOnly ? ["--with-name-only"] : [])].join(" ")}\n\n${results.map(({ text }) => text).join("\n")}`,
    stderr: [],
    exitCode: 0,
  };
}

/** The calls of each kind, the way context's CALLS and the flow view count them: they add up to the total. */
function countsOf(sites: readonly ListedCall[]): { total: number; certain: number; name_only: number; builtin_name: number; outside: number; unresolved: number } {
  const of = (keep: (site: ListedCall) => boolean) => sites.filter(keep).length;
  return { total: sites.length, certain: of((site) => site.placed === "certain"), name_only: of((site) => site.placed === "name-only" && !site.builtin_name),
    builtin_name: of((site) => site.builtin_name === true), outside: of((site) => site.placed === "outside"), unresolved: of((site) => site.placed === "unresolved") };
}

/** From this many calls of a name the language provides or on a name built-in types also have, they fold. */
const FOLD_AT = 3;

/** What a row's kind is called: the words context's CALLS and the flow view use. */
const KIND: Record<ListedCall["placed"], string> = { certain: "certain", "name-only": "name-only", outside: "outside", unresolved: "not resolved" };

export function callsText(symbol: { id: string; range: [number, number] }, sites: readonly ListedCall[], signature: readonly string[] = [], withNameOnly = false, adapter: LanguageAdapter | null = null): string {
  const out = [`${symbol.id}   ${symbol.range[0]}-${symbol.range[1]}`, ""];
  if (sites.length === 0) out.push("no calls");
  else {
    const counts = countsOf(sites);
    const parts = [`${counts.certain} certain`, ...(counts.name_only ? [`${counts.name_only} name-only`] : []), ...(counts.builtin_name ? [`${counts.builtin_name} on a name built-in types also have`] : []),
      ...(counts.outside ? [`${counts.outside} outside the project`] : []), ...(counts.unresolved ? [`${counts.unresolved} not resolved`] : [])];
    out.push(`${counts.total === 1 ? "1 call" : `${counts.total} calls`}: ${parts.join(", ")}`, "");
  }
  // The calls of a name the language provides and those on a name built-in types also have, folded into one counted
  // line unless --with-name-only lists them: they are rarely where the project's own code goes. A few stay listed.
  const foldable = withNameOnly ? [] : sites.filter((site) => site.language_own || site.builtin_name);
  const folded = foldable.length >= FOLD_AT ? foldable : [];
  const listed = folded.length ? sites.filter((site) => !folded.includes(site)) : sites;
  const width = Math.max(0, ...listed.map((site) => String(site.line).length));
  const cells = listed.map((site) => [shorten(site.text, adapter), site.stage?.kind ?? "-", site.stage?.text ?? "-", site.builtin_name ? "name-only, built-in name" : KIND[site.placed], `PAL ${site.pal.declaration ? "yes" : "no"}`]);
  // A certain call's callee by its definition's place, as the flow view gives it: at the row's end when it fits, else
  // on the line under it.
  const defined = listed.map((site) => (site.placed === "certain" && site.target ? `${site.target.file}:${site.target.range[0]}` : null));
  const rows = columns(cells);
  // A table wider than the screen: each call on its line, the rest of its row on the line under it, two in, as context's
  // CALLS and CALLERS do (one layout for every row, so the columns still read as columns).
  const wide = rows.some((row) => [...`${" ".repeat(width)}  ${row}`].length > WIDTH);
  const tails = wide ? columns(cells.map((row) => row.slice(1))) : [];
  // A call not placed on one symbol: what PAL knows of it, on the line under it.
  const pad = " ".repeat(width + 2);
  const lastOf = (index: number) => (wide ? `${pad}  ${tails[index]!}` : `${String(listed[index]!.line).padEnd(width)}  ${rows[index]!}`);
  // One layout for every row: each place at its row's end when every one fits there, else each on the line under it.
  const atEnd = rows.every((_, index) => !defined[index] || [...`${lastOf(index)}   at ${defined[index]}`].length <= WIDTH);
  rows.forEach((_, index) => {
    const site = listed[index]!;
    if (wide) out.push(`${String(site.line).padEnd(width)}  ${cells[index]![0]}`);
    const at = defined[index];
    out.push(at && atEnd ? `${lastOf(index)}   at ${at}` : lastOf(index), ...(at && !atEnd ? [`${pad}  defined at ${at}`] : []));
    if (site.known) out.push(`${pad}  ${site.known}`);
  });
  if (folded.length) {
    const tally = new Map<string, number>();
    // A call's callee, cut where the file's language opens a call.
    for (const site of folded) { const name = calleeOf(adapter, site.text); tally.set(name, (tally.get(name) ?? 0) + 1); }
    const names = [...tally].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1));
    const own = folded.filter((site) => site.language_own).length;
    const built = folded.length - own;
    out.push("", `Folded: ${folded.length === 1 ? "1 call" : `${folded.length} calls`} (${[...(own ? [`${own} of a name the language itself provides, outside the project`] : []), ...(built ? [`${built} on a name built-in types also have, name-only`] : [])].join("; ")}): ${names.slice(0, 8).map(([name, n]) => `${name} ${n}`).join(", ")}${names.length > 8 ? `, … ${names.length - 8} more names` : ""}`);
  }
  if (signature.length) {
    const tally = new Map<string, number>();
    for (const text of signature) tally.set(text, (tally.get(text) ?? 0) + 1);
    out.push("", `In its signature, not counted (a parameter's default runs where the routine is defined or called): ${signature.length === 1 ? "1 call" : `${signature.length} calls`} (${[...tally].map(([text, n]) => `${text} ${n}`).join(", ")})`);
  }
  // The next step (G13): the code the first resolved call reaches, by its symbol id; the candidates left unnamed.
  const reached = sites.find((site) => site.target && site.placed === "certain")?.target ?? sites.find((site) => site.target)?.target;
  const unnamed = !withNameOnly && (sites.some((site) => site.builtin_name) || folded.length > 0);
  if (reached || unnamed) out.push("", "Next step");
  if (reached) out.push(`  See (the first call's target and its users): pal-cli refs ${reached.id}`);
  const builtins = sites.some((site) => site.builtin_name);
  if (unnamed) out.push(`  List (${folded.length ? `every call, the folded ones too${builtins ? ", and their candidates by name" : ""}` : "the calls on a name built-in types also have, with their candidates"}): pal-cli calls ${symbol.id} --with-name-only`);
  return `${out.join("\n")}\n`;
}

/** A long call with its string literals' contents shown as `…` (the file's lang plugin's `stringLiteral.inline`), then cut to the width. */
function shorten(text: string, adapter: LanguageAdapter | null): string {
  if (text.length <= CALL_TEXT_WIDTH) return text;
  const short = elideLiterals(adapter, text);
  return short.length <= CALL_TEXT_WIDTH ? short : `${short.slice(0, CALL_TEXT_WIDTH - 2)}…)`;
}
