import { reconcile, type Candidate, type Site } from "../engine/bindings.js";

/**
 * Associate current PAL primitives with their code endpoints from saved content alone.
 * The baseline is rebuilt on every read from current PAL and markers, so two checkouts with the same saved
 * inputs and PAL record always agree; no local history decides what is open.
 */
export function observeBindings(candidates: Candidate[], sites: Site[]): ReturnType<typeof reconcile>["associations"] {
  return reconcile(reconcile([], candidates, sites).observations, candidates, sites).associations;
}
