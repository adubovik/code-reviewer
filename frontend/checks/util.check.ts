// node --experimental-strip-types checks/util.check.ts
import assert from 'node:assert/strict'
import { formatForLlm, matchPath } from '../src/util.ts'

const files = ['src/ai/dial/request/ResponsesRequestTest.java', 'src/ai/dial/request/ResponsesRequest.java',
  'src/ai/dial/messages/MessagesJsonTest.java', 'src/ai/dial/messages/MessagesJson.java', 'src/ai/dial/Api.java']
const rank = (q: string) => files.flatMap((p) => { const m = matchPath(q, p); return m ? [{ p, ...m }] : [] })
  .sort((a, b) => a.score - b.score).map((x) => x.p)
assert.equal(rank('ResponsesRequest')[0], 'src/ai/dial/request/ResponsesRequest.java')
assert.equal(rank('MessagesJson')[0], 'src/ai/dial/messages/MessagesJson.java')
assert.equal(rank('mjt')[0], 'src/ai/dial/messages/MessagesJsonTest.java')
assert.equal(rank('dial/api')[0], 'src/ai/dial/Api.java')
assert.deepEqual(matchPath('api', 'src/ai/dial/Api.java')!.idx, [12, 13, 14])

const c = (path: string, line: number | null, end_line: number | null, ref: string | null, head_sha: string, body: string) => ({ path, line, end_line, ref, head_sha, body })
assert.equal(formatForLlm([c('a.py', 3, 3, null, 'H', 'why?\n'), c('a.py', 5, 9, 'abc', 'H', 'and this?'), c('b.py', 2, null, null, 'OLD', 'moved?'), c('c.md', null, null, null, 'H', 'note')], 'H'),
  'Comment #1:\na.py:3\nwhy?\n\nComment #2:\na.py:5-9 @ abc\nand this?\n\nComment #3:\nb.py:2 @ OLD\nmoved?\n\nComment #4:\nc.md\nnote')
console.log('ok')
