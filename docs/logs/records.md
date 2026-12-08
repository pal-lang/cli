# logs/records: every record of the command log and the hub log, and the export's files

FOR  the coding agent at work in a project that uses PAL: "you". "The human" agrees the decisions.

The public description a reader's own tool is written against. Each log file holds JSON lines,
one record a line; its first line names the schema, pal-log/1.

RULES
Every line has v (1) and t (its type); most have rid, corr, parent (when there is one), at (UTC,
ISO 8601 with ms) and mono (ms since the run started when the line was written, ordering one
run's records; an exchange's at is when it was sent, its mono when it ended). Records change
by addition only: a reader ignores a field or a type it does not know. A breaking change makes
pal-log/2 in new files; old files are never rewritten. A line that does not parse (a run killed
while writing) is skipped. Join records by rid and corr, never by time.

COMMAND LOG (.pal/log/)
begin      schema, log ("command"), rid, corr, corr_by, parent, at, mono, argv (the words after
           pal-cli), cwd (from the root), cli, node, platform, pid, ppid, set (the names of the
           PAL_*, NO_COLOR and CI variables set, never a value); flows {active: tasks in
           progress, near: the last task command, its ids, ago_ms} when there are hub tasks;
           for_unknown, env_invalid, out_skipped and late when they apply
end        rid, corr, at, mono, ms, exit, command (as parsed: "hub task"; null when none), json,
           tty {out, err}, out and err {bytes, lines, text, tail (when cut), cut (null, or
           kept_head, kept_tail, sha256)}, argv, signal
HUB LOG (.pal/hub/log/)
run        a file's first line: command, cli, contract, plugin {id, version}, hub (the address
           trust recorded), project, client (this checkout's random id)
call       method (check, sync, open, send), ms, given, got, error {kind, message, fix,
           retryAfterMs}
exchange   what (method and path), outcome (a status, or timeout, network, aborted, redirect
           refused), attempt, ms, sentBytes, receivedBytes, hubRid (the hub's request id), hubAt
           (its clock), note (the hub's error code, or the plugin's note)
event.in   envelope (whole), acted (stored, older copy, seen before, ignored: unknown kind,
           ignored: unreadable, snapshot wanted), problem, task {id, number, state, before},
           queued (the answer it queued), line (what connect printed)
event.out  envelope (whole: data.who, data.event), task {id, number, from, to}
outbox     event, result (sent, refused, kept), attempts, hub {duplicate, state}, message
sync       why, files, waited_ms, snapshot {digest, intents, build_ms}, result (synced, in step,
           not synced, failed: also when the hub was not reached first), version, sent, changes,
           blocked, error (its kind, when failed)
conn       hub connect only (another run's drain is its call open): state (opening, open, lost,
           cursor expired, refused, closed, stopped, lock taken over), detail, after, mode
note       code (corr replaced, hub sends no ids, plugin reports nothing) and its facts

EXPORT (pal-cli log export)
manifest.json, schema pal-log-export/1: made_at, cli, project, client, hub {plugin, version,
features_trace (null when no run asked the hub's features)}, window {since, until}, flows,
counts, names {replaced, people (found in named fields)}, outputs (whole or none), holds (what
the command printed), files. timeline.txt: plain text, the flows of hub tasks, then one line per
run as pal-cli log show prints a flow (a hub record no run caused: a line marked (hub)); its id is
the last 6 characters of a request id. commands.jsonl.gz and hub.jsonl.gz: the records above, one
a line, in time order, names replaced unless --names.

SQLITE (logs.sqlite, with --sqlite; every row's json column holds its whole record)
runs       rid, corr, corr_by, parent, at, end_at, ms, exit, command, argv, out_bytes,
           out_lines, out_text, err_bytes, err_text, finished, near_task, near_ago_ms, said_next
calls      rid, parent, corr, at, method, ms, error_kind
exchanges  rid, parent, corr, at, what, outcome, attempt, ms, hub_rid, hub_at, note
events     dir (in or out), id, seq, kind, task, type, acted, rid, parent, corr, trace_rid, at
outbox     event, result, attempts, message, rid, parent, corr, at
syncs      rid, corr, at, why, result, version, sent
conns, notes, hub_runs   rid, corr, at and their record's main fields
others     a record type this version does not know: log, t, rid, corr, at
flows      a view: corr, first_at, last_at, runs, out_bytes (standard output), exchanges,
           events_in, events_out, refused, task: the counts pal-cli log --flows prints
said_next is the list of commands a run's output named after an instruction label (Next:, Then:,
Run:, See: and the others in pal-cli docs workflow/reading), in order: what it named, not a
judgement of what should have run. Every table has an index on corr and on rid.

```sql
SELECT command, count(*) FROM runs WHERE exit = 2 OR finished = 0 GROUP BY command;
```

RIGHT  join the logs, and a hub's own records, by rid and corr: clocks differ between machines
WRONG  reading a missing field as a fault: records written before it was added lack it
