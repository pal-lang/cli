import { shellWord } from "./reporting.js";
import { type Command, Help, InvalidArgumentError, Option } from "commander";
import type { CommandOptions } from "./load.js";
import type { VerifyOptions } from "../workflows/verify.js";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { emit, stopped } from "./output.js";
import { examples, TARGETS } from "./help-text.js";

type Context = (command: Command) => { global: { json?: boolean; }; options: CommandOptions };
const repeat = (value: string, list: string[] = []) => [...list, value];
// Each command's code is loaded when it runs, so a command loads only what it uses.
const review = () => import("../workflows/portable-review.js");

function view(command: Command): Command {
  return command.option("--details", "show item evidence");
}

function select(command: Command): Command {
  return command.option("--select <id>", "choose an exact review item (repeatable)", repeat);
}

export function registerWorkflows(program: Command, context: Context): void {
  const scoped = (command: Command) => {
    const { global, options } = context(command);
    return { json: global.json === true, common: options };
  };
  program.command("decisions").description("every intent at a glance, one line each with its place in the code; a target: its intents in full; --all: every intent in full; --details: also the intents that serve each; any intent by its words (--match)")
    .argument("[target...]", TARGETS)
    .option("--all", "every intent of the workspace in full")
    .option("--details", "also, under each intent, every intent that serves it with where that one is marked; with no target, the first ten intents in full (--all: every one)")
    .option("--match <words>", "only the intents whose slug, text or cases hold every word (plain text, any case); with none, those holding the most, half or more")
    .option("--category <name>", "only the intents filed under this category, written on them or on an intent they serve (repeatable: any of them)", repeat)
    .option("--domain <name>", "only the intents in this domain, by their categories or those of an intent they serve (repeatable: any of them)", repeat)
    .option("--entity <name>", "only the intents that involve this entity, written on them or named by their marked code (repeatable: any of them; different flags: all of them)", repeat)
    .addHelpText("after", examples(["pal-cli decisions", "pal-cli decisions app/pricing.py", "pal-cli decisions '!coupon_floor'", "pal-cli decisions --match 'create account'", "pal-cli decisions --domain finance --entity Invoice"],
      "change what the code must keep in the PAL file\nThen: pal-cli status"))
    .action(async (targets: string[], flags: { details?: boolean; all?: boolean; match?: string; category?: string[]; domain?: string[]; entity?: string[] }, command: Command) => {
      const { json, common } = scoped(command);
      // `--match guest collection`: the shell split the words, so the second reads as a target.
      const stray = flags.match ? targets.filter((target) => /^[a-z][\w-]*$/i.test(target) && !existsSync(resolve(process.cwd(), target))) : [];
      if (stray.length) return emit(stopped("decisions", [`${stray.map((word) => `\`${word}\``).join(", ")} read as ${stray.length === 1 ? "a target" : "targets"}: --match takes one argument, so quote several words: pal-cli decisions --match '${[flags.match, ...stray].join(" ")}'.`]), json);
      emit(await (await review()).portableReview("decisions", targets, { ...common, ...flags }), json);
    });

  const reviewing = view(program.command("review").description("a change's open items, by who closes them: Needs human decision (the human's, each intent in one block) and Closes on verify (yours), with the next step for each")
    .argument("[target...]", TARGETS)
    .addHelpText("after", examples(["pal-cli review .", "pal-cli review '!coupon_floor' --details"],
      "bring the human's items to them in one message; yours close once the map agrees\nThen: pal-cli verify .") + "\n--details adds, per item, the intent as it stands and where each changed line is now.\nreview exits 0; 2 when the target names nothing.\n"));
  reviewing.action(async (targets: string[], flags: { details?: boolean }, command: Command) => {
    const { json, common } = scoped(command);
    emit(await (await review()).portableReview("review", targets, { ...common, ...flags }), json);
  });
  reviewing.command("resolve").description("record an answer on one review item by its id: the code still does what the intent says (preserved), your change put it back (fixed), or the question goes to the human (needs-human-review); verify closes your own items in daily work")
    .argument("<target...>", "the same scope as the review (or the passing verify --run) that listed the items")
    .option("--select <id>", "choose an exact review item (repeatable)", repeat)
    .option("--all", "close every item the agent may close, exactly as the last review of this scope showed")
    .option("--except <id>", "with --all: leave this item open (repeatable)", repeat)
    .addOption(new Option("--disposition <kind>", "preserved: the code does what the intent says, including code you just built for a new intent; fixed: your change restored it. With --select only: needs-human-review (refer a wording, or a code item whose edit may change what an intent means, to the human, naming the open choice)").argParser((value: string) => {
      // `assessed` is retired: accepted here so resolve can say why, never offered.
      if (!["preserved", "fixed", "assessed", "needs-human-review"].includes(value)) throw new InvalidArgumentError("Allowed choices are preserved, fixed, needs-human-review.");
      return value;
    }).makeOptionMandatory())
    .option("--rationale <text>", "with needs-human-review: the question the human answers (a closed item keeps no rationale)")
    .option("--value-unrelated", "close an edit flagged as changing a value the intent states, when that number is not the intent's (an HTTP status, an index)")
    .addHelpText("after", examples(["pal-cli review resolve . --select c-db671a935107 --disposition needs-human-review --rationale 'should a blank title be refused?'",
      "pal-cli review resolve . --select c-db671a935107 --disposition preserved",
      "pal-cli review resolve . --all --except c-db671a935107 --disposition preserved"],
      "it prints what is left in the scope; report to the human."))
    .action(async (targets: string[], flags: { select?: string[]; all?: boolean; except?: string[]; disposition: "preserved" | "fixed" | "assessed" | "needs-human-review"; rationale?: string; valueUnrelated?: boolean }, command: Command) => {
      const { json, common: base } = scoped(command);
      const { select, all, disposition } = flags;
      const common = { ...base, valueUnrelated: !!flags.valueUnrelated };
      const rationale = flags.rationale ?? "";
      if (!!all === !!select?.length) {
        emit(stopped("review resolve", ["Use either --all or one or more --select <id>."]), json);
        return;
      }
      if (flags.except?.length && !all) {
        emit(stopped("review resolve", ["--except goes with --all: it leaves those items open and closes the rest."]), json);
        return;
      }
      emit(all ? await (await review()).resolveAllReview(targets, { disposition, rationale }, { ...common, except: flags.except ?? [] })
        : await (await review()).resolvePortableReview(targets, select ?? [], { disposition, rationale }, common), json);
    });

  reviewing.command("reopen").description("reopen code review closed by mistake, for the named intents")
    .argument("<target...>", "'!slug' for each intent whose closed items to reopen")
    .addHelpText("after", examples(["pal-cli review reopen '!owner_isolation'"], "review lists the items again; check and close them with a real rationale."))
    .action(async (targets: string[], _flags: unknown, command: Command) => {
      const { json, common } = scoped(command);
      emit(await (await review()).reopenReview(targets, common), json);
    });

  program.command("verify").description("check a scope's intents against the code, list or run (--run) the tests tagged to them, and close your items on a pass")
    .argument("[target...]", `${TARGETS}, or '!slug/case'`)
    .option("--code <code>", "show one diagnostic code while keeping the full scoped verdict")
    .option("--details", "also each proof test's runner command and every intent with no proof case")
    .option("--files", "also the files the findings are in, by folder")
    .option("--depth <n>", "with --files: how many folder levels to open", Number)
    .option("--offset <n>", "zero-based file offset", Number)
    .option("--limit <n>", "files per page", Number)
    .option("--require-code", "require scanned code in every registered source")
    .option("--require-agreed", "fail while any intent in scope is not agreed (a CI gate)")
    .option("--design", "check draft PAL while implementation is pending")
    .option("--run", "execute the configured targeted tests for the explicit scope")
    .addHelpText("after", examples(["pal-cli verify . --run", "pal-cli verify '!fee_cap/sixty_days' --run", "pal-cli verify pal/app/retry.py.pal --design"],
      "once the map agrees (and the proof tests pass where they ran) it closes your items and says what is left.\nMore (its modes): pal-cli docs workflow/verify"))
    .action(async (targets: string[], flags: VerifyOptions, command: Command) => {
      const { json, common } = scoped(command);
      emit(await (await import("../workflows/verify.js")).verifyWorkflow(targets, { ...common, ...flags, progress: (line) => process.stderr.write(`${line}\n`) }), json);
    });

  // One form to teach: approve <scope> shows the wording, --record records it. preview and record stay for the
  // extension and older sessions. Its own flags are read from the arguments, so preview keeps its --record.
  const approval = program.command("approve").description("show the exact wording of intents for the human; --record records their agreement")
    .usage("<target...> [--record | --wording]")
    // Its flags are read from the arguments (so preview keeps its own --record), and listed under Options here.
    // (approve's own help only: its subcommands inherit this help and list their own options).
    .configureHelp({ visibleOptions(this: Help, command: Command) { return [...(command.name() === "approve" ? [new Option("--wording", "only the intents and their cases, each with its state, for the message to the human"),
      new Option("--record", "record the wording last shown as agreed: after the human's yes, or for an intent their request states")] : []), ...Help.prototype.visibleOptions.call(this, command)]; } })
    .argument("[target...]", TARGETS)
    .allowUnknownOption()
    .addHelpText("after", examples(["pal-cli approve . --wording", "pal-cli approve .", "pal-cli approve '!coupon_floor' --record", "pal-cli approve app/billing.py --record"],
      "show the wording to the human; after their yes (or for an intent their request states), the same scope with --record."))
    .action(async (args: string[], _flags: unknown, command: Command) => {
      const { json, common } = scoped(command);
      const flags = args.filter((arg) => arg.startsWith("-"));
      const targets = args.filter((arg) => !arg.startsWith("-"));
      const unknown = flags.filter((flag) => flag !== "--record" && flag !== "--wording");
      if (unknown.length || !targets.length) {
        const flag = flags.includes("--record") ? " --record" : flags.includes("--wording") ? " --wording" : "";
        // One rule by a real name: a rule whose words wait, when one does.
        const open = unknown.length ? null : await (await import("../workflows/approve.js")).openRule(common);
        emit(stopped("approve", [unknown.length ? `error: unknown option ${unknown[0]}: approve takes --record or --wording.\n  Its options: pal-cli approve --help`
          : `error: approve needs a scope.\n  Everything open: pal-cli approve .${flag}\n  One intent: pal-cli approve ${open ? shellWord(`!${open}`) : "'!<slug>'"}${flag}`]), json);
        return;
      }
      emit(await (await import("../workflows/approve.js")).previewApproval(targets, { ...common, record: flags.includes("--record"), wording: flags.includes("--wording") }), json);
    });

  select(approval.command("preview").description("show the exact wording for human review")
    .argument("<target...>", TARGETS)
    .option("--name <review-name>", "choose a name for this exact preview")
    .option("--record", "record it in the same step: an intent the human's request states, or wording they said yes to")
    .option("--wording", "only the intents and their examples, numbered, for the message to the human")
    .addHelpText("after", examples(["pal-cli approve preview .", "pal-cli approve preview . --record"],
      "the same as pal-cli approve with a scope (and --record); --select and --name are only here.")))
    .action(async (targets: string[], flags: { name?: string; select?: string[]; record?: boolean; wording?: boolean }, command: Command) => {
      const { json, common } = scoped(command);
      emit(await (await import("../workflows/approve.js")).previewApproval(targets, { ...common, ...flags }), json);
    });
  approval.command("record").description("record human agreement to the named preview: only after the human said yes to that exact wording (PAL cannot check who agreed)")
    .argument("<review-name>", "the name the latest approve preview printed: a name is bound to that exact wording and record, so a new preview gives a new name; record the one you showed")
    .addHelpText("after", examples(["pal-cli approve record review-1147b3e5f417"], "it prints what is left in the scope."))
    .action(async (name: string, _flags: unknown, command: Command) => {
      const { json, common } = scoped(command);
      emit(await (await import("../workflows/approve.js")).recordApproval(name, common), json);
    });

  program.command("capture").description("turn your markers and code into the record: preview, then --apply")
    .argument("<path...>", "source files or directories (. for all)")
    .addHelpText("after", examples(["pal-cli capture app", "pal-cli capture app --apply --snapshot 3f9a0c1d2e4b5a6f"],
      "keep the PAL that matters\nThen: pal-cli status\nThe snapshot is the token the preview printed."))
    .option("--apply", "apply the inspected draft")
    .option("--snapshot <token>", "the original capture preview snapshot")
    .action(async (paths: string[], flags: { apply?: boolean; snapshot?: string }, command: Command) => {
      const { json, common } = scoped(command);
      emit(await (await import("../workflows/capture.js")).capture(paths, { ...common, ...flags }), json);
    });
}
