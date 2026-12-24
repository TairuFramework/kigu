import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'

export function createPackageNames() {
  const byFolder = new Map()
  const byPath = new Map()

  function ofFolder(folder) {
    if (byFolder.has(folder)) return byFolder.get(folder)

    const manifest = join(folder, 'package.json')
    const own = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')).name : undefined
    const parent = dirname(folder)
    const name = own ?? (parent === folder ? undefined : ofFolder(parent))
    byFolder.set(folder, name)
    return name
  }

  return function packageName(path) {
    if (!byPath.has(path)) {
      byPath.set(path, ofFolder(dirname(existsSync(path) ? realpathSync(path) : path)))
    }
    return byPath.get(path)
  }
}
