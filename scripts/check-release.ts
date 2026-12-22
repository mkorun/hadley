#!/usr/bin/env bun
/**
 * Holds what .github/workflows/release.yml guarantees (its head says why), so that a change which takes a guard out
 * stops at the gate. The workflow is read with Bun's YAML parser.
 *
 *   bun scripts/check-release.ts
 *
 * What the workflow says:
 * - permissions: the workflow grants none by default, and each job has exactly the permissions and the environment of
 *   JOBS. So npm alone asks for an OIDC token inside the environment release, and attest runs outside it.
 * - order: each job needs the jobs NEEDS names, and a publishing job waits, through `needs`, for every job before it.
 * - artifacts: each job downloads exactly the artifacts of DOWNLOADS, each by the ID a job hands on, never by a name,
 *   and right after a step that checks that ID; each job of HANDED_ON hands on the ID its step checked, which that step
 *   takes from its upload.
 * - checksums: github runs `sha256sum --check --strict SHA256SUMS` before `gh release create`.
 * - pins: every action outside the repository is at a full commit SHA, with its version in a comment.
 *
 * What its scripts that decide do, each run with bash as the runner runs it, in a directory of its own:
 * - the version job's script takes the versions of VERSIONS that are releases, with the right `prerelease`, and
 *   refuses the others;
 * - the scripts that check an artifact ID, of the steps of HANDED_ON and of the step before each download, take an ID
 *   of digits, which the former hand on, and refuse any other (ARTIFACT_IDS).
 *
 * The jobs run on Linux, so there the scripts must run. On macOS and Windows a script that cannot run as it does on
 * Linux (no bash, or a jq that ends its lines otherwise) is left out, and the check says so.
 *
 * Exit status: 0 everything holds, 1 something does not, 2 the workflow could not be read or, on Linux, a script
 * could not be run.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

export const FILE = '.github/workflows/release.yml'

/** A step and a job as the rules read them; what the rules only compare stays as the parser gave it. */
type Step = {
  id: string | undefined
  uses: string | undefined
  run: string | undefined
  with: Record<string, unknown>
  env: Record<string, unknown>
}
type Job = {
  needs: string[]
  permissions: unknown
  environment: unknown
  outputs: Record<string, unknown>
  uses: string | undefined
  steps: Step[]
}
export type Workflow = { permissions: unknown; jobs: Record<string, Job> }

/** What each job may do: its permissions, and the environment it waits in for the human's approval, if it has one. */
const JOBS: Record<string, { permissions: Record<string, string>; environment?: string }> = {
  version: { permissions: { contents: 'read' } },
  check: { permissions: { contents: 'read' } },
  build: { permissions: { contents: 'read' } },
  attest: { permissions: { 'id-token': 'write', attestations: 'write' } },
  github: { permissions: { contents: 'write' }, environment: 'release' },
  npm: { permissions: { contents: 'read', 'id-token': 'write' }, environment: 'release' },
}

/** The jobs a job needs itself, not only through another job. */
const NEEDS: Record<string, string[]> = { attest: ['check', 'build'], github: ['attest'], npm: ['attest'] }

const CHECKSUMS = 'sha256sum --check --strict SHA256SUMS'
const RELEASE = 'gh release create'

/** An action outside the repository as a line `uses:` must have it: a full commit SHA, its version in a comment. */
const PINNED = /^[\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/

/**
 * The artifacts each job downloads, in their order: each by the ID the job that uploaded it hands on, here or in the
 * job binaries of check.yml, which this workflow calls as its job check.
 */
const DOWNLOADS: Record<string, string[]> = {
  attest: ['${{ needs.build.outputs.forms-id }}', '${{ needs.check.outputs.binaries-id }}'],
  github: ['${{ needs.attest.outputs.artifact-id }}'],
  npm: ['${{ needs.build.outputs.package-id }}'],
}

/** The IDs the jobs of this workflow hand on: the output, the step that checks the ID, and the upload it comes from. */
const HANDED_ON = [
  { job: 'build', output: 'forms-id', step: 'forms-artifact', upload: 'upload-forms' },
  { job: 'build', output: 'package-id', step: 'package-artifact', upload: 'upload-package' },
  { job: 'attest', output: 'artifact-id', step: 'artifact', upload: 'upload' },
]

/**
 * A version of packages/hadley/package.json and the tag of the release, v<version> where none is given; `prerelease`
 * only where the two are a release.
 */
const VERSIONS: { version: unknown; tag?: string; prerelease?: boolean }[] = [
  { version: '1.0.0', prerelease: false },
  { version: '0.10.1', prerelease: false },
  { version: '1.0.0-rc.1', prerelease: true },
  { version: '1.0.0+build-1' },
  { version: '01.0.0' },
  { version: '1.0.0-01' },
  { version: '1234567890123456.0.0' }, // 16 digits
  { version: 'v1.0.0' },
  { version: 1 }, // a JSON number
  { version: '1.0.0', tag: 'v1.0.1' },
]

/**
 * What a step may be given for the ID of an artifact; `one` where it is one ID, which a step of HANDED_ON hands on and
 * the step before a download lets pass.
 */
const ARTIFACT_IDS: { id: string; one?: true }[] = [
  { id: '1234567890', one: true },
  { id: '' },
  { id: '12a' },
  { id: '1,2' }, // two IDs, as the download takes them
  { id: '1\n2' },
]

const show = (value: unknown): string => JSON.stringify(value) ?? 'absent'

/**
 * The workflow of `text`, read with Bun's YAML parser. A part the rules read that is not of its kind stops the check.
 */
export function readWorkflow(text: string): Workflow {
  const mapping = (value: unknown, name: string): Record<string, unknown> => {
    if (value === undefined) return {}
    if (typeof value !== 'object' || value === null || Array.isArray(value))
      throw new Error(`${FILE}: ${name} is not a mapping`)
    return value as Record<string, unknown>
  }
  const string = (value: unknown, name: string): string | undefined => {
    if (value !== undefined && typeof value !== 'string') throw new Error(`${FILE}: ${name} is not a string`)
    return value
  }
  const workflow = mapping(Bun.YAML.parse(text), 'the workflow')
  const jobs: Record<string, Job> = {}
  for (const [name, value] of Object.entries(mapping(workflow.jobs, 'jobs'))) {
    const job = mapping(value, `job ${name}`)
    const steps = job.steps ?? []
    if (!Array.isArray(steps)) throw new Error(`${FILE}: job ${name}: steps is not a list`)
    jobs[name] = {
      needs: [job.needs ?? []].flat().map((needed) => string(needed, `job ${name}: one of its needs`)!),
      permissions: job.permissions,
      environment: job.environment,
      outputs: mapping(job.outputs, `job ${name}: outputs`),
      uses: string(job.uses, `job ${name}: uses`),
      steps: steps.map((entry: unknown, index) => {
        const step = mapping(entry, `job ${name}: step ${index + 1}`)
        return {
          id: string(step.id, `job ${name}: the id of step ${index + 1}`),
          uses: string(step.uses, `job ${name}: uses of step ${index + 1}`),
          run: string(step.run, `job ${name}: run of step ${index + 1}`),
          with: mapping(step.with, `job ${name}: with of step ${index + 1}`),
          env: mapping(step.env, `job ${name}: env of step ${index + 1}`),
        }
      }),
    }
  }
  return { permissions: workflow.permissions, jobs }
}

/** What `workflow`, whose text is `text`, no longer says; each problem names the job and the rule. */
export function workflowProblems(workflow: Workflow, text: string): string[] {
  const missing = Object.keys(JOBS).filter((name) => !Object.hasOwn(workflow.jobs, name))
  if (missing.length > 0) return missing.map((name) => `job ${name}: the workflow has no such job`)
  return [
    ...permissionProblems(workflow),
    ...orderProblems(workflow),
    ...artifactProblems(workflow),
    ...checksumProblems(workflow),
    ...pinProblems(workflow, text),
  ]
}

function permissionProblems(workflow: Workflow): string[] {
  const problems: string[] = []
  if (!isDeepStrictEqual(workflow.permissions, {}))
    problems.push(
      `the workflow: its permissions are ${show(workflow.permissions)}, not {}, which grants none by default`,
    )
  for (const [name, job] of Object.entries(workflow.jobs)) {
    const may = Object.hasOwn(JOBS, name) ? JOBS[name] : undefined
    if (!may) {
      problems.push(`job ${name}: scripts/check-release.ts does not say what it may do`)
      continue
    }
    if (!isDeepStrictEqual(job.permissions, may.permissions))
      problems.push(`job ${name}: its permissions are ${show(job.permissions)}, not ${show(may.permissions)}`)
    if (job.environment !== may.environment)
      problems.push(`job ${name}: its environment is ${show(job.environment)}, not ${show(may.environment)}`)
  }
  return problems
}

function orderProblems(workflow: Workflow): string[] {
  const problems: string[] = []
  for (const [name, needs] of Object.entries(NEEDS)) {
    for (const needed of needs)
      if (!workflow.jobs[name]!.needs.includes(needed)) problems.push(`job ${name}: it does not need ${needed}`)
  }
  // the jobs a job waits for: those it needs, and those they need
  const before = (name: string, found = new Set<string>()): Set<string> => {
    for (const needed of workflow.jobs[name]?.needs ?? []) {
      if (found.has(needed)) continue
      found.add(needed)
      before(needed, found)
    }
    return found
  }
  const publishes = (name: string) => JOBS[name]!.environment !== undefined
  for (const name of Object.keys(JOBS).filter(publishes)) {
    const waitsFor = before(name)
    const skipped = Object.keys(JOBS).filter((other) => !publishes(other) && !waitsFor.has(other))
    if (skipped.length > 0) problems.push(`job ${name}: it publishes without waiting for ${skipped.join(', ')}`)
  }
  return problems
}

type Download = { job: string; id: unknown; what: string; download: Step; before: Step | undefined }

/**
 * Each download of the workflow: its job, the ID it takes, what it takes in words (the ID, else the name), and the
 * step right before it, if there is one.
 */
function downloadsOf(workflow: Workflow): Download[] {
  return Object.entries(workflow.jobs).flatMap(([job, { steps }]) =>
    steps.flatMap((download, index) => {
      if (!download.uses?.startsWith('actions/download-artifact@')) return []
      const id = download.with['artifact-ids']
      const what = typeof id === 'string' ? id : `the artifact named ${show(download.with.name)}`
      return [{ job, id, what, download, before: steps[index - 1] }]
    }),
  )
}

/** Whether `step` checks the ID `id` of a download: it takes it as ARTIFACT_ID and runs a script. */
const checksId = (step: Step | undefined, id: string): step is Step & { run: string } =>
  step?.env.ARTIFACT_ID === id && step.run !== undefined

function artifactProblems(workflow: Workflow): string[] {
  const problems: string[] = []
  const downloads = downloadsOf(workflow)
  for (const job of Object.keys(workflow.jobs)) {
    const taken = downloads.filter((download) => download.job === job).map(({ what }) => what)
    const expected = DOWNLOADS[job] ?? []
    if (!isDeepStrictEqual(taken, expected))
      problems.push(`job ${job}: it downloads ${show(taken)}, not ${show(expected)}`)
  }
  // a download without an ID is a problem above already
  for (const { job, id, download, before } of downloads) {
    if (typeof id !== 'string') continue
    if (download.with.name !== undefined)
      problems.push(`job ${job}: its download of ${id} also names an artifact, so it may take one of that name`)
    if (!checksId(before, id))
      problems.push(`job ${job}: the step right before its download of ${id} does not check that ID (ARTIFACT_ID)`)
  }
  for (const { job, output, step, upload } of HANDED_ON) {
    const { outputs, steps } = workflow.jobs[job]!
    const checked = `\${{ steps.${step}.outputs.id }}`
    const uploaded = `\${{ steps.${upload}.outputs.artifact-id }}`
    if (outputs[output] !== checked)
      problems.push(`job ${job}: its output ${output} is not the ID its step ${step} checked (${checked})`)
    if (steps.find(({ id }) => id === step)?.env.ARTIFACT_ID !== uploaded)
      problems.push(`job ${job}: its step ${step} does not take the ID of its upload as ARTIFACT_ID (${uploaded})`)
    if (!steps.find(({ id }) => id === upload)?.uses?.startsWith('actions/upload-artifact@'))
      problems.push(`job ${job}: its step ${upload} does not upload an artifact`)
  }
  return problems
}

function checksumProblems(workflow: Workflow): string[] {
  // what the job runs, in its order; a line that is a comment runs nothing
  const lines = workflow.jobs.github!.steps.flatMap((step) => (step.run ?? '').split('\n'))
  const commands = lines.filter((line) => !line.trimStart().startsWith('#')).join('\n')
  const release = commands.indexOf(RELEASE)
  const checksums = commands.indexOf(CHECKSUMS)
  if (release === -1) return [`job github: it does not run ${RELEASE}`]
  if (checksums === -1 || checksums > release) return [`job github: it does not run ${CHECKSUMS} before ${RELEASE}`]
  return []
}

function pinProblems(workflow: Workflow, text: string): string[] {
  const used = Object.entries(workflow.jobs).flatMap(([job, { uses, steps }]) =>
    [uses, ...steps.map((step) => step.uses)].flatMap((action) => (action === undefined ? [] : [{ job, action }])),
  )
  // a comment is no part of what the parser reads: the lines of the text give it, the nth `uses:` being the nth use
  const written = text.split('\n').flatMap((line) => /^\s*(?:- )?uses:\s+(.*)$/.exec(line)?.[1] ?? [])
  const sameUses =
    written.length === used.length &&
    used.every(({ action }, index) => written[index] === action || written[index]!.startsWith(`${action} #`))
  if (!sameUses) return ['the workflow: its lines `uses:` are not the uses of its jobs, each on a line of its own']
  return used.flatMap(({ job, action }, index) =>
    action.startsWith('./') || PINNED.test(written[index]!)
      ? []
      : [
          `job ${job}: ${written[index]} is not an action at a full commit SHA with its version in a comment (# v1.2.3)`,
        ],
  )
}

/** How a script ended: whether it failed, and what it wrote to the file GITHUB_OUTPUT names. */
type Ending = { failed: boolean; output: string }

/**
 * Runs the script of a step as the runner of a job on Linux does (`bash -e`), in a directory of its own that holds
 * `files`. Of the variables of a run on GitHub it sees only `variables` and GITHUB_OUTPUT, never those of the run the
 * gate itself may be in.
 */
function runScript(script: string, variables: Record<string, string>, files: Record<string, string>): Ending {
  const directory = mkdtempSync(join(tmpdir(), 'hadley-check-release-'))
  try {
    for (const [path, content] of Object.entries({ ...files, 'step.sh': script, output: '' })) {
      mkdirSync(dirname(join(directory, path)), { recursive: true })
      writeFileSync(join(directory, path), content)
    }
    const outside = Object.entries(process.env).filter(([name]) => !name.startsWith('GITHUB_'))
    const run = spawnSync('bash', ['-e', 'step.sh'], {
      cwd: directory,
      env: { ...Object.fromEntries(outside), ...variables, GITHUB_OUTPUT: 'output' },
      encoding: 'utf8',
      timeout: 30_000,
    })
    if (run.error) throw new Error(`bash did not run the script of a step: ${run.error.message}`)
    return { failed: run.status !== 0, output: readFileSync(join(directory, 'output'), 'utf8') }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

/** What a script is given, and what it must write to GITHUB_OUTPUT; without an `output` it must fail and write none. */
type Case = {
  given: string
  variables: Record<string, string>
  files?: Record<string, string>
  output: string | undefined
}

/** What `script`, of the step that `step` names in `job`, does otherwise than `cases` say. */
function scriptProblems(job: string, step: string, script: string, cases: Case[]): string[] {
  const told = ({ failed, output }: Ending) => `${failed ? 'a failure' : 'success'} and the output ${show(output)}`
  return cases.flatMap(({ given, variables, files = {}, output }) => {
    const ending = runScript(script, variables, files)
    const expected = output === undefined ? { failed: true, output: '' } : { failed: false, output }
    return isDeepStrictEqual(ending, expected)
      ? []
      : [`job ${job}: given ${given}, the script of ${step} ends with ${told(ending)}, not ${told(expected)}`]
  })
}

/** What the script of the step `id` of `job` does otherwise than `cases` say; a step without a script is a problem. */
function stepProblems(workflow: Workflow, job: string, id: string, cases: Case[]): string[] {
  const script = workflow.jobs[job]?.steps.find((step) => step.id === id)?.run
  if (script === undefined) return [`job ${job}: it has no step ${id} with a script`]
  return scriptProblems(job, `its step ${id}`, script, cases)
}

/** The cases of ARTIFACT_IDS for a script that checks an ID, and hands it on where `handsOn` says so. */
const idCases = (handsOn: boolean): Case[] =>
  ARTIFACT_IDS.map(({ id, one }) => ({
    given: `the artifact ID ${show(id)}`,
    variables: { ARTIFACT_ID: id },
    output: one ? (handsOn ? `id=${id}\n` : '') : undefined,
  }))

/**
 * Why bash does not run `command` here as on the Linux runner, where it prints the line 1; `undefined` where it does.
 */
function obstacle(command: string): string | undefined {
  const run = spawnSync('bash', ['-c', command], { encoding: 'utf8', timeout: 30_000 })
  if (run.error) return `bash does not start: ${run.error.message}`
  if (run.status !== 0 || run.stdout !== '1\n')
    return `\`${command}\` in bash ends with status ${run.status} and prints ${show(run.stdout)}, not the line 1`
  return undefined
}

/** A part of the check that runs a script: why it cannot run here, if it cannot, and what the script does wrong. */
export type ScriptCheck = {
  name: string
  obstacle: () => string | undefined
  problems: (workflow: Workflow) => string[]
}

export const versionScript: ScriptCheck = {
  name: 'the script of the version job',
  // it reads the version with jq and takes the line as jq writes it on Linux, ended by \n alone
  obstacle: () => obstacle('echo 1') ?? obstacle('jq --null-input 1'),
  problems: (workflow) =>
    stepProblems(
      workflow,
      'version',
      'version',
      VERSIONS.map(({ version, tag = `v${version}`, prerelease }) => ({
        given: `the version ${show(version)} and the tag ${tag}`,
        variables: { GITHUB_REF_NAME: tag },
        files: { 'packages/hadley/package.json': JSON.stringify({ version }) },
        output: prerelease === undefined ? undefined : `prerelease=${prerelease}\n`,
      })),
    ),
}

export const artifactScript: ScriptCheck = {
  name: 'the scripts that check the ID of an artifact',
  obstacle: () => obstacle('echo 1'),
  // a step before a download that checks no ID is a problem of artifactProblems
  problems: (workflow) => [
    ...HANDED_ON.flatMap(({ job, step }) => stepProblems(workflow, job, step, idCases(true))),
    ...downloadsOf(workflow).flatMap(({ job, id, before }) =>
      typeof id === 'string' && checksId(before, id)
        ? scriptProblems(job, `the step before its download of ${id}`, before.run, idCases(false))
        : [],
    ),
  ],
}

export function main(): number {
  const problems: string[] = []
  try {
    const text = readFileSync(join(import.meta.dirname, '..', FILE), 'utf8')
    const workflow = readWorkflow(text)
    problems.push(...workflowProblems(workflow, text))
    for (const script of [versionScript, artifactScript]) {
      const reason = script.obstacle()
      if (reason === undefined) problems.push(...script.problems(workflow))
      else if (process.platform === 'linux') throw new Error(`${script.name} cannot run: ${reason}`)
      else console.log(`check-release: ${script.name} is left out: ${reason}`)
    }
  } catch (error) {
    console.error(`check-release: ${error instanceof Error ? error.message : error}`)
    return 2
  }
  if (problems.length > 0) {
    console.log(`what ${FILE} no longer holds:\n${problems.join('\n')}`)
    return 1
  }
  return 0
}

if (import.meta.main) process.exit(main())
