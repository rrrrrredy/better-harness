const HELP_BY_COMMAND = {
  "change-drift": `Usage: better-harness core-change-watch change-drift [options]

Compare the current change with repository companion-evidence expectations.

Options:
  --cwd <path>               Repository or package target
  --package-rel-path <path>  Package route below the Git root
  --base-ref <ref>           Diff base (default: HEAD)
  --ignore <patterns>        Comma-separated ignored paths
  --output <path>            Write the JSON result to a file
  --quiet                    Suppress stdout
  -h, --help                 Show this help
`,
  "core-candidates": `Usage: better-harness core-change-watch core-candidates [options]

Rank likely core files from static and bounded history evidence.

Options:
  --cwd <path>               Repository or package target
  --package-rel-path <path>  Package route below the Git root
  --languages <list>         Comma-separated source languages
  --max-commits <n>          Maximum commits to inspect
  --max-candidates <n>       Maximum candidates to emit
  --ignore <patterns>        Comma-separated ignored paths
  --output <path>            Write the JSON result to a file
  --quiet                    Suppress stdout
  -h, --help                 Show this help
`,
  "diff-impact": `Usage: better-harness core-change-watch diff-impact [options]

Estimate the impact of the current diff against core and companion paths.

Options:
  --cwd <path>               Repository or package target
  --package-rel-path <path>  Package route below the Git root
  --languages <list>         Comma-separated source languages
  --base-ref <ref>           Diff base (default: HEAD)
  --max-commits <n>          Maximum commits to inspect
  --ignore <patterns>        Comma-separated ignored paths
  --output <path>            Write the JSON result to a file
  --quiet                    Suppress stdout
  -h, --help                 Show this help
`,
  "evidence-pack": `Usage: better-harness core-change-watch evidence-pack [options]

Build the combined project, history, core-path, diff, and drift evidence pack.

Options:
  --cwd <path>                    Repository or package target
  --package-rel-path <path>       Package route below the Git root
  --languages <list>              Comma-separated source languages
  --base-ref <ref>                Diff base (default: HEAD)
  --max-commits <n>               Maximum commits to inspect
  --max-candidates <n>            Maximum core candidates
  --max-recommended-reads <n>     Maximum recommended reads
  --max-follow-up-actions <n>     Maximum follow-up actions
  --history-windows <days>        Comma-separated history windows
  --ignore <patterns>             Comma-separated ignored paths
  --no-history                    Skip the Git history scan
  --measure-source-lines          Measure source-line density
  --output <path>                 Write the JSON result to a file
  --quiet                         Suppress stdout
  -h, --help                      Show this help
`,
  "git-history-profile": `Usage: better-harness core-change-watch git-history-profile [options]

Summarize bounded file, path, co-change, and history-window activity.

Options:
  --cwd <path>               Repository or package target
  --package-rel-path <path>  Package route below the Git root
  --languages <list>         Comma-separated source languages
  --max-commits <n>          Maximum commits to inspect
  --max-hot-files <n>        Maximum hot files to emit
  --max-hot-paths <n>        Maximum hot paths to emit
  --history-windows <days>   Comma-separated history windows
  --ignore <patterns>        Comma-separated ignored paths
  --output <path>            Write the JSON result to a file
  --quiet                    Suppress stdout
  -h, --help                 Show this help
`,
  "project-profile": `Usage: better-harness core-change-watch project-profile [options]

Build the static project, language, framework, source-root, and entry profile.

Options:
  --cwd <path>               Repository or package target
  --package-rel-path <path>  Package route below the Git root
  --languages <list>         Comma-separated source languages
  --ignore <patterns>        Comma-separated ignored paths
  --measure-source-lines     Measure source-line density
  --output <path>            Write the JSON result to a file
  --quiet                    Suppress stdout
  -h, --help                 Show this help
`,
  "qoder-consistency-schema": `Usage: better-harness core-change-watch qoder-consistency-schema [options]

Normalize a Qoder consistency response into the maintained JSON schema.

Options:
  --input <path>   Read input from a file instead of stdin
  --output <path>  Write the normalized JSON result to a file
  --quiet          Suppress stdout
  -h, --help       Show this help
`,
};

export function printCoreChangeWatchHelp(command, argv, stdout = process.stdout) {
  if (!argv.includes("--help") && !argv.includes("-h")) {
    return false;
  }
  const help = HELP_BY_COMMAND[command];
  if (!help) {
    throw new Error(`No help is registered for core-change-watch ${command}`);
  }
  stdout.write(help);
  return true;
}
