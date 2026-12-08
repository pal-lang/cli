import { toml } from "./repository.js";

// Plan 057 (survey clarity), 001 reach, cycles and parts: one Python source larger than a first slice, with
// - a cycle of four files under app/services (a, b, c, d): a and d import each other (the cycle's shortest loop, two
//   files), and a -> b -> c -> a closes through `from app.services import a` written inside a function in c (line 5),
//   an import of a submodule through its package;
// - a package file that imports a name of its own folder (app/services/__init__.py re-exports Store) while store.py
//   imports `mail` through that package: linked to the package's file, the two would make a cycle of their own; linked
//   to the module the name resolves to, they make none;
// - two package files with no code of their own (app/__init__.py empty, app/routes/__init__.py a docstring only);
// - eight route files that call into the services (control), and one helper everything calls (shared).
// Core's files are called from 4 (a: d, r1, r2, r6), 3 (b: a, r3, r7), 3 (c: b, r4, r8) and 2 (d: a, r2) other
// files: the rank goes a, then b and c by path, then d.

export const CYCLE_FILES: Record<string, string> = {
  "pal.toml": toml({ alias: "app", pal: "pal", path: "app", language: "python" }),
  "pal/": "",
  "app/__init__.py": "",
  "app/util.py": "def helper():\n    return 1\n",
  "app/services/__init__.py": "from app.services.store import Store\n\n__all__ = [\"Store\"]\n",
  "app/services/store.py": "from app.services import mail\n\n\nclass Store:\n    def save(self, item):\n        return mail.send(item)\n",
  "app/services/mail.py": "def send(item):\n    return item\n",
  "app/services/a.py": "from app.services.b import bee\nfrom app.services.d import dee\nfrom app.util import helper\n\n\ndef ay():\n    return bee() + dee() + helper()\n",
  "app/services/b.py": "from app.services.c import see\n\n\ndef bee():\n    return see()\n",
  "app/services/c.py": "from app.util import helper\n\n\ndef see():\n    from app.services import a\n    return helper() if a else 0\n",
  "app/services/d.py": "from app.services.a import ay\n\n\ndef dee():\n    return ay()\n",
  "app/routes/__init__.py": "\"\"\"The routes.\"\"\"\n",
  "app/routes/r1.py": "from app.services.a import ay\n\n\ndef one():\n    return ay()\n",
  "app/routes/r2.py": "from app.services.a import ay\nfrom app.services.d import dee\n\n\ndef two():\n    return ay() + dee()\n",
  "app/routes/r3.py": "from app.services.b import bee\n\n\ndef three():\n    return bee()\n",
  "app/routes/r4.py": "from app.services.c import see\n\n\ndef four():\n    return see()\n",
  "app/routes/r5.py": "from app.services import Store\n\n\ndef five():\n    return Store().save(5)\n",
  "app/routes/r6.py": "from app.services.a import ay\nfrom app.util import helper\n\n\ndef six():\n    return ay() + helper()\n",
  "app/routes/r7.py": "from app.services.b import bee\nfrom app.util import helper\n\n\ndef seven():\n    return bee() + helper()\n",
  "app/routes/r8.py": "from app.services.c import see\nfrom app.util import helper\n\n\ndef eight():\n    return see() + helper()\n",
};
