# App Store update runbook (iPhone + Mac, one shared 1.5.x version)

Steps marked **ANDREW** dispatch a workflow, upload, or submit (or need a real
window/human decision). Nothing here is run by an agent. `<VER>` below is the
marketing version chosen in "Version decision".

## Version decision (Andrew: "Jump to 1.5")
Submit iPhone **and** Mac as the same `1.5.N` (`<VER>`), the next *free* 1.5.x.
- The 1.0.x to 1.5.x jump is valid for Apple: it is higher than live iOS 1.0.34
  and macOS 1.0.2 and has at most three integers.
- The iOS train is separate in ASC: it needs its own `appStoreVersion`, What's
  New, screenshots and review. iPhone is included in the jump, so the same
  release-branch build is needed for iOS: dispatch `testflight.yml` with
  `platform=both` (or `ios` plus `macos`). The screenshots-only flow below
  covers one platform at a time: run it with `--platforms ios`, then
  `--platforms macos`.

**Free** means a `1.5.N` that (a) is greater than every live store version,
(b) has no ASC version/review submission and no TestFlight build, and (c) is
not a version `main` can still receive from the semver bot before submission
day. (c) matters because the bot bumps `main` on every merge, and since #478
every push touching `apps/apple/**` uploads a TestFlight build at main's
then-current `MARKETING_VERSION`. `select_build_for_version` ranks by build
number within a version, so a later main-built build at `<VER>` would outrank
the frozen release-branch build. Main's own versions are therefore never free.

Numbers on 2026-12-25 (evidence: `gh release list`, `project.yml`, `gh run list
--workflow testflight.yml`, read-only ASC log `asc-status-51869710347.log`):
- Live: iOS 1.0.34, macOS 1.0.2 (READY_FOR_SALE). No version in review.
- `main` / latest release: 1.5.49 (`package.json` and `project.yml`).
- Highest version already carried by a TestFlight build: 1.5.47. Builds
  212/213/214 map to successful main pushes at 1.5.44, 1.5.45 and 1.5.47.
  Earlier dispatch builds went up to 1.5.27 and below.
- Highest version used by any release tag: 1.5.49.
- Recommended N today: **1.5.69** (highest of the above, 1.5.49, plus a
  margin of 20; about 22 merges landed in the last 5 days, so 10 is thin).
  **Recompute on build day** with these commands and take the max of the three
  numbers, then add the margin:
```sh
git fetch -q origin && git show origin/main:apps/apple/project.yml | grep MARKETING_VERSION
gh release list -L 3
gh run list --workflow testflight.yml -L 30 --json databaseId,conclusion,headSha,createdAt,event
# per successful run: git show <headSha>:apps/apple/project.yml | grep MARKETING_VERSION
```

Collision scheme (the bot never skips numbers, so no margin is a guarantee):
1. Choose `<VER>` = max(main, highest release tag, highest TestFlight version) + margin (20).
2. Preferred: also freeze merges to `main` from the build until submission.
3. Before step 2 (build) and again before step 8/9, re-run the commands above
   and abort/re-pick if `main`'s version is >= `<VER>` or any build exists at `<VER>`
   that is not the release-branch build.
4. Pin the attached build: pass `--build-number <N>` (the build number from the
   release-branch run, visible in `--status-only`) to `asc_submit.py`. It then
   attaches exactly that CFBundleVersion at `<VER>` and fails if absent. Without
   the flag the script picks the highest build number at `<VER>`.
5. **ANDREW** verifies in ASC (version page > Build) that the attached build
   number equals the release-branch run's build number before submitting.

Why a release branch: every merge to `main` bumps `MARKETING_VERSION` in
`apps/apple/project.yml` (semver-bump.yml, `push: branches: [main]`) and the
`testflight.yml` push trigger uploads iOS+macOS builds from `main` only.
`asc_submit.py` requires a VALID build whose pre-release version equals the
target, so the target and the built source must not move. A `release/mac-*`
branch is never touched by either workflow.

## 0. Prerequisites
- [ ] **ANDREW** confirms `<VER>` (recompute per above) and that the iOS and Mac
      versions in App Store Connect (ASC) exist in `PREPARE_FOR_SUBMISSION` at
      `<VER>` (create them in the ASC UI; `--screenshots-only` refuses to create versions).

## 1. Cut the release branch (no CI side effects)
```sh
cd ~/Code/cirque-git && git fetch -q origin
git worktree add -b release/apple-<VER> ~/Code/worktrees/cirque-release-apple origin/main
cd ~/Code/worktrees/cirque-release-apple
# set the Apple version to <VER> on this branch only
sed -i '' -E 's/^(\s*MARKETING_VERSION:\s*)"[^"]*"/\1"<VER>"/' apps/apple/project.yml
git commit -am "🔖 Pin Apple marketing version <VER>" && git push -u origin release/apple-<VER>
```
Do not open a PR to `main` and do not merge this branch.

## 2. Build the Mac binary at the pinned ref
- [ ] **ANDREW approves** (dispatches a workflow and uploads to TestFlight/ASC):
```sh
gh workflow run testflight.yml --ref release/apple-<VER> -f platform=both   # one release-branch build for iPhone and Mac
```
`workflow_dispatch` checks out the dispatching ref, so `project.yml` there
(`<VER>`) is what is archived. Build number = next integer above every build in
ASC (global max + 1, floor = run number), so it never collides with
builds 212..214 (note the build number to pass as `--build-number`).

## 3. Wait for processing
```sh
# needs ASC credentials (Andrew's environment)
uv run --with pyjwt --with cryptography python apps/apple/scripts/asc_submit.py --status-only --platforms both
```
Proceed only when the iOS and macOS builds at `<VER>` show `VALID`.

## 4. Retake screenshots (**ANDREW**, real window)
Retake the five macOS screens from a real, active window (map tiles loaded),
into `docs/app-store/screenshots-raw/macos/` per `apps/apple/scripts/app_store_screenshots.sh`.

## 5. Frame and quality-check
```sh
uv run --with pillow python apps/apple/scripts/frame_asc_screenshots.py   # see --help for raw dir flags
uv run --with pillow python apps/apple/scripts/check_screenshot_quality.py docs/app-store/screenshots/macos/*map*.png
```
Review the framed PNGs by eye (no blank map).
Mac screenshots may be 1440x900 or 2880x1800, one size per set (mixed sizes are refused by `--screenshots-only`); the 1440x900 pictures are in `docs/app-store/screenshots/macos-1440/{plain,framed}/` from draft #514.

The uploader only reads a directory named `macos` (fail-closed), so stage the set you want to upload (never mix 1440 and 2880 files) and check its pixel size:
```sh
mkdir -p ~/.cache/cirque/upload/macos && rm -f ~/.cache/cirque/upload/macos/*
cp docs/app-store/screenshots/macos-1440/framed/*.png ~/.cache/cirque/upload/macos/
sips -g pixelWidth -g pixelHeight ~/.cache/cirque/upload/macos/*.png   # all 1440x900 (or all 2880x1800)
```
Then pass `--screenshots-dir ~/.cache/cirque/upload` in sections 6 and 7.

## 6. Screenshots-only dry run (read-only ASC calls, zero writes)
```sh
uv run --with pyjwt --with cryptography --with pillow python apps/apple/scripts/asc_submit.py \
  --screenshots-only --platforms macos --version <VER> \
  --screenshots-dir ~/.cache/cirque/upload --dry-run
```
Local validation (size + blank-map gate) runs first and aborts before any ASC
call. Read the plan: it lists `DELETE n existing` and each `UPLOAD`.
- [ ] **ANDREW** confirms the plan (repeat with `--platforms ios` for iPhone) (existing APP_DESKTOP shots are replaced; other platforms, locales and metadata are untouched).

## 7. Real screenshots-only run (**ANDREW**, writes to ASC; once per platform)
Same command without `--dry-run`, run from the `release/apple-<VER>` checkout
(or `asc-submit.yml` dispatched with `--ref release/apple-<VER>` once the workflow
supports it; see PR body: the workflow currently cannot pass `--screenshots-only`).
`asc-submit.yml` cannot pass `--screenshots-only`, so run this locally. New images are uploaded first and old ones deleted afterwards when the set has room (<=10); otherwise delete-first, and a failure prints a loud banner: rerun the same command. Files are re-validated right before the first write.

## 8. Metadata, What's New, build attach (**ANDREW-ONLY STOP**)
This full path can create a version, patch metadata and attach a build.
Use the What's New text in `docs/app-store/whats-new-mac-update.md`. Full
metadata + build attach is the normal (non-screenshots-only) path:
```sh
uv run --with pyjwt --with cryptography python apps/apple/scripts/asc_submit.py --platforms macos --version <VER> --build-number <BUILD>
```
It rewrites description/keywords/promo text and attaches the VALID `<VER>`
build; repeat with `--platforms ios` for iPhone. Run it from the release branch checkout, and only after Andrew reviews
`asc-metadata.md`.

## 9. Submit for review (**ANDREW only**)
```sh
uv run --with pyjwt --with cryptography python apps/apple/scripts/asc_submit.py --platforms macos --version <VER> --build-number <BUILD> --submit
```
