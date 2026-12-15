// For the restart test, let the real dev build read the article only once the requests named by the test have arrived.
// Node publishes request.start before it calls the server's handler; the build resumes on the next microtask.
import { channel } from 'node:diagnostics_channel'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'

const waiting = new Set(process.env.HADLEY_TEST_ROUTES.split(','))
const received = Promise.withResolvers()
channel('http.server.request.start').subscribe(({ request }) => {
  const [, prefix, route] = new URL(request.url, 'http://localhost').pathname.split('/')
  if (prefix === '__hadley') waiting.delete(route)
  if (!waiting.size) received.resolve()
})

const read = fs.readFile
fs.readFile = async (file, ...options) => {
  if (file === process.env.HADLEY_TEST_ARTICLE) await received.promise
  return read(file, ...options)
}
syncBuiltinESMExports()
