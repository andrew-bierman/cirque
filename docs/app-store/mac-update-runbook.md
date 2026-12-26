# Mac App Store update runbook (replaces live macOS 1.0.2)

Steps marked **Andrew** need a human decision or a real Mac window. Nothing
here is run by an agent. `<VER>` is the marketing version (only the explicit `--version` flag overrides `project.yml`; there is no env var) Andrew picks (open
decision; the mechanism works for any `X.Y.Z` greater than the live 1.0.2).

Why a release branch: every merge to `main` bumps `MARKETING_VERSION` in
`apps/apple/project.yml` (semver-bump.yml, `push: branches: [main]`) and the
`testflight.yml` push trigger uploads iOS+macOS builds from `main` only.
`asc_submit.py` requires a VALID build whose pre-release version equals the
target, so the target and the built source must not move. A `release/mac-*`
branch is never touched by either workflow.

## 0. Prerequisites
- [ ] **Andrew** picks `<VER>` and confirms the Mac version in App Store Connect
      (ASC) exists in `PREPARE_FOR_SUBMISSION` at `<VER>` (create it in the ASC
      UI; `--screenshots-only` refuses to create versions).

## 1. Cut the release branch (no CI side effects)
```sh
cd ~/Code/cirque-git && git fetch -q origin
git worktree add -b release/mac-<VER> ~/Code/worktrees/cirque-release-mac origin/main
cd ~/Code/worktrees/cirque-release-mac
# set the Apple version to <VER> on this branch only
sed -i '' -E 's/^(\s*MARKETING_VERSION:\s*)"[^"]*"/\1"<VER>"/' apps/apple/project.yml
git commit -am "🔖 Pin macOS marketing version <VER>" && git push -u origin release/mac-<VER>
```
Do not open a PR to `main` and do not merge this branch.

## 2. Build the Mac binary at the pinned ref
- [ ] **Andrew approves** (this uploads to TestFlight/ASC):
```sh
gh workflow run testflight.yml --ref release/mac-<VER> -f platform=macos
```
`workflow_dispatch` checks out the dispatching ref, so `project.yml` there
(`<VER>`) is what is archived. Build number = next integer above every build in
ASC (global max + 1, floor = run number), so it never collides with 1.5.x
builds 212..214 and is safe for a lower version train.

## 3. Wait for processing
```sh
# needs ASC credentials (Andrew's environment)
uv run --with pyjwt --with cryptography python apps/apple/scripts/asc_submit.py --status-only --platforms macos
```
Proceed only when the macOS build at `<VER>` shows `VALID`.

## 4. Retake screenshots (**Andrew**, real window)
Retake the five macOS screens from a real, active window (map tiles loaded),
into `docs/app-store/screenshots-raw/macos/` per `apps/apple/scripts/app_store_screenshots.sh`.

## 5. Frame and quality-check
```sh
uv run --with pillow python apps/apple/scripts/frame_asc_screenshots.py   # see --help for raw dir flags
uv run --with pillow python apps/apple/scripts/check_screenshot_quality.py docs/app-store/screenshots/macos/*map*.png
```
Review the framed PNGs by eye (2880x1800, no blank map).

## 6. Screenshots-only dry run (read-only ASC calls, zero writes)
```sh
uv run --with pyjwt --with cryptography --with pillow python apps/apple/scripts/asc_submit.py \
  --screenshots-only --platforms macos --version <VER> --dry-run
```
Local validation (size + blank-map gate) runs first and aborts before any ASC
call. Read the plan: it lists `DELETE n existing` and each `UPLOAD`.
- [ ] **Andrew** confirms the plan (existing APP_DESKTOP shots are replaced; other platforms, locales and metadata are untouched).

## 7. Real screenshots-only run (**Andrew**)
Same command without `--dry-run`, run from the `release/mac-<VER>` checkout
(or `asc-submit.yml` dispatched with `--ref release/mac-<VER>` once the workflow
supports it; see PR body: the workflow currently cannot pass `--screenshots-only`).
`asc-submit.yml` cannot pass `--screenshots-only`, so run this locally. New images are uploaded first and old ones deleted afterwards when the set has room (<=10); otherwise delete-first, and a failure prints a loud banner: rerun the same command. Files are re-validated right before the first write.

## 8. Metadata, What's New, build attach (**ANDREW-ONLY STOP**)
This full path can create a version, patch metadata and attach a build.
Use the What's New text in `docs/app-store/whats-new-mac-update.md`. Full
metadata + build attach is the normal (non-screenshots-only) path:
```sh
uv run --with pyjwt --with cryptography python apps/apple/scripts/asc_submit.py --platforms macos --version <VER>
```
It rewrites description/keywords/promo text and attaches the VALID `<VER>`
build; run it from the release branch checkout, and only after Andrew reviews
`asc-metadata.md`.

## 9. Submit for review (**Andrew only**)
```sh
uv run --with pyjwt --with cryptography python apps/apple/scripts/asc_submit.py --platforms macos --version <VER> --submit
```
