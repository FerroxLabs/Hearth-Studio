// Authenticate the release manifest with the Ferrox Labs release public key.
// Untrusted release notes, URLs and filenames never select the signing key.
const path = require('node:path')
const fs = require('node:fs')
const {createHash} = require('node:crypto')
const fingerprint = '40870f41fafbf85d3878224479cd291197bf2d09'
const trust = path.join(__dirname,'../resources/release-key.asc')

async function fetchSmall(url) {
  const response = await fetch(url,{signal:AbortSignal.timeout(30000),credentials:'omit'})
  if (!response.ok || !response.body) throw Error('Missing signed release manifest')
  const chunks = []
  let size = 0
  for await (const bytes of response.body) {
    if ((size += bytes.length) > 65536) throw Error('Oversize release manifest')
    chunks.push(bytes)
  }
  return Buffer.concat(chunks)
}

async function verifyLinux(version,file) {
  if (!/^\d+\.\d+\.\d+(-beta\.\d+)?$/.test(version)) throw Error('Invalid version')
  const pgp = require('openpgp')
  const key = await pgp.readKey({armoredKey:await fs.promises.readFile(trust,'utf8')})
  if (key.getFingerprint() !== fingerprint) throw Error('Unexpected signer')
  const url = 'https://github.com/FerroxLabs/Hearth-Studio/releases/download/v'+version+'/SHA256SUMS-linux-x64.txt'
  const [data,armor] = await Promise.all([fetchSmall(url),fetchSmall(url+'.asc')])
  const result = await pgp.verify({
    message:await pgp.createMessage({binary:data}),
    signature:await pgp.readSignature({armoredSignature:armor.toString('utf8')}),
    verificationKeys:key,
  })
  if (result.signatures.length !== 1) throw Error('Expected one release signature')
  await result.signatures[0].verified
  const hash = createHash('sha256')
  for await (const bytes of fs.createReadStream(file)) hash.update(bytes)
  const entry = hash.digest('hex')+'  Hearth-Studio-'+version+'-linux-x64.AppImage'
  if (data.toString('utf8').trimEnd() !== entry) throw Error('Release hash mismatch')
}
module.exports = {verifyLinux}
