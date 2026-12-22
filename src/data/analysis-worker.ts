import { analyzeData } from './analysis'
import { aggregateBriefWithPreview } from './analysis-brief'
import type { AnalysisInput, AnalysisResult } from './analysis-client'

self.onmessage = ({ data }: MessageEvent<AnalysisInput>) => {
  const rowEvidence: string[] = []
  const result: AnalysisResult = { answer: data.columns ? '' : analyzeData(data.text, data.kind, data.sourceRows, undefined, rowEvidence), rowEvidence }
  if (data.columns) {
    try {
      const { brief, preview } = aggregateBriefWithPreview(data.text, data.kind, data.columns, data.sourceRows, data.comparison)
      result.brief = brief
      result.preview = preview
    }
    catch (error) { result.briefError = (error as Error).message }
  }
  self.postMessage(result)
}
