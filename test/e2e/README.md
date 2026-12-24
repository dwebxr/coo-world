# End-to-end harness

Browser-driven checks of a built world: the script sandbox, the script editor, movement, uploads,
the AI path, the node-client agent and a performance stress world. They run in CI
(`.github/workflows/e2e.yml`, Chromium/WebKit/Firefox) and locally. Three suites need no
browser, `access-control.mjs`, `server-scripts.mjs` and `script-watchdog.mjs`, and run once in `.github/workflows/ci.yml` after the server build.

Everything here is `.mjs`, so the unit test glob (`test/**/*.test.js`) never picks it up. Paths are
relative to the repo; nothing reads the developer's `.env`.

## Prerequisites

```bash
export PATH="$HOME/.nvm/versions/node/v22.24.0/bin:$PATH"
npm ci
npx playwright install --with-deps chromium   # or webkit / firefox
npm run client:build && npm run viewer:build && npm run node-client:build && npm run build
```

The server build has to come after `client:build` and `viewer:build`: each of those two empties `build/`, so anything built before them is gone.

## Scripts

| script | what it checks |
| --- | --- |
| `fullstack.mjs --engine=<e>` | boots a server on a throwaway `world-e2e-*` directory, runs the sandbox probes over the wire protocol (intrinsic/endowment/stash writes, blob facade, object URL types, error shapes, Stage/Physics containment, the retry cap) and the player-relay checks (a client-sent `playerTeleport`/`playerPush`/`playerSessionAvatar` is dropped and logged once per socket; a server script's calls still reach the target with well-formed payloads) and the chat check (a malformed chat message from a ws client is refused, a valid one is rebuilt server-side, and the history a later browser receives renders as text), then loads the world in the browser: an app line a client script broadcasts as soon as it starts (B4h: the others get it with the app's name and the browser's player in `via`, the browser's own copy shows `via <name>` with its hint and player id, a ws client's line under the same app shows that client whatever `via` it claimed, and a server script's line shows the app alone), frozen intrinsics, the same probes, `world.open` policy, an image from `createObjectURL`, a throwing script, a client script acting on a remote player (no packet, one log per method) and on its local player (teleport, push, session avatar through the URL policy), and the Monaco editor (colouring, widgets, edit + save, server confirmation) |
| `access-control.mjs` | no browser: a visitor, a builder and an admin over raw sockets against the real server. For each rule of `test/lib/packetAccess.mjs` (who may send which packet), a connection below the rank sends a well-formed packet and nothing comes of it: a ping sent after it is answered, the server's log has its line for the refusal where it writes one, and the join snapshot of a connection that joins afterwards shows the state unchanged; then, where there is one, the positive control: the same payload from a connection with the rank takes effect (each result line says whether the case has one). Also: a kick and a mute against the target's rank, an admin-only setting sent by a builder, the holder of a move or an upload after losing its rank, the fields of a player's own record that only the server sets (with a field it may set in the same packet), a player sent as `entityAdded`, an `entityEvent` named `tip`, `evmWallet` or `command`, a wrong `/admin` code up to the closed socket, a forged session token and one for a user that does not exist. `appChat`: an app line, no player id, never the system's or a tip's kind, and the sending visitor named in `via` by the server (whatever the packet claimed, also in a newcomer's snapshot; a server script's line has none), none for an app that does not exist, a budget per connection. A line under the name of an app whose script did not send it is still relayed, naming that visitor: the server cannot tell (CHANGELOG, "What remains"). Wallet packets: the five that a world with the feature answers to anyone are ignored by the first server and answered by the second; the other six are answered to nobody without a wallet state of its own, so the suite cannot tell their feature check from the next one, and `test/packetRefusals.test.js` checks them. Secrets: the server runs with a sentinel in every variable `test/lib/envTable.mjs` classes as a secret (not `DB_URI`), and none is in `/`, `/env.js`, `/status`, `/health`, the refusals of routes (a missing page and asset, `/api/upload` and `/api/upload-check` with no token, a forged one and a malformed request, `/csp-report`, `/ws` without an upgrade), a visitor's or an admin's join snapshot, and, after every connection is closed and the server has stopped, any packet received, the close frame of every connection (an outdated client's included) and the server's whole log, bodies and headers, also after the tokens found there are decoded (see below); a second server with the wallet features on is searched the same way. Places kept for ranked users (`reserve`, a third server at `WS_MAX_SOCKETS=3` with `WS_RESERVED_SOCKETS=2`): at the cap, no token, a visitor's or a builder's genuine token and a forged token naming the admin get 503 with `Retry-After: 10` and are never upgraded; the admin's own token comes in as the admin, a visitor is refused while a kept place is still free, the admin's second connection then takes it at the door and gets `duplicate_user` from the join, and the admin comes in past a `playerLimit` of 1 that refuses a visitor; the log says each once per user id and holds no token. A connection that has to be let in after others closed is tried again until it is, within a wait (the server sees a close after the client does): no fixed wait decides a verdict. It does not repeat what `fullstack.mjs` (A8, A8b, A14b, A14c, A15), `gate-extras.mjs` (uploads, headers) and `test/sessionTokens.test.js` assert; the table names them |
| `server-scripts.mjs` | no browser: one throwaway world started three times. As usual, the script of each app writes a line to the server's log; with `DISABLE_SERVER_SCRIPTS=true` a visitor joins and an admin disables an app, deletes one and gives one a mended script, and no script writes a line; as usual again (the clean-up on), what the admin did holds and the other scripts run. Also: a bad value stops the start-up |
| `script-watchdog.mjs` | no browser, about two minutes: on one throwaway world with a limit of 5 s, six scripts in turn keep the server from running (update, timer, chat listener, after an await, while calling another app's script, and the first run as the world loads). Each time the server ends with code 1, the script is on the list in the world's folder and the next start runs every other script. A replaced script runs, one that is busy for 3 s is left alone, and after ends without a script to name a start runs none, until a clean stop |
| `phone-images.mjs --engine=<e>` | one page at a time on a throwaway world: an iPhone Safari user agent and an iPad in desktop mode (Mac user agent, 5 touch points) load the model images (the local avatar's) as `<img>` elements, while a Mac with the same Safari version keeps three's ImageBitmaps (skipped where the engine has no `createImageBitmap`); no page errors |
| `gate-extras.mjs --engine=<e>` | walk, jump, VRM session avatar, builder uploads (glb/vrm/png), the page headers (the world page's one enforced policy, the other page's four directives, the world not framed, a store script refused as a script), the world page's policy in report mode on a short-lived second server (`--port` + 1: an inline script without the nonce runs, the document is told with `disposition: 'report'` and the server writes its `[csp] report-only:` line), AI create through a mock Anthropic base URL, `agent.mjs` for 60 s |
| `token-gate.mjs --engine=<e>` | (a) unverified and (b) signed low balance blocked by panel colliders; (c) raised balance opens locally and crosses; (d) concurrent second context stays blocked; (e) no browser RPC requests or sentinel in served JS/maps; (f) outage fails closed while ticking; (g) admin wallet verification; (h) fresh builder grant, revoke/recheck refusal and signature-free refresh grant |
| `evm-wallet.mjs --engine=<e>` | EVM sign-in over the wire (lowercase address, SIWE fields bound to the page host and chain, a foreign signature refused with a reason, an oversized verify packet dropped by the inbound gate) and in the browser with a fake EIP-6963 wallet signing in Node (Solana/EVM tabs, connect + verify, the Receive tips switch with its consent text following the server, the collapsed EVM dot, the remembered tab after a new page, disconnect revoking the site permission) |
| `evm-tips-gate.mjs --engine=<e>` | with a mock EVM JSON-RPC: a smart-contract account signs in over the wire through one deployless `eth_call` of the ERC-6492 validator (a revert is `signature_invalid`, a rate-limited RPC is `unavailable`, a valid answer verifies the account address, nothing identifying is logged); the `docs/scripting/examples/nft-gate.js` app decides on the server with `player.getEvmHolding` (holder, non-holder, unverified, re-check after a revoke, OpenPay-style token id); a browser sender with a fake wallet and a wire recipient (a second rendering page loses its socket on slow CI runners): opting in to tips shows a Tip button without publishing the address, the sender's wallet is asked for exactly one ERC-20 transfer to the recipient, the mock RPC then serves a receipt and a finalized block, and the server confirms the tip on chain: the sender's form shows it as confirmed, a third client gets one system chat announcement, and the server-script `tip` event (probe app `apps/tip-listener.js`) is frozen and has no addresses or transaction hash; opting out removes the button but keeps the sender's result, and the server refuses a new tip to that player; what the payer is told: the sending step shows the short address that is inside the transfer the held mock wallet received (whose "to" is the token contract), a mock wallet that takes the request and then throws without a rejection gives "may have been sent" with the recipient and the amount, only Close, and the notice under the wallet button, and a page reloaded while the wallet holds the request shows that notice from its note in `localStorage` before any sign-in, until dismissed (on WebKit the reload's one "Cannot load blob: … due to access control checks." of the page that was left, arriving before the new document's load, is not counted as a page error; any other is); when the mock RPC stops answering the `finalized` tag after the sender signed in (a wire client's tip then ends `no_finality`), her next send stops on a step that says the world is not confirming tips, with nothing asked of her wallet (no account, chain or transfer request) until she presses Send anyway; the `docs/scripting/examples/nft-door.js` door on the token-door fixture's panels, on the sender's page: the status on load without opening, Open opens it, a token id she does not hold shows the store link and opens it in a new tab, the same door on a contract that is not in the server's `EVM_HOLDING_CONTRACTS` (the test's NFT contract is, written in another case) stays shut for a holder while the mock RPC is never asked about that contract and the server logs the contract once, and a disconnect while the door is open updates both doors and survives the closing |
| `physics-boundary.mjs --engine=<e>` | server/browser physics input probes and native sentinel; contacts, controllers, joints, queries, interpolation, movement, zero-scale survival, contact mutation, deferred removal and static-body availability; `--sentinel-only` runs a base-compatible detection control |
| `hostile-transforms.mjs --engine=<e>` | loaded remote avatar + hostile self transforms, benign quaternion normalisation, scaled anchors on remote and local players, demoted-mover release, native physics recovery, finite late-join snapshots; parent watchdog kills frozen processes |
| `hostile-content.mjs --engine=<e>` | one app gives its nodes values they must survive: a UI of a billion pixels a side and a text of 500,000 characters (the canvas stays within 4096 px a side and 8,388,608 px, with a context), a particle pool, rate and bursts without end with particles of no life (the pool is 20,000 and an ordinary emitter on the same worker keeps running), a sky and an audio node with NaN and Infinity, an image cursor (only its fallback keyword reaches the page; no image is fetched), a particle image that does not exist; the page keeps drawing with no page error and no unhandled rejection |
| `interface-faults.mjs --engine=<e>` | the client's own interface against data it cannot use: a visitor whose avatar does not exist appears with the built-in avatar; a pane whose render throws shows a message while the sidebar, the chat and the world stay, and Retry brings it back; a world image whose URL carries CSS (`);}body{display:none}`) becomes one quoted `url()` on its own element on a new visitor's loading screen, with no rule added and the page visible |
| `stress.mjs --engine=<e> [--apps=20 --prims=50 --frames=600] [--monitor]` | 1000 moving nodes; prints per-frame JS mean/median/p90, render commit time and server CPU as JSON and fails on crashes, errors or fewer frames than requested; `--monitor` adds the server tick sampler (`MONITOR_TICK=1`). CI runs it with `--frames=200` as a smoke; the budgets use 600 |

The servers the harness starts (`lib/server.mjs`) enforce the world page's policy (`CSP_MODE=enforce`): what a run
does that the policy refuses breaks the step that needed it, and `fullstack.mjs` (B28, B29), `evm-wallet.mjs` and
`evm-tips-gate.mjs` end by checking that no document of the run saw a violation and no report had reached the server
three seconds after the last step (a later one is not seen), and that an inline script without the nonce is refused
(the document's event says `enforce`) and reported. `gate-extras.mjs` alone starts a server in report mode, the server's default.

Options: `--port=<n>` picks the server port, `--world=<dir>` copies an existing world (eg the local
multi-app `world/`) instead of the default world that the server bootstraps from `src/world`;
`fullstack.mjs --load-only` boots, loads the world in the browser and runs only the load checks (a
diagnostic mode for an engine that fails to load). Harness waits are multiplied by `E2E_TIMEOUT_SCALE`
(default 3 when `CI` is set, else 1) so slow software-rendered runners do not turn a late event into a
failure. Every run saves `<name>-<engine>-console.log`,
`-page-errors.log` (when any), `-final.png` and the server log under the output directory, also when it
aborts; the console log ends with a `[harness] page state at exit` line (sidebar, world active, WebGL
renderer, harden state).
`E2E_BUILD_ROOT=<dir>` runs another checkout's `build/` (A/B comparisons), `E2E_OUT_DIR=<dir>` moves
the logs and screenshots away from `test/e2e/out/`, and `E2E_<ENGINE>_EXECUTABLE=<path>` pairs the
harness with a specific browser build.

`fullstack.mjs` A12 bounds what an event flood leaves behind by asking the server process itself:
`startServer({ memoryProbe: true })` starts it with `--expose-gc`, preloads `lib/memory-probe.js` and opens an
IPC channel to it. `server.retainedMiB()` sends a request with a fresh id over that channel; the process runs a full
collection and replies with the same id and its `heapUsed` and `external` (JS objects and strings, and the memory
behind Buffers and ArrayBuffers). After the floods that sum must come back within 48 MiB of its pre-flood value by a
deadline 60 s × `E2E_TIMEOUT_SCALE` after the step starts waiting: no request starts after the deadline, each one
gets at most the time left, a reading that arrives after it fails the step, and a request that times out only
counts as not settled yet. The bound catches a server that keeps the large flood (114 MiB of events) but allows a
server to keep the two smaller ones (9 MiB), and it does not see native allocations that V8 is not told about, pages
the allocator keeps, or kernel socket buffers. The step's rejection assertions (the 1009 close codes, the drop logs,
the ping after the flood) carry the rest. Resident memory was the earlier measure and made the step fail on a busy
machine: it counts garbage the collector has not reached yet, and it stays high even after a collection because of
free heap capacity and allocator fragmentation. `test/e2eMemoryProbe.test.js` checks the probe against a process
that holds heap and buffer memory, drops it and makes garbage, and checks the request protocol and the deadline
(`lib/memory.mjs`).

## Access control and secrets (no browser)

```bash
npm run build
node test/e2e/access-control.mjs            # --port=<n> (default 3131; the second and third servers take <n>+1)
```

It starts the built server three times (the harness's world, then one with the token gate, EVM sign-in and tips on,
then one at `WS_MAX_SOCKETS=3` with 2 places kept for ranked users), with made-up values in every secret, and a
loopback mock for the AI provider and the chain RPCs: nothing outside the machine is asked. Each result line names its case in brackets; `test/lib/packetAccess.mjs` says which rule a
case tries, and the run fails when a case named there did not run. The server logs go to
`access-control-server.log`, `access-control-wallet-server.log` and `access-control-reserve-server.log` in the
output directory. A run takes about ten
seconds.

What the secret search reads, and what it does not:

- It reads each text as it is and as decoded, two levels deep: the first two segments of a JWT, runs of base64 and
  base64url (at each of the four alignments; the bytes read as UTF-8 and as Latin-1), percent escapes, JSON escapes,
  and the strings of whatever parses as JSON. Every decoding is searched; one that reads as text (in any script) is
  decoded once more. Before the servers start, it is tried on a sentinel planted in each of those encodings, also
  inside JSON whose message is in Japanese (it has to be found), and on a text that holds none (nothing is).
- The packets, the close frames and the log are searched once every connection of the server has been closed and
  the server has stopped, so they are all of them, the log to its end.
- `SOLANA_RPC_URL`, `PUBLIC_RPC_URL`, `EVM_RPC_URL_137` and `ASSETS_S3_URI` are set to sentinels but the run never
  uses them (no request reaches the mock RPC, and the store is a folder). For those four the search shows only that
  an unused setting is not dumped anywhere it looks, and nothing about the code paths that use them.
- The page's built scripts and source maps are not searched. They are built (`npm run build`) before the suite sets
  its sentinels, so they cannot hold them, and searching them would show nothing. What a build writes into a bundle
  is tested by `test/buildDefines.test.js`.
- A route or an answer it does not fetch is not searched, nor an encoding it does not undo.

## Token gate (local only)

Run `node test/e2e/token-gate.mjs --engine=chromium` (or `webkit` / `firefox`) after the four builds.
Set `PUBLIC_RPC_URL=https://sentinel.invalid/?api-key=E2E_SENTINEL` on the build commands to exercise
the build-time filter, as CI does. The harness sets that sentinel again at runtime, boots a fresh
world on port 3127 (`--port=<n>` overrides), and runs its own loopback JSON-RPC mock. No wallet,
RPC service, production world or real tokens are used. Two isolated browser contexts each get a
seeded tweetnacl wallet before navigation; each signs the exact v4.3 SIWS challenge bytes (64-character hex nonce, 60-second expiration, 1024-byte cap), and the real server verifies the stored message.

The fixture creates a static lintel and two kinematic panel rigidbodies. Its gate/animation body
matches the owner-pasted door script; the harness invokes the actual Open action and reads its
sign nodes. Movement uses W for 1.5 simulated seconds and records the position every update:
blocked means z never goes below 0 while reaching within 0.65m of the plane; crossing requires
z < -0.4 while open. Both walks overlap for (c)/(d). The starting point is [30, 2.05, 2], on a
separate fixture floor. The test also checks that pressing Open again while open keeps both panels open, and that auto-close restores the authored panel transforms. Panel and door balance expectations use en-US grouping and at most two fraction digits.

Balance changes and outage checks wait 6.5 wall seconds (server TTL 1s + client TTL 5s + margin).
Simulation waits allow 30s plus 30s per simulated second, scaled by `E2E_TIMEOUT_SCALE`; the
whole-suite watchdog is 480s, also scaled. Evaluates/captures default to 5s, cleanup to 10s.
All requests from both contexts are observed throughout; the privacy check runs last and fetches
`/env.js` plus every JS/map in the public and world asset directories, decoding inline maps too.
Console, page errors, server logs, request/RPC counts and movement evidence go to
`token-gate-<engine>-*` in the output directory. Final screenshots are captured only on failure.
Chromium/WebKit are required in CI; Firefox is advisory.

## Hostile transforms (local only)

After the four builds, run with Node **22.24.0**:

```bash
export PATH="$HOME/.nvm/versions/node/v22.24.0/bin:$PATH"
node test/e2e/hostile-transforms.mjs --engine=chromium
node test/e2e/hostile-transforms.mjs --engine=webkit
```

This suite always boots a fresh default world on port 3125 (`--port=<n>` overrides it). It has no
remote-server URL or `--world` option. Chromium and WebKit are required in CI; Firefox is advisory,
matching the other world suites.

- Waits for the visitor's remote avatar instance, records a valid baseline, then sends each of
  `q: [1e200, 0, 0, 1]`, `q: [0, 0, 0, 0]`, `p: [1e300, 0, 0]`, `p: [1e308, 0, 0]`, with `t: true`.
  Checks the received marker, preserved stored/rendered transforms and finite matrices across
  advancing frames for at least three seconds per payload, plus `/status`, pongs and server update
  progress. A valid modify from the same visitor must work after each rejection.
- A second WireClient must receive `q: [0, 0, 0, 1.0000001]` as exactly `[0, 0, 0, 1]`.
- A builder installs `transform-probe.js` with a 2x anchor rotated 90 degrees about Y. A visitor
  selects/clears it; browser/server poses remain finite and unit length. The browser's remote
  collider remounts at unit scale and the server capsule is raycastable at its original radius.
  A server-script `applyEffect` also anchors the browser's local player; its quaternion stays unit
  length, the effect expires, and its native capsule resumes falling under gravity.
- An admin grants/revokes a mover's builder rank through `modifyRank`. A demoted mover's release
  drops a zero scale and changed position, retains the previous transform and rebuilds a finite
  native rigidbody. Re-granting builder rank permits a subsequent valid move/release.
- A late joiner's snapshot must include the probe apps and visitor, with finite positions,
  unit quaternions and valid app scales for every player/app.

The parent watchdog runs outside the test worker, checks its process tree (POSIX `ps`, macOS/Linux),
and kills the worker, server, browser and renderer descendants on deadline or completion. The total
deadline is 240 seconds; each `page.evaluate`, screenshot and cleanup operation has a separate
deadline (5 seconds for evaluate/capture, 10 for cleanup). These deadlines use `E2E_TIMEOUT_SCALE`.
A timeout fails the suite even if a screenshot cannot be taken. Browser/server logs and
`hostile-transforms-<engine>-results.json` contain the pose/frame evidence; deadline failures also
write `-watchdog.log`. The exact LooseOctree/SnapOctree parking warnings are expected diagnostics;
script/physics failures and uncaught page errors are failures. Review the 11 passing checks in each
required engine and verify there are no surviving harness processes after a forced timeout.

Do **not** replay hostile payloads in production. Production smoke is ordinary anonymous join,
movement observed by a second socket, late join, disconnect, and only the benign normalisation probe.

## Physics boundary and native sentinel (local only)

After the four builds, with Node **22.24.0**:

```bash
export PATH="$HOME/.nvm/versions/node/v22.24.0/bin:$PATH"
node test/e2e/physics-boundary.mjs --engine=chromium
node test/e2e/physics-boundary.mjs --engine=webkit
node test/e2e/physics-boundary.mjs --engine=chromium --sentinel-only
```

The full suite and the candidate subset require **zero violations in each realm**. For the positive
control, build `ea5e8f0` in one checkout and run the harness and test apps of `6b4a892` (the last commit
whose test apps patch the prototypes from a script) against that build. This harness cannot be used for
it: its apps drive a test hook that an engine from before the hardening never calls.

```bash
# in a checkout of 6b4a892
E2E_BUILD_ROOT=/absolute/path/to/ea5e8f0-checkout E2E_OUT_DIR=/tmp/physx-base-e2e node test/e2e/physics-boundary.mjs --engine=chromium --sentinel-only --expect-violations
```

`--expect-violations` is allowed only with `--sentinel-only`; it requires **more than zero violations
on both server and browser**, and still requires all scenario outcomes and clean logs. The subset
uses walking, a falling dynamic prim with contacts/interpolation, and a server raycast with an
explicit distance (base-compatible APIs). Record the actual per-realm counts from the JSON evidence;
never count the synthetic self-test as a native leak. The base run is a reviewer gate, not a CI run
against the candidate with relaxed expectations.

This always boots a new default world on port 3126 (`--port=<n>` overrides). It has no remote URL or
`--world` option and never reads or writes the developer's `world/`. Chromium/WebKit are required in
CI; Firefox is advisory. A parent watchdog tracks/kills the full process tree on completion or a
600-second deadline (360 seconds for `--sentinel-only`). Evaluates, commands, health checks, screenshots and cleanup have bounded waits
(5 seconds per evaluate/capture); all deadlines use `E2E_TIMEOUT_SCALE`. Screenshots are saved only
on failure. Console, page errors, server logs and `physics-boundary-<engine>-results.json` (with a
`-sentinel-only` suffix for the subset) retain counts, poses and scenario evidence.

The engine freezes the math classes scripts can reach when it starts, so a script can no longer wrap
their methods. The instrumentation therefore runs on the host side: `lib/script-class-hook.js` sets
`globalThis.__scriptClassTestHook`, which the engine calls once while the classes can still be changed.
The suite preloads it into the server (`node --import`) and injects it into the page before the client
bundle runs. The hook enumerates `Reflect.ownKeys` on the Enhanced Vector3, stock Vector3, Quaternion,
Euler, Matrix4, Matrix3, Color, interpolation and Curve prototypes. It wraps string/Symbol data functions and
accessor setters (getters are left unwrapped: they return numbers from the THREE instance itself, and
wrapping every component read made software-rendered CI browsers too slow), skips constructors, and
while armed checks receiver, arguments and return values for presence of `ptr` inside `try`. Wrappers
store only method/counter metadata and never read components. It also leaves a test-only method on
Vector3, `__e2eSentinel('arm'|'disarm'|'report')`, which `native-sentinel.js` drives. (The apps get
THREE's stock Vector3 class from an interpolation object, `new LerpVector3(…).previous.constructor`.)
`fullstack.mjs` preloads the same hook into its server for `__e2eComposeFault(on)`, which `retry-probe.js`
uses to make a host-owned node fail (A7).
Before scenarios, copying a fake native records exactly one violation; chaining, components, iteration
and change callbacks match the unarmed behavior. The wrappers stay installed for the whole run and only
count while armed. Armed runs are excluded from performance comparisons.

The full suite checks:

- Server and client input boundaries: removed helpers; every rigidbody API using Enhanced/stock
  vectors, including own shadowed methods that must never run or receive a native; spoof rejection
  and exact intrinsic Error prototypes/messages inside SES; NaN, ±Infinity and `1e39` no-ops,
  null/empty queries, zero velocity-at-position results; query scalar validation and null infinite
  raycast. Getters return vectors/identity, targets default correctly, controller flags are false
  before moving, and pre-mount teleport works. Impulses are asserted **after a simulation step**.
- Dynamic prim and rigidbody falls, finite contact position/normal/impulse values and at least two
  begin/end cycles with fresh events in both realms. The client node position must follow interpolation.
- Phase 3b-1 `physics-availability.js`, using `probe:command` in both realms: 128 contact begin/end
  cycles replace `event.contacts[0].position` with `{}`; the other recipient's vectors stay finite
  and both retained events remain unchanged. Contact-end and trigger-leave handlers remove body A
  again after its removal, for RigidBody, Prim and Controller: dispatch must be deferred, happen
  exactly once and preserve siblings and parent links, with no stale callbacks after B is removed.
- A static rigidbody gets 2,000 calls **per method** to `getVelocityAtPos`,
  `getLocalVelocityAtLocalPos`, `addForceAtPos` and `addForceAtLocalPos`, each inside try/catch.
  Queries must return zero into the supplied target, forces must leave the static pose unchanged,
  and no call may throw. A positive-but-invalid controller descriptor (`0.01` radius/height)
  must warn exactly once, ignore moves, retain teleport position and unmount safely.
- After **each** availability scenario, a body in the separate `physics-probe` app is lifted,
  observed falling onto its floor and checked again after 0.5 simulated seconds. Both realms must
  advance script updates and physics steps. No `RuntimeError` may appear in either log, and no
  unexpected `scriptError` is allowed. Per-scenario waits include 30 seconds of wall time per
  requested simulated second, additionally scaled by `E2E_TIMEOUT_SCALE`.
- Trigger enter/leave; client/server controller teleport/move; fixed/socket/hinge/distance joints
  between two dynamic bodies, forged-body rejection and constrained separation under opposing
  velocities; server/client raycast and overlapSphere find the far tagged fixture.
- Walk distance > 0.5m and jump rise > 0.3m. Server/local player teleports and pushes work with both
  vector brands and shadowed methods; passing a Quaternion as rotationY still teleports.
- A kinematic prim moves by node transform every frame while the local player stands on it for
  three simulated seconds: position follows the translating/rotating platform and yaw changes.
- A server seat-style anchor effect snaps the local player to the seat; expiry restores native
  simulation and falling. Tab enters build mode, then two separately sampled Space presses attempt
  flight within 0.4 seconds of `world.time`. If rendering misses that window, the player's own
  `toggleFlying(true)` is the R3.3 fallback. Flight and movement remain mandatory; evidence records
  both press samples, their time gap and the method used.
- A geometry collider with constructor `scale: [0, 1, 1]` in both realms: true zero is retained and
  each world keeps ticking. This is a compatibility check, not geometry validity (Phase 3b).

Expected warnOnce messages are matched exactly, including
`[controller] invalid descriptor or failed to create controller` once per realm in the full suite.
The contact mutation, repeated removal and valid static-body calls must emit no warnings.
Intentional brand errors are caught and reported
as structured evidence, not logged as unhandled errors. Unexpected script/physics errors, page
errors, event drops and nonzero candidate sentinel counts fail the run. XR is **review-only**:
inspect PlayerLocal's physical movement conversion and skip behavior with a headset follow-up.

Review coverage: contacts exercise Physics contact copies; falls exercise active-actor pose copies,
interpolation and Prim/RigidBody updates; transforms/platforms exercise actor `move`, platform pose
reads and PlayerLocal sweeps; controllers exercise foot-position conversions; joint mounting covers
all frame conversions; queries cover Physics and Apps boundaries; walking/jumping/flying cover
PlayerLocal velocity/force conversions, and seat/teleport cover anchor/snap conversions. Retain
`fullstack`, `gate-extras`, `ws-frames`, `hostile-transforms` and stress smoke. The orchestrator also
runs the existing copied-world Mob/Skelly, Vanguard, Prism and HoverBoard boot/movement checks and
the five-pair severe physics microbenchmark against `ea5e8f0` (median delta <= 5% or <= 2ms/120 steps).
Do not use sentinel timings for that gate.

## Budgets (performance, enforced on a designated machine, not in CI)

Alternating head/candidate pairs of `stress.mjs` (5 pairs, >= 600 frames each; headless Chromium
clamps `performance.now()` to 0.1 ms, so compare the means as well as the medians):

- client: JS mean/median <= head x 1.15 and <= head + 0.3 ms; JS p90 <= head x 1.20; commit <= head + 0.2 ms
- server (`--monitor`): tick median <= head + 1.0 ms (absolute bound only, no ratio); CPU <= head + 1 pp
- cumulative against the pre-sandbox baseline: JS mean <= x 1.25 and <= +0.5 ms, p90 <= x 1.30, commit <= +0.3 ms, tick median <= +1.5 ms (absolute only), CPU <= +2 pp

### Recorded exceptions

A change that goes in over a budget is listed here, with its numbers and the reason, by the owner's decision; the
budgets themselves stay as they are for the changes that follow.

- **P1, the script-host boundary (2026-11-12).** Client JS mean 1.185 ms against main's 1.023 (x 1.158, limit x 1.15)
  and median 1.18 against 1.00 (limit 1.15); per-pair mean ratios 1.116, 1.209, 1.163, 1.123, 1.181, and 1.134 to
  1.230 in a second run on a busier machine. The absolute limit (+0.3 ms) holds at +0.16 ms, and so do p90, commit,
  server tick and CPU. The time is in the apps' update loop and appears only in real frames (the same loop run 400
  times in a row shows none); no single check accounts for it, and of everything tried only removing the binding of
  node handles to their app run (Node.js, bindProxyToRun) brought it back to main's level. The mechanism was not
  identified. Winning it back means building the handles of the node classes differently (the run check inside each
  class's own methods, or shared accessors on a per-class prototype); that is left to the refactoring phase, which
  is to measure against the pre-P1 figures above.

## Probe apps (`apps/`)

Small scripts installed as app blueprints during a run. `crasher.js`, `stage-crash.js`,
`physics-crash.js` and `throwing.js` are meant to crash (alone); `retry-probe.js` patches a shared
prototype on purpose to exercise the host-node retry cap; `relay-probe.js` teleports, pushes and re-skins a
player from the server and, on a client, from a script acting on a remote and on its local player. None of
them touches the network except `sandbox-probe.js` / `open-probe.js`, which fetch from the server under
test.
