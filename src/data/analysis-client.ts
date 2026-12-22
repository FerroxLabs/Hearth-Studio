import type { AggregatePreview } from './analysis-brief'

export interface AnalysisInput {
  text: string
  kind: string
  sourceRows?: number[]
  columns?: string[]
  comparison?: boolean
}
export interface AnalysisResult {
  answer: string
  rowEvidence: string[]
  brief?: string
  preview?: AggregatePreview
  briefError?: string
}

export function startAnalysis(input: AnalysisInput) {
  const worker = new Worker(new URL('./analysis-worker.ts', import.meta.url))
  let cancel = () => {}
  const result = new Promise<AnalysisResult>((resolve, reject) => {
    let done = false
    const finish = () => {
      if (done) return false
      done = true
      worker.terminate()
      return true
    }
    cancel = () => {
      if (finish()) reject(new DOMException('Analysis cancelled', 'AbortError'))
    }
    worker.onmessage = (event: MessageEvent<AnalysisResult>) => {
      if (finish()) resolve(event.data)
    }
    const failed = () => {
      if (finish()) reject(new Error('Local analysis failed. Choose a smaller scope and try again.'))
    }
    worker.onerror = failed
    worker.onmessageerror = failed
    try { worker.postMessage(input) }
    catch (error) { if (finish()) reject(error) }
  })
  return { result, cancel }
}
