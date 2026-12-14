# ModCluster Web Builder (example)

A local, Lovable-style web app builder. Type what you want, and 9 tiny specialist models plan it, write a full Next.js + Prisma + SQLite app, compile it and open a live preview, all on your own machine.

![Workspace: progress feed, file tree and live preview](docs/workspace.png)

- **Landing:** one big prompt box with example prompts.
- **Workspace:** a sidebar with the chat, a live progress feed of every model step with timings, and a file tree that fills in as files are written. Click a file to read its code with syntax highlighting.
- **Preview / Code tabs:** Preview is the generated app itself, served with `next start` on a local port that the server manages.

The UI is plain HTML, CSS and JavaScript (no framework, no build step, no CDN), served by a small Python server (`server.py`, standard library only) that calls `ModCluster.build_app()` from the [ModCluster SDK](https://github.com/davolu/modcluster-sdk) and streams its progress events to the page over Server-Sent Events.

This repo contains no model weights and no secrets. The SDK downloads the models with your API key.

## Requirements

- Python 3.9+
- Node.js 18.18+ with npm (to compile and run the generated Next.js app)
- A ModCluster API key, free at https://modcluster.com/dashboard (needed for the first download only)
- Disk: the 9 tiny specialist models are about 63 MB each, about 570 MB in total (downloaded once)

**No C compiler is needed.** The SDK ships its small native runtime precompiled for Linux (x86-64 and ARM64), macOS (Intel and Apple silicon) and Windows (x86-64). A compiler (gcc or clang) is only a fallback for an unusual platform that has no prebuilt wheel.

## Quick start

```bash
git clone https://github.com/davolu/modcluster-web-builder-example.git
cd modcluster-web-builder-example
python -m venv .venv && source .venv/bin/activate      # Windows: .venv\Scripts\activate
pip install -r requirements.txt
export MODCLUSTER_API_KEY="mc_live_..."                 # Windows: set MODCLUSTER_API_KEY=mc_live_...
python server.py
```

```text
ModCluster Web Builder on http://localhost:8765  (models cache: /home/you/.cache/modcluster)
```

Open http://localhost:8765, pick an example such as "A gym workout log" or type your own, and press **Build**.

> **SDK version note.** `ModCluster.build_app()` is on `main` of [davolu/modcluster-sdk](https://github.com/davolu/modcluster-sdk) (merged in [pull request #4](https://github.com/davolu/modcluster-sdk/pull/4)) but is not in a PyPI release yet, so `requirements.txt` installs the SDK from `main` with git:
>
> ```text
> modcluster[builder] @ git+https://github.com/davolu/modcluster-sdk.git@main#subdirectory=python
> ```
>
> Once it is released this becomes `pip install "modcluster[builder]"`, which installs the prebuilt runtime. Installing from git builds the SDK from source and has no prebuilt runtime, so until the release the SDK compiles it once on first use and needs gcc or clang for that.

## Options

```bash
python server.py --port 8765 --preview-port 3100 --threads 8
python server.py --offline        # never download; use the cached models only
```

Generated apps are written to `./apps/<name>-<time>/`. Each one is a normal Next.js project:

```bash
cd apps/a-gym-workout-log-142233
npx next start        # or: npx next dev
```

## How caching works

The first build downloads the 9 tiny specialist models once (about 570 MB, sha256 checked) into `~/.cache/modcluster/nextjs/` and runs `npm ci` once for the Next.js template. The native runtime comes bundled with the SDK, so nothing is compiled. After that every build runs offline from the cache, with no internet needed. Change the location with `MODCLUSTER_CACHE`.

| Path | What it is |
| --- | --- |
| `~/.cache/modcluster/nextjs/<model>/` | weights for each of the 9 tiny specialist models |
| `~/.cache/modcluster/nextjs/_template-*/` | the Next.js + Prisma template and its `node_modules` (shared by every generated app) |

## The 9 tiny specialist models

| Model | Job |
| --- | --- |
| `nextjs/spec-planner` | short request to a full app plan |
| `nextjs/spec-extractor` | detailed request to an exact app plan |
| `nextjs/data-builder` | Prisma schema, types and validators |
| `nextjs/api-builder` | API routes and server logic |
| `nextjs/auth-builder` | login, sign up, sessions and protected routes |
| `nextjs/pages-builder` | layout, dashboard, list and detail pages |
| `nextjs/ui-builder` | data tables and create and edit forms |
| `nextjs/build-fixer` | patches the code from real compiler errors |
| `nextjs/diff-patcher` | small follow-up edits (downloaded for later use) |

## Server API

The page uses three endpoints, which you can also call yourself:

```bash
curl -s -X POST http://localhost:8765/api/build -H "Content-Type: application/json" -d '{"prompt": "A todo app"}'
```

```text
{"id": "3f9c2a1b7d", "out_dir": "/home/you/modcluster-web-builder-example/apps/a-todo-app-142233"}
```

```bash
curl -N http://localhost:8765/api/build/090b960ff4/events
```

```text
data: {"type": "start", "prompt": "A todo app", "out_dir": "apps/a-todo-app-124042", "t_ms": 0, "seq": 0}
data: {"type": "step", "step": "plan", "model": "nextjs/spec-planner", "status": "done", "ms": 1402, "t_ms": 1508, "label": "Planning the app", "seq": 25}
data: {"type": "file", "step": "api", "model": "nextjs/api-builder", "path": "src/app/api/tasks/route.ts", "part": null, "status": "done", "ms": 5017, "chars": 1472, "t_ms": 19236, "seq": 49}
data: {"type": "step", "step": "verify", "name": "next_build", "status": "done", "ms": 12151, "t_ms": 208129, "label": "Compiling and checking", "seq": 105}
data: {"type": "preview", "url": "http://localhost:3100", "seq": 109}
data: {"type": "report", "ok": true, "wall_s": 208.13, "files": [... 26 paths]}
event: end
```

`GET /api/build/<id>/file?path=src/app/page.tsx` returns a generated file's code, and `GET /api/status` reports Node.js, API key and cache status.

## Screenshots

| Landing | Workspace |
| --- | --- |
| ![Landing](docs/landing.png) | ![Workspace](docs/workspace.png) |

![Code view](docs/code.png)

## Licence

The example code in this repository (`server.py` and `static/`) is MIT licensed, see [LICENSE](LICENSE). The ModCluster SDK is Apache 2.0, and the model weights are under the ModCluster Community License; neither is included here.
