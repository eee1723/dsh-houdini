<div align="center">
  <img src="assets/dsh-houdini-plugin.png" alt="DSH-Houdini" width="112">
  <h1>DSH-Houdini</h1>
  <p><strong>Turn requests into editable projects in real Houdini.</strong></p>
  <p>Native node networks, parameters, HIP files and digital assets—not just a script or a generated image.</p>
  <p>
    <a href="README.md">简体中文</a> ·
    <a href="https://github.com/eee1723/dsh-houdini/releases">Releases</a> ·
    <a href="docs/setup.md">Setup guide</a> ·
    <a href="docs/architecture.md">Architecture</a> ·
    <a href="https://github.com/eee1723/dsh-houdini/issues">Report an issue</a>
  </p>
</div>

## What it is

DSH-Houdini is a standard plugin for the official **DeepSeek Harness (DSH) Desktop**. It adds a **Houdini** mode, allowing an Agent to observe, build, revise, check and deliver work in the Houdini scene you explicitly select.

Use it for procedural assets, existing-network repairs, HDAs and parameter interfaces, tutorial reconstruction, geometry or render checks, and independent `hython` computation on a saved project copy. The goal is a Houdini project you can open, understand and continue editing.

It is **not** a second chat client or private Host, not merely a text-to-image tool, and not an automatic guarantee that successful code execution means successful visual quality.

| Current plugin | Exact DSH target | Houdini | Platform |
|---|---|---|---|
| `0.2.2` | `0.3.0-rc.4` / `0.3.0-rc.3` / `0.3.0-rc.2` | 21.0 / 22.0 | Windows x64 |

For older DSH mappings, tested builds and remaining verification gaps, see the [setup guide](docs/setup.md) and [compatibility manifest](dsh-runtime-compatibility.json).

## Design principles

- **Deliver a project, not only an answer.** Preserve native nodes, clear entry points and useful parameters; package an HDA when a reusable type is actually needed.
- **Keep using DSH.** Desktop owns conversations, models, accounts, tasks, file permissions and the general UI. The plugin does not duplicate them.
- **Operate on the real scene.** In the normal Desktop path, HOM calls pass through the local Bridge into Houdini's main-thread serial queue; the GUI thread does not wait on network probes.
- **Respect existing work.** Scene selection, node-write ownership and file authorization remain separate. Knowing a node path does not grant permission to edit it.
- **Report facts separately.** Execution, geometry checks, file writes, image transfer and visual judgment are different observations. Unobserved properties remain unverified.
- **Recover instead of blindly repeating.** Requests and background jobs retain their identities. A transport timeout triggers retrieval of the original result, not an assumption of failure followed by code replay.

## What you can build

| Area | Typical work | Deliverables and checks |
|---|---|---|
| Procedural modeling | SOP networks, assemblies, curves, parameterized structures and iterations | Editable networks, control entry points, geometry and connection checks |
| Existing-scene repair | Inspect a selected network, diagnose cook/dependency errors and repair an explicit scope | Actual errors, changed scope, affected outputs and unresolved items |
| HDAs and tools | Digital assets, public parameter interfaces, scripts, Packages and versions | HDA/tool source, editing entries, dependencies and supported scope |
| Lookdev and rendering | COPs, materials, Solaris/Karma workflows, viewport previews and A/B comparisons | Image artifacts, render receipts and observations under matching framing |
| Simulation and rigging | Cache dependencies, feedback solvers, controls and rig workflows | Behavior checks for declared frames/control cases, without extrapolating untested scope |
| Tutorial reconstruction | Turn text, images, videos and reference projects into adjustable implementations | Teaching projects, parameter entries, reference differences and unknowns |
| Independent computation | Run trusted builders or copied saved HIP files in a new `hython` | An isolated run directory, input versions, reports, checks and artifacts |

External asset generation and cloud tutorial transcription are **optional**. They require a configured provider and appropriate upload, cost and material authorization; native Houdini work does not depend on them.

## How it works

```text
DSH Desktop
Native conversations · models · tasks · file permissions
        │
        ▼
Houdini Host tools
Scene identity · execution routing · results and attachments
        │  Local loopback HTTP
        ▼
Houdini Bridge
Request registry · serial dispatch · original receipts
        │
        ▼
Houdini main thread
HOM · node networks · parameters · HIP · HDA
```

Independent experiments use another path: **a script or copied saved HIP → a new `hython` process → an isolated run directory**. They do not connect to or edit the current live scene. Arbitrary Python, callbacks and external-file side effects are still not contained by a filesystem sandbox.

See [Architecture](docs/architecture.md) for responsibilities and the [execution contract](docs/execution-contract.md) for execution semantics.

## Install or update

In Desktop, enable **Custom plugin indexes** under **Plugins → Experimental plugins**. In **Discover → Add index source**, paste the address below once per profile. Find **DSH-Houdini**, install the version recommended for your DSH, then enable it. The version list shows which releases accept your host.

```text
https://raw.githubusercontent.com/eee1723/dsh-houdini/main/market/index.json
```

If your Desktop has no Discover tab, use the exact package for your DSH version below.

### 1. Install the complete release package

In Desktop, open **Plugins → Add plugin**, select the official npm registry or npmmirror, and install:

```text
dsh-houdini@0.2.2
```

Alternatively, download the complete `.tgz` from the [GitHub Release](https://github.com/eee1723/dsh-houdini/releases/tag/v0.2.2) and enter its absolute local path in the same interface. **Do not substitute GitHub's Source code archive for the release package.**

### 2. Connect a project

- Start a **Houdini mode** conversation, then select an open window or create/open a HIP from the project menu.
- Or choose **DSH-Houdini → Open Workspace** in Houdini to enter the same Desktop conversation and scene workflow.
- Each conversation selects its own project. Multiple Houdini windows are not claimed automatically because paths or history look similar.

### 3. Reload updated components

Save your work, then reopen each Houdini window that needs the new Bridge/helper. Building source, installing the plugin and loading the new components in the current window are three different facts.

See the [setup guide](docs/setup.md) for detailed installation, older-version mappings, removal and troubleshooting.

## Prompts to try

**Build an editable asset**

> Build a spiral staircase in the current project. Expose step count, width and total height on one control node. Change the step count, check that the first and last landings still align, keep the network editable, and show me the main entry points.

**Repair an explicit existing scope**

> Inspect `/obj/character` for cook errors and upstream dependency problems. Explain the root cause first. Only change nodes related to this problem in that network, preserve unrelated layout and parameters, then recheck the affected outputs.

**Create a reusable tool**

> Turn this approved network into an HDA and expose only the controls a user actually needs. Preserve the original network and test a new instance's inputs, outputs and public controls. Do not overwrite an existing asset library without authorization.

**Reconstruct a tutorial**

> Reconstruct an editable project from this local tutorial. Separate methods the author demonstrated, your inferences and missing information. Do not upload audio or purchase assets without my approval. Finish with the remaining differences from the reference.

**Validate independently without touching live**

> Test the builder against a copy of this saved HIP in independent `hython`. Declare its dependencies and check the specified output. Do not connect to the current Houdini or treat independent success as an update to the live scene.

**Compare a change**

> Create before/after previews of the same output with identical framing, and record geometry checks. If the images cannot be read, state that visual quality is unverified rather than treating file existence as visual evidence.

## What delivery and verification mean

A task may deliver:

- **An editable node network** with clear control, output and editing entry points;
- **HIP, HDA, scripts or a Package** with checked required dependencies;
- **Preview, render, cache or test artifacts** with authoritative paths and generation scope;
- **Execution receipts and check reports** describing what ran, what was checked and what remains unknown.

| Fact | What it establishes | What it does not establish alone |
|---|---|---|
| Successful Bridge execution | The selected runtime accepted the operations and returned results | Overall visual quality or every external side effect |
| Passed geometry/control checks | The declared outputs, frames, metrics or cases passed | Untested frames, undeclared relationships or artistic quality |
| File receipt and digest | The identified file was written and checked as declared | Reloadable dependencies or cross-version compatibility |
| Attached image | Image bytes reached the model interface | Correct semantic understanding of the image |
| Visual inspection | A human/model observation was made under specific views and references | Correctness from other angles, scales or future edits |

## Permissions and safety

This tool operates on real projects; it is not a sandbox for untrusted code. Before using it:

- **Back up important HIP files.** The plugin can execute Python, change nodes and parameters, save files and start independent Houdini processes. Run only release packages, projects and scripts you trust.
- **Define the edit scope.** Selecting a scene does not grant write access to existing nodes, HDA libraries or files. Raw Gate, ownership and save-path checks are guardrails against accidental edits, not a complete security boundary.
- **Do not expose the Bridge.** Keep the default loopback binding. Do not forward it to a LAN/public network or make it available to untrusted users. This version is not a multi-tenant security boundary between mutually untrusted local users.
- **Recovery is not replay.** Ordinary connection and recovery do not automatically load a HIP, discard unsaved work or resubmit an unknown request. Replacing the live scene requires your explicit action.
- **Authorize external services separately.** Cloud transcription, external generation and downloads can involve uploads, cost and privacy. Enter API keys through DSH's credential UI, never in chat or scripts.
- **Preview diagnostics before sharing.** Conversation content, HIP files and images are excluded by default. Automatic redaction cannot guarantee removal of every trade secret or sensitive string.

## Compatibility and verification status

This release targets Windows x64, DSH `0.3.0-rc.4` (also compatible with `0.3.0-rc.3` / `0.3.0-rc.2`) and Houdini 21.0/22.0. Recorded official Desktop plugin combinations, isolated H21/H22 execution checks and exact builds are listed in the [compatibility manifest](dsh-runtime-compatibility.json).

These are separate claims:

1. Source build and documentation checks passed;
2. Installation, execution boundaries or H21/H22 regressions passed in an isolated environment;
3. Natural tasks produced acceptable projects and visual results;
4. The current user profile, real providers, existing HIP files, multiple windows and long-running jobs passed in the user's actual environment.

Outstanding user-load, complex-project, natural-adoption and long-term checks are tracked in the [development handoff](docs/handoff.md). Passing source CI does not mean the formal release has been verified in your live Houdini.

## Develop from source

```bash
npm install
npm run build
npm run docs:check
npm test
```

The project uses TypeScript ESM, Cordis, a handwritten CJS browser client and Python compatible with Houdini 21/22. Builds refresh node cards, verb contracts, tool documentation and the delivery client before `tsc` emits `lib`; do not edit generated regions or `lib` directly. Use **npm only** for repository development.

A source `build` is not a formal release. `tools/build-release.py` builds the release package. Maintainers must follow the [release process](docs/development.md#发行操作与信任配置) and verify that GitHub Releases, npm `latest` and npmmirror serve the same frozen tarball.

## Documentation

| Document | Contents |
|---|---|
| [Setup, updates and removal](docs/setup.md) | User workflows, version mappings, configuration and troubleshooting |
| [Multiple scenes and recovery](docs/multi-instance.md) | Explicit selection, original-request recovery, ownership restoration and file scope |
| [Tool guide](docs/tools.md) | Host tool responsibilities, inputs, outputs and execution locations |
| [Verb design](docs/tool-design.md) | Houdini verb catalog, parameters and operation semantics |
| [Execution contract](docs/execution-contract.md) | Raw Gate, ownership, checks, saving, rendering and recovery |
| [Architecture and code map](docs/architecture.md) | Host, Bridge, frontend, scene identity and module index |
| [Development and testing](docs/development.md) | Development discipline, isolated verification, releases and evidence standards |
| [Domain skills](skills/) | On-demand SOP, COP, HDA, simulation, tutorial and tool-development guidance |
| [Current handoff](docs/handoff.md) | Outstanding actions and verification gaps |

## Report an issue

Use [GitHub Issues](https://github.com/eee1723/dsh-houdini/issues) to provide plugin, DSH and Houdini versions, expected and actual behavior, and minimal reproduction steps. **Report an issue** in the Houdini-mode header creates a local diagnostic archive for preview; it does not send anything automatically.

Do not post private projects, account details, API keys or unchecked full conversation logs to a public issue.

## License

No license has been declared for this repository yet. Public source visibility should not be interpreted as permission to reuse or redistribute the code until an explicit license is added.
