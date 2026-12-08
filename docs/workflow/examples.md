# workflow/examples: one TypeScript cycle from marker to agreement

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

A complete cycle in a TypeScript source registered as app (src, pal/app):
mark, capture, test, verify, agree the wording.

In src/limits.ts:

```ts
export function clamp(quantity: number) {
  // pal-intent: minimum quantities below one become one
  return Math.max(1, quantity);
}
```

Run pal-cli capture src/limits.ts, inspect the diff, and apply it with the
printed --apply --snapshot command. Add the case `?? [zero] zero returns one`
under the captured intent in pal/app/limits.pal. Tag a test in src/limits.test.ts:

```ts
// pal-proof: minimum/zero zero returns one
test("zero returns one", () => assert.equal(clamp(0), 1));
```

Configure the Node runner (pal-cli docs test-runner), then:

```text
$ pal-cli verify '!minimum/zero' --run
...
  Map: agrees with the code
  Proof: [minimum] has a proof case (1 proof test) - 1 passed
...
  Open items on [minimum]: 1 for the human (new intent); none for you
...
$ pal-cli approve '!minimum'
approve: !minimum
...
$ pal-cli approve '!minimum' --record
...
  Recorded agreement for 1 intent(s): [minimum].
...
$ pal-cli status '!minimum'
...
  Map and code agree; no open items in this scope
...
```

Between the two approve calls, ask the human: "Quantities below one are charged as
one (src/limits.ts:2). Keep that as an intent?" Record only after a yes.

VARIATIONS
  Repair: change src/limits.ts and run verify '!minimum/zero' --run: a pass closes
    the governed code; a changed condition there stays for the human.
  Rename in PAL only: status points at the old marker and test tag. Update both,
    verify the case, then bring the old and new wording to the human.
  Open fill: editing code inside a flow's ... stays open for the agent; losing
    a required anchor is an implementation finding. Restore it and verify.

RIGHT  run the matching proof test, then bring the human only what stays open
WRONG  change a requirement solely to make an unrelated finding disappear
