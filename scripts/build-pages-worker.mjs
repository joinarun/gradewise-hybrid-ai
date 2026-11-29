import { createHash } from 'node:crypto'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const output = resolve('dist-pages')
const template = await readFile(new URL('./pages-worker.js', import.meta.url), 'utf8')
const files = (await readdir(output, { recursive: true, withFileTypes: true }))
  .filter(entry => entry.isFile() && entry.name !== 'service-worker.js')
  .map(entry => resolve(entry.parentPath, entry.name).slice(output.length + 1).replaceAll('\\', '/'))
  .sort()
if (!files.includes('index.html')) throw new Error('The Pages build is missing index.html.')

const hash = createHash('sha256').update(template)
for (const file of files) hash.update(file).update('\0').update(await readFile(resolve(output, file)))

const manifest = 'const BUILD_VERSION = ' + JSON.stringify(hash.digest('hex')) + '\n'
  + 'const BUILD_FILES = ' + JSON.stringify(files, null, 2) + '\n'
await writeFile(resolve(output, 'service-worker.js'), manifest + template)
