---
name: run-capiscehub
description: Run Capisce Hub (capiscehub/) locally from any checkout or worktree and drive it in a browser, signed out, against the public kierangilliam/capisce repository. Use to check a UI change in the real app, or to capture the screenshots and recordings a pull request needs.
---

# Run Capisce Hub locally

Capisce Hub lets signed-out visitors browse public repositories. That includes the pull request pages, file views and symbol popovers. So you don't need a GitHub sign-in to check most UI changes: run the app and open a pull request on `kierangilliam/capisce`, which is public.

Signing in requires the GitHub OAuth flow in a real browser, which you can't complete. Features that need a signed-in user (private repos, comments, viewed state synced to GitHub, merging) can't be checked this way. Say so in the PR and list what a reviewer should check.

## Start it

Run everything from `capiscehub/` in your own checkout. Use a port other than 8090, since the user's own dev server may be on it.

```sh
cd capiscehub

# 1. Config. .env is gitignored, so copy the main checkout's.
#    The main checkout is the first line of `git worktree list`.
cp "$(git worktree list | head -1 | awk '{print $1}')/capiscehub/.env" .env

# 2. Frontend. A production build, so no Vite dev server is needed.
npm ci
npx vp build

# 3. Server. Point CARGO_TARGET_DIR at the main checkout's target/ to reuse its build.
export CARGO_TARGET_DIR="$(git worktree list | head -1 | awk '{print $1}')/capiscehub/target"
cargo build
mkdir -p storage/app
"$CARGO_TARGET_DIR/debug/capiscehub" migrate
```

Then start the server in the background and keep it running:

```sh
APP_URL=http://localhost:8091 GITHUB_PUBLIC_TOKEN=$(gh auth token) \
  "$CARGO_TARGET_DIR/debug/capiscehub" serve --port 8091
```

- Signed-out reads use `GITHUB_PUBLIC_TOKEN`, which the app honors only with `APP_ENV=local` (the default in `.env.example`). Without it, GitHub allows 60 unauthenticated requests an hour, and one pull request page can use most of that. `gh auth token` lends the local `gh` login to this process only; never write it into `.env` or a file.
- The database is SQLite, and cache, sessions and the queue all use it, so no Redis or other services are needed.
- After changing frontend code, run `npx vp build` again and reload. After changing Rust, rebuild and restart the server.

## Look at it

Open `http://localhost:8091/kierangilliam/capisce/pull/<number>` with the preview tools. Add `?file=<path>` to open a specific changed file. Pick a pull request whose diff exercises your change (`gh pr list --state all`); merged ones work too.

`preview_evaluate` is useful for checking state the page doesn't show, such as network requests from `performance.getEntriesByType('resource')`.

## Media for the pull request

The root `CLAUDE.md` requires screenshots or recordings in the PR. Save a screenshot with `preview_snapshot` (`save: true`), and record interactions with `preview_recording_start`/`preview_recording_stop`. To turn the MP4 into a GIF, use `nix shell nixpkgs#ffmpeg -c ffmpeg ...` if `ffmpeg` isn't installed.

GitHub has no API for attaching media to a PR. Commit the files to the `pr-assets` branch in a folder named after the change, push it, and embed them in the description by `raw.githubusercontent.com` URL at that commit:

```sh
git fetch origin pr-assets
git worktree add --detach <scratch>/pr-assets origin/pr-assets
# copy files into <scratch>/pr-assets/<change-name>/, then commit there
git -C <scratch>/pr-assets push origin HEAD:pr-assets
# https://raw.githubusercontent.com/kierangilliam/capisce/<commit>/<change-name>/<file>
```

When you're done, stop the server, close your preview tab, and remove the scratch worktree.
