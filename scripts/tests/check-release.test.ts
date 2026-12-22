import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  CHECK_FILE,
  FILE,
  artifactScript,
  main,
  readWorkflow,
  versionScript,
  workflowProblems,
  type ScriptCheck,
  type Workflow,
} from '../check-release.ts'

// What the release workflow guarantees (scripts/check-release.ts): each test takes one guard out of a copy of the
// workflow, or of check.yml where release.yml takes an artifact from it, and sees the check name the job and the rule.

const read = (file: string) => readFileSync(join(import.meta.dirname, '..', '..', file), 'utf8')
const text = read(FILE)
const checkText = read(CHECK_FILE)

// the check reads the workflow with Bun's YAML parser, and Node.js has none
const underNode = !('Bun' in globalThis) && 'Node.js has no YAML parser to read the workflow with'

/**
 * What the check finds after `change` to copies of the parsed release.yml and check.yml; `changed` is the text
 * release.yml was read from.
 */
function problemsAfter(change: (workflow: Workflow, check: Workflow) => void, changed = text): string[] {
  const workflow = readWorkflow(changed)
  const check = readWorkflow(checkText, CHECK_FILE)
  change(workflow, check)
  return workflowProblems(workflow, changed, check)
}

const step = (workflow: Workflow, job: string, id: string) => workflow.jobs[job]!.steps.find((step) => step.id === id)!
const lastStep = (workflow: Workflow, job: string) => workflow.jobs[job]!.steps.at(-1)!

/** What `check` finds after `change` to the script of the step `id` of `job`, in check.yml where `inCheck` says so. */
function scriptProblemsAfter(
  check: ScriptCheck,
  job: string,
  id: string,
  change: (script: string) => string,
  inCheck = false,
) {
  const workflow = readWorkflow(text)
  const called = readWorkflow(checkText, CHECK_FILE)
  const changed = step(inCheck ? called : workflow, job, id)
  changed.run = change(changed.run!)
  return check.problems(workflow, called)
}

/** `script` with `from` replaced by `to`; a script that no longer holds `from` fails the test. */
function replaced(script: string, from: string, to: string): string {
  assert.ok(script.includes(from), `the script no longer holds ${from}`)
  return script.replace(from, to)
}

describe('the release workflow', { skip: underNode }, () => {
  it('holds every rule as it is', () => {
    assert.deepEqual(
      problemsAfter(() => {}),
      [],
    )
  })

  it('is read only where its parts are of their kind', () => {
    assert.throws(() => readWorkflow(''), { message: `${FILE}: the workflow is not a mapping` })
    assert.throws(() => readWorkflow('jobs: [build]'), { message: `${FILE}: jobs is not a mapping` })
    assert.throws(() => readWorkflow('jobs: { build: { steps: { run: ls } } }'), {
      message: `${FILE}: job build: steps is not a list`,
    })
    assert.throws(() => readWorkflow('jobs: { build: { needs: [1] } }'), {
      message: `${FILE}: job build: one of its needs is not a string`,
    })
    assert.throws(() => readWorkflow('on: { workflow_call: { outputs: { id: 1 } } }', CHECK_FILE), {
      message: `${CHECK_FILE}: the output id of workflow_call is not a mapping`,
    })
  })

  it('reads `on` in each of its forms', () => {
    for (const on of ['push', '[push]', '{ push: null }']) assert.deepEqual(readWorkflow(`on: ${on}`).called, {})
    assert.deepEqual(readWorkflow('on: { workflow_call: null }').called, {})
  })

  it("reads a step's if and continue-on-error", () => {
    const [first, second] = readWorkflow(
      'jobs: { build: { steps: [{ if: always(), run: ls }, { continue-on-error: true, run: ls }] } }',
    ).jobs.build!.steps
    assert.equal(first!.condition, 'always()')
    assert.equal(second!.continueOnError, true)
  })

  describe('permissions', () => {
    it('grants none by default', () => {
      assert.deepEqual(
        problemsAfter((workflow) => (workflow.permissions = undefined)),
        ['the workflow: its permissions are absent, not {}, which grants none by default'],
      )
      assert.deepEqual(
        problemsAfter((workflow) => (workflow.permissions = { contents: 'read' })),
        ['the workflow: its permissions are {"contents":"read"}, not {}, which grants none by default'],
      )
    })

    it('gives each job exactly the permissions it has', () => {
      assert.deepEqual(
        problemsAfter((workflow) => (workflow.jobs.build!.permissions = { contents: 'write' })),
        ['job build: its permissions are {"contents":"write"}, not {"contents":"read"}'],
      )
      assert.deepEqual(
        problemsAfter((workflow) => (workflow.jobs.attest!.permissions = undefined)),
        ['job attest: its permissions are absent, not {"id-token":"write","attestations":"write"}'],
      )
    })

    it('lets npm alone ask for an OIDC token inside the environment release', () => {
      assert.deepEqual(
        problemsAfter((workflow) => (workflow.jobs.github!.permissions = { contents: 'write', 'id-token': 'write' })),
        ['job github: its permissions are {"contents":"write","id-token":"write"}, not {"contents":"write"}'],
      )
    })

    it('keeps attest out of every environment', () => {
      assert.deepEqual(
        problemsAfter((workflow) => (workflow.jobs.attest!.environment = 'release')),
        ['job attest: its environment is "release", not absent'],
      )
    })

    it('keeps the publishing jobs in the environment release', () => {
      assert.deepEqual(
        problemsAfter((workflow) => (workflow.jobs.github!.environment = undefined)),
        ['job github: its environment is absent, not "release"'],
      )
    })

    it('knows every job of the workflow', () => {
      const added = { needs: [], permissions: {}, environment: undefined, outputs: {}, uses: undefined, steps: [] }
      assert.deepEqual(
        problemsAfter((workflow) => (workflow.jobs.added = added)),
        ['job added: scripts/check-release.ts does not say what it may do'],
      )
      assert.deepEqual(
        problemsAfter((workflow) => delete workflow.jobs.attest),
        ['job attest: the workflow has no such job'],
      )
    })
  })

  describe('order', () => {
    it('makes attest need check and build, whose artifacts it downloads', () => {
      assert.deepEqual(
        problemsAfter((workflow) => (workflow.jobs.attest!.needs = [])),
        [
          'job github: it publishes without waiting for check, build',
          'job attest: it does not need build',
          'job attest: it does not need check',
        ],
      )
    })

    it('makes npm need build, whose artifact it downloads, though it waits for build through attest', () => {
      assert.deepEqual(
        problemsAfter((workflow) => (workflow.jobs.npm!.needs = ['version', 'attest'])),
        ['job npm: it does not need build'],
      )
    })

    it('makes github and npm both need attest', () => {
      assert.deepEqual(
        problemsAfter((workflow) => (workflow.jobs.github!.needs = ['version'])),
        ['job github: it publishes without waiting for check, build, attest', 'job github: it does not need attest'],
      )
      assert.deepEqual(
        problemsAfter((workflow) => (workflow.jobs.npm!.needs = ['version', 'build'])),
        ['job npm: it does not need attest', 'job npm: it publishes without waiting for attest'],
      )
    })

    it('lets nothing publish without the jobs before it', () => {
      assert.deepEqual(
        problemsAfter((workflow) => {
          workflow.jobs.build!.needs = []
          workflow.jobs.attest!.needs = ['build']
        }),
        [
          'job github: it publishes without waiting for check',
          'job npm: it publishes without waiting for check',
          'job attest: it does not need check',
        ],
      )
    })
  })

  describe('artifacts', () => {
    const ofAttest = '${{ needs.attest.outputs.artifact-id }}'
    const ofBuild = '${{ needs.build.outputs.package-id }}'
    /** The index of the download of `job` that takes `id`. */
    const download = (workflow: Workflow, job: string, id: string) =>
      workflow.jobs[job]!.steps.findIndex((step) => step.with['artifact-ids'] === id)

    it('makes each job download by the ID a job hands on, not by a name', () => {
      assert.deepEqual(
        problemsAfter((workflow) => {
          workflow.jobs.github!.steps[download(workflow, 'github', ofAttest)]!.with = {
            name: 'release',
            path: 'release',
          }
        }),
        [`job github: it downloads ["the artifact named \\"release\\""], not ["${ofAttest}"]`],
      )
      assert.deepEqual(
        problemsAfter((workflow) => {
          workflow.jobs.github!.steps[download(workflow, 'github', ofAttest)]!.with.name = 'release'
        }),
        [`job github: its download of ${ofAttest} also names an artifact, so it may take one of that name`],
      )
    })

    it('makes each job download exactly its artifacts, in their order', () => {
      const forms = '${{ needs.build.outputs.forms-id }}'
      const binaries = '${{ needs.check.outputs.binaries-id }}'
      // the copy has a `uses:` less than the text then, which the check names too
      assert.ok(
        problemsAfter((workflow) =>
          workflow.jobs.attest!.steps.splice(download(workflow, 'attest', binaries), 1),
        ).includes(`job attest: it downloads ["${forms}"], not ["${forms}","${binaries}"]`),
      )
      assert.ok(
        problemsAfter((workflow) => workflow.jobs.build!.steps.push({ ...workflow.jobs.npm!.steps.at(-2)! })).includes(
          `job build: it downloads ["${ofBuild}"], not []`,
        ),
      )
      assert.deepEqual(
        problemsAfter((workflow) => {
          const { steps } = workflow.jobs.attest!
          const first = download(workflow, 'attest', forms)
          const second = download(workflow, 'attest', binaries)
          ;[steps[first - 1], steps[first], steps[second - 1], steps[second]] = [
            steps[second - 1]!,
            steps[second]!,
            steps[first - 1]!,
            steps[first]!,
          ]
        }),
        [`job attest: it downloads ["${binaries}","${forms}"], not ["${forms}","${binaries}"]`],
      )
    })

    it('makes each job download the artifact of the job that uploaded it', () => {
      assert.deepEqual(
        problemsAfter((workflow) => {
          const at = download(workflow, 'npm', ofBuild)
          workflow.jobs.npm!.steps[at]!.with['artifact-ids'] = ofAttest
          workflow.jobs.npm!.steps[at - 1]!.env.ARTIFACT_ID = ofAttest
        }),
        [`job npm: it downloads ["${ofAttest}"], not ["${ofBuild}"]`],
      )
    })

    it('checks the ID right before each download', () => {
      const unchecked = `job npm: the step right before its download of ${ofBuild} does not check that ID (ARTIFACT_ID)`
      const guard = (workflow: Workflow) => workflow.jobs.npm!.steps[download(workflow, 'npm', ofBuild) - 1]!
      assert.deepEqual(
        problemsAfter((workflow) => workflow.jobs.npm!.steps.splice(download(workflow, 'npm', ofBuild) - 1, 1)),
        [unchecked],
      )
      assert.deepEqual(
        problemsAfter((workflow) => (guard(workflow).env = {})),
        [unchecked],
      )
      assert.deepEqual(
        problemsAfter((workflow) => (guard(workflow).env.ARTIFACT_ID = ofAttest)),
        [unchecked],
      )
      assert.deepEqual(
        problemsAfter((workflow) => (guard(workflow).run = undefined)),
        [unchecked],
      )
      // a step between the check and the download
      assert.deepEqual(
        problemsAfter((workflow) =>
          workflow.jobs.npm!.steps.splice(download(workflow, 'npm', ofBuild), 0, { ...guard(workflow), env: {} }),
        ),
        [unchecked],
      )
    })

    it('makes the check of each ID stop its job', () => {
      const skippable = (where: string) => [
        `${where} has an if or continue-on-error, so its failure need not stop the job`,
      ]
      const guard = (workflow: Workflow) => workflow.jobs.github!.steps[download(workflow, 'github', ofAttest) - 1]!
      const ofGuard = `job github: the step that checks the ID ${ofAttest}`
      assert.deepEqual(
        problemsAfter((workflow) => (guard(workflow).continueOnError = true)),
        skippable(ofGuard),
      )
      assert.deepEqual(
        problemsAfter((workflow) => (guard(workflow).condition = "github.ref_type != 'tag'")),
        skippable(ofGuard),
      )
      assert.deepEqual(
        problemsAfter((workflow) => (step(workflow, 'build', 'package-artifact').condition = 'false')),
        skippable('job build: its step package-artifact'),
      )
    })

    it('makes build hand on the IDs its steps checked, which are those of its uploads', () => {
      assert.deepEqual(
        problemsAfter(
          (workflow) => (workflow.jobs.build!.outputs['forms-id'] = '${{ steps.upload-forms.outputs.artifact-id }}'),
        ),
        [
          'job build: its output forms-id is not the ID its step forms-artifact checked ' +
            '(${{ steps.forms-artifact.outputs.id }})',
        ],
      )
      assert.deepEqual(
        problemsAfter((workflow) => (step(workflow, 'build', 'package-artifact').env = {})),
        [
          'job build: its step package-artifact does not take the ID of its upload as ARTIFACT_ID ' +
            '(${{ steps.upload-package.outputs.artifact-id }})',
        ],
      )
      assert.deepEqual(
        problemsAfter(
          (workflow) =>
            (step(workflow, 'build', 'package-artifact').env.ARTIFACT_ID =
              '${{ steps.upload-forms.outputs.artifact-id }}'),
        ),
        [
          'job build: its step package-artifact does not take the ID of its upload as ARTIFACT_ID ' +
            '(${{ steps.upload-package.outputs.artifact-id }})',
        ],
      )
    })

    it('makes attest hand on the ID its step artifact checked, which is that of its upload', () => {
      const unchecked = '${{ steps.upload.outputs.artifact-id }}'
      assert.deepEqual(
        problemsAfter((workflow) => (workflow.jobs.attest!.outputs['artifact-id'] = unchecked)),
        [
          'job attest: its output artifact-id is not the ID its step artifact checked ' +
            '(${{ steps.artifact.outputs.id }})',
        ],
      )
      assert.deepEqual(
        problemsAfter((workflow) => (step(workflow, 'attest', 'artifact').env = {})),
        [
          'job attest: its step artifact does not take the ID of its upload as ARTIFACT_ID ' +
            '(${{ steps.upload.outputs.artifact-id }})',
        ],
      )
      assert.deepEqual(
        problemsAfter((workflow) => (step(workflow, 'attest', 'upload').id = undefined)),
        ['job attest: its step upload does not upload an artifact'],
      )
      // the copy's `uses:` is not the text's then, which the check names too
      assert.ok(
        problemsAfter((workflow) => (step(workflow, 'attest', 'upload').uses = 'actions/cache@v5')).includes(
          'job attest: its step upload does not upload an artifact',
        ),
      )
    })

    describe('of check.yml, which release.yml calls as its job check', () => {
      const ofBinaries = '${{ needs.binaries.outputs.artifact-id }}'
      const tryBinary = 'check.yml: job try-binary'

      it('is check.yml', () => {
        assert.ok(
          problemsAfter((workflow) => (workflow.jobs.check!.uses = './.github/workflows/other.yml')).includes(
            'job check: it does not call .github/workflows/check.yml',
          ),
        )
      })

      it('makes try-binary download the programs by the ID binaries checked, right after it checks it', () => {
        assert.deepEqual(
          problemsAfter((_, check) => {
            const at = download(check, 'try-binary', ofBinaries)
            check.jobs['try-binary']!.steps[at]!.with = { name: 'binaries', path: 'binaries' }
          }),
          [`${tryBinary}: it downloads ["the artifact named \\"binaries\\""], not ["${ofBinaries}"]`],
        )
        assert.deepEqual(
          problemsAfter((_, check) =>
            check.jobs['try-binary']!.steps.splice(download(check, 'try-binary', ofBinaries) - 1, 1),
          ),
          [`${tryBinary}: the step right before its download of ${ofBinaries} does not check that ID (ARTIFACT_ID)`],
        )
        assert.deepEqual(
          problemsAfter((_, check) => (check.jobs['try-binary']!.needs = [])),
          [`${tryBinary}: it does not need binaries`],
        )
        assert.deepEqual(
          problemsAfter((_, check) => delete check.jobs['try-binary']),
          [`${tryBinary}: it downloads [], not ["${ofBinaries}"]`],
        )
      })

      it('makes binaries hand on the ID its step checked, and check.yml hand it on to release.yml', () => {
        assert.deepEqual(
          problemsAfter((_, check) => (check.jobs.binaries!.outputs['artifact-id'] = '${{ steps.upload.outputs.id }}')),
          [
            'check.yml: job binaries: its output artifact-id is not the ID its step artifact checked ' +
              '(${{ steps.artifact.outputs.id }})',
          ],
        )
        assert.deepEqual(
          problemsAfter((_, check) => (check.called['binaries-id'] = '${{ jobs.binaries.outputs.artifact_id }}')),
          [
            'check.yml: its output binaries-id for the workflow that calls it is not ' +
              '${{ jobs.binaries.outputs.artifact-id }}',
          ],
        )
        assert.deepEqual(
          problemsAfter((_, check) => delete check.jobs.binaries),
          ['check.yml: job binaries: the workflow has no such job'],
        )
      })
    })
  })

  describe('checksums', () => {
    const line = '(cd release && sha256sum --check --strict SHA256SUMS)\n'
    const unchecked = ['job github: it does not run sha256sum --check --strict SHA256SUMS before gh release create']
    const changedRun = (change: (script: string) => string) =>
      problemsAfter((workflow) => {
        const release = lastStep(workflow, 'github')
        release.run = change(release.run!)
      })

    it('makes github check the files before it makes the release', () => {
      assert.deepEqual(
        changedRun((script) => replaced(script, line, '')),
        unchecked,
      )
      assert.deepEqual(
        changedRun((script) => replaced(script, line, `# ${line}`)),
        unchecked,
      )
      assert.deepEqual(
        changedRun((script) => replaced(script, line, '') + line),
        unchecked,
      )
      assert.deepEqual(
        changedRun((script) => replaced(script, '--strict ', '')),
        unchecked,
      )
    })

    it('takes the check in a step before the release too', () => {
      assert.deepEqual(
        problemsAfter((workflow) => {
          const release = lastStep(workflow, 'github')
          release.run = replaced(release.run!, line, '')
          workflow.jobs.github!.steps.splice(-1, 0, { ...release, run: line })
        }),
        [],
      )
    })

    it('finds the release it guards', () => {
      assert.deepEqual(
        changedRun((script) => replaced(script, 'gh release create', 'gh release upload')),
        ['job github: it does not run gh release create'],
      )
    })
  })

  describe('pins', () => {
    // the first use of the workflow, an action of the job version, as the text and the parser have it
    const pin = /@[0-9a-f]{40} # v[0-9.]+/
    const firstUse = () => readWorkflow(text).jobs.version!.steps[0]!.uses!
    const notPinned = (written: string) =>
      `job version: ${written} is not an action at a full commit SHA with its version in a comment (# v1.2.3)`

    it('holds every action outside the repository at a full commit SHA', () => {
      const [action, commit] = firstUse().split('@')
      for (const ref of ['v7', commit!.slice(0, 7)])
        assert.deepEqual(
          problemsAfter(() => {}, text.replace(pin, `@${ref} # v7.0.0`)),
          [notPinned(`${action}@${ref} # v7.0.0`)],
        )
    })

    it('wants the version of the commit in a comment', () => {
      assert.deepEqual(
        problemsAfter(() => {}, text.replace(pin, `@${firstUse().split('@')[1]}`)),
        [notPinned(firstUse())],
      )
      assert.deepEqual(
        problemsAfter(() => {}, text.replace(pin, `@${firstUse().split('@')[1]} # the newest`)),
        [notPinned(`${firstUse()} # the newest`)],
      )
    })

    it('reads no comment for a use that is not on a line of its own', () => {
      assert.deepEqual(
        problemsAfter((workflow) => (workflow.jobs.build!.steps[0]!.uses = 'actions/checkout@v7')),
        ['the workflow: its lines `uses:` are not the uses of its jobs, each on a line of its own'],
      )
    })
  })

  describe('the script of the version job', { skip: versionScript.obstacle() ?? false }, () => {
    const versionProblemsAfter = (change: (script: string) => string) =>
      scriptProblemsAfter(versionScript, 'version', 'version', change)
    const ends = (version: string, tag: string, ending: string, expected: string) =>
      `job version: given the version ${version} and the tag ${tag}, the script of its step version ends with ` +
      `${ending}, not ${expected}`
    const refused = 'a failure and the output ""'
    const released = (prerelease: boolean) => `success and the output "prerelease=${prerelease}\\n"`

    it('takes the releases with their prerelease and refuses every other version', () => {
      assert.deepEqual(versionScript.problems(readWorkflow(text), readWorkflow(checkText, CHECK_FILE)), [])
    })

    it('refuses what is no canonical version: the script before it had the pattern takes them', () => {
      const withoutPattern = [
        'version=$(jq -r .version packages/hadley/package.json)',
        'if [[ "$GITHUB_REF_NAME" != "v$version" ]]; then exit 1; fi',
        'if [[ "$version" == *-* ]]; then prerelease=true; else prerelease=false; fi',
        'echo "prerelease=$prerelease" >> "$GITHUB_OUTPUT"',
      ].join('\n')
      assert.deepEqual(
        versionProblemsAfter(() => withoutPattern),
        [
          ends('"1.0.0+build-1"', 'v1.0.0+build-1', released(true), refused),
          ends('"01.0.0"', 'v01.0.0', released(false), refused),
          ends('"1.0.0-01"', 'v1.0.0-01', released(true), refused),
          ends('"1234567890123456.0.0"', 'v1234567890123456.0.0', released(false), refused),
          ends('"v1.0.0"', 'vv1.0.0', released(false), refused),
          ends('1', 'v1', released(false), refused),
        ],
      )
    })

    it('refuses a number of 16 digits', () => {
      assert.deepEqual(
        versionProblemsAfter((script) => replaced(script, '[0-9]{0,14}', '[0-9]*')),
        [ends('"1234567890123456.0.0"', 'v1234567890123456.0.0', released(false), refused)],
      )
    })

    it('refuses a tag that differs from the version', () => {
      assert.deepEqual(
        versionProblemsAfter((script) =>
          replaced(script, '"$GITHUB_REF_NAME" != "v$version"', '"$GITHUB_REF_NAME" != v*'),
        ),
        [ends('"1.0.0"', 'v1.0.1', released(false), refused)],
      )
    })

    it('says which release is a prerelease', () => {
      assert.deepEqual(
        versionProblemsAfter((script) => replaced(script, 'prerelease=true; else', 'prerelease=false; else')),
        [ends('"1.0.0-rc.1"', 'v1.0.0-rc.1', released(false), released(true))],
      )
    })

    it('takes a release', () => {
      assert.deepEqual(
        versionProblemsAfter((script) => replaced(script, 'jq -c', 'jq -r')),
        [
          ends('"1.0.0"', 'v1.0.0', refused, released(false)),
          ends('"0.10.1"', 'v0.10.1', refused, released(false)),
          ends('"1.0.0-rc.1"', 'v1.0.0-rc.1', refused, released(true)),
        ],
      )
    })

    it('is the script of the step version', () => {
      const workflow = readWorkflow(text)
      step(workflow, 'version', 'version').id = undefined
      assert.deepEqual(versionScript.problems(workflow, readWorkflow(checkText, CHECK_FILE)), [
        'job version: it has no step version with a script',
      ])
    })
  })

  describe('the scripts that check the ID of an artifact', { skip: artifactScript.obstacle() ?? false }, () => {
    const artifactProblemsAfter = (change: (script: string) => string) =>
      scriptProblemsAfter(artifactScript, 'attest', 'artifact', change)
    const handsOn = (id: string, output: string) =>
      `job attest: given the artifact ID ${id}, the script of its step artifact ends with success and the output ` +
      `${output}, not a failure and the output ""`

    it('hands on an ID of digits and refuses any other', () => {
      assert.deepEqual(artifactScript.problems(readWorkflow(text), readWorkflow(checkText, CHECK_FILE)), [])
    })

    it('refuses what is not one ID: a script that only hands it on takes them', () => {
      assert.deepEqual(
        artifactProblemsAfter(() => 'echo "id=$ARTIFACT_ID" >> "$GITHUB_OUTPUT"\n'),
        [
          handsOn('""', '"id=\\n"'),
          handsOn('"12a"', '"id=12a\\n"'),
          handsOn('"-1"', '"id=-1\\n"'),
          handsOn('"1,2"', '"id=1,2\\n"'),
          handsOn('"1\\n2"', '"id=1\\n2\\n"'),
        ],
      )
    })

    it('refuses an ID with more than digits in it', () => {
      assert.deepEqual(
        artifactProblemsAfter((script) => replaced(script, '^[0-9]+$', '[0-9]+')),
        [
          handsOn('"12a"', '"id=12a\\n"'),
          handsOn('"-1"', '"id=-1\\n"'),
          handsOn('"1,2"', '"id=1,2\\n"'),
          handsOn('"1\\n2"', '"id=1\\n2\\n"'),
        ],
      )
    })

    it('takes an ID of one digit as of ten', () => {
      const refuses = (id: string, output: string) =>
        `job attest: given the artifact ID ${id}, the script of its step artifact ends with a failure and the output ` +
        `"", not success and the output ${output}`
      assert.deepEqual(
        artifactProblemsAfter((script) => replaced(script, '^[0-9]+$', '^[0-9]{10}$')),
        [refuses('"7"', '"id=7\\n"')],
      )
    })

    it('hands on the ID it checked', () => {
      assert.deepEqual(
        artifactProblemsAfter((script) => replaced(script, '"id=$ARTIFACT_ID"', '"id=1"')),
        [
          'job attest: given the artifact ID "1234567890", the script of its step artifact ends with success and the ' +
            'output "id=1\\n", not success and the output "id=1234567890\\n"',
          'job attest: given the artifact ID "7", the script of its step artifact ends with success and the ' +
            'output "id=1\\n", not success and the output "id=7\\n"',
        ],
      )
    })

    it('is the script of the step artifact', () => {
      const workflow = readWorkflow(text)
      step(workflow, 'attest', 'artifact').run = undefined
      assert.deepEqual(artifactScript.problems(workflow, readWorkflow(checkText, CHECK_FILE)), [
        'job attest: it has no step artifact with a script',
      ])
    })

    it('checks the IDs build and binaries hand on too', () => {
      const emptyPasses = (where: string, id: string) =>
        `${where}: given the artifact ID "", the script of its step ${id} ends with success and the ` +
        'output "id=\\n", not a failure and the output ""'
      const looser = (script: string) => replaced(script, '^[0-9]+$', '^[0-9]*$')
      assert.deepEqual(scriptProblemsAfter(artifactScript, 'build', 'forms-artifact', looser), [
        emptyPasses('job build', 'forms-artifact'),
      ])
      assert.deepEqual(scriptProblemsAfter(artifactScript, 'build', 'package-artifact', looser), [
        emptyPasses('job build', 'package-artifact'),
      ])
      assert.deepEqual(scriptProblemsAfter(artifactScript, 'binaries', 'artifact', looser, true), [
        emptyPasses('check.yml: job binaries', 'artifact'),
      ])
    })

    describe('before a download', () => {
      const ofAttest = '${{ needs.attest.outputs.artifact-id }}'
      /** What the check finds after `change` to the script of the step before the download of `id` in `job`. */
      const guardProblemsAfter = (change: (script: string) => string, job = 'github', id = ofAttest) => {
        const workflow = readWorkflow(text)
        const check = readWorkflow(checkText, CHECK_FILE)
        const steps = (Object.hasOwn(workflow.jobs, job) ? workflow : check).jobs[job]!.steps
        const guard = steps[steps.findIndex((step) => step.with['artifact-ids'] === id) - 1]!
        guard.run = change(guard.run!)
        return artifactScript.problems(workflow, check)
      }
      const ends = (id: string, ending: string, expected: string, where = 'job github', of = ofAttest) =>
        `${where}: given the artifact ID ${id}, the script of the step before its download of ${of} ends ` +
        `with ${ending}, not ${expected}`
      const passed = 'success and the output ""'
      const refused = 'a failure and the output ""'

      it('refuses what is not one ID: a script that checks nothing lets them pass', () => {
        assert.deepEqual(
          guardProblemsAfter(() => 'true\n'),
          [
            ends('""', passed, refused),
            ends('"12a"', passed, refused),
            ends('"-1"', passed, refused),
            ends('"1,2"', passed, refused),
            ends('"1\\n2"', passed, refused),
          ],
        )
      })

      it('lets one ID pass, and hands nothing on', () => {
        assert.deepEqual(
          guardProblemsAfter(() => 'exit 1\n'),
          [ends('"1234567890"', refused, passed), ends('"7"', refused, passed)],
        )
        assert.deepEqual(
          guardProblemsAfter((script) => `${script}echo "id=$ARTIFACT_ID" >> "$GITHUB_OUTPUT"\n`),
          [
            ends('"1234567890"', 'success and the output "id=1234567890\\n"', passed),
            ends('"7"', 'success and the output "id=7\\n"', passed),
          ],
        )
      })

      it('runs the check before every download, in both workflows', () => {
        const downloads = [
          ['job attest', 'attest', '${{ needs.build.outputs.forms-id }}'],
          ['job attest', 'attest', '${{ needs.check.outputs.binaries-id }}'],
          ['job npm', 'npm', '${{ needs.build.outputs.package-id }}'],
          ['check.yml: job try-binary', 'try-binary', '${{ needs.binaries.outputs.artifact-id }}'],
        ]
        for (const [where, job, id] of downloads)
          assert.deepEqual(
            guardProblemsAfter(() => 'exit 1\n', job, id),
            [ends('"1234567890"', refused, passed, where, id), ends('"7"', refused, passed, where, id)],
          )
      })
    })
  })

  describe('as the gate runs it', () => {
    /** What main ends with in a copy of the workflows, after `change` to the text of release.yml; it prints nothing. */
    const mainAfter = (change: (text: string) => string) => {
      const root = mkdtempSync(join(tmpdir(), 'check-release-'))
      const { log, error } = console
      console.log = console.error = () => {}
      try {
        for (const [file, content] of [
          [FILE, change(text)],
          [CHECK_FILE, checkText],
        ] as const) {
          mkdirSync(dirname(join(root, file)), { recursive: true })
          writeFileSync(join(root, file), content)
        }
        return main(root)
      } finally {
        Object.assign(console, { log, error })
        rmSync(root, { recursive: true, force: true })
      }
    }
    const guard = 'if [[ ! "$ARTIFACT_ID" =~ ^[0-9]+$ ]]; then'
    const ofGuard = '        env:\n          ARTIFACT_ID: ${{ needs.attest.outputs.artifact-id }}\n'

    it('ends with 0 when every rule holds', () => {
      assert.equal(
        mainAfter((text) => text),
        0,
      )
    })

    it('ends with 1 when a rule of the workflow does not hold', () => {
      assert.equal(
        mainAfter((text) => replaced(text, ofGuard, `        continue-on-error: true\n${ofGuard}`)),
        1,
      )
    })

    it(
      'ends with 1 when a script that checks an ID does not hold',
      { skip: artifactScript.obstacle() ?? false },
      () => {
        assert.equal(
          mainAfter((text) => text.replaceAll(guard, 'if false; then')),
          1,
        )
      },
    )

    it(
      'ends with 1 when the script of the version job does not hold',
      { skip: versionScript.obstacle() ?? false },
      () => {
        assert.equal(
          mainAfter((text) => replaced(text, 'if [[ ! "$version" =~ $canonical ]]', 'if false')),
          1,
        )
      },
    )

    it('ends with 2 when the workflow cannot be read', () => {
      assert.equal(
        mainAfter(() => 'jobs: [build]'),
        2,
      )
    })
  })
})
