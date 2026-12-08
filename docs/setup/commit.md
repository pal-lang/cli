# setup/commit: what to commit with PAL

FOR  the coding agent setting PAL up in a project, or the developer doing it by hand: "you"

PAL never needs Git. Two checkouts with the same files below report the same PAL state,
whatever their branch history.

WHAT TO COMMIT
  pal.toml, and the PAL files under pal/     yes
  .pal-record files under pal/ (the record)  recommended: what was agreed and checked, as
                                             fingerprints
  .pal/sdp/                                  yes, when you customize practices
  .pal/plugins/                              yes: local plugins are project code (trust them with
                                             pal-cli plugin trust)
  pal-hub.toml                               yes; never .pal/hub.toml (the hub token) or
                                             .pal/hub/ (sync state)
  everything else under .pal/                no: local cache and views, safe to delete; old
                                             cache entries go

THE CACHE
  .pal/cache holds each file's scan and what PAL computed from the scans (entry points,
  references, the code each intent reaches, each intent's code as it stands), keyed by file
  content: an unchanged file is not read again. Deleting it costs one slower run.

GITIGNORE: the block pal-cli init writes

```text
# PAL runtime state and shared SDP overrides
!/.pal/
/.pal/*
!/.pal/sdp/
!/.pal/plugins/
```

THE RECORD
  What it is    small machine-written files named .pal-record, one per PAL folder: sorted lines,
                one per intent's wording, intent's code, helper or test, so a PR diff shows one
                line per item. It keeps no code and no rationale. No fingerprint is ever written
                into a PAL file or a marker.
  Commit it     with the code, its markers and its PAL, so the record matches the code it
                closes. A branch switch or a half-way commit never changes what PAL reports; only
                the files do.
  Merging       pal/.gitattributes merges the files line by line (merge=union); a line changed
                on both sides reopens that item.
  Reviewing     review it like a lockfile: review says what changed since last checked and where;
                git diff shows the earlier text.
  Older form    an older pal-record.json moves into these files on the first status.

OLDER PAL: written before the record existed, it shows every intent as not yet agreed. Agree it
once: pal-cli approve . shows all the wording, the human says yes once, and pal-cli approve .
--record records the existing PAL as agreed.

RIGHT  commit the .pal-record files with the code change whose review they close
RIGHT  delete a .pal-record line to reopen that item: the one safe hand edit
WRONG  commit .pal/cache or .pal/review-views
WRONG  edit a .pal-record line by hand; approve --record and verify write them (and status,
       once, for baselines of code not yet recorded)
