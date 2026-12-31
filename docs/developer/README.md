# Developer guide

Tolle is built to be changed. Most customisations need no programming knowledge beyond editing a text file, and adding a whole new screen means copying one folder.

- **[Customising Tolle](customising.md)**: rename and rebrand it, change colours, switch features on and off, rewrite the AI's instructions, add study sites, add your own feature or AI provider.
- **[Building and releasing](building.md)**: build the installers and phone apps yourself, sign them, and publish a release.

## How Tolle fits together

Tolle is one program, the **Tolle server**, plus several ways to reach it:

```
 Desktop app (Electron)      Phone & tablet apps (Capacitor)      Any web browser
 ├─ setup assistant          └─ the same web app, packaged        └─ the same web app
 └─ shows the web app
              │                          │                               │
              └──────────────── HTTP (REST + sign-in token) ─────────────┘
                                         │
                              Tolle server (Python, FastAPI)
                              ├─ core/       accounts, encryption, database, AI, jobs, settings
                              ├─ features/   one folder per part of the app (notes, studies, …)
                              ├─ installer/  service, Ollama, Docker and Home Assistant set-up
                              └─ web/        the web app it serves (no build step)
```

The **same server program** runs everywhere: inside the desktop app, as a background service, in Docker and in Home Assistant. Only how it starts differs.

### Running on a phone with no server

The phone and tablet apps can also run **on their own** ("On this device only"). Then there is no server: a JavaScript copy of it, the **on-device engine** (`app/web/core/local/`), runs inside the app and answers the same `api/…` requests. The screens can't tell the difference – `api()` in `core/api.js` sends each request to the engine instead of over HTTP.

```
 web app screens ── api('GET', 'api/studies') ──┬── server mode:  HTTP → Tolle server
                                                └── device mode:  core/local/engine.js
                                                    ├─ store.js     AES-GCM encrypted collections (app files, or IndexedDB)
                                                    ├─ ai.js        Ollama, ChatGPT, Gemini, Claude (native HTTP, no CORS)
                                                    ├─ sources.js   study sites and Bible text
                                                    ├─ offline.js   the offline library (saved pages, versions, decisions)
                                                    ├─ extract.js   PDFs (pdf.js), Word, text
                                                    └─ features/<id>/local.js   each feature's endpoints and AI jobs
```

**AI models on the phone** are separate from the on-device engine, and work with or without a server. `core/ondevice.js` picks the engine; `core/local-models.js` finds models, starts downloads and writes prompts in each model's chat format; `core/models-catalogue.js` holds the suggestions; `core/views/models.js` is the screen. The native half is the Capacitor plugin in `mobile/plugins/local-ai`:

```
mobile/plugins/local-ai/
  cpp/                 llama.cpp behind a small C interface, shared by Android and iPhone (GGUF)
  android/  ios/       downloads, checks, and the two engines: llama.cpp and Google's LiteRT-LM
```

The llama.cpp version is set in `android/src/main/cpp/CMakeLists.txt` and `Package.swift`, and the LiteRT-LM version in `android/build.gradle` and `Package.swift`: change them together. New kinds of model often need a newer version. `tests/device/models.mjs` tests the screen and the offline path with a simulated phone, and `tests/native/run.sh` runs the C++ core and the Android bridge on Linux with a tiny made-up model.

To keep the two in step, the wording the AI sees comes from one place: `scripts/export-shared.py` writes the server's instructions, levels, defaults, book names and study sites into `app/web/core/local/shared.json` (run it after changing them; the tests fail if it's out of date). `tests/device/device-mode.mjs` checks that every prompt the engine writes is identical to the server's.

## The project

```
tolle/                      the Tolle server (also the Home Assistant app and Docker build folder)
  app/server/
    core/                   shared building blocks – you rarely need to change these
    features/               one folder per feature; _template/ is a working example to copy
    installer/              set-up steps used by the desktop assistant and `tolle-server setup`
    cli.py                  the tolle-server command (serve, setup, service, ollama, docker, …)
  app/web/
    core/                   app shell: menu, sign-in, settings, shared UI pieces
    features/               the screens for each feature (same ids as the server side), and local.js
                            for running it on a phone with no server
    core/local/             the on-device engine (Tolle without a server, for the phone apps)
    css/theme.css           colours and fonts
  config.yaml, Dockerfile   Home Assistant app
  Dockerfile.standalone     Docker image
packaging/
  server/                   recipe that turns the server into a stand-alone program (PyInstaller)
  desktop/                  desktop app and its setup assistant (Electron, electron-builder)
  install/                  one-line installers for servers with no screen (install.sh, install.ps1)
mobile/                     Android and iOS/iPadOS apps (Capacitor)
docs/manual/                the user manual
docs/developer/             this guide
scripts/set-version.py      sets the version number everywhere
scripts/export-shared.py    copies the server's AI wording and defaults for the on-device engine
tests/                      automated tests
.github/workflows/          builds: container images on every push, installers on every release
```

## Run it from the source code

You need Python 3.12 or newer.

```bash
cd tolle/app
python3 -m venv .venv
. .venv/bin/activate              # Windows: .venv\Scripts\activate
pip install -r requirements.txt
python -m server serve --data-dir ./data
```

Open http://127.0.0.1:8099 and create an account. The web app has no build step: edit a file in `tolle/app/web` and reload the page. Restart the server after changing Python files.

Run the tests from the repository root:

```bash
pip install pytest
pytest -q tests
```

Run the desktop app against your source code:

```bash
cd packaging/desktop
npm install
npx electron .        # uses Python from tolle/app, or build/server if you've built the server
```

## The tolle-server command

Everything the installers do is available on the command line, so it can be scripted:

| Command | What it does |
|---|---|
| `tolle-server serve [--port N] [--host ADDR] [--data-dir DIR]` | start Tolle |
| `tolle-server setup` | the setup assistant in a terminal |
| `tolle-server info` | this computer: suggested AI model, what's installed, network addresses |
| `tolle-server configure --mode personal\|shared\|server …` | save how Tolle runs and its starting AI settings |
| `tolle-server service install\|uninstall\|status [--scope system\|user]` | run in the background from start-up or log-in |
| `tolle-server ollama install\|pull MODEL\|status` | install Ollama and download models |
| `tolle-server docker check\|install\|uninstall [--docker-host ssh://…] [--with-ollama]` | install into Docker, here or on another machine |
| `tolle-server homeassistant install --url URL --token TOKEN` | install the Home Assistant app |
| `tolle-server reset-password USERNAME` | set a new password |
| `tolle-server selftest` | check every bundled library works |

Add `--json` to any command for one JSON object per line. The desktop app uses this.

## Where data lives

| How Tolle runs | Data folder |
|---|---|
| Desktop app, just you | Windows `%LOCALAPPDATA%\Tolle` · macOS `~/Library/Application Support/Tolle` · Linux `~/.local/share/tolle` |
| Server for several people | Windows `C:\ProgramData\Tolle` · macOS `/Library/Application Support/Tolle` · Linux `/var/lib/tolle` |
| Docker / Home Assistant | `/data` inside the container |

The data folder holds `tolle.db` (the encrypted database), `files/` (encrypted uploads), `secret.key` (the encryption key), `server.json` (how this server runs) and `instructions.json` (any AI instructions you changed).

## The offline library

`core/offline.py` is the store: packs (what someone asked to keep), items (one page each, found by URL), versions of each text, and a log. A saved text has exactly the form the online path produces, so `sources.read()` can hand either one to the reader and the AI jobs. It also reports the `origin` (`offline`, `cache`, `online` or `none`) that the screens show.

The rule to keep when changing it: a current text is only replaced by its owner's action (`decide`, `edit`, `restore`). Anything found online goes through `offer()`, which files a difference as *pending*.

`features/offline/` has the rest: `catalogue.py` (what can be downloaded, sizes, what's studied often), `worker.py` (the polite downloader: one thread per site, robots.txt, retries) and the routes. The phone app has the same in `core/local/offline.js` and `features/offline/local.js`; `tests/device/offline.mjs` checks that they agree. `folder.js` writes the readable copy and `transfer.js` the one-file copy.

**In the background.** `web/core/background.js` keeps the phone app running while there is work: `hold(key, text)`, `release(key)` and a `sleep` that isn't slowed down off the screen. The native side is the `TolleBackground` plugin in `mobile/plugins/local-ai` (a foreground service on Android, background time on iOS). Recent versions of Android's web engine freeze a page soon after it leaves the screen, so `BackgroundPlugin` tells the page it is still visible while there is work. For that reason, use `onScreen()` from `background.js` and never `document.visibilityState`. `tests/device/background.mjs` and `minimised.mjs` test it in the real Android app; run it with **Actions → Android emulator** after changing any of this, or how the app stores its files.

**Lists.** Use `pickList` (or `picker` for unusual ones) from `web/core/select.js` for any list a person can delete from, so choosing several works the same everywhere.

**A person's own files.** `core/my_files.py` (and `web/core/local/my-files.js`) picks the parts of uploads that mention a passage or word; `sources.gather` adds them to every study.

A feature that knows which books someone uses can say so with `activity(user_id, since)` (`engine.activity` in `local.js`); the library adds those up.

## The API

Every screen talks to the server over a small JSON API. Requests carry `Authorization: Bearer <token>` and an `X-Device-Id`. Each feature's routes are in `server/features/<id>/__init__.py`. Shared routes are in `server/core/routes.py`.

AI work runs as **jobs**, because it can take minutes: `POST /api/ai/jobs {kind, …}` returns an id, and the app polls `GET /api/ai/jobs/{id}`. With the on-device AI, the job pauses with status `client`; the browser or phone runs the model and posts the answer back.

Endpoints for automations use a personal API key in an `X-Api-Key` header: `POST /api/v1/bible/app` (time in the Bible app) and `POST /api/v1/bible/read` (log a passage).
