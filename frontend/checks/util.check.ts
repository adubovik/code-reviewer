// node --experimental-strip-types checks/util.check.ts
import assert from 'node:assert/strict'
import { formatQuestions, matchPath } from '../src/util.ts'

const files = ['src/ai/dial/request/ResponsesRequestTest.java', 'src/ai/dial/request/ResponsesRequest.java',
  'src/ai/dial/messages/MessagesJsonTest.java', 'src/ai/dial/messages/MessagesJson.java', 'src/ai/dial/Api.java']
const rank = (q: string) => files.flatMap((p) => { const m = matchPath(q, p); return m ? [{ p, ...m }] : [] })
  .sort((a, b) => a.score - b.score).map((x) => x.p)
assert.equal(rank('ResponsesRequest')[0], 'src/ai/dial/request/ResponsesRequest.java')
assert.equal(rank('MessagesJson')[0], 'src/ai/dial/messages/MessagesJson.java')
assert.equal(rank('mjt')[0], 'src/ai/dial/messages/MessagesJsonTest.java')
assert.equal(rank('dial/api')[0], 'src/ai/dial/Api.java')
assert.deepEqual(matchPath('api', 'src/ai/dial/Api.java')!.idx, [12, 13, 14])

const q = (id: number, line: number, end_line: number | null, ref: string | null, body: string) => ({ id, path: 'a.py', line, end_line, ref, body })
const qs = [q(1, 3, 3, null, 'why?\n'), q(2, 5, 9, 'abc123', 'and this?')]
assert.equal(formatQuestions(qs), 'Comment #1:\na.py:3\nwhy?\n\nComment #2:\na.py:5-9 @ abc123\nand this?')
assert.equal(formatQuestions(qs, new Set([2])), 'Comment #2:\na.py:5-9 @ abc123\nand this?') // keeps its number
console.log('ok')
