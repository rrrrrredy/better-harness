import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { commandInventory } from "../scripts/better-harness-cli/registry.mjs";

const cliPath = path.join(process.cwd(), "scripts", "better-harness.mjs");
const denyNetworkUrl = `data:text/javascript,${encodeURIComponent(`
  import childProcess from "node:child_process";
  import dgram from "node:dgram";
  import dns from "node:dns";
  import dnsPromises from "node:dns/promises";
  import http from "node:http";
  import https from "node:https";
  import { syncBuiltinESMExports } from "node:module";
  import net from "node:net";
  import path from "node:path";
  import tls from "node:tls";

  const denied = (api, code = "UNEXPECTED_NETWORK_ACCESS") => () => {
    throw Object.assign(new Error(\`\${code}: unexpected access through \${api}\`), {
      code,
    });
  };
  const denyFunctions = (target, moduleName, names) => {
    for (const name of names) {
      if (typeof target[name] === "function") target[name] = denied(\`\${moduleName}.\${name}\`);
    }
  };
  denyFunctions(http, "http", ["get", "request", "createServer"]);
  denyFunctions(https, "https", ["get", "request", "createServer"]);
  denyFunctions(net, "net", ["connect", "createConnection", "createServer"]);
  denyFunctions(tls, "tls", ["connect", "createServer"]);
  denyFunctions(dgram, "dgram", ["createSocket"]);
  const dnsFunctions = [
    "lookup", "lookupService", "resolve", "resolve4", "resolve6", "resolveAny",
    "resolveCaa", "resolveCname", "resolveMx", "resolveNaptr", "resolveNs",
    "resolvePtr", "resolveSoa", "resolveSrv", "resolveTxt", "reverse",
  ];
  denyFunctions(dns, "dns", dnsFunctions);
  denyFunctions(dnsPromises, "dns/promises", dnsFunctions);
  for (const name of ["fetch", "WebSocket", "EventSource"]) {
    if (typeof globalThis[name] === "function") {
      Object.defineProperty(globalThis, name, {
        configurable: true,
        writable: true,
        value: denied(name),
      });
    }
  }

  const childMode = process.env.LEAF_HELP_CHILD_MODE;
  const childFunctions = [
    "exec", "execFile", "execFileSync", "execSync", "fork", "spawn", "spawnSync",
  ];
  if (childMode === "deny") {
    for (const name of childFunctions) {
      childProcess[name] = denied(
        \`child_process.\${name}\`,
        "UNEXPECTED_CHILD_PROCESS_ACCESS",
      );
    }
  } else if (childMode === "root-mock") {
    const expectedScript = path.resolve(process.env.LEAF_HELP_ALLOWED_OWNER);
    const expectedArgs = JSON.parse(process.env.LEAF_HELP_EXPECTED_OWNER_ARGS);
    const expectedStdout = Buffer.from(
      process.env.LEAF_HELP_OWNER_STDOUT_BASE64,
      "base64",
    ).toString("utf8");
    let dispatched = false;
    for (const name of childFunctions.filter((name) => name !== "spawnSync")) {
      childProcess[name] = denied(
        \`child_process.\${name}\`,
        "UNEXPECTED_CHILD_PROCESS_ACCESS",
      );
    }
    childProcess.spawnSync = (command, args = [], options = {}) => {
      const requestedScript = args.length > 0 ? path.resolve(String(args[0])) : "";
      const requestedArgs = args.slice(1);
      if (dispatched
        || path.resolve(String(command)) !== path.resolve(process.execPath)
        || requestedScript !== expectedScript
        || JSON.stringify(requestedArgs) !== JSON.stringify(expectedArgs)
        || options.cwd !== process.cwd()
        || options.stdio !== "inherit") {
        throw Object.assign(new Error(
          "UNEXPECTED_CHILD_PROCESS_ACCESS: unexpected child process outside the owner dispatch",
        ), {
          code: "UNEXPECTED_CHILD_PROCESS_ACCESS",
        });
      }
      dispatched = true;
      process.stdout.write(expectedStdout);
      return {
        pid: 0,
        output: [null, null, null],
        stdout: null,
        stderr: null,
        status: 0,
        signal: null,
        error: undefined,
      };
    };
  }
  syncBuiltinESMExports();
`)}`;
const sideEffectProbeSource = `
  import { spawnSync } from "node:child_process";
  import { readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
  import http from "node:http";
  import path from "node:path";

  const mode = process.env.SIDE_EFFECT_PROBE_MODE;
  if (mode === "read-workspace") {
    readdirSync(process.cwd());
  } else if (mode === "read-home") {
    readdirSync(process.env.HOME);
  } else if (mode === "read-stdin") {
    process.stderr.write("SIDE_EFFECT_PROBE_REACHED_STDIN\\n");
    readFileSync(0, "utf8");
  } else if (mode === "write-delete") {
    const output = path.join(process.cwd(), "transient-output");
    writeFileSync(output, "created");
    unlinkSync(output);
  } else if (mode === "child-process") {
    spawnSync(process.execPath, ["--version"]);
  } else if (mode === "git-probe") {
    spawnSync("git", ["--version"]);
  } else if (mode === "root-child-gateway") {
    const allowed = spawnSync(
      process.execPath,
      [process.env.LEAF_HELP_ALLOWED_OWNER, "--help"],
      { cwd: process.cwd(), stdio: "inherit" },
    );
    if (allowed.status !== 0) {
      throw new Error("Expected owner dispatch did not complete");
    }
    process.stderr.write("SIDE_EFFECT_PROBE_DISPATCHED_OWNER\\n");
    spawnSync(process.execPath, ["--version"]);
  } else if (mode === "network") {
    await new Promise((resolve) => {
      const request = http.get("http://127.0.0.1:9", resolve);
      request.on("error", resolve);
    });
  } else {
    throw new Error(\`Unknown probe mode: \${mode}\`);
  }
  process.stdout.write("Usage: better-harness side-effect-probe\\n");
`;

function runBetterHarness(args, options = {}) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    ...options,
  });
}

function runNodeAsync(args, options = {}) {
  return new Promise((resolve) => {
    const { timeoutMs = 15_000, ...spawnOptions } = options;
    const child = spawn(process.execPath, args, {
      cwd: process.cwd(),
      detached: process.platform !== "win32",
      env: process.env,
      windowsHide: true,
      ...spawnOptions,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === "win32" && child.pid) {
        const killed = spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
          encoding: "utf8",
          timeout: 5_000,
          windowsHide: true,
        });
        if (killed.error || killed.status !== 0) child.kill();
      } else if (child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill();
        }
      } else {
        child.kill();
      }
    }, timeoutMs);
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...result, stdout, stderr, timedOut });
    };
    child.on("error", (error) => finish({ status: null, signal: null, error }));
    child.on("close", (status, signal) => finish({ status, signal }));
  });
}

function runBetterHarnessAsync(args, options = {}) {
  const { nodeArgs = [], ...runOptions } = options;
  return runNodeAsync([...nodeArgs, cliPath, ...args], runOptions);
}

async function entriesUnder(root) {
  const entries = [];
  async function walk(directory) {
    const children = await readdir(directory, { withFileTypes: true });
    children.sort((left, right) => left.name.localeCompare(right.name));
    for (const child of children) {
      const absolute = path.join(directory, child.name);
      const relative = path.relative(root, absolute);
      entries.push(child.isDirectory() ? `${relative}${path.sep}` : relative);
      if (child.isDirectory()) await walk(absolute);
    }
  }
  await walk(root);
  return entries;
}

async function mapConcurrent(items, concurrency, operation) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await operation(items[index], index);
    }
  }
  await Promise.all(Array.from(
    { length: Math.min(concurrency, items.length) },
    () => worker(),
  ));
  return results;
}

function isolatedHelpEnv({ home, temp, workspace }) {
  return {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    CODEX_HOME: path.join(home, ".codex"),
    QODER_HOME: path.join(home, ".qoder"),
    CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
    CURSOR_HOME: path.join(home, ".cursor"),
    QWEN_HOME: path.join(home, ".qwen"),
    COPILOT_HOME: path.join(home, ".copilot"),
    PI_HOME: path.join(home, ".pi"),
    WORKBUDDY_HOME: path.join(home, ".workbuddy"),
    APPDATA: path.join(home, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(home, "AppData", "Local"),
    TMP: temp,
    TEMP: temp,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    GIT_CEILING_DIRECTORIES: workspace,
    FORCE_COLOR: "0",
    NO_COLOR: "1",
    NODE_NO_WARNINGS: "1",
    CI: "1",
    HTTP_PROXY: "http://127.0.0.1:9",
    HTTPS_PROXY: "http://127.0.0.1:9",
    NO_PROXY: "",
  };
}

function listedSubcommands(output) {
  const section = output.match(/Subcommands:\n([\s\S]*?)(?:\n\nExamples:|\n\nDiscovery:|\n\nOptions:)/u)?.[1] ?? "";
  return [...section.matchAll(/^  ([a-z][a-z0-9-]+)\s{2,}/gmu)].map((match) => match[1]);
}

function git(cwd, args) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed\n${result.stderr}`);
  }
}

async function writeFixtureFile(root, filePath, content) {
  const absolute = path.join(root, filePath);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, content);
}

test("better-harness CLI renders root help without terminal formatting", () => {
  const result = runBetterHarness(["--help"]);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.notEqual(result.stdout, "");
  assert.doesNotMatch(result.stdout, /\x1b\[/);
  assert.match(result.stdout, /\n  Workflows\n/u);
  assert.match(result.stdout, /\n    report\s{2,}/u);
  assert.match(result.stdout, /\n    harness\s{2,}/u);
  assert.match(result.stdout, /Quickstart/u);
});

test("better-harness CLI expands help by audience without changing command access", () => {
  const advanced = runBetterHarness(["--help", "--audience", "advanced"]);
  assert.equal(advanced.status, 0, advanced.stderr);
  assert.match(advanced.stdout, /agent-customize/);
  assert.match(advanced.stdout, /session-analysis/);
  assert.doesNotMatch(advanced.stdout, /core-change-watch/);

  const maintainer = runBetterHarness(["--help", "--audience", "maintainer"]);
  assert.equal(maintainer.status, 0, maintainer.stderr);
  assert.match(maintainer.stdout, /core-change-watch/);
});

test("delegated session-analysis and checkup help stay privacy-safe with extra options", () => {
  const privateRoot = path.join(os.tmpdir(), "harness-help-must-not-be-scanned");
  const commands = [
    [
      "session-analysis",
      "sources",
      "--platform",
      "qoder",
      "--qoder-home",
      privateRoot,
      "--workspace",
      privateRoot,
      "--help",
    ],
    [
      "session-analysis",
      "--help",
      "--platform",
      "codex",
      "--codex-home",
      privateRoot,
      "--workspace",
      privateRoot,
    ],
    [
      "harness",
      "checkup",
      "--qoder-home",
      privateRoot,
      "--workspace",
      privateRoot,
      "--help",
    ],
  ];

  for (const command of commands) {
    const result = runBetterHarness(command);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.notEqual(result.stdout, "");
    assert.doesNotMatch(result.stdout, new RegExp(privateRoot.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"));
  }

  const sessionHelp = runBetterHarness(["session-analysis", "--help"]);
  assert.equal(sessionHelp.status, 0, sessionHelp.stderr);
  assert.match(sessionHelp.stdout, /--workbuddy-home <dir>/u);
});

test("every registered terminal command returns side-effect-free long and short help", async () => {
  const routes = [];
  for (const command of commandInventory().commands) {
    const names = [command.name, ...(command.aliases ?? []).map((alias) => alias.name)];
    if (command.kind === "direct") {
      for (const name of names) {
        routes.push({
          route: [name],
          canonicalRoute: [command.name],
          script: command.script,
          ownerArgs: [],
        });
      }
    }
    for (const subcommand of command.subcommands ?? []) {
      const sharedDirectScript = command.kind === "direct" && subcommand.script === command.script;
      for (const name of names) {
        routes.push({
          route: [name, subcommand.name],
          canonicalRoute: [command.name, subcommand.name],
          script: sharedDirectScript ? command.script : subcommand.script,
          ownerArgs: sharedDirectScript ? [subcommand.name] : [],
        });
      }
    }
  }

  const variants = [
    {
      label: "--help after an unknown argument",
      outputKey: "--help",
      args: (tripwire) => [
        "--definitely-not-a-real-option",
        "--help",
        "--workspace",
        tripwire,
      ],
    },
    {
      label: "-h after an option without a value",
      outputKey: "-h",
      args: () => ["--workspace", "-h"],
    },
  ];
  const invocations = routes.flatMap((routeInfo) => variants.map((variant) => ({ routeInfo, variant })));
  const root = await mkdtemp(path.join(os.tmpdir(), "better-harness-leaf-help-"));
  const allowedSourceRoot = await realpath(process.cwd());

  try {
    const violations = [];
    const ownerResults = await mapConcurrent(invocations, 8, async (invocation, index) => {
      const caseRoot = path.join(root, `owner-${String(index).padStart(3, "0")}`);
      const workspace = path.join(caseRoot, "workspace");
      const home = path.join(caseRoot, "home");
      const temp = path.join(caseRoot, "temp");
      await Promise.all([
        mkdir(workspace, { recursive: true }),
        mkdir(home, { recursive: true }),
        mkdir(temp, { recursive: true }),
      ]);
      const tripwire = path.join(caseRoot, "not-a-directory");
      await writeFile(tripwire, "");
      const unreadableWorkspace = path.join(tripwire, "must-not-be-read");
      const before = await entriesUnder(caseRoot);
      const helpArgs = invocation.variant.args(unreadableWorkspace);
      const result = await runNodeAsync([
        "--permission",
        `--allow-fs-read=${allowedSourceRoot}`,
        "--import",
        denyNetworkUrl,
        path.resolve(allowedSourceRoot, invocation.routeInfo.script),
        ...invocation.routeInfo.ownerArgs,
        ...helpArgs,
      ], {
        cwd: workspace,
        env: {
          ...isolatedHelpEnv({ home, temp, workspace }),
          LEAF_HELP_CHILD_MODE: "deny",
        },
      });
      const after = await entriesUnder(caseRoot);
      return {
        ...invocation,
        result,
        createdEntries: after.filter((entry) => !before.includes(entry)),
        leakedPath: result.stdout.includes(unreadableWorkspace)
          || result.stderr.includes(unreadableWorkspace),
      };
    });

    for (const entry of ownerResults) {
      const label = `${entry.routeInfo.canonicalRoute.join(" ")} ${entry.variant.label} owner sandbox`;
      const expectedUsage = `Usage: better-harness ${entry.routeInfo.canonicalRoute.join(" ")}`;
      if (entry.result.status !== 0
        || entry.result.stderr !== ""
        || !entry.result.stdout.startsWith(expectedUsage)
        || !/(^|\s)-h(?:,|\s)/u.test(entry.result.stdout)
        || entry.result.timedOut
        || entry.createdEntries.length > 0
        || entry.leakedPath) {
        violations.push({
          label,
          status: entry.result.status,
          signal: entry.result.signal,
          timedOut: entry.result.timedOut,
          stderr: entry.result.stderr.split(/\r?\n/u)[0],
          stdout: entry.result.stdout.split(/\r?\n/u)[0],
          expectedUsage,
          createdEntries: entry.createdEntries,
          leakedPath: entry.leakedPath,
        });
      }
    }

    const results = await mapConcurrent(invocations, 8, async (invocation, index) => {
      const caseRoot = path.join(root, `case-${String(index).padStart(3, "0")}`);
      const workspace = path.join(caseRoot, "workspace");
      const home = path.join(caseRoot, "home");
      const temp = path.join(caseRoot, "temp");
      await Promise.all([
        mkdir(workspace, { recursive: true }),
        mkdir(home, { recursive: true }),
        mkdir(temp, { recursive: true }),
      ]);
      const tripwire = path.join(caseRoot, "not-a-directory");
      await writeFile(tripwire, "");
      const unreadableWorkspace = path.join(tripwire, "must-not-be-read");
      const before = await entriesUnder(caseRoot);
      const helpArgs = invocation.variant.args(unreadableWorkspace);
      const expectedOwnerArgs = [...invocation.routeInfo.ownerArgs, ...helpArgs];
      const result = await runBetterHarnessAsync([...invocation.routeInfo.route, ...helpArgs], {
        cwd: workspace,
        env: {
          ...isolatedHelpEnv({ home, temp, workspace }),
          LEAF_HELP_CHILD_MODE: "root-mock",
          LEAF_HELP_ALLOWED_OWNER: path.resolve(allowedSourceRoot, invocation.routeInfo.script),
          LEAF_HELP_EXPECTED_OWNER_ARGS: JSON.stringify(expectedOwnerArgs),
          LEAF_HELP_OWNER_STDOUT_BASE64: Buffer.from(
            ownerResults[index].result.stdout,
            "utf8",
          ).toString("base64"),
        },
        nodeArgs: [
          "--permission",
          `--allow-fs-read=${allowedSourceRoot}`,
          "--import",
          denyNetworkUrl,
        ],
      });
      const after = await entriesUnder(caseRoot);
      return {
        routeInfo: invocation.routeInfo,
        variant: invocation.variant,
        result,
        createdEntries: after.filter((entry) => !before.includes(entry)),
        leakedPath: result.stdout.includes(unreadableWorkspace)
          || result.stderr.includes(unreadableWorkspace),
      };
    });

    const outputByRoute = new Map();
    for (const entry of results) {
      const label = `${entry.routeInfo.route.join(" ")} ${entry.variant.label}`;
      const expectedUsage = `Usage: better-harness ${entry.routeInfo.canonicalRoute.join(" ")}`;
      const helpShaped = entry.result.stdout.startsWith(expectedUsage);
      const documentsShortHelp = /(^|\s)-h(?:,|\s)/u.test(entry.result.stdout);
      if (entry.result.status !== 0
        || entry.result.stderr !== ""
        || !helpShaped
        || !documentsShortHelp
        || entry.result.timedOut
        || entry.createdEntries.length > 0
        || entry.leakedPath) {
        violations.push({
          label,
          status: entry.result.status,
          signal: entry.result.signal,
          timedOut: entry.result.timedOut,
          stderr: entry.result.stderr.split(/\r?\n/u)[0],
          stdout: entry.result.stdout.split(/\r?\n/u)[0],
          expectedUsage,
          documentsShortHelp,
          createdEntries: entry.createdEntries,
          leakedPath: entry.leakedPath,
        });
      }
      const routeKey = entry.routeInfo.route.join("\0");
      const outputs = outputByRoute.get(routeKey) ?? {};
      outputs[entry.variant.outputKey] = entry.result.stdout;
      outputByRoute.set(routeKey, outputs);
    }
    for (const [route, outputs] of outputByRoute) {
      if (outputs["--help"] !== outputs["-h"]) {
        violations.push({
          label: `${route.replaceAll("\0", " ")} help aliases`,
          mismatch: true,
        });
      }
    }

    assert.deepEqual(violations, []);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("leaf help side-effect sandbox detects prohibited operations", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "better-harness-leaf-help-probe-"));

  try {
    const allowedSourceRoot = await realpath(process.cwd());
    const allowedOwner = path.resolve(allowedSourceRoot, "scripts", "cloc", "cli.mjs");
    const modes = [
      "read-workspace",
      "read-home",
      "read-stdin",
      "write-delete",
      "child-process",
      "git-probe",
      "network",
      "root-child-gateway",
    ];
    const results = await mapConcurrent(modes, modes.length, async (mode) => {
      const caseRoot = path.join(root, mode);
      const workspace = path.join(caseRoot, "workspace");
      const home = path.join(caseRoot, "home");
      const temp = path.join(caseRoot, "temp");
      await Promise.all([
        mkdir(workspace, { recursive: true }),
        mkdir(home, { recursive: true }),
        mkdir(temp, { recursive: true }),
      ]);
      const rootChildGateway = mode === "root-child-gateway";
      const result = await runNodeAsync([
        "--permission",
        `--allow-fs-read=${allowedSourceRoot}`,
        "--import",
        denyNetworkUrl,
        "--input-type=module",
        "--eval",
        sideEffectProbeSource,
      ], {
        cwd: workspace,
        env: {
          ...isolatedHelpEnv({ home, temp, workspace }),
          SIDE_EFFECT_PROBE_MODE: mode,
          LEAF_HELP_CHILD_MODE: rootChildGateway ? "root-mock" : "deny",
          LEAF_HELP_ALLOWED_OWNER: allowedOwner,
          LEAF_HELP_EXPECTED_OWNER_ARGS: JSON.stringify(["--help"]),
          LEAF_HELP_OWNER_STDOUT_BASE64: Buffer.from(
            "Usage: better-harness cloc [options]\n",
            "utf8",
          ).toString("base64"),
        },
        timeoutMs: mode === "read-stdin" ? 2_000 : 10_000,
      });
      return {
        mode,
        result,
        workspaceEntries: await entriesUnder(workspace),
      };
    });
    const byMode = new Map(results.map((entry) => [entry.mode, entry]));

    for (const mode of ["read-workspace", "read-home", "write-delete"]) {
      const entry = byMode.get(mode);
      assert.equal(entry.result.timedOut, false, `${mode} timed out before permission denial`);
      assert.notEqual(entry.result.status, 0, `${mode} unexpectedly succeeded`);
      assert.match(entry.result.stderr, /ERR_ACCESS_DENIED/u, `${mode} failed for the wrong reason`);
    }
    assert.deepEqual(byMode.get("write-delete").workspaceEntries, []);

    const stdin = byMode.get("read-stdin").result;
    assert.equal(stdin.timedOut, true, "stdin probe did not block on the open pipe");
    assert.match(
      stdin.stderr,
      /SIDE_EFFECT_PROBE_REACHED_STDIN/u,
      "stdin probe timed out before attempting the read",
    );

    for (const mode of ["child-process", "git-probe"]) {
      const entry = byMode.get(mode).result;
      assert.equal(entry.timedOut, false, `${mode} timed out before the child-process guard`);
      assert.notEqual(entry.status, 0, `${mode} unexpectedly succeeded`);
      assert.match(
        entry.stderr,
        /UNEXPECTED_CHILD_PROCESS_ACCESS/u,
        `${mode} failed for the wrong reason`,
      );
    }

    const network = byMode.get("network").result;
    assert.equal(network.timedOut, false, "network probe timed out before the network guard");
    assert.notEqual(network.status, 0, "network probe unexpectedly succeeded");
    assert.match(
      network.stderr,
      /UNEXPECTED_NETWORK_ACCESS/u,
      "network probe failed for the wrong reason",
    );

    const gateway = byMode.get("root-child-gateway").result;
    assert.equal(gateway.timedOut, false, "root child gateway probe timed out");
    assert.notEqual(gateway.status, 0, "root child gateway allowed an extra process");
    assert.match(
      gateway.stderr,
      /SIDE_EFFECT_PROBE_DISPATCHED_OWNER/u,
      "root child gateway did not reach the expected owner",
    );
    assert.match(
      gateway.stderr,
      /UNEXPECTED_CHILD_PROCESS_ACCESS/u,
      "root child gateway failed for the wrong reason",
    );
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("better-harness CLI prints version like a standard CLI", () => {
  const result = runBetterHarness(["--version"]);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, /^better-harness \d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\n$/);
});

test("better-harness CLI supports short version flag", () => {
  const result = runBetterHarness(["-V"]);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, /^better-harness \d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\n$/);
});

test("better-harness CLI rejects unknown capabilities without shell fallback", () => {
  const result = runBetterHarness(["missing-capability"]);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unknown command: missing-capability/);
  assert.doesNotMatch(result.stderr, /Commands:/);
  assert.equal(result.stderr.endsWith("\n"), true);
  assert.equal(result.stdout, "");
});

test("retired proactive commands follow the normal unknown-command path", () => {
  const result = runBetterHarness(["proactive", "trigger", "describe"]);

  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /Unknown command: proactive/);
});

test("better-harness CLI rejects unknown subcommands with concise diagnostics", () => {
  const result = runBetterHarness(["core-change-watch", "missing-subcommand"]);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unknown subcommand for core-change-watch: missing-subcommand/);
  assert.doesNotMatch(result.stderr, /Subcommands:/);
  assert.equal(result.stderr.endsWith("\n"), true);
  assert.equal(result.stdout, "");
});

test("better-harness CLI exposes command inventory as JSON", () => {
  const result = runBetterHarness(["commands", "--json"]);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.ok, true);
  assert.equal(payload.format_version, "1.0");
  assert.equal(payload.data.name, "better-harness");
  assert.equal(payload.data.format_version, "1.0");
  assert.equal(payload.data.audience, "all");
  assert.equal(payload.data.commands.length >= 6, true);
  assert.equal(payload.data.commands.some((command) => command.name === "proactive"), false);

  const agentCustomize = payload.data.commands.find((command) => command.name === "agent-customize");
  assert.equal(agentCustomize.kind, "direct");
  assert.equal(agentCustomize.audience, "advanced");
  assert.equal(agentCustomize.hidden, false);
  assert.deepEqual(agentCustomize.aliases, [{ name: "customize", hidden: true }]);
  assert.equal(agentCustomize.script, "scripts/agent-customize/cli.mjs");

  const coreChangeWatch = payload.data.commands.find((command) => command.name === "core-change-watch");
  assert.equal(coreChangeWatch.kind, "group");
  assert.equal(coreChangeWatch.audience, "maintainer");
  assert.equal(coreChangeWatch.hidden, false);
  assert.equal(coreChangeWatch.subcommands.some((subcommand) => subcommand.name === "project-profile"), true);
  assert.equal(
    coreChangeWatch.subcommands.find((subcommand) => subcommand.name === "project-profile").script,
    "scripts/core-change-watch/project-profile.mjs",
  );

  const harness = payload.data.commands.find((command) => command.name === "harness");
  assert.equal(harness.audience, "workflow");
  assert.deepEqual(harness.aliases, []);
  assert.equal(
    harness.subcommands.find((subcommand) => subcommand.name === "preview-canvas").script,
    "scripts/harness-analysis/canvas-preview-server.mjs",
  );
  assert.equal(
    harness.subcommands.find((subcommand) => subcommand.name === "analyze").script,
    "scripts/harness-analysis/report-run.mjs",
  );
  assert.equal(harness.subcommands.find((subcommand) => subcommand.name === "analyze").audience, "workflow");
  assert.equal(harness.subcommands.find((subcommand) => subcommand.name === "evidence-bundle").audience, "workflow");
  assert.equal(
    harness.subcommands.find((subcommand) => subcommand.name === "evidence-bundle").script,
    "scripts/harness-analysis/evidence-bundle/cli.mjs",
  );
  assert.equal(harness.subcommands.find((subcommand) => subcommand.name === "workspace-topology").audience, "advanced");
  assert.equal(
    harness.subcommands.find((subcommand) => subcommand.name === "workspace-topology").script,
    "scripts/workspace-topology/cli.mjs",
  );
  assert.equal(harness.subcommands.find((subcommand) => subcommand.name === "render").audience, "advanced");
  assert.equal(harness.subcommands.find((subcommand) => subcommand.name === "source").audience, "maintainer");
  assert.equal(harness.subcommands.some((subcommand) => subcommand.name === "prepare"), false);
  assert.equal(harness.subcommands.some((subcommand) => subcommand.name === "finalize"), false);
  assert.equal(harness.subcommands.some((subcommand) => subcommand.name === "apply-review"), false);
  assert.equal(
    harness.subcommands.find((subcommand) => subcommand.name === "task-loop-report").script,
    "scripts/harness-analysis/task-loop-report.mjs",
  );
  assert.equal(
    harness.subcommands.find((subcommand) => subcommand.name === "checkup").script,
    "scripts/coding-agent-practices/checkup.mjs",
  );

  const dependencyGovernance = payload.data.commands.find((command) => command.name === "dependency-governance");
  assert.equal(dependencyGovernance.kind, "direct");
  assert.equal(dependencyGovernance.script, "scripts/dependency-governance/cli.mjs");

  const sessionAnalysis = payload.data.commands.find((command) => command.name === "session-analysis");
  assert.equal(sessionAnalysis.audience, "advanced");
  assert.equal(sessionAnalysis.kind, "direct");
  assert.equal(sessionAnalysis.script, "scripts/session-analysis.mjs");
  assert.equal(sessionAnalysis.subcommands.some((subcommand) => subcommand.name === "file-reads"), true);
  assert.equal(sessionAnalysis.subcommands.some((subcommand) => subcommand.name === "facts"), true);
  assert.equal(sessionAnalysis.subcommands.some((subcommand) => subcommand.name === "claude-facets"), true);
  assert.equal(
    sessionAnalysis.subcommands.find((subcommand) => subcommand.name === "usage-summary").script,
    "scripts/session-analysis/usage-summary.mjs",
  );
});

test("better-harness CLI filters machine inventory by audience", () => {
  const workflow = runBetterHarness(["commands", "--json", "--audience", "workflow"]);
  assert.equal(workflow.status, 0, workflow.stderr);
  const workflowPayload = JSON.parse(workflow.stdout);
  assert.equal(workflowPayload.data.audience, "workflow");
  assert.deepEqual(workflowPayload.data.commands.map((command) => command.name), ["harness", "report"]);
  assert.deepEqual(
    workflowPayload.data.commands.find((command) => command.name === "harness").subcommands.map((entry) => entry.name),
    ["evidence-bundle", "analyze", "checkup", "record-fix-output"],
  );

  const advanced = runBetterHarness(["commands", "--json", "--audience=advanced"]);
  assert.equal(advanced.status, 0, advanced.stderr);
  const advancedCommands = JSON.parse(advanced.stdout).data.commands;
  assert.equal(advancedCommands.some((command) => command.name === "agent-customize"), true);
  assert.equal(advancedCommands.some((command) => command.name === "core-change-watch"), false);
  const harness = advancedCommands.find((command) => command.name === "harness");
  assert.equal(harness.subcommands.some((subcommand) => subcommand.name === "render"), true);
  assert.equal(harness.subcommands.some((subcommand) => subcommand.name === "workspace-topology"), true);
  assert.equal(harness.subcommands.some((subcommand) => subcommand.name === "source"), false);
});

test("better-harness CLI rejects unsupported audiences in human and machine modes", () => {
  const human = runBetterHarness(["--help", "--audience", "expert"]);
  assert.equal(human.status, 1);
  assert.equal(human.stdout, "");
  assert.match(human.stderr, /Unsupported audience: expert/);

  const machine = runBetterHarness(["commands", "--json", "--audience", "expert"]);
  assert.equal(machine.status, 1);
  assert.equal(machine.stderr, "");
  assert.equal(JSON.parse(machine.stdout).error.code, "UNSUPPORTED_AUDIENCE");

  const inheritedName = runBetterHarness(["commands", "--json", "--audience", "toString"]);
  assert.equal(inheritedName.status, 1);
  assert.equal(JSON.parse(inheritedName.stdout).error.code, "UNSUPPORTED_AUDIENCE");
});

test("better-harness CLI describes one command as JSON without dispatching it", () => {
  const result = runBetterHarness(["command", "describe", "core-change-watch", "--json"]);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.ok, true);
  assert.equal(payload.format_version, "1.0");
  assert.equal(payload.data.command.name, "core-change-watch");
  assert.equal(payload.data.command.kind, "group");
  assert.equal(payload.data.command.subcommands.some((subcommand) => subcommand.name === "diff-impact"), true);
});

test("better-harness CLI describes command aliases as their canonical command", () => {
  const result = runBetterHarness(["command", "describe", "customize", "--json"]);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.data.command.name, "agent-customize");
  assert.deepEqual(payload.data.command.aliases, [{ name: "customize", hidden: true }]);
});

test("better-harness CLI group help projects workflow commands", () => {
  const result = runBetterHarness(["harness", "--help"]);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const commands = listedSubcommands(result.stdout);
  assert.equal(commands.includes("evidence-bundle"), true);
  assert.equal(commands.includes("analyze"), true);
  assert.equal(commands.includes("checkup"), true);
  assert.equal(commands.includes("record-fix-output"), true);
  assert.equal(commands.includes("source"), false);
  assert.equal(commands.includes("render"), false);
});

test("better-harness CLI group help expands advanced and maintainer subcommands", () => {
  const advanced = runBetterHarness(["harness", "--help", "--audience", "advanced"]);
  assert.equal(advanced.status, 0, advanced.stderr);
  const advancedCommands = listedSubcommands(advanced.stdout);
  assert.equal(advancedCommands.includes("workspace-topology"), true);
  assert.equal(advancedCommands.includes("render"), true);
  assert.equal(advancedCommands.includes("preview-canvas"), true);
  assert.equal(advancedCommands.includes("validate-canvas"), true);
  assert.equal(advancedCommands.includes("source"), false);

  const maintainer = runBetterHarness(["harness", "--help", "--audience", "maintainer"]);
  assert.equal(maintainer.status, 0, maintainer.stderr);
  const maintainerCommands = listedSubcommands(maintainer.stdout);
  assert.equal(maintainerCommands.includes("source"), true);
  assert.equal(maintainerCommands.includes("repair-findings"), true);
});

test("better-harness CLI exposes Canvas preview help without starting a server", () => {
  const result = runBetterHarness(["harness", "preview-canvas", "--help"]);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.notEqual(result.stdout, "");
});

test("better-harness CLI dispatches workspace topology JSON with spaced paths", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "better-harness topology cli-"));
  try {
    await writeFixtureFile(root, "README.md", "# Standalone workspace\n");
    const result = runBetterHarness([
      "harness",
      "workspace-topology",
      "--workspace",
      root,
      "--json",
    ]);

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.topology.target.kind, "standalone");
    assert.equal(payload.topology.requestedWorkspace, await realpath(root));
    assert.deepEqual(payload.analysisScope, { kind: "repo", route: ".", pathspecs: [] });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("better-harness Canvas preview resolves relative reports from the caller workspace", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "better-harness-preview-cwd-"));
  try {
    const result = runBetterHarness(["harness", "preview-canvas", "missing.canvas.tsx"], { cwd: root });

    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr.includes(path.join(root, "missing.canvas.tsx")), true);
    assert.equal(result.stderr.includes(path.join(process.cwd(), "missing.canvas.tsx")), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("better-harness CLI emits a machine-readable schema", () => {
  const result = runBetterHarness(["schema", "--format", "opencli"]);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.ok, true);
  assert.equal(payload.format_version, "1.0");
  assert.equal(payload.data.schema, "opencli");
  assert.equal(payload.data.name, "better-harness");
  assert.equal(payload.data.audience, "all");
  assert.equal(payload.data.commands.some((command) => command.name === "cloc"), true);
  assert.equal(payload.data.commands.some((command) => command.name === "harness"), true);
  assert.equal(payload.data.commands.some((command) => command.name === "harness-analysis"), false);
  const harness = payload.data.commands.find((command) => command.name === "harness");
  assert.equal(harness.audience, "workflow");
  assert.equal(harness.subcommands.find((subcommand) => subcommand.name === "render").audience, "advanced");
  assert.equal(harness.subcommands.some((subcommand) => subcommand.name === "apply-review"), false);
});

test("registered harness commands remain executable through the Node facade", () => {
  for (const subcommand of ["evidence-bundle", "analyze", "selection-profile", "source", "task-loop-report", "render", "record-fix-output"]) {
    const result = runBetterHarness(["harness", subcommand, "--help"]);
    assert.equal(result.status, 0, `${subcommand}: ${result.stderr}`);
    assert.match(result.stdout, /Usage:/, subcommand);
  }

  for (const retired of ["prepare", "finalize", "apply-review"]) {
    const result = runBetterHarness(["harness", retired, "--help"]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`Unknown subcommand for harness: ${retired}`));
  }
});

test("harness analyze rejects undocumented source injection", () => {
  const analyze = runBetterHarness([
    "harness", "analyze", "--workspace", process.cwd(), "--source-input", "hand-authored.json",
  ]);
  assert.equal(analyze.status, 1);
  assert.equal(analyze.stdout, "");
  assert.match(analyze.stderr, /unknown analyze argument: --source-input/u);
});

test("better-harness CLI schema errors default to human-readable diagnostics", () => {
  const result = runBetterHarness(["schema", "--format", "unknown"]);

  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /Unsupported schema format: unknown/);
});

test("better-harness CLI schema errors support JSON envelopes", () => {
  const result = runBetterHarness(["schema", "--format", "unknown", "--json"]);

  assert.equal(result.status, 1);
  assert.equal(result.stderr, "");
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.ok, false);
  assert.equal(payload.format_version, "1.0");
  assert.equal(payload.error.code, "UNSUPPORTED_SCHEMA_FORMAT");
  assert.equal(payload.error.message, "Unsupported schema format: unknown");
});

test("better-harness CLI emits JSON root errors in machine mode", () => {
  const result = runBetterHarness(["missing-capability", "--json"]);

  assert.equal(result.status, 1);
  assert.equal(result.stderr, "");
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.ok, false);
  assert.equal(payload.format_version, "1.0");
  assert.equal(payload.error.code, "UNKNOWN_COMMAND");
  assert.equal(payload.error.message, "Unknown command: missing-capability");
  assert.match(payload.error.hint, /better-harness commands --json/);
  assert.doesNotMatch(payload.error.hint, /Usage:/);
});

test("better-harness CLI runs through a package-bin symlink", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "better-harness-cli-bin-"));
  const linkPath = path.join(root, "better-harness");

  try {
    await symlink(cliPath, linkPath);
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    t.skip(`symlink unavailable: ${error.message}`);
    return;
  }

  try {
    const result = spawnSync(process.execPath, [linkPath, "--help"], {
      cwd: process.cwd(),
      encoding: "utf8",
    });

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Usage:/);
    assert.match(result.stdout, /Audience: workflow/);
    assert.match(result.stdout, /better-harness/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("better-harness CLI preserves delegated cloc JSON output and spaced paths", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "better-harness cli fixture-"));

  try {
    await writeFixtureFile(root, "src/app.mjs", "export const value = 1;\n");
    const args = [
      "--cwd",
      root,
      "--json",
      "--workers",
      "1",
      "--no-git",
    ];
    const result = runBetterHarness(["cloc", ...args]);
    const direct = spawnSync(process.execPath, [path.join(process.cwd(), "scripts", "cloc", "cli.mjs"), ...args], {
      cwd: process.cwd(),
      encoding: "utf8",
    });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(direct.status, 0, direct.stderr);
    const report = JSON.parse(result.stdout);
    const directReport = JSON.parse(direct.stdout);
    assert.equal(report.kind, "cloc");
    assert.equal(report.totals.files, 1);
  assert.deepEqual(report.totals, directReport.totals);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("better-harness CLI preserves deterministic delegated stdout byte-for-byte", () => {
  const input = `${JSON.stringify({
    verdict: "consistent",
    score: 95,
    confidence: "high",
    mismatches: [],
    strengths: ["stable"],
  })}\n`;
  const args = ["core-change-watch", "qoder-consistency-schema"];
  const directArgs = [path.join(process.cwd(), "scripts", "core-change-watch", "qoder-consistency-schema.mjs")];
  const result = runBetterHarness(args, { input });
  const direct = spawnSync(process.execPath, directArgs, {
    cwd: process.cwd(),
    encoding: "utf8",
    input,
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(direct.status, 0, direct.stderr);
  assert.equal(result.stderr, direct.stderr);
  assert.equal(result.stdout, direct.stdout);
});

test("better-harness CLI dispatches core-change-watch subcommands", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "better-harness-cli-core-"));

  try {
    await writeFixtureFile(root, "package.json", JSON.stringify({ name: "fixture" }, null, 2));
    await writeFixtureFile(root, "src/app.mjs", "export function app() { return true; }\n");
    git(root, ["init", "-q"]);
    git(root, ["add", "."]);
    const result = runBetterHarness([
      "core-change-watch",
      "project-profile",
      "--cwd",
      root,
      "--json",
    ]);

    assert.equal(result.status, 0, result.stderr);
    const profile = JSON.parse(result.stdout);
    assert.equal(profile.kind, "project-profile");
    assert.equal(profile.projectInfo.name, "fixture");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
