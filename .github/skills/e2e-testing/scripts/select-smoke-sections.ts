import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const SMOKE_SECTIONS = [
  {
    id: "daily-operations",
    file: ".github/skills/e2e-testing/scripts/daily-logging-forms.smoke.ts",
  },
  {
    id: "auth-admin",
    file: ".github/skills/e2e-testing/scripts/auth-and-admin.smoke.ts",
  },
  {
    id: "sidebar-shell",
    file: ".github/skills/e2e-testing/scripts/sidebar-ui.smoke.ts",
  },
  {
    id: "operational-rbac",
    file: ".github/skills/e2e-testing/scripts/rbac-tiers.smoke.ts",
  },
  {
    id: "star-treatments",
    file: ".github/skills/e2e-testing/scripts/star-treatments.smoke.ts",
  },
  {
    id: "batch-logging",
    file: ".github/skills/e2e-testing/scripts/batch-logging.smoke.ts",
  },
  {
    id: "systems-trends",
    file: ".github/skills/e2e-testing/scripts/systems-trends.smoke.ts",
  },
  {
    id: "history",
    file: ".github/skills/e2e-testing/scripts/history.smoke.ts",
  },
  {
    id: "system-schedules",
    file: ".github/skills/e2e-testing/scripts/system-schedules.smoke.ts",
  },
  {
    id: "animal-setup",
    file: ".github/skills/e2e-testing/scripts/animal-setup.smoke.ts",
  },
] as const;

export type SmokeSectionId = (typeof SMOKE_SECTIONS)[number]["id"];

export interface SmokeSelection {
  files: string[];
  sections: (typeof SMOKE_SECTIONS)[number][];
  reasons: Map<SmokeSectionId, string[]>;
  escalatedToFullSuite: boolean;
}

interface SelectionRule {
  description: string;
  matches: (file: string) => boolean;
  sections: readonly SmokeSectionId[] | "full";
}

const allSectionIds = SMOKE_SECTIONS.map(({ id }) => id);

const rules: SelectionRule[] = [
  {
    description: "daily operations, forms, or Home dashboard",
    matches: (file) =>
      /^app\/protected\/(daily-operations|home)(\/|$)/.test(file) ||
      /^app\/protected\/settings\/quick-picks(\/|$)/.test(file) ||
      file === "app/protected/settings/water-quality-targets/page.tsx" ||
      /^components\/(daily-operations|settings|forms)\//.test(file) ||
      /^lib\/(daily-operations\/|pacific-date-time\.ts$)/.test(file) ||
      /^lib\/validation\/(chemical-addition|common-fields|daily-check|feeding-log|health-observation|maintenance-log|water-quality)\.ts$/.test(
        file,
      ),
    sections: ["daily-operations"],
  },
  {
    description: "authentication or Admin user management",
    matches: (file) =>
      /^app\/auth\//.test(file) ||
      /^app\/invite\//.test(file) ||
      /^app\/api\/admin\//.test(file) ||
      /^app\/protected\/settings\/(page|password-form|profile-form|settings-layout|types)\.tsx?$/.test(
        file,
      ) ||
      file === "lib/invitations.ts" ||
      file === "app/protected/admin/page.tsx" ||
      /^components\/(auth|admin)\//.test(file),
    sections: ["auth-admin"],
  },
  {
    description: "protected shell, sidebar, navigation, or theme",
    matches: (file) =>
      /^components\/layout\//.test(file) ||
      /^app\/protected\/(layout|page)\.tsx$/.test(file),
    sections: ["sidebar-shell"],
  },
  {
    description: "Star treatment flow",
    matches: (file) =>
      /^app\/protected\/settings\/quick-picks(\/|$)/.test(file) ||
      /^components\/settings\/quick-pick-catalog-(item|manager)\.tsx$/.test(file) ||
      /^lib\/daily-operations\/quick-pick-catalog(s|-config|-manager)\.ts$/.test(file) ||
      file === "lib/validation/star-treatment.ts" ||
      /^components\/(forms|star-treatments)\//.test(file),
    sections: ["star-treatments"],
  },
  {
    description: "batch feeding or batch Star treatment logging",
    matches: (file) =>
      /^app\/protected\/daily-operations(\/|$)/.test(file) ||
      file === "lib/daily-operations/batch-selection.ts" ||
      /^components\/daily-operations\/(batch-scope-checklist|log-types|feeding-log-form)\.tsx$/.test(
        file,
      ) ||
      file === "lib/validation/star-treatment.ts" ||
      file === "components/star-treatments/star-treatment-form.tsx",
    sections: ["batch-logging"],
  },
  {
    description: "Daily Operations role gate (Viewer denial lives in the RBAC section)",
    matches: (file) => file === "app/protected/daily-operations/page.tsx",
    sections: ["operational-rbac"],
  },
  {
    description: "role-gated quick-pick catalog management",
    matches: (file) =>
      /^app\/protected\/settings\/quick-picks(\/|$)/.test(file),
    sections: ["operational-rbac"],
  },
  {
    description: "Systems dashboard or trend charts",
    matches: (file) =>
      /^app\/protected\/systems(\/|$)/.test(file) ||
      file === "lib/pacific-date-time.ts" ||
      /^lib\/systems\//.test(file) ||
      /^components\/systems\//.test(file),
    sections: ["systems-trends"],
  },
  {
    description: "History page",
    matches: (file) => /^(app\/protected\/history|components\/history|lib\/history)(\/|$)/.test(file),
    sections: ["history"],
  },
  {
    description: "system schedules (settings, Home due items, Systems display)",
    matches: (file) =>
      /^app\/protected\/settings\/system-schedules(\/|$)/.test(file) ||
      /^components\/settings\/(feeding-schedule-editor|system-schedule-manager|schedule-summary-row|weekday-picker)\.tsx$/.test(file) ||
      /^lib\/systems\/(feeding|activity)-schedule\.ts$/.test(file) ||
      file === "lib/systems/snapshot.ts" ||
      file === "components/systems/snapshot-ui.tsx" ||
      /^app\/protected\/(systems\/data|home\/(data|derivations))\.ts$/.test(file),
    sections: ["system-schedules"],
  },
  {
    description: "animal setup (animals, tank placement, retiring)",
    matches: (file) =>
      /^app\/protected\/settings\/animal-setup(\/|$)/.test(file) ||
      /^components\/settings\/animal-setup-(form|manager)\.tsx$/.test(file) ||
      file === "lib/validation/animal-setup.ts" ||
      file === "lib/systems/feeding-schedule.ts",
    sections: ["animal-setup"],
  },
  ...SMOKE_SECTIONS.map<SelectionRule>(({ id, file }) => ({
    description: `the ${id} smoke section itself`,
    matches: (changedFile) => changedFile === file,
    sections: [id],
  })),
  {
    description: "shared e2e helper or Playwright configuration",
    matches: (file) =>
      /^\.github\/skills\/e2e-testing\/scripts\/(helpers\.ts|global-(setup|teardown)\.ts|db-worker\.mjs|preflight\.mjs)$/.test(
        file,
      ) || file === "playwright.config.ts" ||
      file === "scripts/seed-dev-fixtures.mjs" ||
      file === "scripts/worktree.sh" ||
      /^\.github\/workflows\/(ci|copilot-setup-steps)\.yml$/.test(file),
    sections: "full",
  },
  {
    description: "ISeaU pages (checked after the daily-operations health observation)",
    matches: (file) => /^(app\/protected\/iseau|components\/iseau|lib\/iseau)(\/|$)/.test(file),
    sections: ["daily-operations"],
  },
  {
    description: "database, migration, seed, grant, or RLS change (Tier 3+)",
    matches: (file) => /^supabase\//.test(file),
    sections: "full",
  },
  {
    description: "global styles (layout, viewport, and every daily form)",
    matches: (file) => file === "app/globals.css",
    sections: ["daily-operations", "sidebar-shell", "batch-logging", "systems-trends"],
  },
  {
    description: "shared application or runtime configuration",
    matches: (file) =>
      /^components\/ui\//.test(file) ||
      /^lib\/(config|supabase)\//.test(file) ||
      /^(components\.json|package(-lock)?\.json|next\.config\.ts|postcss\.config\.mjs|proxy\.ts|tailwind\.config\.ts|vite\.config\.[cm]?[jt]s|wrangler\.(jsonc?|toml))$/.test(
        file,
      ) ||
      /^app\/(layout\.tsx|page\.tsx)$/.test(file),
    sections: "full",
  },
];

const unknownRuntimeRule: SelectionRule = {
  description: "unknown application/runtime file",
  matches: (file) => /^(app|components|lib)\//.test(file),
  sections: "full",
};

function normalizeFile(file: string, cwd: string): string {
  const normalized = file.replaceAll("\\", "/");
  const relative = path.isAbsolute(normalized)
    ? path.relative(cwd, normalized).replaceAll("\\", "/")
    : normalized;
  return relative.replace(/^\.\//, "");
}

export function selectSmokeSections(
  changedFiles: readonly string[],
  cwd = process.cwd(),
): SmokeSelection {
  const files = [...new Set(changedFiles.map((file) => normalizeFile(file, cwd)).filter(Boolean))]
    .sort();
  const reasons = new Map<SmokeSectionId, string[]>();
  let escalatedToFullSuite = false;

  for (const file of files) {
    const matchingRules = rules.filter((candidate) => candidate.matches(file));
    if (matchingRules.length === 0 && unknownRuntimeRule.matches(file)) {
      matchingRules.push(unknownRuntimeRule);
    }

    for (const rule of matchingRules) {
      const sectionIds = rule.sections === "full" ? allSectionIds : rule.sections;
      if (rule.sections === "full") escalatedToFullSuite = true;
      for (const sectionId of sectionIds) {
        const entries = reasons.get(sectionId) ?? [];
        const reason = `${file}: ${rule.description}`;
        if (!entries.includes(reason)) entries.push(reason);
        reasons.set(sectionId, entries);
      }
    }
  }

  return {
    files,
    sections: SMOKE_SECTIONS.filter(({ id }) => reasons.has(id)),
    reasons,
    escalatedToFullSuite,
  };
}

// CI runs the feature selection on the Worker (the deployed runtime). The standard
// Next.js runtime gets this smoke unless the change escalated to the full suite.
const RUNTIME_SMOKE_SECTION_IDS: readonly SmokeSectionId[] = ["auth-admin", "sidebar-shell"];

export function runtimeSmokeSelection(selection: SmokeSelection): SmokeSelection {
  if (selection.escalatedToFullSuite || selection.sections.length === 0) return selection;
  return {
    ...selection,
    sections: SMOKE_SECTIONS.filter(({ id }) => RUNTIME_SMOKE_SECTION_IDS.includes(id)),
    reasons: new Map(RUNTIME_SMOKE_SECTION_IDS.map((id) => [
      id,
      ["runtime smoke: feature sections run on the Worker runtime"],
    ])),
  };
}

export function gitChangedFiles(
  { base, workingTree, cwd = process.cwd() }: { base?: string; workingTree: boolean; cwd?: string },
): string[] {
  const commands: string[][] = [];
  if (base) commands.push(["diff", "--name-only", "-z", "--relative", `${base}...HEAD`, "--"]);
  if (workingTree) commands.push(
    ["diff", "--name-only", "-z", "--relative", "HEAD", "--"],
    ["ls-files", "-z", "--others", "--exclude-standard"],
  );

  return commands.flatMap((args) => {
    const result = spawnSync("git", args, { cwd, encoding: "utf8" });
    if (result.status !== 0) {
      throw new Error(result.stderr.trim() || `git ${args.join(" ")} failed`);
    }
    return result.stdout.split("\0").filter(Boolean);
  });
}

interface CliOptions {
  files: string[];
  full: boolean;
  run: boolean;
  runtimeSmoke: boolean;
  base?: string;
  workingTree: boolean;
}

function parseArgs(args: readonly string[]): CliOptions {
  const options: CliOptions = {
    files: [], full: false, run: false, runtimeSmoke: false, workingTree: false,
  };
  let sourceCount = 0;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--run") {
      options.run = true;
    } else if (argument === "--runtime-smoke") {
      options.runtimeSmoke = true;
    } else if (argument === "--full") {
      options.full = true;
      sourceCount += 1;
    } else if (argument === "--git-diff" || argument === "--working-tree") {
      if (options.workingTree) throw new Error("Working-tree mode was specified twice.");
      options.workingTree = true;
    } else if (argument === "--base") {
      const base = args[++index];
      if (!base || base.startsWith("-") || options.base) throw new Error("--base requires one Git ref.");
      options.base = base;
    } else if (argument === "--files") {
      sourceCount += 1;
      while (args[index + 1] && !args[index + 1].startsWith("--")) {
        options.files.push(args[index + 1]);
        index += 1;
      }
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }

  const gitSource = options.base !== undefined || options.workingTree;
  if (sourceCount + Number(gitSource) !== 1 ||
      (!gitSource && !options.full && options.files.length === 0)) {
    throw new Error("Choose --files <paths...>, --full, or --base <ref> and/or --working-tree (--git-diff alias).");
  }
  if (gitSource) options.files = gitChangedFiles(options);
  return options;
}

function printSelection(selection: SmokeSelection, full: boolean, run: boolean): void {
  console.log(`Mode: ${run ? "RUN" : "DRY RUN"}${full ? " (explicit full suite)" : ""}`);
  if (selection.files.length > 0) {
    console.log("Changed files:");
    for (const file of selection.files) console.log(`  - ${file}`);
  }

  if (selection.sections.length === 0) {
    console.log("Selected smoke sections: none (no application/runtime coverage needed)");
    return;
  }

  console.log("Selected smoke sections:");
  for (const section of selection.sections) {
    console.log(`  - ${section.file}`);
    for (const reason of selection.reasons.get(section.id) ?? []) {
      console.log(`      because ${reason}`);
    }
  }
  console.log(
    `Command: npm run test:e2e:full -- ${selection.sections.map(({ file }) => file).join(" ")}`,
  );
}

function main(): void {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.base || options.workingTree) {
      console.log(`Source: ${[options.base && `committed branch diff against ${options.base}`, options.workingTree && "staged, unstaged, and untracked files"].filter(Boolean).join(" + ")}`);
    }
    const fullSelection = options.full
      ? {
          files: [],
          sections: [...SMOKE_SECTIONS],
          reasons: new Map(
            SMOKE_SECTIONS.map(({ id }) => [id, ["explicit --full escape hatch"]]),
          ),
          escalatedToFullSuite: true,
        }
      : selectSmokeSections(options.files);
    const selection = options.runtimeSmoke ? runtimeSmokeSelection(fullSelection) : fullSelection;

    printSelection(selection, options.full, options.run);
    if (!options.run || selection.sections.length === 0) return;

    const result = spawnSync(
      "npm",
      ["run", "test:e2e:full", "--", ...selection.sections.map(({ file }) => file)],
      { stdio: "inherit" },
    );
    process.exitCode = result.status ?? 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main();
}