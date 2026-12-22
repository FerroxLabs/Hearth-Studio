import { packSource } from './table-transfer'

self.onmessage = (event: MessageEvent<{ text: string; kind: string; revision: number }>) => {
  const { text, kind, revision } = event.data
  try {
    const packed=packSource(text,kind)
    self.postMessage({revision,packed},{transfer:[packed.spans.buffer]})
  }
  catch (error) { self.postMessage({ revision, error: (error as Error).message }) }
}
