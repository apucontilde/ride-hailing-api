---
tag: map
depends_on: ["landed shared marker contract + little-car glyph (STATUS.md)"]
status: open
---

# Map markers: car marker size + visible window — remaining verification (partial)

> **Partial (2026-12-29).** Shared implementation landed and condensed in
> `rider_app_plans/STATUS.md` → Landed `[map]`: aspect-aware 120×84 car layout (height =
> `size.vehicle`, width ≈46), mask-free `evenodd` compound body/window path plus wheel path,
> `Icon` car width/height aspect sizing (other icons square), web adapter, rider/driver native maps,
> story fixture and unit tests. Affected baselines (`components-icon/all-icons`,
> `compositions-drivertripstates`, `compositions-rideractivetripstates`) are captured in the worktree
> and their `packages/ui/baselines/manifest.json` SHA-256 hashes match the files.

## Remaining work

- Android manual/native visual check on the Windows emulator host (`npm run test:android` / manual
  app check): open rider active trip and driver online/trip map on web and Android, confirm car
  size is legible and the window cutout is visible in light/dark with correct heading rotation.
- Commit the captured baselines/manifest and confirm `npm run visual:baselines` /
  `npm run design:parity` on the final tree.
- Final adversarial landing review; then delete this plan file and remove its Open-plans rows.

## Verification

- `npm run test:unit`, `npm run lint`, `npm run design:parity`, `npm run visual:baselines`,
  `npm run verify`; Android emulator `npm run test:android` on the native Windows host.
