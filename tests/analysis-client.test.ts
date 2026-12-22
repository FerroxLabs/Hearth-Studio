import { afterEach, expect, test, vi } from 'vitest'
import { startAnalysis, type AnalysisResult } from '../src/data/analysis-client'

class FakeWorker {
  static instance: FakeWorker
  postMessage = vi.fn()
  terminate = vi.fn()
  onmessage?: (event: {data: AnalysisResult}) => void
  onerror?: () => void
  onmessageerror?: () => void
  constructor() { FakeWorker.instance = this }
}
afterEach(() => vi.unstubAllGlobals())

test('cancellation terminates the worker and rejects even if its answer arrives late', async () => {
  vi.stubGlobal('Worker', FakeWorker)
  const input = {text: 'A,B\nx,10', kind: 'csv', sourceRows: [22]}
  const job = startAnalysis(input)
  const worker = FakeWorker.instance
  expect(worker.postMessage).toHaveBeenCalledWith(input)
  const rejected = expect(job.result).rejects.toMatchObject({name: 'AbortError'})
  job.cancel()
  worker.onmessage?.({data: {answer:'late',rowEvidence:[]}})
  await rejected
  expect(worker.terminate).toHaveBeenCalledTimes(1)
})

test('completed worker returns evidence and is cleaned up exactly once', async () => {
  vi.stubGlobal('Worker', FakeWorker)
  const job = startAnalysis({text:'Region,Amount\nEast,10',kind:'csv'})
  const worker = FakeWorker.instance
  const result = {answer:'Amount total: 10',rowEvidence:['row 2']}
  worker.onmessage?.({data:result})
  expect(await job.result).toEqual(result)
  job.cancel()
  expect(worker.terminate).toHaveBeenCalledTimes(1)
})
