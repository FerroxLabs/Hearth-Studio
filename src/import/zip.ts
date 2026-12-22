import { inflateSync } from 'fflate'

const MiB = 1024 * 1024
const utf8 = new TextDecoder('utf-8',{fatal:true})
const crcTable = Uint32Array.from({length:256},(_,n)=>{
  for(let i=0;i<8;i++) n=(n>>>1)^((n&1)?0xedb88320:0)
  return n
})

function crc32(data:Uint8Array) {
  let crc = 0xffffffff
  for (const byte of data) crc = (crc>>>8) ^ crcTable[(crc^byte)&255]
  return (~crc)>>>0
}

function requireZip(ok:unknown): asserts ok {
  if(!ok) throw new Error('The Office package is incomplete, unsafe or unsupported. No draft was created.')
}

// Parse the central directory before inflating. Never extract to the file system.
// ZIP64 and split archives are deliberately outside the bounded intake contract.
export function readOffice(bytes:Uint8Array):Record<string,Uint8Array> {
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  const u16 = (i:number)=>view.getUint16(i,true)
  const u32 = (i:number)=>view.getUint32(i,true)
  requireZip(bytes.length>=22 && bytes.length<=32*MiB && u32(0)===0x04034b50)
  let end=bytes.length-22
  const floor=Math.max(0,end-65535)
  while(end>=floor && (u32(end)!==0x06054b50 || end+22+u16(end+20)!==bytes.length)) end--
  requireZip(end>=floor && u32(end+4)===0 && u16(end+8)===u16(end+10))
  const count=u16(end+10), central=u32(end+16)
  requireZip(count>0 && count<=2048 && central+u32(end+12)===end)
  const names=new Set<string>()
  const entries=[]
  let cursor=central, expanded=0
  for(let i=0;i<count;i++) {
    requireZip(cursor+46<=end && u32(cursor)===0x02014b50 && u16(cursor+34)===0)
    const flags=u16(cursor+8), method=u16(cursor+10), crc=u32(cursor+16)
    const compressed=u32(cursor+20), size=u32(cursor+24), length=u16(cursor+28), local=u32(cursor+42)
    if (flags&0x41) throw new Error('Password-protected Office documents cannot be imported.')
    requireZip((method===0 || method===8) && length>0 && length<=1024 && cursor+46+length<=end)
    requireZip((u32(cursor+38)>>>28)!==10)
    const name=utf8.decode(bytes.subarray(cursor+46,cursor+46+length))
    const key=name.normalize('NFC').toLowerCase()
    requireZip(!names.has(key) && !/[\\:\x00-\x1f]/.test(name))
    requireZip(name.replace(/\/$/,'').split('/').every(part=>part && part!=='.' && part!=='..'))
    names.add(key)
    expanded+=size
    if (size>24*MiB || expanded>64*MiB) throw new Error('Expanded Office content exceeds the import limit.')
    requireZip(local+30<=central && u32(local)===0x04034b50 && u16(local+6)===flags && u16(local+8)===method)
    const start=local+30+length+u16(local+28)
    requireZip(start+compressed<=central && u16(local+26)===length && utf8.decode(bytes.subarray(local+30,local+30+length))===name)
    if (!(flags&8)) requireZip(u32(local+14)===crc && u32(local+18)===compressed && u32(local+22)===size)
    entries.push({name,local,start,compressed,size,crc,method})
    cursor+=46+length+u16(cursor+30)+u16(cursor+32)
  }
  requireZip(cursor===end)
  const files:Record<string,Uint8Array>=Object.create(null)
  let previous=0
  for(const {name,local,start,compressed,size,crc,method} of entries.sort((a,b)=>a.local-b.local)) {
    requireZip(local>=previous)
    previous=start+compressed
    const input=bytes.subarray(start,previous)
    const data=method===0?input:inflateSync(input,{out:new Uint8Array(size+1)})
    requireZip(data.length===size && crc32(data)===crc)
    if(!name.endsWith('/')) files[name]=data
  }
  return files
}
