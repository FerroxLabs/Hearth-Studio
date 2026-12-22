// The command host runs plain Node, outside Electron's ASAR loader.
const adapterOnly = process.argv.includes('--adapter-only')
if (process.platform === 'darwin' || adapterOnly) {
  const {execFileSync} = require('node:child_process')
  const {mkdirSync} = require('node:fs')
  mkdirSync('mcp-runtime',{recursive:true})
  require('esbuild').buildSync({
    entryPoints:['scripts/murage-stdio.cjs'], bundle:true, platform:'node', format:'cjs',
    outfile:'mcp-runtime/murage-stdio.cjs'
  })
  // Keep the original command valid for clients that already copied it.
  require('node:fs').copyFileSync('mcp-runtime/murage-stdio.cjs','mcp-runtime/hearth-mcp.cjs')
  if (!adapterOnly) execFileSync('/usr/bin/swiftc',['scripts/murage-pairing.swift','-o','mcp-runtime/murage-pairing'])
}
