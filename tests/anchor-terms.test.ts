import {it,expect} from 'vitest'
import {termMatches} from '../src/pilot/anchor-terms'
it('preserves source spelling, UTF-16 offsets, and every literal choice',()=>{
  expect(termMatches('🚢 Piercing the mist at PIER','pier')).toEqual([{from:3,text:'Pier'},{from:24,text:'PIER'}])
  expect(termMatches('one [a+b]','[a+b]')).toEqual([{from:4,text:'[a+b]'}])
  expect(termMatches('İ Pier','pier')).toEqual([{from:2,text:'Pier'}])
})
it('excludes questions, broken graphemes, empty and oversized spans',()=>{
  expect(termMatches('Cafe\u0301','Cafe')).toEqual([])
  expect(termMatches('👩‍💻','👩')).toEqual([])
  expect(termMatches('Where is Pier？','Pier')).toEqual([])
  expect(termMatches('a',' ')).toEqual([])
  expect(termMatches('a'.repeat(81),'a'.repeat(81))).toEqual([])
})
