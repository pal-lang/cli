/**
 * The one number that tells the PAL extension whether this server fits it. The server's `initialize` result
 * carries it as `capabilities.experimental.pal.protocol`; the extension holds the number it was built for and
 * shows no data when the two differ.
 *
 * Bump it when a `pal/*` request, or a field of a command's JSON that the extension reads, is added, renamed or
 * removed.
 */
export const PAL_PROTOCOL = 7;
// 2: a rule's PAL place in the report spans its block (wording, `^^` and `??` lines); a proof row's PAL place is its
//    case's line and its code place the tag through the first line of the test it tags.
// 3: a rule's root in the report carries `slug` and `text` (its wording now), in both encodings.
// 4: `pal/decisions` (`decisions --json`); a rule in its `rules[]` carries `source`, `pal`, `reasons`, `places`, `cases`
//    and `open`.
// 5: `pal/context` (`context <file>:<line> --json`); a PAL file's `file:line` is the rule or declaration written there.
// 6: `pal/notes` (every `note --category <c> --json` listing, merged); a doubt in `note --json` names its `rule`.
// 7: a human's code item in the report names what one answer on it also closes (`closesWith`) and leaves to the agent
//    (`toAgent`), in both encodings.
