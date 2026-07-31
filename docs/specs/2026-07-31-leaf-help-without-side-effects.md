# Leaf Help Without Side Effects

## Traceability

- Spec ID: `leaf-help-without-side-effects`
- Story: [Leaf command help can execute runtime work](https://github.com/QoderAI/better-harness/issues/37)
- Related ADR: `docs/adrs/developer-experience-system.md`
- Status: Implemented

## Intent

Make every registered terminal command path safe to discover. `--help` and
`-h` must return useful command help without running the selected capability,
scanning a workspace, probing a host, reading stdin, accessing the network, or
writing files.

The root inventory exposes 41 terminal paths. Each path must satisfy the same
contract without moving capability-specific option prose into the root
registry.

## Acceptance Scenarios

- **LHS-AC-1:** every canonical terminal path in the root command inventory
  exits zero for both `--help` and `-h`, writes help to stdout, and leaves
  stderr empty. The first line names the installed
  `better-harness <canonical-route>` invocation and the output documents
  `-h`.
- **LHS-AC-2:** compatibility aliases for direct commands satisfy the same
  long- and short-help contract while identifying their canonical installed
  route.
- **LHS-AC-3:** help returns before capability analysis, Git discovery, session
  or host inspection, stdin reads, preview startup, network access, and file
  writes.
- **LHS-AC-4:** capability owners retain their detailed help and runtime
  options; the root registry remains an index and does not become a second
  owner of leaf option prose.
- **LHS-AC-5:** invocations without a help flag preserve their existing
  dispatch, output, error, and machine-mode behavior.
- **LHS-AC-6:** the conformance test derives its route set from the live root
  inventory so newly registered terminal paths cannot bypass the help gate.

## Non-goals

- Do not introduce the proposed typed command-contract schema.
- Do not change `command describe`, strict-option behavior, runtime defaults,
  output schemas, audiences, aliases, or command registration.
- Do not standardize wording for leaf commands whose help is already correct.
- Do not add production network instrumentation or a generic root-owned help
  renderer.

## Implementation

1. An inventory-driven black-box conformance test covers canonical leaf
   paths, direct commands, and compatibility aliases. It verifies the
   canonical installed-command usage line and the documented short flag.
2. Capability-owned help text and early returns cover commands that
   previously executed analysis or validation for help requests.
3. Shared and capability-private parsers recognize `-h` wherever they support
   `--help`.
4. Root-dispatch cases run from an isolated non-Git workspace and home under
   Node's permission model, keep stdin open, and use invalid or incomplete
   runtime arguments before the help flag. Each owner result is first produced
   under a strict permission policy with workspace and home reads, writes,
   child processes, and network access denied. A root preload then accepts
   exactly that registry-selected script, argv, cwd, and inherited stdio
   dispatch, replays the verified owner output, and rejects every other child
   process.
5. A canary attributes the expected denial or reached-operation marker
   separately for workspace reads, home reads, stdin reads, write-then-delete
   attempts, child processes, Git probes, network access, the allowed owner
   dispatch, and a rejected extra dispatch. Timed-out probes terminate their
   process tree.
6. Existing non-help execution tests, package verification, and the changelog
   retain the compatibility and release boundary.

## Verification

- Pre-change isolated black-box baseline at `49a2eef`, Node.js 24.14.0:
  41 terminal paths, 82 invocations, 44 returned help and 38 did not.
- Focused CLI, script-contract, and Claude-session command:
  `node --test --test-concurrency=1 test/better-harness-cli.test.mjs
  test/scripts-refactor-contract.test.mjs
  test/session-analysis-claude-facets.test.mjs`: 46 passed, 0 failed, and 1
  Windows symlink fixture skipped. This includes all 82 inventory-derived help
  invocations and the prohibited-operation canary.
- Documentation graph generation and
  `node --test test/doc-link-graph.test.mjs`: 6 passed, 0 failed; the generated
  graph remained current.
- Package boundary: `npm run pack:verify` passed with 360 npm entries and 383
  runtime-zip entries.
- Full `npm test`: 1,014 passed, 8 failed, and 3 skipped. The inventory
  conformance and prohibited-operation canary passed under the full concurrent
  run. The 8 failures were:
  - `EBUSY` while removing test repositories: `untracked directories are
    expanded to files`, `Just recipes are projected statically as unverified
    argv entry candidates`, `supporting hot file changes remain companion
    evidence without core attention`, `render canonicalizes both target and
    frozen topology workspace identities`, and `CLI JSON output does not expose
    host-open fields`.
  - `EPERM` while creating symbolic links without Windows developer
    privileges: `analysis scope treats real-path aliases as one repository
    identity`, `workspace topology resolves a symlinked package through its
    real path`, and `workspace topology does not follow a tracked structural
    symlink outside the Git root`.
- The untouched `49a2eef` baseline full suite had 1,006 passes, 13 failures,
  and 3 skips. Its failures were 10 `EBUSY` cleanup errors and the same three
  `EPERM` symbolic-link errors. There was no failing product assertion in
  either full run.
- The current full-run failure names were also selected serially with:

  ```text
  node --test --test-concurrency=1 \
    --test-name-pattern '^(untracked directories are expanded to files|analysis scope treats real-path aliases as one repository identity|Just recipes are projected statically as unverified argv entry candidates|supporting hot file changes remain companion evidence without core attention|render canonicalizes both target and frozen topology workspace identities|CLI JSON output does not expose host-open fields|workspace topology resolves a symlinked package through its real path|workspace topology does not follow a tracked structural symlink outside the Git root)$' \
    test/blast-radius.test.mjs \
    test/core-change-watch-scope.test.mjs \
    test/core-change-watch.test.mjs \
    test/harness-report-render-cli.test.mjs \
    test/review-trigger.test.mjs \
    test/workspace-topology.test.mjs
  ```

  The changed tree produced 2 passes and 6 host-level failures: two `EBUSY`
  cleanup errors and four `EPERM` symbolic-link errors. The other three
  concurrent `EBUSY` cases passed serially. None of the serial failures reached
  a failing product assertion.
- `git diff --check` passed.

The primary compatibility risk is changing parser precedence when a help flag
appears with otherwise invalid or incomplete runtime arguments. That precedence
change is intentional for help only; non-help paths remain covered by existing
capability and root-dispatch tests. The change requires no migration and
modifies no stored state.
