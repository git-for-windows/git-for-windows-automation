const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')

const root = path.resolve(__dirname, '..')
const actionPath = '.github/actions/init-g4w-sdk-for-pacman/action.yml'
const sdk = process.env.GIT_SDK_PATH || 'D:\\git-sdk-64'
const cache = path.join(root, '.test-sdk')

function git(args, options = {}) {
  return execFileSync('git', args, { encoding: 'utf8', ...options }).trim()
}

function checkoutScript() {
  let action
  if (process.env.AUTOMATION_REVISION) {
    const revision = git(['rev-parse', '--verify',
      `${process.env.AUTOMATION_REVISION}^{commit}`], { cwd: root })
    action = git(['show', `${revision}:${actionPath}`], { cwd: root })
  } else {
    action = fs.readFileSync(path.join(root, actionPath), 'utf8')
  }
  const step = action.replace(/\r\n/g, '\n')
    .split('    - name: check out git-sdk-64 subset\n')[1]
  const script = step?.split('\n    - name:')[0].split('      run: |\n')[1]
  assert.ok(script, 'SDK checkout step not found')
  return script.replace(/^        /gm, '')
    .replace(/\$\{\{ inputs\.include-makepkg \}\}/g, 'false')
}

function localSubset() {
  let revision = process.env.SDK_REVISION
  if (!revision) {
    try {
      revision = git(['-C', sdk, 'rev-parse', '--verify', 'github/main'])
    } catch {
      revision = 'HEAD'
    }
  }
  revision = git(['-C', sdk, 'rev-parse', '--verify', `${revision}^{commit}`])
  const script = checkoutScript()
  const hash = createHash('sha256').update(script).digest('hex').slice(0, 12)
  const prefix = `${revision.slice(0, 12)}-${hash}-`
  fs.mkdirSync(cache, { recursive: true })
  const existing = fs.readdirSync(cache).find(name =>
    name.startsWith(prefix) && fs.existsSync(path.join(cache, name, 'ready')))
  if (existing) return path.join(cache, existing, '.sdk')

  const dir = fs.mkdtempSync(path.join(cache, prefix))
  git(['clone', '--quiet', '--bare', '--shared', '--single-branch',
    sdk, path.join(dir, '.tmp')])
  git(['--git-dir', path.join(dir, '.tmp'), 'update-ref', '--no-deref',
    'HEAD', revision])
  const env = { ...process.env, GIT_CONFIG_PARAMETERS: "'checkout.workers=56'" }
  execFileSync(path.join(sdk, 'usr', 'bin', 'bash.exe'),
    ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', script],
    { cwd: dir, env, stdio: 'inherit' })
  fs.writeFileSync(path.join(dir, 'ready'), '')
  return path.join(dir, '.sdk')
}

test('SDK subset generates package checksums', () => {
  const subset = process.env.GITHUB_ACTIONS === 'true'
    ? path.join(process.env.GITHUB_WORKSPACE || root, '.sdk') : localSubset()
  fs.mkdirSync(cache, { recursive: true })
  const dir = fs.mkdtempSync(path.join(cache, 'package-'))
  const payload = 'Checksum regression fixture.\n'
  fs.writeFileSync(path.join(dir, 'payload.txt'), payload)
  fs.writeFileSync(path.join(dir, 'PKGBUILD'), [
    'pkgname=sdk-test', 'pkgver=1', 'pkgrel=1', "arch=('any')",
    "source=('payload.txt')", "sha256sums=('SKIP')", 'package() { :; }', ''
  ].join('\n'))

  const env = { ...process.env, MSYSTEM: 'UCRT64', HOME: dir }
  env.PATH = [path.join(subset, 'usr', 'bin'),
    path.join(subset, 'ucrt64', 'bin'), process.env.PATH].join(path.delimiter)
  execFileSync(path.join(subset, 'usr', 'bin', 'bash.exe'),
    ['--noprofile', '--norc', '-e', '-c', 'updpkgsums'],
    { cwd: dir, env, stdio: 'inherit' })
  assert.ok(fs.existsSync(path.join(subset, 'etc', 'makepkg_mingw.d',
    'ucrt64.conf')), 'SDK subset is missing the UCRT64 makepkg configuration')
  const hash = createHash('sha256').update(payload).digest('hex')
  assert.match(fs.readFileSync(path.join(dir, 'PKGBUILD'), 'utf8'),
    new RegExp(hash))
})
