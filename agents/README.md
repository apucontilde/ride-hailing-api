# agents/

Role definitions for this repo's plan-driven workflow. Each file is a plain
markdown role brief: who owns what, the domain facts to verify, the workflow,
and the guardrails. They are **repo documentation**, not configuration for any
tool — the workflow they describe is the one in `AGENTS.md` (`## Repo layout`).

## Roster

| Agent | Owns | Purpose |
| --- | --- | --- |
| [`api-planner.md`](api-planner.md) | `api_plans/` | Condense landed API plans into `api_plans/STATUS.md`, delete landed plan files, re-tag/number survivors, reconcile plan prose against the Go code |
| [`rider-planner.md`](rider-planner.md) | `rider_app_plans/` | Same, for `apps/rider/` + `packages/` |
| [`driver-planner.md`](driver-planner.md) | `driver_app_plans/` | Same, for `apps/driver/` + `packages/` |
| [`antagonistic-reviewer.md`](antagonistic-reviewer.md) | nothing (read-only) | Adversarially verify a landing/bug claim against the code before it is recorded |

Each planner is the **only** writer of its domain's `STATUS.md` and plan
filenames. `antagonistic-reviewer` edits nothing — it defaults to
NOT-LANDED/NOT-FIXED until evidence disproves it, and no landing is recorded on
a planner's own authority.

## How to use one

1. Read `AGENTS.md` for repo rules.
2. Read `skills/plan-management/SKILL.md` — the plan file-naming and `STATUS.md`
   shape convention the planners follow exactly.
3. Read the agent file for the domain you are touching, and the domain's
   `STATUS.md` before implementing or debugging a behavior.

`skills/` holds the reference docs the roles cite: `plan-management`
(the plan convention), `rider-map` and `road-routing` (domain references).

## Notes

- The YAML frontmatter (`description`, `mode`, `permission`) is descriptive
  metadata carried over from the tool these were originally authored for; it is
  harmless and documents the intended read/write scope of each role.
- These files moved here from `.opencode/agent/` and `.opencode/skills/`. The
  `agents/` and `skills/` directories are tracked normally.
