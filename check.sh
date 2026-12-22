#!/usr/bin/env bash
# The gate before every commit; docs/typescript.md ("Gate") says what it checks. Run it on its own and read its exit
# status. Checks the code does not meet yet are added when it does.
set -euo pipefail
cd "$(dirname "$0")"
bin=node_modules/.bin

node_test_globs=('packages/hadley/**/tests/*.test.ts' 'scripts/tests/*.test.ts')

# Test files follow the Node globs above, e2e/*.spec.ts for Playwright, services/forms/tests/*.test.ts for the forms
# contract suite, or *_test.go at either Go service root.
find . \( -name node_modules -o -name .git \) -prune -o -type f -print0 |
  node --input-type=module -e '
    import { globSync, readFileSync } from "node:fs";
    import { posix, sep } from "node:path";

    const allowed = new Set();
    for (const glob of process.argv.slice(1)) {
      const suffix = posix.basename(glob).slice(1);
      for (const path of globSync(glob, { exclude: ["**/node_modules", "**/.git"] })) {
        if (path.endsWith(suffix)) allowed.add(path.split(sep).join("/"));
      }
    }

    for (const path of readFileSync(0, "utf8").split("\0")) {
      if (/[._](test|spec)\./i.test(posix.basename(path)) && !allowed.has(path.slice(2))) {
        console.error("check.sh: test file outside the naming convention:", JSON.stringify(path));
        process.exitCode = 1;
      }
    }
  ' "${node_test_globs[@]}" 'e2e/*.spec.ts' 'services/forms/tests/*.test.ts' 'services/{forms,launcher}/*_test.go'

# mise reads the pins from mise.toml. Without mise (an isolated runner without network) the gate uses tools on PATH:
# gitleaks if it is the version mise.toml pins, govulncheck if GOVULNDB names a local copy of the vulnerability
# database; otherwise it says which it leaves out.
if command -v mise >/dev/null; then has_mise=1; else has_mise=; fi
with_go() {
  if [[ -n "$has_mise" ]]; then mise exec go -- "$@"; else command "$@"; fi
}

"$bin/oxfmt" --check

# No secret in the history or in what is staged; .gitleaks.toml holds its exceptions.
gitleaks_pin=$(sed -En 's/^gitleaks = "([0-9]+\.[0-9]+\.[0-9]+)"$/\1/p' mise.toml)
if [[ -n "$has_mise" ]]; then
  gitleaks() { mise exec -- gitleaks "$@" --redact --no-banner --log-level warn; }
elif [[ -n "$gitleaks_pin" && "$(command gitleaks version 2>/dev/null)" == "$gitleaks_pin" ]]; then
  gitleaks() { command gitleaks "$@" --redact --no-banner --log-level warn; }
fi
if declare -F gitleaks >/dev/null; then
  gitleaks git .
  gitleaks git . --pre-commit --staged
else
  echo "check.sh: gitleaks is left out: no mise, and no gitleaks $gitleaks_pin on the PATH"
fi

"$bin/tsc" --noEmit -p .
# The editor's browser code, with the DOM's types instead of Bun's (addons/editor/browser-files.ts).
"$bin/tsc" --noEmit -p packages/hadley/addons/editor/browser

# oxlint finds tsgolint only in the project's own node_modules (ADR 0003).
"$bin/oxlint" --type-aware --deny-warnings

bun scripts/check-width.ts

bun scripts/check-html.ts

# Needs Go through mise, as the comments service will (docs/typescript.md, "Regular expressions").
bun scripts/check-regex.ts

bun scripts/check-writes.ts

# Reads the templates of the themes, and of the sites in sites/ where there are any; never builds them.
bun scripts/check-templates.ts

# The starters' content and the documentation: Lima front matter, canonical Markanto (oxfmt leaves them alone,
# .oxfmtrc.json).
bun scripts/check-content.ts

# The documentation's relative links and anchors, which hadley.sh keeps as GitHub has them.
bun scripts/check-links.ts

# docs/facts.lima, which hadley.sh reads its versions from.
bun scripts/facts.ts --check

# What .github/workflows/release.yml guarantees, with check.yml where it takes the programs from it; it runs the
# workflows' scripts that decide, on Linux with bash and jq.
bun scripts/check-release.ts

# Catches files that tests leave in TMPDIR; a test that writes elsewhere is outside this check.
test_tmp=$(mktemp -d)
trap 'rm -rf "$test_tmp"' EXIT
# The first build of a test file takes up to 5 s on a CI runner with Windows, the default limit of a test.
TMPDIR="$test_tmp" bun run test --timeout 30000
# The same tests on Node.js (ADR 0002).
TMPDIR="$test_tmp" node --test "${node_test_globs[@]}"

# The comments service (docs/go.md, "Gate"); its contract tests run against the binary built
# here, which lies outside TMPDIR. govulncheck reads the vulnerability database from the network.
go_bin=$(mktemp -d)
forms_program=hadley-forms
if [[ "$OSTYPE" == msys || "$OSTYPE" == cygwin ]]; then forms_program=hadley-forms.exe; fi
trap 'rm -rf "$test_tmp" "$go_bin"' EXIT
(
  cd services/forms
  go() { with_go go "$@"; }
  unformatted=$(with_go gofmt -l .)
  if [[ -n "$unformatted" ]]; then
    printf 'gofmt would change: %s\n' "$unformatted" >&2
    exit 1
  fi
  fixes=$(go fix -diff ./...)
  if [[ -n "$fixes" ]]; then
    printf 'go fix would change:\n%s\n' "$fixes" >&2
    exit 1
  fi
  go vet ./...
  go tool -modfile=tools.mod staticcheck ./...
  TMPDIR="$test_tmp" go test -race -count=1 ./...
  if [[ -n "$has_mise" ]]; then
    go tool -modfile=tools.mod govulncheck ./...
  elif [[ -n "${GOVULNDB:-}" ]]; then
    go tool -modfile=tools.mod govulncheck -db "$GOVULNDB" ./...
  else
    echo 'check.sh: govulncheck is left out: no mise, and no GOVULNDB'
  fi
  go build -o "$go_bin/$forms_program" ./cmd/hadley-forms
)
FORMS_SERVICE="$go_bin/$forms_program" TMPDIR="$test_tmp" bun test services/forms/tests/

# The program of a release (docs/adr/0005-release-program.md): the rules of the comments service, with its tools; it
# has no dependencies for govulncheck to look at. A release runs on what it installs with, so shellcheck reads that too.
(
  cd services/launcher
  go() { with_go go "$@"; }
  unformatted=$(with_go gofmt -l .)
  if [[ -n "$unformatted" ]]; then
    printf 'gofmt would change: %s\n' "$unformatted" >&2
    exit 1
  fi
  fixes=$(go fix -diff ./...)
  if [[ -n "$fixes" ]]; then
    printf 'go fix would change:\n%s\n' "$fixes" >&2
    exit 1
  fi
  go vet ./...
  go tool -modfile=../forms/tools.mod staticcheck ./...
  # a part of it is Windows only, and any system can read that; the tool itself is built for this one
  GOOS=windows go vet ./...
  staticcheck=$(go tool -n -modfile=../forms/tools.mod staticcheck)
  GOOS=windows with_go "$staticcheck" ./...
  TMPDIR="$test_tmp" go test -race -count=1 ./...
)
# install.sh does not run on Windows.
if [[ "$OSTYPE" != msys && "$OSTYPE" != cygwin ]]; then
  if [[ -n "$has_mise" ]]; then mise exec -- shellcheck install/install.sh; else shellcheck install/install.sh; fi
fi

leftover=$(find "$test_tmp" -mindepth 1 -print -quit)
if [[ -n "$leftover" ]]; then
  printf 'the tests left files in TMPDIR: %s\n' "$leftover" >&2
  exit 1
fi
