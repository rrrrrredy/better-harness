#!/usr/bin/env node

import { analyzeCloc } from "./analyze.mjs";

const HELP = `Usage: better-harness cloc [path ...] [options]

Count code, comments, and blank lines in a repository or selected paths.

Options:
  --cwd <path>       Repository root (default: current directory)
  --workers <n>      Worker count
  --no-git           Discover files without Git
  --tracked-only     Count only tracked files
  --markdown-code    Include Markdown code blocks
  --files            Include counted file details
  --json             Emit JSON
  -h, --help         Show this help
`;

function parseArgs(argv = process.argv.slice(2)) {
  const args = { _: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith("--")) {
      args._.push(arg);
      continue;
    }
    const body = arg.slice(2);
    const equalIndex = body.indexOf("=");
    if (equalIndex !== -1) {
      args[body.slice(0, equalIndex)] = body.slice(equalIndex + 1);
      continue;
    }
    const next = argv[index + 1];
    if (next && !next.startsWith("--")) {
      args[body] = next;
      index += 1;
    } else {
      args[body] = true;
    }
  }
  return args;
}

function pad(value, width) {
  return String(value).padStart(width, " ");
}

function printTextReport(report) {
  const rows = report.languages;
  const languageWidth = Math.max(8, ...rows.map((row) => row.language.length), "SUM".length);
  process.stdout.write([
    `${"Language".padEnd(languageWidth)} ${pad("Files", 7)} ${pad("Blank", 8)} ${pad("Comment", 8)} ${pad("Code", 8)}`,
    `${"-".repeat(languageWidth)} ${"-".repeat(7)} ${"-".repeat(8)} ${"-".repeat(8)} ${"-".repeat(8)}`,
    ...rows.map((row) => `${row.language.padEnd(languageWidth)} ${pad(row.files, 7)} ${pad(row.blank, 8)} ${pad(row.comment, 8)} ${pad(row.code, 8)}`),
    `${"-".repeat(languageWidth)} ${"-".repeat(7)} ${"-".repeat(8)} ${"-".repeat(8)} ${"-".repeat(8)}`,
    `${"SUM".padEnd(languageWidth)} ${pad(report.totals.files, 7)} ${pad(report.totals.blank, 8)} ${pad(report.totals.comment, 8)} ${pad(report.totals.code, 8)}`,
    "",
    `files: ${report.fileList.counted}/${report.fileList.candidates} (${report.fileList.strategy}), workers: ${report.workers}, elapsed: ${report.elapsedMs}ms`,
  ].join("\n"));
}

export async function main(argv = process.argv.slice(2)) {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(HELP);
    return;
  }
  const args = parseArgs(argv);
  const report = await analyzeCloc({
    cwd: args.cwd,
    paths: args._,
    workers: args.workers,
    useGit: !args["no-git"],
    trackedOnly: Boolean(args["tracked-only"]),
    markdownCode: Boolean(args["markdown-code"]),
    includeFiles: Boolean(args.files),
  });

  if (args.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }
  printTextReport(report);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll("\\", "/"))) {
  main().catch((error) => {
    process.stderr.write(`cloc failed: ${error.stack ?? error.message}\n`);
    process.exitCode = 1;
  });
}
