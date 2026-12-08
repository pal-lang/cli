import { toml } from "./repository.js";

/** Two supported adapters with the same governed decision, plus an independent implementation backlog. */
export function checkpointFixture(language = "python"): Record<string, string> {
  const ts = language === "typescript";
  return {
    "pal.toml": toml({ alias: "app", path: "src", pal: "pal/app", language }),
    ".gitignore": ".pal/\n",
    "pal/app/m.pal": "routine calc(x)\n  return x|&adjust\n\nroutine pending()\n...\n",
    [`src/m.${ts ? "ts" : "py"}`]: ts ? "export function calc(x) {\n  // pal-anchor: adjust\n  return x + 1;\n}\n" : "def calc(x):\n    # pal-anchor: adjust\n    return x + 1\n",
  };
}
