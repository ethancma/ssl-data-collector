---
name: ship-pr
description: Push the current feature branch and create its pull request with gh after the repository's PR preparation checks. Invoke explicitly when ready to ship a PR.
argument-hint: "[base branch] [owned files]"
disable-model-invocation: true
---

# Ship a PR

Follow [AGENTS.md](../../../AGENTS.md). Invoking `/ship-pr` requests a push and PR
creation for the current feature branch; respect the push-approval guardrail. Never
merge a PR or make hosted database changes.

1. Identify the branch, base, remote, HEAD, and staged, unstaged, and untracked files.
   Stop if HEAD is detached, the current branch is the base or default branch, the
   target is ambiguous, or ownership of changes to be committed is unclear. Never
   stage or commit another session's changes.
2. Follow the verification and fresh-context review steps in
   [prepare-pr](../../prompts/prepare-pr.prompt.md), reusing evidence only if it covers
   the exact unchanged state. Resolve blocking findings. If required checks cannot pass
   or run, report the blockers and ask before publishing an incomplete draft.
3. If needed, commit only the owned changes. Check `gh` authentication and whether a
   PR already exists for the branch. Surface errors rather than assuming no PR exists.
4. Push the current feature branch to the confirmed remote. Use `gh pr create` for a
   new PR; if one already exists, report it instead of creating a duplicate. Inspect
   the repository PR template before drafting or editing a body, preserve its structure,
   and include exact verification commands and results. Do not overwrite an existing
   PR body unless asked.
5. Return the PR link, checks and blockers, and any remaining human actions.
