// node --experimental-strip-types checks/util.check.ts
import assert from 'node:assert/strict'
import { matchPath } from '../src/util.ts'

const files = ['src/ai/dial/request/ResponsesRequestTest.java', 'src/ai/dial/request/ResponsesRequest.java',
  'src/ai/dial/messages/MessagesJsonTest.java', 'src/ai/dial/messages/MessagesJson.java', 'src/ai/dial/Api.java']
const rank = (q: string) => files.flatMap((p) => { const m = matchPath(q, p); return m ? [{ p, ...m }] : [] })
  .sort((a, b) => a.score - b.score).map((x) => x.p)
assert.equal(rank('ResponsesRequest')[0], 'src/ai/dial/request/ResponsesRequest.java')
assert.equal(rank('MessagesJson')[0], 'src/ai/dial/messages/MessagesJson.java')
assert.equal(rank('mjt')[0], 'src/ai/dial/messages/MessagesJsonTest.java')
assert.equal(rank('dial/api')[0], 'src/ai/dial/Api.java')
assert.deepEqual(matchPath('api', 'src/ai/dial/Api.java')!.idx, [12, 13, 14])
console.log('ok')
