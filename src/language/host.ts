import { matchesGlob } from "../config/files.js";
import { LANG_CONTRACT, type LanguageHost } from "./contract.js";
import { loadGrammar, range } from "./grammar.js";
import { hashLines } from "./hash.js";
import { readMarker } from "./markers.js";
import { finishScan } from "./spans.js";

/** The helpers the running `pal-cli` passes to every adapter factory. */
export const host: LanguageHost = Object.freeze({
  contract: LANG_CONTRACT,
  loadGrammar,
  finishScan,
  readMarker,
  hashLines,
  range,
  matchesGlob,
});
