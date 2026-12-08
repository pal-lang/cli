/**
 * Component event handlers that name nothing in their script: a handler that still calls `shareTodo_old(todo)` after
 * the function was renamed. The component format reads the template (it knows its syntax and scope), the scan keeps
 * the handlers that name nothing; this only lists them.
 * A static check of names, like the rest of PAL: it does not run the template.
 */
import type { Mapping } from "../engine/mapping.js";

export function unboundHandlers(mapping: Mapping, files?: readonly string[]): { file: string; line: number; event: string; name: string }[] {
  const out: { file: string; line: number; event: string; name: string }[] = [];
  for (const file of mapping.catalog.values()) {
    // A scope is files or folders: a folder covers every file under it.
    const inScope = !files || files.some((scope) => scope === "." || scope === file.path || file.path.startsWith(`${scope.replace(/\/+$/, "")}/`));
    if (file.test || !inScope) continue;
    for (const binding of file.scan.unboundEvents ?? []) {
      out.push({ file: file.path, line: binding.position.line, event: binding.label, name: binding.name });
    }
  }
  return out;
}
