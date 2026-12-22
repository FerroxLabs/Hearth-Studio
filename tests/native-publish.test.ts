import {EventEmitter} from 'node:events'
import path from 'node:path'
import os from 'node:os'
import {expect, test, vi} from 'vitest'
import publisher from '../electron/publish.cjs'
import {publishDocument} from '../src/publish'
import {groupedChartSvg} from '../src/data/export'

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const html = publishDocument({
  id:'doc', revision:0, kind:'md', name:'Report.md', path:'/scratch/Report.md',
  text:'# Report\n\n**Figures**\n\n| Total |\n| --- |\n| 123 |\n\n![Chart](chart.png)',
},new Map([['chart.png',png]])).html
const svg = groupedChartSvg({title:'Figure',scope:'2 rows',series:[{key:'A & B',value:-10,units:'USD'}]})
const pdf = Buffer.from('%PDF-1.7\nfixture\n%%EOF\n')

function setup(kind:string) {
  const destination = path.join(os.tmpdir(),'report.' + kind)
  const write=vi.fn()
  const showSaveDialog=vi.fn().mockResolvedValue({canceled:false,filePath:destination})
  const parent=Object.assign(new EventEmitter(),{isDestroyed:()=>false})
  const print=vi.fn((_options,done)=>done(true))
  const printToPDF=vi.fn().mockResolvedValue(pdf)
  const cleanup=vi.fn()
  const webRequest=vi.fn()
  const protocol=vi.fn()
  const isolated={
    webRequest:{onBeforeRequest:webRequest},
    setPermissionRequestHandler:vi.fn(),setPermissionCheckHandler:vi.fn(),
    protocol:{handle:protocol,unhandle:cleanup},
  }
  const contents=Object.assign(new EventEmitter(),{print,printToPDF,setWindowOpenHandler:vi.fn()})
  const destroy=vi.fn()
  const loadURL=vi.fn().mockResolvedValue(undefined)
  const windows=vi.fn()
  class BrowserWindow extends EventEmitter {
    webContents=contents
    loadURL=loadURL
    destroy=destroy
    isDestroyed(){return false}
    constructor(opts:unknown){super();windows(opts)}
  }
  const publish=publisher.createPublisher({
    dialog:{showSaveDialog},BrowserWindow,session:{fromPartition:()=>isolated},
  },write)
  const opened=new Set<string>()
  const run=(content?:string,name='report.'+kind)=>publish(parent,opened,{kind,html,content,name})
  return {destination,write,showSaveDialog,print,printToPDF,cleanup,webRequest,protocol,destroy,windows,loadURL,run,opened,publish,parent}
}

test.each([['csv','Code,Amount\n0003,-3'],['tsv','Code\tValue\n0003\t-3'],['html',html],['svg',svg],['png',png]])(
  '%s exports exact bytes via the file coordinator',async (kind,content)=>{
    const f=setup(kind)
    expect(await f.run(content)).toBe(true)
    const bytes=kind==='png'?Buffer.from(png.split(',')[1],'base64'):Buffer.from(content)
    expect(f.write).toHaveBeenCalledExactlyOnceWith(f.destination,bytes)
    expect(f.windows).not.toHaveBeenCalled()
  })

test('mismatched extension, path-like defaults and opened destinations fail before writing',async()=>{
  const f=setup('csv')
  await expect(f.run('a,b','report.tsv')).rejects.toThrow(/ending in/)
  await expect(f.run('a,b','../report.csv')).rejects.toThrow(/filename/)
  expect(f.showSaveDialog).not.toHaveBeenCalled()
  f.showSaveDialog.mockResolvedValueOnce({canceled:false,filePath:f.destination+'.xlsx'})
  await expect(f.run('a,b')).rejects.toThrow(/ending in/)
  f.opened.add(f.destination)
  await expect(f.run('a,b')).rejects.toThrow(/open in Hearth/)
  expect(f.write).not.toHaveBeenCalled()
})

test('cancelling the native picker skips the rendering job and all writes',async()=>{
  const f=setup('pdf')
  f.showSaveDialog.mockResolvedValueOnce({canceled:true})
  expect(await f.run(undefined,'Brief.md')).toBe(false)
  expect(f.showSaveDialog.mock.calls[0][1].defaultPath).toBe('Brief.pdf')
  expect(f.windows).not.toHaveBeenCalled()
  expect(f.write).not.toHaveBeenCalled()
})

test('rejects content outside the generated format grammar',async()=>{
  const f=setup('html')
  for (const bad of [
    '<body>notes</body>', html.replace("default-src 'none'","default-src *"),
    html.replace('<main>','<main><script>unsafe()</script>'),
    html.replace(png,'https://example.invalid/remote.png'),
    html.replace('<style>','<style>@import "other";'),
  ]) await expect(f.publish(f.parent,new Set(),{kind:'html',html:bad,name:'note.md'})).rejects.toThrow(/preview/)
  expect(f.showSaveDialog).not.toHaveBeenCalled()
  await expect(setup('svg').run(svg.replace('<path ','<path onclick="active()" '))).rejects.toThrow(/preview/)
  await expect(setup('png').run('data:image/png;base64,AAAA')).rejects.toThrow(/preview/)
})

test('uses an isolated offline scriptless snapshot for PDF and destroys the window',async()=>{
  const f=setup('pdf')
  expect(await f.run()).toBe(true)
  expect(f.windows.mock.calls[0][0]).toMatchObject({
    show:false,webPreferences:{javascript:false,nodeIntegration:false,sandbox:true,contextIsolation:true,webSecurity:true},
  })
  const url=f.loadURL.mock.calls[0][0]
  expect(url).toMatch(/^hearth-print:/)
  const response=f.protocol.mock.calls[0][1]({url})
  expect(await response.text()).toBe(html)
  const intercept=f.webRequest.mock.calls[0][0]
  for(const target of [url,png,'file:///scratch/private','https://example.invalid/','data:text/html,other']){
    const cb=vi.fn()
    intercept({url:target},cb)
    expect(cb).toHaveBeenCalledWith({cancel:target!==url&&target!==png})
  }
  expect(f.write).toHaveBeenCalledExactlyOnceWith(f.destination,pdf)
  expect(f.cleanup).toHaveBeenCalledOnce()
  expect(f.destroy).toHaveBeenCalledOnce()
})

test('invalid PDF output fails closed and always releases the window',async()=>{
  const f=setup('pdf')
  f.printToPDF.mockResolvedValueOnce(Buffer.from('plain text'))
  await expect(f.run()).rejects.toThrow(/rendering/)
  expect(f.write).not.toHaveBeenCalled()
  expect(f.destroy).toHaveBeenCalledOnce()
})

test('Print opens the system dialog and returns false on cancellation',async()=>{
  const f=setup('print')
  f.print.mockImplementationOnce((_options,done)=>done(false,'Print job canceled'))
  expect(await f.run()).toBe(false)
  expect(f.print.mock.calls[0][0]).toMatchObject({silent:false})
  expect(f.write).not.toHaveBeenCalled()
  expect(f.showSaveDialog).not.toHaveBeenCalled()
  expect(f.destroy).toHaveBeenCalledOnce()
})
