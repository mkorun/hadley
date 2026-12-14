import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { init } from '../init.ts'

// What `hadley dev` answers an address with: a page with the editor, a file as Vite serves it, or the site's 404 page.
// Asked of the real server, since Vite decides half of it.

let dir: string
let site: string
let origin: string
let child: ChildProcess | undefined
let output = ''

async function unusedPort(): Promise<number> {
  const server = createServer()
  server.listen(0, 'localhost')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('expected a TCP address')
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  return address.port
}

/** Resolves once `hadley dev` has finished its first build: it says this line as it starts, and after each build. */
async function built(): Promise<void> {
  const deadline = Date.now() + 30_000
  while (output.split('(no keyboard: not a terminal)').length < 3) {
    if (child?.exitCode !== null) throw new Error(`hadley dev stopped:\n${output}`)
    if (Date.now() > deadline) throw new Error(`hadley dev did not finish its first build:\n${output}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

const written = (path: string) => readFile(join(site, '.hadley', 'dev', path), 'utf-8')

// the part of a page up to where the server puts its scripts in
const untilScripts = (html: string) => html.slice(0, html.indexOf('</head>'))

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'hadley-dev-server-'))
  site = join(dir, 'site')
  await init(site, ['en'], 'hems', 'blank')
  await appendFile(join(site, 'config.lima'), '\ndev:\n  editor: true\n')
  // a page whose address holds dots, and a file beside it
  const bundle = join(site, 'content', 'notes', '[2026-12-14-v1.2.0]')
  await mkdir(bundle, { recursive: true })
  await writeFile(join(bundle, '2026-12-14-v1.2.0.md'), '---\ntitle: Release 1.2.0\n---\nSee [the table](table.csv).\n')
  await writeFile(join(bundle, 'table.csv'), 'a,b\n1,2\n')
  // a file of the site without a dot in its name
  await mkdir(join(site, 'theme', 'static', 'downloads'), { recursive: true })
  await writeFile(join(site, 'theme', 'static', 'downloads', 'LICENSE'), 'A licence.\n')

  const port = await unusedPort()
  origin = `http://localhost:${port}`
  const home = join(dir, 'home')
  child = spawn(process.execPath, [join(import.meta.dirname, '..', '..', 'hadley.ts'), 'dev', '--port', `${port}`], {
    cwd: site,
    // nothing of the machine's own configuration
    env: { ...process.env, NO_COLOR: '1', HOME: home, XDG_CONFIG_HOME: join(home, 'config') },
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 120_000,
  })
  child.stdout!.on('data', (chunk: Buffer) => (output += chunk.toString()))
  child.stderr!.on('data', (chunk: Buffer) => (output += chunk.toString()))
  await built()
})

after(async () => {
  if (child && child.exitCode === null) {
    const exited = once(child, 'exit')
    child.kill('SIGTERM')
    await exited
  }
  await rm(dir, { recursive: true, force: true })
})

describe('an address of hadley dev', () => {
  it('that ends in / is a page, also with a dot: it gets the editor and the soft refresh', async () => {
    const response = await fetch(`${origin}/notes/2026-12-14-v1.2.0/`)
    const html = await response.text()
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8')
    assert.ok(html.startsWith(untilScripts(await written('notes/2026-12-14-v1.2.0/index.html'))))
    assert.ok(html.includes('<script type="module" src="/__hadley/editor/main.ts"></script>'))
    assert.ok(html.includes('<script type="module" src="/__hadley/editor/refresh/index.ts"></script>'))
  })

  it('with a dot that does not end in / is a file, which Vite serves as it is', async () => {
    const response = await fetch(`${origin}/notes/2026-12-14-v1.2.0/table.csv`)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'text/csv')
    assert.equal(await response.text(), 'a,b\n1,2\n')
  })

  // review 2026-12-14: what the output holds does not decide. With a dot the address is Vite's, which also makes a
  // module of a TypeScript source: no build leaves one in the output (lib/theme-files.ts compiles a theme's), so the
  // test puts one there
  it('with a dot is a file also where the output has none of that name: Vite serves a module from its .ts', async () => {
    await writeFile(join(site, '.hadley', 'dev', 'assets', 'val.ts'), 'export const val: number = 1\n')
    const response = await fetch(`${origin}/assets/val.js`)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'text/javascript')
    assert.match(await response.text(), /^export const val = 1;/)
  })

  it('that the output has no page for gets the 404 page of the site', async () => {
    const response = await fetch(`${origin}/nothing`)
    const html = await response.text()
    assert.equal(response.status, 404)
    assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8')
    assert.ok(html.startsWith(untilScripts(await written('errors/404/index.html'))))
    assert.ok(html.includes('<script type="module" src="/__hadley/editor/main.ts"></script>'))
  })

  // review 2026-12-14: as at main. Given to Vite, the file came as JavaScript, with other bytes than it has
  it('without a dot is a page also where the output holds a file of that name: it gets the 404 page', async () => {
    assert.equal(await written('downloads/LICENSE'), 'A licence.\n')
    const response = await fetch(`${origin}/downloads/LICENSE`)
    const html = await response.text()
    assert.equal(response.status, 404)
    assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8')
    assert.ok(html.startsWith(untilScripts(await written('errors/404/index.html'))))
  })
})
