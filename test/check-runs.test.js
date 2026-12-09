const test = require('node:test')
const assert = require('node:assert/strict')
const { updateCheckRun } = require('../check-runs')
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
}

test('an accepted request must contain the requested update', async t => {
  for (const field of [
    null, 'id', 'title', 'summary', 'text', 'status', 'conclusion', 'output'
  ]) {
    await t.test(field || 'matching response', async t => {
      mockApi(t, (method, path, payload) => {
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
      if (field) await assert.rejects(update, /Check Run 123/)
      else assert.equal(await update, `${initialOutput.text}\n${tagged}`)
    })
  }
})
