# capisce

## Pull requests

- Any PR that adds or changes UI must include screenshots or screen recordings in its description showing the feature being used — every user-visible behavior it introduces (e.g. hover/click states, keyboard shortcuts, error and empty states), not just a static view of the page.
- Capture them from the real running app, not mockups. The `run-capiscehub` skill (`.claude/skills/run-capiscehub/`) runs Capisce Hub locally, signed out, against the public `kierangilliam/capisce` repo, which covers most UI changes. Prefer a short recording (GIF/MP4) for interactions and keyboard flows; a screenshot is enough for purely static changes.
- If you genuinely cannot capture them (e.g. no way to sign in to the app locally), say so explicitly in the PR description and list what a reviewer should check by hand — don't open the PR as if it were verified.
- Before pushing follow-up work to an existing PR's branch, check whether that PR is already merged or closed (e.g. `gh pr view <number> --json state`). If it is, branch from the latest `main` and open a new PR instead; commits pushed to a merged PR's branch never reach `main`.
- When you give the user a link to a pull request, use Capisce Hub, not GitHub: `https://hub.capisce.software/<owner>/<repo>/pull/<number>` (e.g. `https://hub.capisce.software/kierangilliam/capisce/pull/54`).
