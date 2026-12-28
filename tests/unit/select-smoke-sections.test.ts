import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import {
  gitChangedFiles,
  runtimeSmokeSelection,
  selectSmokeSections,
  SMOKE_SECTIONS,
} from "@/.github/skills/e2e-testing/scripts/select-smoke-sections";

function selectedIds(files: string[]) {
  return selectSmokeSections(files).sections.map(({ id }) => id);
}

test("selects the narrow daily-operations section for a form change", () => {
  assert.deepEqual(selectedIds(["components/daily-operations/water-quality-form.tsx"]), [
    "daily-operations",
  ]);
  assert.deepEqual(selectedIds(["lib/validation/common-fields.ts"]), [
    "daily-operations",
  ]);
  assert.deepEqual(selectedIds(["lib/daily-operations/water-quality-targets.ts"]), [
    "daily-operations",
  ]);
});

test("keeps shared Pacific time and the Star catalog files off the full suite", () => {
  assert.deepEqual(selectedIds(["lib/pacific-date-time.ts"]), [
    "daily-operations",
    "systems-trends",
  ]);
  assert.deepEqual(selectedIds(["lib/daily-operations/quick-pick-catalog-config.ts"]), [
    "daily-operations",
    "star-treatments",
  ]);
  assert.deepEqual(selectedIds(["lib/daily-operations/quick-pick-catalog-manager.ts"]), [
    "daily-operations",
    "star-treatments",
  ]);
  assert.deepEqual(selectedIds(["app/protected/daily-operations/data.ts"]), [
    "daily-operations",
    "batch-logging",
  ]);
  assert.deepEqual(selectedIds(["app/protected/daily-operations/page.tsx"]), [
    "daily-operations",
    "operational-rbac",
    "batch-logging",
  ]);
});

test("selects daily operations and star treatments for quick-pick management", () => {
  assert.deepEqual(selectedIds(["components/settings/quick-pick-catalog-manager.tsx"]), [
    "daily-operations",
    "star-treatments",
  ]);
  assert.deepEqual(selectedIds(["components/settings/quick-pick-catalog-item.tsx"]), [
    "daily-operations",
    "star-treatments",
  ]);
  assert.deepEqual(selectedIds(["app/protected/settings/quick-picks/page.tsx"]), [
    "daily-operations",
    "operational-rbac",
    "star-treatments",
  ]);
});

test("selects Star treatment and batch coverage for the shared validator", () => {
  assert.deepEqual(selectedIds(["lib/validation/star-treatment.ts"]), [
    "star-treatments",
    "batch-logging",
  ]);
});

test("selects batch logging for batch feeding and Star treatment surfaces", () => {
  assert.deepEqual(selectedIds(["lib/daily-operations/batch-selection.ts"]), [
    "daily-operations",
    "batch-logging",
  ]);
  assert.deepEqual(selectedIds(["components/daily-operations/feeding-log-form.tsx"]), [
    "daily-operations",
    "batch-logging",
  ]);
});

test("selects daily operations for water-quality target management", () => {
  for (const file of [
    "components/settings/water-quality-target-manager.tsx",
    "app/protected/settings/water-quality-targets/page.tsx",
  ]) {
    assert.deepEqual(selectedIds([file]), ["daily-operations"]);
  }
});

test("keeps the Admin users surface focused on auth-admin", () => {
  for (const file of [
    "app/protected/admin/page.tsx",
    "components/admin/admin-users-table.tsx",
  ]) {
    assert.deepEqual(selectedIds([file]), ["auth-admin"]);
  }
});

test("keeps invitation, reset, and account settings files focused on auth-admin", () => {
  for (const file of [
    "app/invite/[token]/page.tsx",
    "app/auth/reset/page.tsx",
    "app/protected/settings/page.tsx",
    "app/protected/settings/password-form.tsx",
    "components/auth/invitation-acceptance-form.tsx",
    "components/auth/reset-password-form.tsx",
    "lib/invitations.ts",
  ]) {
    assert.deepEqual(selectedIds([file]), ["auth-admin"]);
  }
});

test("maps the reorganized component folders to their sections", () => {
  assert.deepEqual(selectedIds(["components/layout/protected-sidebar.tsx"]), [
    "sidebar-shell",
  ]);
  assert.deepEqual(selectedIds(["components/auth/login-form.tsx"]), ["auth-admin"]);
  assert.deepEqual(selectedIds(["components/forms/unit-select.tsx"]), [
    "daily-operations",
    "star-treatments",
  ]);
});

test("selects only the history section for History page files", () => {
  for (const file of [
    "app/protected/history/page.tsx",
    "components/history/ui.tsx",
    "lib/history/query.ts",
  ]) {
    assert.deepEqual(selectedIds([file]), ["history"]);
  }
});

test("combines known surfaces in stable section order", () => {
  assert.deepEqual(
    selectedIds([
      "components/systems/charts.tsx",
      "components/star-treatments/star-treatment-form.tsx",
      "app/auth/login/page.tsx",
    ]),
    ["auth-admin", "star-treatments", "batch-logging", "systems-trends"],
  );
});

test("maps each smoke section file back to only that section", () => {
  for (const section of SMOKE_SECTIONS) {
    assert.deepEqual(selectedIds([section.file]), [section.id]);
  }
});

test("maps ISeaU real-data routes to the daily-operations section", () => {
  const selection = selectSmokeSections([
    "app/protected/iseau/page.tsx",
    "app/protected/iseau/compare/page.tsx",
    "app/protected/iseau/data.ts",
    "components/iseau/widgets.tsx",
    "lib/iseau/data.ts",
  ]);
  assert.equal(selection.escalatedToFullSuite, false);
  assert.deepEqual(
    selection.sections.map(({ id }) => id),
    ["daily-operations"],
  );
});

test("escalates shared runtime files to the full suite", () => {
  for (const file of [
    "components/ui/button.tsx",
    "vite.config.mts",
    "vite.config.ts",
    "wrangler.jsonc",
    "wrangler.json",
    "wrangler.toml",
  ]) {
    const selection = selectSmokeSections([file]);
    assert.equal(selection.escalatedToFullSuite, true, file);
    assert.deepEqual(
      selection.sections.map(({ id }) => id),
      SMOKE_SECTIONS.map(({ id }) => id),
      file,
    );
  }
});

test("routes global styles to layout and form sections instead of the full suite", () => {
  const selection = selectSmokeSections(["app/globals.css"]);
  assert.equal(selection.escalatedToFullSuite, false);
  assert.deepEqual(
    selection.sections.map(({ id }) => id),
    ["daily-operations", "sidebar-shell", "batch-logging", "systems-trends"],
  );
  assert.equal(selectSmokeSections(["app/layout.tsx"]).escalatedToFullSuite, true);
});

test("runtime smoke replaces a narrow selection but never an escalated or empty one", () => {
  const narrow = runtimeSmokeSelection(selectSmokeSections(["lib/history/csv.ts"]));
  assert.deepEqual(narrow.sections.map(({ id }) => id), ["auth-admin", "sidebar-shell"]);

  const escalated = runtimeSmokeSelection(selectSmokeSections(["proxy.ts"]));
  assert.equal(escalated.sections.length, SMOKE_SECTIONS.length);

  assert.deepEqual(runtimeSmokeSelection(selectSmokeSections(["README.md"])).sections, []);
});

test("escalates migrations so role and RLS coverage cannot be omitted", () => {
  const selection = selectSmokeSections([
    "supabase/migrations/20260926000000_example.sql",
  ]);
  assert.equal(selection.escalatedToFullSuite, true);
  assert.ok(selection.sections.some(({ id }) => id === "operational-rbac"));
  assert.equal(selection.sections.length, SMOKE_SECTIONS.length);
});

test("preserves multi-match reasons when another change escalates to full", () => {
  const selection = selectSmokeSections([
    "components/settings/quick-pick-catalog-manager.tsx",
    "supabase/config.toml",
    "./components/settings/quick-pick-catalog-manager.tsx",
  ]);

  assert.equal(selection.escalatedToFullSuite, true);
  assert.deepEqual(
    selection.sections.map(({ id }) => id),
    SMOKE_SECTIONS.map(({ id }) => id),
  );
  for (const entries of selection.reasons.values()) {
    assert.equal(entries.length, new Set(entries).size);
  }
  assert.equal(
    selection.reasons
      .get("daily-operations")
      ?.some((reason) => reason.includes("quick-pick-catalog-manager.tsx")),
    true,
  );
  assert.equal(
    selection.reasons
      .get("star-treatments")
      ?.some((reason) => reason.includes("quick-pick-catalog-manager.tsx")),
    true,
  );
});

test("escalates unknown application files instead of silently omitting them", () => {
  assert.deepEqual(
    selectedIds(["app/protected/new-surface/page.tsx"]),
    SMOKE_SECTIONS.map(({ id }) => id),
  );
});

test("does not require browser coverage for docs-only changes", () => {
  const selection = selectSmokeSections([
    "docs/testing-strategy.md",
    "README.md",
  ]);
  assert.deepEqual(selection.sections, []);
  assert.equal(selection.escalatedToFullSuite, false);
});

test("instruction, prompt, selector, and harness unit-test changes need no browser sections", () => {
  assert.deepEqual(selectedIds([
    "AGENTS.md",
    ".github/prompts/prepare-pr.prompt.md",
    ".github/skills/feature-data-wiring/SKILL.md",
    ".github/skills/e2e-testing/scripts/select-smoke-sections.ts",
    "tests/unit/e2e-preflight.test.ts",
  ]), []);
  for (const file of [
    ".github/skills/e2e-testing/scripts/preflight.mjs",
    "scripts/seed-dev-fixtures.mjs",
    "scripts/worktree.sh",
    ".github/workflows/ci.yml",
    ".github/workflows/copilot-setup-steps.yml",
  ]) {
    assert.equal(selectSmokeSections([file]).escalatedToFullSuite, true, file);
  }
});

test("unknown runtime escalation explains the exact triggering path", () => {
  const selection = selectSmokeSections(["lib/new-runtime.ts"]);
  for (const section of SMOKE_SECTIONS) {
    assert.deepEqual(selection.reasons.get(section.id),
      ["lib/new-runtime.ts: unknown application/runtime file"]);
  }
});

test("Git modes distinguish committed branch changes from staged, unstaged, and untracked paths", () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "ssl-selector-test-"));
  const git = (...args: string[]) => execFileSync("git", args, {
    cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    git("init", "-q");
    git("config", "user.name", "Harness test");
    git("config", "user.email", "harness@example.test");
    writeFileSync(path.join(cwd, "baseline.ts"), "baseline");
    git("add", ".");
    git("commit", "-qm", "baseline");
    const base = git("rev-parse", "HEAD").trim();
    writeFileSync(path.join(cwd, "committed.ts"), "branch");
    git("add", ".");
    git("commit", "-qm", "branch change");
    const staged = "staged file.ts";
    const untracked = "untracked\nfile.ts";
    writeFileSync(path.join(cwd, staged), "staged");
    git("add", staged);
    writeFileSync(path.join(cwd, "baseline.ts"), "unstaged");
    writeFileSync(path.join(cwd, untracked), "untracked");
    assert.deepEqual(gitChangedFiles({ cwd, base, workingTree: false }), ["committed.ts"]);
    assert.deepEqual(gitChangedFiles({ cwd, workingTree: true }).sort(),
      ["baseline.ts", staged, untracked].sort());
    assert.deepEqual(gitChangedFiles({ cwd, base, workingTree: true }).sort(),
      ["baseline.ts", "committed.ts", staged, untracked].sort());
    assert.throws(() => gitChangedFiles({ cwd, base: "missing-ref", workingTree: false }));

    const script = path.resolve(".github/skills/e2e-testing/scripts/select-smoke-sections.ts");
    const tsx = createRequire(import.meta.url).resolve("tsx");
    const cli = (...args: string[]) => spawnSync(process.execPath, ["--import", tsx, script, ...args],
      { cwd, encoding: "utf8" });
    const empty = cli("--base", "HEAD");
    assert.equal(empty.status, 0, empty.stderr);
    assert.match(empty.stdout, /Selected smoke sections: none/);
    assert.notEqual(cli("--files").status, 0);
    assert.notEqual(cli("--base", "--run").status, 0);
    assert.notEqual(cli("--base", base, "--files", "file.ts").status, 0);
    assert.equal(cli("--base", base, "--working-tree").status, 0);
    assert.equal(cli("--git-diff").status, 0);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
test("selects the system-schedules section for schedule surfaces", () => {
  assert.deepEqual(selectedIds(["app/protected/settings/system-schedules/page.tsx"]), [
    "system-schedules",
  ]);
  assert.deepEqual(selectedIds(["components/settings/weekday-picker.tsx"]), ["daily-operations", "system-schedules"]);
  assert.deepEqual(selectedIds(["lib/systems/feeding-schedule.ts"]), [
    "systems-trends",
    "system-schedules",
    "animal-setup",
  ]);
  assert.deepEqual(selectedIds(["app/protected/home/derivations.ts"]), [
    "daily-operations",
    "system-schedules",
  ]);
});

test("selects the animal-setup section for the animal setup page", () => {
  assert.deepEqual(selectedIds(["app/protected/settings/animal-setup/page.tsx"]), ["animal-setup"]);
  assert.deepEqual(selectedIds(["lib/validation/animal-setup.ts"]), ["animal-setup"]);
  assert.deepEqual(selectedIds(["components/settings/animal-setup-manager.tsx"]), [
    "daily-operations",
    "animal-setup",
  ]);
});
