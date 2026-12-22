import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  FILE,
  artifactScript,
  readWorkflow,
  versionScript,
  workflowProblems,
  type ScriptCheck,
  type Workflow,
} from '../check-release.ts'

// What the release workflow guarantees (scripts/check-release.ts): each test takes one guard out of a copy of the
// workflow as it is, and sees the check name the job and the rule.

const text = readFileSync(join(import.meta.dirname, '..', '..', FILE), 'utf8')

// the check reads the workflow with Bun's YAML parser, and Node.js has none
const underNode = !('Bun' in globalThis) && 'Node.js has no YAML parser to read the workflow with'

/** What the check finds after `change` to a copy of the parsed workflow; `changed` is the text it was read from. */
function problemsAfter(change: (workflow: Workflow) => void, changed = text): string[] {
  const workflow = readWorkflow(changed)
  change(workflow)
  return workflowProblems(workflow, changed)
}

const step = (workflow: Workflow, job: string, id: string) => workflow.jobs[job]!.steps.find((step) => step.id === id)!
const lastStep = (workflow: Workflow, job: string) => workflow.jobs[job]!.steps.at(-1)!

/** What `check` finds after `change` to the script of the step `id` of `job`. */
function scriptProblemsAfter(check: ScriptCheck, job: string, id: string, change: (script: string) => string) {
  const workflow = readWorkflow(text)
  const changed = step(workflow, job, id)
  changed.run = change(changed.run!)
  return check.problems(workflow)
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
          'job attest: it does not need check',
          'job attest: it does not need build',
          'job github: it publishes without waiting for check, build',
        ],
      )
    })

    it('makes github and npm both need attest', () => {
      assert.deepEqual(
        problemsAfter((workflow) => (workflow.jobs.github!.needs = ['version'])),
        ['job github: it does not need attest', 'job github: it publishes without waiting for check, build, attest'],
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
          'job attest: it does not need check',
          'job github: it publishes without waiting for check',
          'job npm: it publishes without waiting for check',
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
      const binaries = '${{ needs.check.outputs.binaries-id }}'
      // the copy has a `uses:` less than the text then, which the check names too
      assert.ok(
        problemsAfter((workflow) =>
          workflow.jobs.attest!.steps.splice(download(workflow, 'attest', binaries), 1),
        ).includes(
          `job attest: it downloads ["\${{ needs.build.outputs.forms-id }}"], ` +
            `not ["\${{ needs.build.outputs.forms-id }}","${binaries}"]`,
        ),
      )
      assert.ok(
        problemsAfter((workflow) => workflow.jobs.build!.steps.push({ ...workflow.jobs.npm!.steps.at(-2)! })).includes(
          `job build: it downloads ["${ofBuild}"], not []`,
        ),
      )
    })

    it('checks the ID right before each download', () => {
      const unchecked = `job npm: the step right before its download of ${ofBuild} does not check that ID (ARTIFACT_ID)`
      assert.deepEqual(
        problemsAfter((workflow) => workflow.jobs.npm!.steps.splice(download(workflow, 'npm', ofBuild) - 1, 1)),
        [unchecked],
      )
      assert.deepEqual(
        problemsAfter((workflow) => (workflow.jobs.npm!.steps[download(workflow, 'npm', ofBuild) - 1]!.env = {})),
        [unchecked],
      )
      assert.deepEqual(
        problemsAfter(
          (workflow) => (workflow.jobs.npm!.steps[download(workflow, 'npm', ofBuild) - 1]!.run = undefined),
        ),
        [unchecked],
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
    })

    it('makes attest hand on the ID its step artifact checked, which is that of its upload', () => {
      const unchecked = '${{ steps.upload.outputs.artifact-id }}'
      assert.deepEqual(
        problemsAfter((workflow) => (workflow.jobs.attest!.outputs['artifact-id'] = unchecked)),
        [
          'job attest: its output artifact-id is not the ID its step artifact checked (${{ steps.artifact.outputs.id }})',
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
      assert.deepEqual(versionScript.problems(readWorkflow(text)), [])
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
      assert.deepEqual(versionScript.problems(workflow), ['job version: it has no step version with a script'])
    })
  })

  describe('the scripts that check the ID of an artifact', { skip: artifactScript.obstacle() ?? false }, () => {
    const artifactProblemsAfter = (change: (script: string) => string) =>
      scriptProblemsAfter(artifactScript, 'attest', 'artifact', change)
    const handsOn = (id: string, output: string) =>
      `job attest: given the artifact ID ${id}, the script of its step artifact ends with success and the output ` +
      `${output}, not a failure and the output ""`

    it('hands on an ID of digits and refuses any other', () => {
      assert.deepEqual(artifactScript.problems(readWorkflow(text)), [])
    })

    it('refuses what is not one ID: a script that only hands it on takes them', () => {
      assert.deepEqual(
        artifactProblemsAfter(() => 'echo "id=$ARTIFACT_ID" >> "$GITHUB_OUTPUT"\n'),
        [
          handsOn('""', '"id=\\n"'),
          handsOn('"12a"', '"id=12a\\n"'),
          handsOn('"1,2"', '"id=1,2\\n"'),
          handsOn('"1\\n2"', '"id=1\\n2\\n"'),
        ],
      )
    })

    it('refuses an ID that only holds digits', () => {
      assert.deepEqual(
        artifactProblemsAfter((script) => replaced(script, '^[0-9]+$', '[0-9]+')),
        [handsOn('"12a"', '"id=12a\\n"'), handsOn('"1,2"', '"id=1,2\\n"'), handsOn('"1\\n2"', '"id=1\\n2\\n"')],
      )
    })

    it('is the script of the step artifact', () => {
      const workflow = readWorkflow(text)
      step(workflow, 'attest', 'artifact').run = undefined
      assert.deepEqual(artifactScript.problems(workflow), ['job attest: it has no step artifact with a script'])
    })

    it('checks the IDs build hands on too', () => {
      assert.deepEqual(
        scriptProblemsAfter(artifactScript, 'build', 'forms-artifact', (script) =>
          replaced(script, '^[0-9]+$', '^[0-9]*$'),
        ),
        [
          'job build: given the artifact ID "", the script of its step forms-artifact ends with success and the ' +
            'output "id=\\n", not a failure and the output ""',
        ],
      )
    })

    describe('before a download', () => {
      const ofAttest = '${{ needs.attest.outputs.artifact-id }}'
      const guardProblemsAfter = (change: (script: string) => string) => {
        const workflow = readWorkflow(text)
        const steps = workflow.jobs.github!.steps
        const guard = steps[steps.findIndex((step) => step.with['artifact-ids'] === ofAttest) - 1]!
        guard.run = change(guard.run!)
        return artifactScript.problems(workflow)
      }
      const ends = (id: string, ending: string, expected: string) =>
        `job github: given the artifact ID ${id}, the script of the step before its download of ${ofAttest} ends ` +
        `with ${ending}, not ${expected}`
      const passed = 'success and the output ""'
      const refused = 'a failure and the output ""'

      it('refuses what is not one ID: a script that checks nothing lets them pass', () => {
        assert.deepEqual(
          guardProblemsAfter(() => 'true\n'),
          [
            ends('""', passed, refused),
            ends('"12a"', passed, refused),
            ends('"1,2"', passed, refused),
            ends('"1\\n2"', passed, refused),
          ],
        )
      })

      it('lets one ID pass, and hands nothing on', () => {
        assert.deepEqual(
          guardProblemsAfter(() => 'exit 1\n'),
          [ends('"1234567890"', refused, passed)],
        )
        assert.deepEqual(
          guardProblemsAfter((script) => `${script}echo "id=$ARTIFACT_ID" >> "$GITHUB_OUTPUT"\n`),
          [ends('"1234567890"', 'success and the output "id=1234567890\\n"', passed)],
        )
      })
    })
  })
})
