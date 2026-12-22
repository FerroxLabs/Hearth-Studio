import {it,expect} from 'vitest'
import {jsonRows} from '../src/import/rows'
const read=(s:string,ext='json')=>jsonRows(new TextEncoder().encode(s),ext)
it('keeps line references after exclusions and preserves different null and missing values',()=>{
  const result=read('{"id":"001","name":null}\ninvalid\n{"id":"002","children":[1,2]}','jsonl')
  expect(result.errors).toEqual([2])
  expect(result.text).toBe('Source line,id,name,children\r\n1,001,null,\r\n3,002,,"[1,2]"')
})
it('rejects precision loss, invalid lines and non-roundtrippable nul',()=>{
  expect(()=>read('[{"id":1},\n{"x":}]')).toThrow(/line 2/)
  expect(()=>read('[{"ids":[9007199254740993]}]')).toThrow(/identifiers/)
  expect(()=>read('[{"x":0.1234567890123456789}]')).toThrow(/precision/)
  expect(()=>read('[{"x":"\\u0000"}]')).toThrow(/NUL/)
})
