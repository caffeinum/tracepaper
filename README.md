<img src="web/icon.svg" width="64" height="64" align="right" alt="">

# tracepaper

[![ci](https://github.com/caffeinum/tracepaper/actions/workflows/ci.yml/badge.svg)](https://github.com/caffeinum/tracepaper/actions/workflows/ci.yml)

An MCP server that gives an agent a canvas.

<p align="center">
  <img src="docs/canvas.png" width="900" alt="A tracepaper canvas: a blueprint grid, two frames outlined in hand-drawn lines with handwritten titles, a comment pin, and a handwritten note tying them together.">
</p>

The agent pushes HTML frames onto it. A human opens the canvas in a browser, scrolls
around, and drops pinned comments on the frames. The agent reads those comments back
through MCP and replies inside the thread. That round trip — **draw → comment → read
feedback** — is the whole product.

<p align="center">
  <img src="docs/screenshot.png" width="900" alt="A tracepaper canvas: three HTML frames side by side, numbered comment pins on one of them, and an open comment thread with Resolve and Reply.">
</p>

One process serves both halves — an MCP server on stdio and the canvas web app over HTTP,
sharing one SQLite database and one event bus. You start nothing by hand: your MCP client
launches it, and the canvas comes up with it. An agent's `push_html` shows up in the human's
open browser within seconds, and a human's comment is readable by the agent on the next poll.

## Install

One line, nothing to clone and nothing to build:

```sh
claude mcp add tracepaper -- bunx github:caffeinum/tracepaper
```

or in any MCP client's JSON:

```json
{ "mcpServers": { "tracepaper": { "command": "bunx", "args": ["github:caffeinum/tracepaper"] } } }
```

That is the whole install. `bunx` resolves the GitHub repo directly — no npm package needed —
and the canvas bundle compiles itself on first boot.

Requires [Bun](https://bun.sh) 1.3+, since the server uses `bun:sqlite` and `Bun.serve`:

```sh
curl -fsSL https://bun.sh/install | bash
```

`npx -y github:caffeinum/tracepaper` also works — the `bin` is a plain Node launcher that
execs Bun, and prints an install line rather than a missing-interpreter error when Bun is
absent. But it needs Node *and* Bun to run one Bun program, so prefer `bunx`.

> **Both `bunx` and `npx` cache the fetched repo.** If you are changing tracepaper, point the
> client at your clone (`bun run /path/to/tracepaper/src/index.ts`) — otherwise your agent can
> sit on a weeks-old copy while you edit, with no sign that it is happening.

### From a clone

For hacking on it:

```sh
git clone https://github.com/caffeinum/tracepaper.git
cd tracepaper
bun install
```

No build step to remember — the canvas bundle compiles on first boot if it is missing.
(`bun run build:web` exists for up-front builds, and you need it after editing
`web/canvas.ts`.)

## Run

**One command runs everything.** There is no separate canvas server to start:

```sh
bun run src/index.ts          # MCP over stdio AND the canvas over HTTP, one process
```

That is what your MCP client launches, and it is the whole setup — the canvas comes up with
it, at <http://127.0.0.1:4321> (the resolved URL is also written to `~/.tracepaper/server.json`,
and every tool returns it as `canvasUrl`).

```sh
bun run src/index.ts serve    # optional: HTTP only, the canvas with no agent attached
```

`serve` drops the MCP half. It is a convenience for keeping a canvas open in your browser
across agent restarts, not a requirement. Running both is safe: a second process started
against the same database detects the live canvas and joins it instead of binding another
port, so agent pushes land in the tab you already have open.

| env | default | meaning |
| --- | --- | --- |
| `TRACEPAPER_PORT` | `4321` | HTTP port. If busy, the next free port is used and reported. |
| `TRACEPAPER_HOST` | `127.0.0.1` | bind address |
| `TRACEPAPER_DB` | `~/.tracepaper/tracepaper.db` | SQLite file. `:memory:` for throwaway runs. |

stdout belongs to the MCP stdio transport; every log line goes to stderr.

## Shared server (one process for many agents)

Each agent running its own stdio server loads its own copy of the MCP SDK — about **56 MB of
resident memory per agent**, before any wrappers. With a dozen agents that is gigabytes of
duplicate runtime. Instead, run **one** server and let every agent share it:

```sh
bunx github:caffeinum/tracepaper up        # start the shared server in the background (idempotent)
bunx github:caffeinum/tracepaper status    # is it up? print the canvas + mcp URLs
bunx github:caffeinum/tracepaper down       # stop it
```

`up` daemonises `serve` (pid + log under `~/.tracepaper/`, survives the terminal) and is
idempotent — run it from every agent's startup if you like; a second call just prints the URLs
and exits `0`. It mounts the MCP protocol at **`/mcp`** alongside the canvas.

Agents then connect **without each loading the SDK**, two ways:

**1. Nothing to change (recommended).** The normal launch command auto-detects the shared server
and becomes a tiny stdio→HTTP *bridge* (~15 MB, no SDK) instead of a full server. One identical
command for every agent; each agent's canvas is still auto-scoped from its own working directory,
exactly as before — the bridge sends it as a header, so there is no per-agent URL to edit.

```jsonc
// identical for every agent — scoping comes from each agent's own cwd/env, not the config
{ "mcpServers": { "tracepaper": { "command": "bunx", "args": ["github:caffeinum/tracepaper"] } } }
```

**2. Direct HTTP (leanest).** If your client speaks MCP over HTTP (Claude Code does), skip the
per-agent process entirely and point it at `/mcp`. Tell the server which canvas the agent is on
with **one** of these, in priority order:

| how | what to send | canvas |
| --- | --- | --- |
| `x-tracepaper-repo` header | a canvas name | exactly that name |
| `?repo=` query | a canvas name | exactly that name |
| `x-tracepaper-cwd` header | the agent's working directory (absolute path) | derived on the server exactly as a stdio server derives it from its own cwd: git remote → git toplevel → folder name |
| nothing | | `default` |

`x-tracepaper-cwd` is the one to template when you run many agents: the config line is identical
apart from each agent's folder, and every agent keeps the canvas it had as a stdio server.
A relative or non-existent path is refused with a `400`, never quietly mapped to `default`.

```jsonc
{ "mcpServers": { "tracepaper": {
    "type": "http",
    "url": "http://127.0.0.1:4321/mcp",
    "headers": { "x-tracepaper-cwd": "/path/to/the/agents/folder" }
} } }
```

Direct HTTP has no self-start: if nothing is serving `/mcp`, the agent has no tracepaper. So keep
the server running with the launchd service (below), or at least `tracepaper up` before starting
agents (it is idempotent). A server **restart** is invisible to connected agents: sessions are
rebuilt on the fly from the canvas the client sends with each request, and idle sessions are
closed after 30 minutes the same way.

### Keep it running: `tracepaper service` (macOS)

```sh
# from a pinned install of the version you want the service to run, e.g.
bun add --cwd ~/.tracepaper/runtime tracepaper@<version>
bun run ~/.tracepaper/runtime/node_modules/tracepaper/src/index.ts service install   # --port 4321 --db <path>
tracepaper service status      # exit 0 only if launchd's process owns the port and answers healthy
tracepaper service uninstall
```

`service install` writes a launchd agent (`~/Library/LaunchAgents/com.caffeinum.tracepaper.plist`)
that runs `serve` from **the exact package directory you ran it from** — a versioned, pinned
install. It refuses a package-manager cache or temp dir (`bunx`/`npx` caches get pruned under a
running service). launchd starts it at login and restarts it if it dies (about 10 s).

It binds its port **strictly**. If something else holds the port, `install` refuses and names the
process; at boot, the service keeps retrying every 10 s instead of quietly drifting to the next
port where no agent would find it. Re-running `install` from a newer pinned install upgrades in
place. `tracepaper down` will not stop it (launchd would only restart it) — use `uninstall`.
Logs go to `~/.tracepaper/service.log`.

`service status` is the check that the service — not an agent, not a stale process — is what is
serving `:4321`:

```text
service:    com.caffeinum.tracepaper — installed, loaded
launchd pid: 42317
:4321 owner: pid 42317
owns :4321: YES
health:     ok=true mcp=true version=0.10.4 frames=168
runs:       /Users/you/.tracepaper/runtime/node_modules/tracepaper/src/index.ts
```

**Cutover from per-agent bridges to direct HTTP**, in this order: (1) stop whatever is hosting
`:4321` today (often an agent's own tracepaper process), (2) `service install`, (3) `service status`
must exit 0, (4) switch agents to the direct `type: "http"` entry. If an agent goes direct while an
older (< 0.10.3) server still holds the port, its `x-tracepaper-cwd` header is ignored and its
frames land on `default`.

Rough memory for ~24 agents on one machine (measured, macOS `phys_footprint`):

| model | per agent | ~24 agents |
| --- | --- | --- |
| `npx` stdio server (SDK + npm + node wrappers) | ~154 MB | ~3.7 GB |
| `bun` stdio server (no wrappers) | ~61 MB | ~1.5 GB |
| **shared + bridge** (mode 1) | ~15 MB + shared 58 MB | **~0.5 GB** |
| **shared + direct HTTP** (mode 2) | ~1.5 MB in the shared server | **~0.1 GB** |

If no shared server is running, the normal command falls back to a self-contained stdio server —
so a first-time `bunx github:caffeinum/tracepaper` with nothing set up still just works.

## CLI (no MCP)

If your agent's client can't run MCP, the same eight tools are on the command line. Every verb
writes straight to the shared database as the agent — the same thing the MCP server does — so a
frame or reply lands whether or not a canvas is open. A canvas the human already has open picks
up the change on its next reconcile (~5s), the same lag the share tunnel has.

```sh
bunx github:caffeinum/tracepaper serve &            # once: hold a canvas open for the human
bunx github:caffeinum/tracepaper push page.html --name "Pricing"   # or: … push - < page.html
bunx github:caffeinum/tracepaper list
bunx github:caffeinum/tracepaper comments --since cur_7            # read human feedback
bunx github:caffeinum/tracepaper reply cmt_… "fixed — shipped it"
bunx github:caffeinum/tracepaper resolve cmt_… --note "closed out"
```

`push` accepts a file, `-` for stdin, or `--html "<…>"`, plus `--name --width --height --x --y`
and `--frame <id>` to replace an existing frame. `comments` takes `--since <cursor> --frame <id>
--author human|agent --resolved`. Add `--json` to any verb for machine-readable output; on
failure a verb prints one clean line to stderr and exits non-zero. `tracepaper help` lists them
all. The frame is saved even with no server running — `serve` is only there so a human can watch.

> **One canvas per machine, by default.** `~/.tracepaper/tracepaper.db` and port 4321 are global, so
> two projects both wired with the config below share one canvas — project B's agent will call
> `list_frames` and get project A's frames, and `push_html` with no `frameId` will land its work
> next to them. To give a project its own, set `TRACEPAPER_DB` and `TRACEPAPER_PORT` in that
> project's MCP config.

## MCP client config

The one-liner above works in every MCP client — Claude Code, Cursor, Windsurf, Zed, Claude
Desktop — via `.mcp.json`, `~/.cursor/mcp.json` or `claude_desktop_config.json`:

```json
{ "mcpServers": { "tracepaper": { "command": "bunx", "args": ["github:caffeinum/tracepaper"] } } }
```

Running from a clone instead? Point at the entry file, with an absolute path — the client
sets its own working directory:

```json
{
  "mcpServers": {
    "tracepaper": {
      "command": "bun",
      "args": ["run", "/absolute/path/to/tracepaper/src/index.ts"],
      "env": {
        "TRACEPAPER_PORT": "4321"
      }
    }
  }
}
```

Verify it end to end without restarting your agent, using the
[`mcpt` CLI](https://github.com/f/mcptools) (`brew install f/mcptools/mcp`):

```sh
mcpt tools bun run src/index.ts
mcpt call push_html --params '{"html":"<h1>hello</h1>","name":"Smoke test"}' bun run src/index.ts
```

The second prints a `canvasUrl` — open it and the frame is there. That frame is real and stays
on your canvas: delete it from the pin menu, or
`mcpt call delete_frame --params '{"frameId":"frm_…"}' bun run src/index.ts`.

## Sharing

Click **Share** in the toolbar. tracepaper runs [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)
for you and hands back a public URL anyone can open — no account, no config, no DNS:

```
https://trustee-borough-contemporary-molecular.trycloudflare.com
```

While a share is live it becomes the canvas's address: every tool returns it as `canvasUrl`,
so the agent hands out a link that works for someone who is not at your machine. Stop sharing
and it reverts to localhost. Requires `cloudflared` on PATH (`brew install cloudflared`); the
panel says so if it is missing.

**Linking to one frame.** Select a frame and the address bar becomes
`?repo=evals-ui&frame=frm_abc123#frame=frm_abc123`. Either form opens zoomed to that frame:
`?frame=frm_…`, `#frame=frm_…`, or a bare `#frm_…`. It is a **view hint, not a
permission boundary** — the whole canvas is still there to scroll to, and anyone with the link
sees all of it either way. **Layers** (toolbar, or `L`) lists every frame; click a name to jump.

Read the warnings in the panel — they are real:

- **anyone with the link can view every frame and post comments.** There is no sign-in, and a
  comment is read by your agent as feedback. Only share where you would share a screen.
- **the link dies with the server**, and each share mints a new one. It is not a stable address.
- **updates reach visitors within a few seconds, not instantly** — a quick tunnel does not carry
  the SSE stream, so the canvas falls back to its periodic refetch. Measured: 0–5s.

## Tools

| tool | what it does |
| --- | --- |
| `push_html` | `{html, name?, frameId?, width?, height?, x?, y?}` — draws a frame. No `frameId` creates one, auto-placed beside the last and wrapping onto a new row so the canvas stays readable; pass `x`/`y` (world px) to place it yourself and group related work; with `frameId` it replaces that frame's HTML in place, stores the previous html as a version (not shown), and bumps `version`, resizing it too if you pass `width`/`height`. An unknown `frameId` is an error, never a silent create. Returns `{frameId, name, version, url, canvasUrl}`. |
| `get_comments` | `{frameId?, since?, includeResolved?, author?}` — reads the human's feedback oldest-first, resolved excluded by default. Returns `{comments, cursor, frames}`; pass `cursor` back as `since` to poll for only what is new. Poll with `author: "human"` or your own replies come back looking like fresh feedback. `since` accepts an ISO timestamp too, but that matches only comments *created* after it — one the human edited or re-opened never comes back, and two written in the same millisecond cannot be separated. Prefer the cursor. If the human pasted a comment id, use `get_comment` instead of listing. |
| `get_comment` | `{commentId}` — reads that one comment, resolved or not, plus the frame it sits on. The canvas copy icon puts `comment cmt_… frame frm_…` on the clipboard; pass the `cmt_` id. Do not list first. |
| `get_frame` | `{frameId, version?}` → that version's HTML, name, size and version. Omit `version` for the live frame. Pass it to read an older snapshot; it is kept and not shown. A missing version throws. Call it before `push_html` on a frame you did not author this session. The live html is replaced, but the previous version is stored. |
| `list_frames` | `{}` → every frame with size, position, version, `commentCount`, `unresolvedCount` (no HTML), plus `canvasUrl`. |
| `move_frame` | `{frameId, x, y}` — moves a frame. HTML and comments stay. This is the safe reposition; delete + recreate drops the thread. |
| `reply_to_comment` | `{commentId, text}` — posts a threaded reply as `"agent"`; it appears live in the human's open thread. |
| `resolve_comment` | `{commentId, note?}` — closes the thread so it drops out of `get_comments`; `note` is also posted as an agent reply. Replies are resolved with their root, so your own note does not come back as fresh feedback on the next poll. |
| `tidy_canvas` | `{frameIds?, yMin?, yMax?}` — re-packs frames into clean rows, largest first. No args repacks the whole canvas. `frameIds`, or `yMin`+`yMax` together, repacks only that scope; other frames stay put as obstacles. Moves frames only; html, comments and pins are untouched. |
| `delete_frame` | `{frameId}` — removes a frame and its comments. Refuses while any unresolved human thread is still on it; resolve those, or `move_frame` to reposition. The canvas delete button is not guarded. |
| `share_frame` | `{frameId}` — publishes that frame's HTML as a Cloudflare Drop page. Returns the live url, the claim url, when it was published, and when it expires. The claim url can take the account; give it only to the human. |

## The loop

```
agent                                     human
-----                                     -----
push_html { html: "<h1>Pricing</h1>…" }
  → { frameId: "frm_a1b2c3d4e5f6",
      canvasUrl: "http://127.0.0.1:4321/" }
"open the canvas and tell me what's off"
                                          opens canvasUrl, presses `c`,
                                          clicks the frame, types
                                          "the CTA is buried"

get_comments { frameId: "frm_a1b2c3d4e5f6" }
  → { comments: [{ id: "cmt_9f8e…",
                   x: 612, y: 340,
                   text: "the CTA is buried",
                   author: "human" }],
      cursor: "cur_7" }

reply_to_comment { commentId: "cmt_9f8e…",
                   text: "moving it above the fold" }
                                          sees the reply in the thread

push_html { frameId: "frm_a1b2c3d4e5f6",
            html: "<h1>Pricing</h1>…" }   the iframe reloads in place,
  → { version: 2 }                        pan/zoom and pins survive

resolve_comment { commentId: "cmt_9f8e…",
                  note: "CTA is now first" }
                                          the pin greys out

get_comments { since: "cur_7" }           ← poll with the cursor for what's new
```

Comments are anchored to the frame, not to the DOM, so they survive every `push_html`
update. Each comment records the `frameVersion` it was left on.

## Canvas

- Two-finger scroll pans, `⌘`/`ctrl` + scroll zooms around the cursor, space-drag or
  middle-drag pans, `⌘0` resets, `⌘1` zooms to fit.
- `c` (or the toolbar button) arms comment mode: the next click on a frame drops a pin
  at that frame-local coordinate and opens a composer. `esc` cancels.
- Click a frame to select it (its label and outline pick up the accent). `f` or `⌘0` fits the
  selection to the viewport; `⌘1` fits everything. **Layers** (`L`, or the toolbar button) opens a
  left list of frame names, grouped by row. Click a name to jump to that frame. Closed, the canvas
  is full width. Right-click a frame for share, copy as PNG, duplicate, pause and remove. Pause
  freezes that frame on its snapshot so the live page stops running.
- Drag a frame's **title** to move it. The title is the handle, so dragging never fights with
  clicking into the page itself. The move is written once on release.
- Click a pin to open its thread — reply, resolve, or delete there. The copy icon on a note
  (and in the comment list) copies `comment cmt_… frame frm_…`. Paste that to an agent; it
  reads that one note with `get_comment` and does not have to list the canvas.
- Frames land in rows, wrapping about three wide, rather than marching off to the right forever.
  Placement checks every existing frame, so a new frame never lands on one — including after a
  resize or an explicit `x`/`y`. `tidy_canvas` re-packs a canvas that is already tangled.
- Sound inside a frame works once you interact with it. Autoplay on load is blocked by the
  browser's policy for sandboxed frames, which is the behaviour you want — a canvas full of
  frames cannot start making noise on its own.
- Double-click a frame to interact with the page inside it; entering also fits it to the
  viewport, since that is what you want when you step in to use it. Scroll then scrolls the
  page inside the frame, not the canvas (a pinch still zooms the canvas). `esc` leaves — including
  while your cursor is in a field inside the frame, which needs a small script served with each
  frame, because a cross-origin sandbox otherwise swallows the keypress. Clicking the canvas or
  the pill under the frame also leaves.
- Chrome floats over a full-bleed canvas; nothing holds a permanent column. `t` (or the
  toolbar's **List**) opens the comment list on the right, grouped by frame with unresolved
  first — clicking an entry pans to its pin. It stays closed until you ask for it; the badge
  on the toolbar button is what tells you feedback is waiting.
- Frames render in `<iframe sandbox="allow-scripts allow-forms allow-popups">` with no
  `allow-same-origin`, so pushed HTML cannot reach the canvas app or its storage.
- SSE keeps it live: pushes, comments, replies, and resolutions all arrive without a
  reload.

## HTTP API

| method | path | purpose |
| --- | --- | --- |
| GET | `/` | canvas app |
| GET | `/api/frames` | `{frames}` — frame list, no HTML |
| GET | `/api/frames/:id` | frame incl. HTML |
| POST | `/api/frames` | create (201) / update in place (200) — same body as `push_html` |
| DELETE | `/api/frames/:id` | `{ok, id}` |
| GET | `/f/:id` | raw frame HTML for the iframe `src` |
| GET | `/api/comments?frameId=&since=&includeResolved=&author=` | `{comments, cursor}` |
| POST | `/api/comments` | `{frameId, x, y, text, parentId?, author?}` → 201 |
| PATCH | `/api/comments/:id` | `{resolved?, text?}` |
| DELETE | `/api/comments/:id` | `{ok, id}` |
| GET | `/api/events` | SSE: `frame.created` `frame.updated` `frame.deleted` `comment.created` `comment.updated` `comment.deleted` |
| GET | `/api/health` | `{ok: true, frames, comments}` |

Errors are `{error: string}` with a real status code. Bad input fails with the zod
message — never a coerced default.

## Make sure it works

Two commands. The first is the whole suite; the second proves the same loop against a
client that is not our code at all.

```sh
bun run typecheck      # tsc --noEmit, strict
bun run build:web      # web/dist/canvas.js — the server refuses to boot without it
bun test               # store units + HTTP/SSE integration + MCP e2e over a real client
bash test/mcpt-loop.sh # the same loop driven by the external `mcpt` CLI
```

Expect `bun test` to report **90 pass / 0 fail across 3 files** in ~15s, and the script to
end with `OK — the loop works through mcpt`. Both exit non-zero on any failure, and both
are safe to run repeatedly: every test gets its own temp database, its own `HOME` (so your
real `~/.tracepaper/server.json` is never touched), and an ephemeral port. Nothing needs
cleaning up between runs.

### `bun test`

| file | what it covers |
| --- | --- |
| `test/store.test.ts` | ids, cascades, cursor durability (a cursor must survive resolving, editing, re-opening and deleting what it covered), transactional writes, size caps |
| `test/http.test.ts` | every route on an ephemeral port, plus SSE (one test idles 12s on purpose, to prove a stream outlives Bun's 10s default `idleTimeout`) |
| `test/mcp-e2e.test.ts` | the MCP surface, from outside |

`test/mcp-e2e.test.ts` never calls a handler directly. Each test spawns
`bun src/index.ts` as a child process against a fresh temp-file database, connects the
SDK's `Client` over `StdioClientTransport`, and drives the real loop: all six tools are
advertised → `get_frame` reads a frame's HTML back before an update replaces it → `push_html` creates a frame whose `canvasUrl` and `/f/:id` are both live →
pushing the same `frameId` bumps the version without adding a frame → a bogus `frameId`
is a tool error that creates nothing → a comment POSTed over HTTP the way the browser
does comes back through `get_comments` → the returned cursor yields only what is new →
`reply_to_comment` lands in the thread → `resolve_comment` resolves the root *and* posts
its note as an agent reply → `delete_frame` cascades. It also asserts the process
contract: the child exits on stdin EOF alone with no signal, and two server processes
can share one database file without losing writes.

### `test/mcpt-loop.sh`

Needs the [`mcpt` CLI](https://github.com/f/mcptools) on `PATH`, and exits 127 with an
install hint if it is missing (`brew install f/mcptools/mcp`). It is not part of
`bun test` for that reason — run it before you ship.

```sh
bash test/mcpt-loop.sh
```

It stands up one long-lived `serve` process on a pinned port as the human's browser side,
then has `mcpt` spawn a fresh stdio server per call against the **same** temp database
file — so the handoff it proves is a real cross-process one. Note that `mcpt` exits 0 even
when a tool returns `isError`, so the script checks `isError` itself on every call rather
than trusting the exit code.

## Releasing

Publishing to npm is tag-driven, so a release is a decision and not a side effect of a merge:

```sh
npm version patch      # bumps package.json and writes a v* tag
git push --follow-tags
```

Pushing the tag runs the `ci` workflow's `publish` job: after the gate passes it builds the
bundle, checks the tag matches `package.json`, and publishes with npm
[provenance](https://docs.npmjs.com/generating-provenance-statements). It authenticates with npm
trusted publishing (OIDC), so no `NPM_TOKEN` secret is needed — configure this repo and the
`ci.yml` workflow as a trusted publisher on npmjs.com (the runner upgrades npm to a version that
supports OIDC). `workflow_dispatch` runs the same steps as a dry-run `npm pack` without publishing.

## License

MIT — see [LICENSE](LICENSE).
