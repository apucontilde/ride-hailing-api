---
name: plan-management
description: Use when creating, landing, condensing, re-tagging, or auditing implementation plans in api_plans/, rider_app_plans/, or driver_app_plans/; when editing a domain STATUS.md; when deciding whether a plan is landed; or when an agent must reconcile plan prose against the real code. Keywords: plan, STATUS.md, landed, condense, archive, tag, depends_on, api-plans, rider-plans, driver-plans, adversarial review.
---

# Plan Management

How the three plan domains are kept honest. Owners: `api-planner` (`api_plans/`),
`rider-planner` (`rider_app_plans/`), `driver-planner` (`driver_app_plans/`). Every landing
claim is verified by `antagonistic-reviewer` before it is recorded.

## Core rules

1. **One `STATUS.md` per domain is the current state.** It is the only record of what is
   landed and what is broken. `README.md` no longer exists; `STATUS.md` replaces it.
2. **Plan files exist only while open.** A landed plan is condensed into `STATUS.md` and its
   file is **deleted** (git history is the archive). Do not keep landed plans "for reference".
3. **Never declare landed from prose.** Find the code. If the implementation cannot be cited
   with `file:line`, the plan is not landed. Then hand the claim to `antagonistic-reviewer`,
   whose default verdict is NOT-LANDED until evidence disproves it.
4. **Tag every plan; number only dependency chains.** See below.
5. **Known bugs live in `STATUS.md`**, re-audited on every pass — not in prose scattered
   across plan files.

## Domains

| Directory | Owner agent | Verification |
| --- | --- | --- |
| `api_plans/` | `api-planner` | `make test` + `gofmt -w <files> && go vet ./...` |
| `rider_app_plans/` | `rider-planner` | `npm run verify` + `npm run test:unit` (web/static); `npm run test:android` on the Windows host — `AGENTS.md` fact 1 |
| `driver_app_plans/` | `driver-planner` | `npm run verify` + `npm run test:unit` (web/static); `npm run test:android` on the Windows host — `AGENTS.md` fact 1 |

## Numbers and tags

A plan filename is either:

- `[<tag>]_<slug>.md` — **independent**: its work does not require another *open* plan first.
- `<NN>_[<tag>]_<slug>.md` — **dependent**: it is a stage in a dependency chain. `NN` is the
  position in that chain (`01`, `02`, …). Numbering restarts per tag.

The tag is a short lowercase slug for the orthogonal slice of work (`routing`, `errors`,
`elevation`, `tracking`, `history`, `geo`, `auth`, `safety`, `profile`). A tag may apply to
several plans; only a *dependency chain within the same tag* gets numbers. Two independent
chains can both start at `01` because their tags differ.

Frontmatter on every plan file:

```markdown
---
tag: elevation
depends_on: ["[elevation]_duration_calibration_data.md"]
status: open
---
```

`depends_on` may name landed work by capability (e.g. `"routing region resolution (STATUS.md)"`)
when the prerequisite is already in the code rather than an open plan — that alone does **not**
earn the `NN_` prefix (see the unnumbered `[routing]_valle_central.md` and
`[push]_production_provider.md`, both of which name landed work). The `NN_` prefix belongs only
to a plan that depends on another **open** plan: `depends_on` must name an *open* plan file to
earn it. **Owner-locked exception:** if the owner explicitly retains a stage label after its head
lands, keep the `NN_` name, change `depends_on` to a landed-capability pointer
(`"<tag> capability (STATUS.md)"`), and record the exception in the domain `STATUS.md` Open plans
row. Do not create a new open file to justify the number.

## STATUS.md shape

```markdown
# <domain> — Status

> One-line purpose. Owner: `<agent>`. Verify: `<commands>`.

## Landed
Condensed capability + evidence, grouped by tag. One line each — not plan prose.

### [routing]
- Region-scoped resolution + `is_estimate` fallback — `service/navigation.go:161,280`; landed `<commit>`.

## Known bugs & issues
| # | Issue | Evidence | Severity | Owner |
| --- | --- | --- | --- | --- |
| 1 | Poll only self-stops on `no_driver_available` | `current_ride_provider.dart:102` | low | [tracking] |

## Open plans
| File | Tag | Depends on | What remains |
| --- | --- | --- | --- |
| `[push]_production_provider.md` | push | landed `[push]` delivery pipeline (`api_plans/STATUS.md`) | real FCM/APNs/web providers |

## Invariants
- Hard rules the domain must not break (carry over from retired sub-series READMEs).

## Verification
```bash
<commands>
```
```

## Lifecycle

- **Propose** — create the plan file with frontmatter; add a row to `STATUS.md` → Open plans.
- **Land** — run the domain verification; spawn `antagonistic-reviewer` with the specific claim;
  only after it confirms, move a one-line entry into `STATUS.md` → Landed, delete the plan
  file, and fix any `depends_on` / `AGENTS.md` / README pointers.
- **Partial** — keep the plan file open but strip landed sections into `STATUS.md` Landed; the
  file then covers only the remainder.
- **Bug found** — add a row to `STATUS.md` → Known bugs with `file:line`, severity, and the
  tag/plan that owns it. Only create a plan file if the fix needs multi-step design.

## Condensing checklist ("condense everything that says LANDED, then review against code")

1. List every plan file in the domain.
2. For each candidate, read the plan, then locate the implementing code. No code ⇒ not landed.
3. Batch-spawn `antagonistic-reviewer` for the claims; it looks for counter-evidence.
4. Rewrite `STATUS.md`: Landed (by tag, with evidence), Known bugs, Open plans, Invariants.
5. Delete landed plan files. Rename survivors to the tag/number convention. Fix `depends_on`.
6. Update `AGENTS.md` and any remaining README pointers to `STATUS.md`.
7. Report drift explicitly: "plan said X, code does Y" — drift is a finding, not a rounding error.

## Anti-patterns

- Keeping landed plans "for reference".
- Numbering independent plans, or numbering across different tags.
- Recording a landing without `file:line` evidence.
- Letting `STATUS.md` fill with plan prose — Landed entries are one capability line each.
- Trusting a plan header that says `✅ DONE` / `LANDED`. Headers are claims; code is truth.
