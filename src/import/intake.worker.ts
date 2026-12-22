import {ods} from './ods'
import {jsonRows} from './rows'
import {workbook} from './workbook'
import {convertDocument} from './documents'

self.onmessage=async({data:{bytes,extension,options}})=>{
  try {
    const result=extension==='ods'?ods(bytes,options):extension==='xlsx'?workbook(bytes,options)
      : ['json','jsonl','ndjson'].includes(extension)?jsonRows(bytes,extension)
      : await convertDocument(bytes,extension)
    self.postMessage({result})
  }catch(e){ self.postMessage({error:e instanceof Error?e.message:'Unreadable document. Choose another copy.'}) }
}
