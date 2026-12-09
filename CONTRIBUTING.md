# Contributing

Thank you for helping. hadley is meant to stay small enough to be understood as a whole; [AGENTS.md](AGENTS.md) says
what that asks of every change, from people and from agents alike. Everyone taking part follows the
[code of conduct](CODE_OF_CONDUCT.md); a vulnerability is reported as [SECURITY.md](SECURITY.md) says, not in an issue.

## Before you start

An issue first, for anything larger than a fix: it saves work on a change that would not fit. A change of behaviour
starts in the documentation of the part it changes (`docs/`); the documentation says what, not why.

## Set up

Clone the repository and run these commands from its root with [mise](https://mise.jdx.dev) installed.

```sh
mise install
mise exec -- bun install --frozen-lockfile
mise exec -- ./check.sh
```

With mise activated in your shell (`mise activate`), you can omit the `mise exec --` prefix.

[`mise.toml`](mise.toml) pins the tools for local development and CI. Its Go pin follows `services/forms/go.mod`.
hadley requires Node.js 24.18.0 or later. The gate also needs `exiftool`, the Noto fonts for og images, on Linux `jq`,
and the network for `govulncheck`. `packages/hadley` is the package, `services/forms` the comments service in Go, and
`scripts` the tools of the repository.

## The gate

`./check.sh` passes before every commit and checks formatting, types, lint, line width, the HTML and regex rules,
the release workflow, the tests under Bun and Node.js, the comments service, and that the history and staged changes
hold no secret ([docs/typescript.md](docs/typescript.md), "Gate"). Run it on its own and read its exit status.

A change that can change what a site's build writes is checked against the current `main` with
`bun scripts/compare-builds.ts --ref <a checkout of main> --sites <a folder of sites>`, which builds both on copies and
compares every file. A difference that is meant is named in the commit message.

## Code and commits

- TypeScript as [docs/typescript.md](docs/typescript.md) says, Go as [docs/go.md](docs/go.md) says.
- Everything in the repository is English: code, comments, documentation, commits.
- A commit says what it changes in its first line, and why in its body where that is not plain.
- External programs run with argument arrays, never through a shell, and with a timeout.

## Releasing

A release comes from a tag; `.github/workflows/release.yml` says what happens then. It needs, once, the environment
`release` on GitHub with its reviewer, and on npm a trusted publisher for that workflow and environment. It may stage a
version, not publish one: only a maintainer's 2FA does that.

1. Set the version in `packages/hadley/package.json`, `README.md` and `docs/comments.md` (a test checks they agree), run
   `bun scripts/facts.ts`, and turn `[Unreleased]` in `CHANGELOG.md` into the version with its date.
2. Push `main` and wait for `check`.
3. Tag the commit `v<version>` and push the tag.
4. When the run waits, approve it for the environment `release`. That publishes to GitHub and stages the package on npm.
5. Approve the staged package with 2FA, on npmjs.com or with `npm stage list @mkorun/hadley` and
   `npm stage approve <id>`.
6. A prerelease goes to npm under `next` alone: `npm dist-tag add @mkorun/hadley@<version> latest`, while there is no
   release to keep `latest`.
7. On hadley.sh, take `install.sh` from the GitHub release and move the documentation to the commit of the tag (its
   `DEPLOYING.md`). `curl -fsSL https://hadley.sh/install.sh | sh` serves the release only from then on.
8. Check it from outside: a fresh install with `install.sh`, `gh attestation verify <file> --repo mkorun/hadley`, and
   `npm view @mkorun/hadley@<version> dist.attestations` for the provenance on npm.

## Pull requests

A pull request does one thing, with its tests and its documentation, and passes the gate. Contributions are under the
project's [ISC license](LICENSE).
