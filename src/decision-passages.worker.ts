import {decisionPassages} from './decision-passages'

self.onmessage=(event:MessageEvent<{text:string;offset:number}>)=>
  self.postMessage(decisionPassages(event.data.text,event.data.offset))
