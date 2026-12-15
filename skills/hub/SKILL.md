---
name: hub
description: Sets someone up with Capisce Hub, the web app that shows GitHub pull requests and files as readable pseudocode. It asks a few questions, then connects the Capisce Hub MCP, sets their preferences (pseudocode flavor, pinned repositories, home page), adds a CLAUDE.md line so agents link pull requests in Capisce Hub, and opens a branch with an example transform (Brainfuck shown as Python) so they can see one rendered. It also walks through self-hosting. Use when someone asks to set up, install, self-host or start using Capisce Hub, or to connect its MCP.
---

# Set up Capisce Hub

Capisce Hub shows a GitHub repository's pull requests and files as pseudocode. Each reader picks one of three flavors: Python-like, TypeScript-like or PHP-like. A repository can tune how its files render, or add transforms for languages Capisce Hub doesn't know. Agents reach it through an MCP server. Through the MCP they can render code as pseudocode, read and answer the review comments a person left, and change that person's preferences.

This skill is a conversation: ask, then act. Don't run through every step. Ask the questions in step 1 first, and follow only the path the answers lead to. Before each step that changes something, say what you're about to do. Wait for an answer before any step that publishes something (a push, a pull request or a deployment).

In this skill, `HUB` stands for the instance's address: `https://hub.capisce.software` for the hosted one, or the address of their own.

## 1. Ask

Ask these questions together, with a multiple-choice prompt if your harness has one:

1. **Hosted or self-hosted?** The hosted instance at `https://hub.capisce.software` needs nothing set up: sign in with GitHub and go. Self-hosting means running their own instance: a container, or Laravel Cloud. Teams do this to keep code off a shared service, or to put it behind their own sign-in. If they already run one, ask for its address.
2. **Solo or with a team?** This decides where shared settings go. With a team, the CLAUDE.md line and the MCP config are committed so coworkers get them. Solo, they stay on this machine.
3. **Which repository will they review most?** Suggest the current one: read its GitHub remote with `git remote get-url origin`. They can name more.
4. **Which agent do they use?** The MCP commands below are for Claude Code. For another MCP client, give them the endpoint and tell them to add it as an HTTP server with OAuth.

Ask later about anything that only matters further along, such as the flavor and whether to open a pull request.

## 2. Self-host (only if they chose it)

The full guide is `docs/self-hosting.md` in the capisce repository: https://github.com/kierangilliam/capisce/blob/main/docs/self-hosting.md. Read it, then go through it with them:

1. **Choose where it runs.** Laravel Cloud is the easiest: managed Postgres and HTTPS. A Docker host such as Dokploy needs one container with SQLite on a volume. Google Cloud Run uses Cloud SQL. If you have tools for their platform, such as the Laravel Cloud MCP, offer to do the deployment steps yourself, with their approval at each one.
2. **Pick the address before anything else.** The GitHub OAuth app and `APP_URL` both need it.
3. **Have them create the GitHub OAuth app.** It has to be created in their GitHub settings, so you can't do it for them. Give them the exact values: the homepage is `HUB`, and the callback is `HUB/auth/github/callback`. They paste the client ID and secret straight into their platform's secret settings, not into this chat. If you have a way to ask for a secret privately, use it.
4. **Generate `APP_KEY`** with `echo "base64:$(openssl rand -base64 32)"`, and set it the same way.
5. **For a team instance**, suggest `SELF_HOSTED=true`, so `/` opens the repository list. Mention putting it behind Cloudflare Access or another single sign-on if the code is private.
6. **Make sure a queue worker runs.** The container starts one itself. On Laravel Cloud, add the background process from the guide. Without a worker, **Merge stack** never runs.
7. **Check it's up:** `curl -fsS HUB/up` should succeed. Then have them open `HUB` and sign in with GitHub once.

Use their address as `HUB` from here on.

## 3. Connect the MCP

Do this early. Once it's connected, you can set everything else in step 4 for them.

For Claude Code:

```sh
# Solo: available in every project on this machine
claude mcp add --scope user --transport http capisce-hub HUB/api/mcp
# Team: written to .mcp.json, which is committed so coworkers get it too
claude mcp add --scope project --transport http capisce-hub HUB/api/mcp
```

The project scope writes `.mcp.json` at the repository root. That file goes on the branch in step 5.

The MCP signs in through the browser with OAuth, so there's no token to copy, but you can't finish the sign-in yourself. Tell them:

> Run `/mcp`, choose **capisce-hub**, then **Authenticate**. A browser opens: sign in with GitHub if asked, then approve the agent.

A new server's tools usually only appear in a new session. When they've signed in, call `get_preferences`. If it answers, the MCP works. If the tools aren't there, ask them to restart the session and run this skill again; it will pick up from here. If they'd rather skip the MCP, do step 4 by telling them where each setting is in the app.

Tell them what the MCP gives their agent from now on:

- `transform_snippet` and `transform_file`: show code as pseudocode in their flavor, when explaining code to them.
- `list_comments`, `reply_to_comment` and `resolve_comment`: read the review comments they leave in Capisce Hub, answer them, and resolve them.
- `get_preferences`, `set_preferences` and `pin_repository`: the settings below.

## 4. Set their preferences

**Flavor.** Pseudocode is written in the reader's flavor everywhere: on the web, and in what the MCP returns. Find a short function in the repository they named, one that reads like business logic and not boilerplate. Render it in each flavor with `transform_snippet` (`code`, `path`, `flavor`), show them all three side by side, and ask which reads most easily. Save the answer with `set_preferences` `{ "flavor": ... }`. Without the MCP, tell them they'll be asked on first sign-in, and can change it later from the account menu (the person icon at the top right).

**Pinned repositories.** Pin the repositories they named with `pin_repository` `{ "repository": "owner/name" }`. The first nine open with a shortcut from `/repositories`: ⌘1–9 or Ctrl+1–9, or ⌥1–9 in Safari. Pins are shared by everyone on the same instance. On the hosted instance, tell them other people's repositories may appear in the list too.

**Home page.** Ask what `/` should open for them: the default start page, their pinned repositories (`/repositories`), or one repository's pull requests (`/owner/name/pulls`). That last one is the usual choice for someone who works in one repository. Save it with `set_preferences` `{ "home_path": ... }`, or `""` for the default. In the app, this setting is **Home page** in the account menu.

Call `get_preferences` once more at the end, and read the result back to them.

## 5. Open the setup branch

Make one branch with everything that belongs in the repository. They can look at it in Capisce Hub, then merge it or throw it away.

1. Start from an up-to-date default branch: `git fetch origin`, then `git switch -c capisce-hub-setup origin/<default branch>`. If they have uncommitted work, ask before switching.
2. **Tell agents to link pull requests in Capisce Hub.** With a team, add this to `CLAUDE.md`. Solo in a shared repository, add it to `CLAUDE.local.md`. That file is personal, so make sure it's in `.gitignore` and leave it out of the commit. Solo in their own repository, `CLAUDE.md` is fine. If the repository uses `AGENTS.md` for agent instructions, put it there.

   ```markdown
   ## Capisce Hub

   - When you give me a link to a pull request, use Capisce Hub, not GitHub: `HUB/<owner>/<repo>/pull/<number>`.
   - When you explain code to me, render it with the capisce-hub MCP's `transform_snippet` (or `transform_file`) and show the pseudocode, citing source lines from its `line_map`.
   - When I ask you to address my comments, read them with `list_comments`, then reply or resolve each one.
   ```

   Write out their real `HUB`. Keep the lines they want and drop the rest. Some people only want the links.
3. **Add the example transform.** Copy the files under `references/example/` (next to this skill) into the repository, keeping their paths:

   - `.capisce/hub/config.toml`: a rule that sends `.bf` files to a script.
   - `.capisce/hub/transforms/brainfuck.js`: the script. Brainfuck has no parser in Capisce Hub, so the script reads the source text itself and returns lines mapped to source lines.
   - `.capisce/hub/examples/hello.bf`: Hello World, with a comment on each step.

   **If the repository already has `.capisce/hub/config.toml` or `.capisce/config.toml`, don't create a second config.** Capisce Hub uses the first config it finds for a file and ignores the rest. Add the `[transforms."**/*.bf"]` rule to the existing file instead. Put the script in a `transforms/` folder beside that config, because script paths are read from the config's own folder.
4. If they chose the project MCP scope, include `.mcp.json`.
5. Commit with a message saying what was added.
6. Ask before pushing. Once they agree, push the branch, and ask whether to open a pull request. A pull request is the best view, because Capisce Hub's diff shows each new file. Without one, the branch is still visible in Capisce Hub.

Then give them the links, with their real values:

- The rendered example: `HUB/<owner>/<repo>/blob/capisce-hub-setup/.capisce/hub/examples/hello.bf`
- The pull request, if they opened one: `HUB/<owner>/<repo>/pull/<number>`. Add `?file=.capisce/hub/examples/hello.bf` to open the example directly.

Tell them what to look at. The Brainfuck reads as Python: runs of `+` become `tape[p] += 8`, `[-]` becomes `tape[p] = 0`, and loops become `while tape[p]:`. Each line links back to its source line. Switching flavor in the account menu rewrites the same file as TypeScript or PHP. A private repository needs them signed in to Capisce Hub with a GitHub account that can see it.

If you have the MCP, check the rendering first with `transform_file` (`repository`, `ref: "capisce-hub-setup"`, `path`). A `transform_error` in the result means the script failed: fix it, push again, and check again.

## 6. Tune the pseudocode (if they want)

Ask whether anything in their own code reads badly as pseudocode. Use `transform_file` on a file they know well, show them the output, and ask what's noise.

Then change the rendering in the same config, on the same branch or a new one. The full reference is `capiscehub/docs/transforms.md`: https://github.com/kierangilliam/capisce/blob/main/capiscehub/docs/transforms.md. In short:

```toml
[transforms."*.rs"]
preset = "rust"
options = { parameter_types = false, drop_methods = ["to_vec"], width = 100 }

[transforms."generated/**"]
preset = "none"                       # show these files as written

[transforms."src/**/*.rs"]
script = "transforms/rust.js"         # extend a preset and override a few node handlers
```

- The built-in presets are `rust`, `go`, `typescript` and `svelte`. They take `width` and `parameter_types`. `rust` also takes `drop_methods`, extra methods to hide as noise.
- A script can extend a preset and override how particular tree-sitter nodes render (`extends: 'rust'`, `handlers: { expressions: { ... }, statements: { ... } }`). It can also render everything itself, as the Brainfuck example does.
- Rules are matched against the file's path relative to the config's folder. The first rule that matches wins, so put specific rules before general ones.
- Settings only take effect once they're on the branch Capisce Hub is reading. After pushing, check with `transform_file` before telling them it's done.

## 7. Wrap up

Tell them in a few lines what is set up: `HUB`, the MCP and where it's configured, their flavor, pins and home page, the branch and its links, and anything left for them to do (sign in, merge the branch, invite coworkers). If they're on a team, coworkers who pull the branch get the CLAUDE.md line and the MCP config. Each coworker still has to run `/mcp` once to sign in.
