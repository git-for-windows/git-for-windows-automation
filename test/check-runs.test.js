const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { generateKeyPairSync } = require('node:crypto')
const { updateCheckRun, initCheckRunState } = require('../check-runs')
require('../github-api-request')

const initialOutput = {
  title: 'Tag Git @abc',
  summary: 'Tag Git @abc',
  text: 'For details, see this run.'
}
const version = 'v2.98.0-rc0.windows.1-9-ge5042aab3e-20261208071510'
const title = `Tag Git ${version} @abc`
const tagged = `Tagged Git ${version}`

function mockApi(t, handler) {
  t.mock.method(
    require.cache[require.resolve('../github-api-request')], 'exports',
    async (context, token, method, path, payload) => {
      assert.equal(token, 'token')
      return handler(method, path, payload)
    }
  )
  const delays = []
  t.mock.method(global, 'setTimeout', (resolve, delay) => {
    delays.push(delay)
    resolve()
  })
  return delays
}

test('an accepted request must contain the requested update', async t => {
  for (const field of [
    null, 'id', 'title', 'summary', 'text', 'status', 'conclusion', 'output'
  ]) {
    await t.test(field || 'matching response', async t => {
      const delays = mockApi(t, (method, path, payload) => {
        if (method === 'GET') return { output: { ...initialOutput } }
        assert.equal(method, 'PATCH')
        const response = {
          id: 123, ...payload, output: { ...payload.output }
        }
        if (field in initialOutput) response.output[field] = 'old value'
        else if (field) delete response[field]
        return response
      })
      const update = updateCheckRun(
        console, 'token', 'owner', 'repo', 123,
        tagged, 'success', title, title
      )
      if (field) {
        await assert.rejects(update, /Check Run 123/)
        assert.deepEqual(delays, [5000, 10000, 20000])
      } else assert.deepEqual(await update, {
        title, summary: title, text: `${initialOutput.text}\n${tagged}`
      })
    })
  }
})

test('a failed update is retried with the same request', async t => {
  const patches = []
  const delays = mockApi(t, (method, path, payload) => {
    if (method === 'GET') return { output: { ...initialOutput } }
    patches.push(payload)
    if (patches.length === 1) throw { statusCode: 502 }
    const response = { id: 123, ...payload, output: { ...payload.output } }
    if (patches.length === 2) response.output.text = 'old value'
    return response
  })
  assert.deepEqual(await updateCheckRun(
    console, 'token', 'owner', 'repo', 123,
    tagged, 'success', title, title
  ), { title, summary: title, text: `${initialOutput.text}\n${tagged}` })
  assert.deepEqual(delays, [5000, 10000])
  assert.equal(patches.length, 3)
  assert.deepEqual(patches[2], patches[0])
})

async function mockCheckRunState(t, readBack) {
  const stateFile = 'check-runs.test.state'
  const run = { reads: 0, ignoreUpdate: false }
  const readFileSync = fs.readFileSync
  const existsSync = fs.existsSync
  t.mock.method(fs, 'existsSync', path =>
    path === stateFile ? run.stored !== undefined : existsSync(path))
  t.mock.method(fs, 'readFileSync', (path, ...args) =>
    path === stateFile ? Buffer.from(run.stored) : readFileSync(path, ...args))
  t.mock.method(fs, 'writeFileSync', (path, data) => {
    assert.equal(path, stateFile)
    run.stored = data
  })

  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  run.init = () => initCheckRunState(
    console, undefined, 1, privateKey, 'owner', 'repo', stateFile
  )
  run.current = {
    id: 123, status: 'in_progress', conclusion: null,
    output: { ...initialOutput }
  }
  mockApi(t, (method, path, payload) => {
    if (method === 'GET' && path.endsWith('/check-runs')) {
      return { check_runs: [{ name: 'tag-git', ...run.current }] }
    }
    if (method === 'GET') {
      run.reads++
      return readBack(run.current)
    }
    assert.equal(method, 'PATCH')
    if (!run.ignoreUpdate) {
      run.current = {
        ...run.current, ...payload, output: { ...payload.output }
      }
    }
    return structuredClone(run.current)
  })

  const state = await run.init()
  state.accessToken = 'token'
  state.expiresAt = new Date(Date.now() + 3600000).toISOString()
  await state.get(
    'abc', 'tag-git', initialOutput.title,
    initialOutput.summary, initialOutput.text
  )
  return run
}

test('the final step keeps the version even when GET returns old data',
  async t => {
    const run = await mockCheckRunState(t, current =>
      ({ ...current, output: { ...initialOutput } }))
    await (await run.init()).update(tagged, undefined, title, title)
    await (await run.init()).update('Done!.', 'success')

    assert.deepEqual(run.current.output, {
      title,
      summary: title,
      text: `${initialOutput.text}\n${tagged}\nDone!.`
    })
    assert.equal(run.current.status, 'completed')
    assert.equal(run.current.conclusion, 'success')
    assert.equal(run.reads, 1)

    const finalState = await run.init()
    const confirmedState = run.stored
    run.ignoreUpdate = true
    await assert.rejects(finalState.update('Not accepted'), /Check Run 123/)
    assert.equal(run.stored, confirmedState)
  }
)

test('jobs restoring a copied state file read the Check Run from GitHub',
  async t => {
    const job = process.env.GITHUB_JOB
    t.after(() => {
      if (job === undefined) delete process.env.GITHUB_JOB
      else process.env.GITHUB_JOB = job
    })
    // like git-artifacts.yml, where the pkg job's state is restored elsewhere
    process.env.GITHUB_JOB = 'pkg'
    const run = await mockCheckRunState(t, structuredClone)
    await (await run.init()).update('Built package')
    const copy = run.stored
    process.env.GITHUB_JOB = 'artifacts'
    await (await run.init()).update('Built installer')
    const installer = run.stored
    run.stored = copy
    await (await run.init()).update('Built portable')
    run.stored = installer
    await (await run.init()).update('Validated the installer')
    process.env.GITHUB_JOB = 'sha256sums'
    run.stored = copy
    await (await run.init()).update('Done!.', 'success')

    assert.equal(run.current.output.text, [
      initialOutput.text, 'Built package', 'Built installer',
      'Built portable', 'Validated the installer', 'Done!.'
    ].join('\n'))
  }
)
