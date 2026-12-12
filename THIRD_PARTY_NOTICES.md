# Third-party notices

FounderOS includes code ported from, and packages published by, the projects below. Each ported file keeps a header naming its source repository, commit, original path and licence, and a line naming FounderOS's changes (SPEC v3 run rule 2). Each licence's full text appears once, at the end of this file.

## Ported source

| FounderOS path | Source | Commit | Original path | Licence | Copyright |
|---|---|---|---|---|---|
| `desktop/src/main/pty-daemon/**` | https://github.com/ParadevAI/Paradev | `0d1dedac` | `packages/pty-daemon/src` | MIT | Copyright (c) 2025-2026 Superset Inc. |
| `web/src/modules/terminals/panes/core/**` | https://github.com/ParadevAI/Paradev | `0d1dedac` | `packages/panes/src/types.ts`, `core/store/utils/utils.ts` (and its tests), `core/store/store.ts` (as pure functions in `layout.ts`) | MIT | Copyright (c) 2025-2026 Superset Inc. |
| `desktop/src/main/terminals/env.ts` (the strip denylist) | https://github.com/ParadevAI/Paradev | `0d1dedac` | `packages/host-service/src/terminal/env-strip.ts` | MIT | Copyright (c) 2025-2026 Superset Inc. |
| `desktop/src/main/terminals/ports/scanner.ts` | https://github.com/ParadevAI/Paradev | `0d1dedac` | `packages/port-scanner/src/scanner.ts`, `port-manager.ts` | MIT | Copyright (c) 2025-2026 Superset Inc. |
| `desktop/src/main/terminals/config/schema.ts` | https://github.com/ParadevAI/Paradev | `0d1dedac` | `packages/shared/src/project-config/schema.ts`, `parse.ts`, `resolve.ts`, `v1.ts` | MIT | Copyright (c) 2025-2026 Superset Inc. |
| `desktop/src/main/terminals/importer/detector.ts`, and `detect()` in `desktop/src/main/terminals/importer/preview.ts` | https://github.com/ParadevAI/Paradev | `0d1dedac` | `packages/host-service/src/projects/external-worktrees/sources.ts`, `external-worktrees.ts` | MIT | Copyright (c) 2025-2026 Superset Inc. |
| `desktop/src/main/terminals/shell-ready.ts` (the evidence map) | https://github.com/ParadevAI/Paradev | `0d1dedac` | `packages/host-service/src/terminal/shell-ready-evidence.ts` | MIT | Copyright (c) 2025-2026 Superset Inc. |

## npm packages added by Terminals (2.2)

| Package | Version | Used in | Licence | Copyright |
|---|---|---|---|---|
| `@xterm/headless` | 6.0.0 | `desktop/` (the daemon's screen) | MIT | Copyright (c) 2017-2019, The xterm.js authors; Copyright (c) 2014-2016, SourceLair Private Company; Copyright (c) 2012-2013, Christopher Jeffrey |
| `@xterm/addon-serialize` | 0.14.0 | `desktop/` (the daemon's screen snapshot) | MIT | Copyright (c) 2019, The xterm.js authors |
| `@xterm/addon-webgl` | 0.19.0 | `web/` (hot terminal windows) | MIT | Copyright (c) 2017-2019, The xterm.js authors |
| `smol-toml` | 1.9.1 | `desktop/` (Terminals: reading `.paradev/config.toml`) | BSD-3-Clause | Copyright (c) Squirrel Chat et al., All rights reserved. |
| `js-yaml` | 4.3.2 | `desktop/` (Terminals: reading `orca.yaml`) | MIT | Copyright (C) 2011-2015 by Vitaly Puzrin |

## Runtime shipped with the app

| What | Version | Where | Licence |
|---|---|---|---|
| Node.js (the PTY daemon's pinned runtime, CR51) | 22.24.0 | `Resources/pty-daemon/<platform>-<arch>/node`, staged by `desktop/scripts/stage-pty-daemon.sh` and checked against nodejs.org's SHA-256 | MIT; its bundled components keep their own terms, in `node.LICENSE` beside the binary |

## Licence texts

### MIT License

Copyright (c) 2025-2026 Superset Inc. (ParadevAI/Paradev)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

The xterm.js packages (`@xterm/*`) are under the same MIT terms, with the copyright lines listed in their row above.

### BSD 3-Clause License (`smol-toml`)

Copyright (c) Squirrel Chat et al., All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the
   documentation and/or other materials provided with the distribution.
3. Neither the name of the copyright holder nor the names of its contributors
   may be used to endorse or promote products derived from this software without
   specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
