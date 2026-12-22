// The identity belongs to this local bridge configuration under one OS account.
// It does not certify the name or publisher of a host spawning that bridge.
const fs=require('node:fs')
const path=require('node:path')
const crypto=require('node:crypto')
const configValid=id=>typeof id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)
function requireValid(ok){
  if(!ok)throw Error('Studio bridge identity unavailable.')
}
function message(configId,name,nonce){
  requireValid(configValid(configId)&&typeof nonce==='string'&&/^[a-f0-9]{64}$/.test(nonce))
  return Buffer.from(JSON.stringify(['hearth-studio-v2',configId,name.trim(),nonce]))
}
function bridgeIdentity(profileFile,configId){
  requireValid(configValid(configId)&&typeof process.getuid==='function'&&path.basename(profileFile)==='profile.json')
  const dir=path.dirname(profileFile)
  const uid=process.getuid()
  const parent=fs.lstatSync(dir)
  requireValid(path.basename(dir)==='agent-connection'&&fs.realpathSync(dir)===dir&&parent.isDirectory()&&parent.uid===uid&&(parent.mode&0o7777)===0o700)
  const file=path.join(dir,'bridge-'+configId+'.key')
  let fd
  try{fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)}
  catch(error){
    if(error.code!=='ENOENT')throw error
    const bytes=crypto.generateKeyPairSync('ed25519').privateKey.export({type:'pkcs8',format:'der'})
    try{
      // Publish complete bytes atomically without replacing a concurrent winner.
      const tmp=path.join(dir,crypto.randomUUID()+'.tmp')
      const out=fs.openSync(tmp,'wx',0o600)
      try{
        fs.writeFileSync(out,bytes)
        fs.fsyncSync(out)
        try{fs.linkSync(tmp,file)}catch(e){if(e.code!=='EEXIST')throw e}
      }finally{fs.closeSync(out);fs.unlinkSync(tmp)}
    }finally{bytes.fill(0)}
    fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)
  }
  const data=Buffer.alloc(49)
  try{
    const stat=fs.fstatSync(fd)
    requireValid(stat.isFile()&&stat.nlink===1&&stat.uid===uid&&(stat.mode&0o7777)===0o600&&stat.size===48)
    requireValid(fs.readSync(fd,data)===48)
    const key=crypto.createPrivateKey({key:data.subarray(0,48),type:'pkcs8',format:'der'})
    requireValid(key.asymmetricKeyType==='ed25519')
    const publicKey=crypto.createPublicKey(key).export({type:'spki',format:'der'}).toString('base64')
    return {configId,publicKey,prove:(name,nonce)=>crypto.sign(null,message(configId,name,nonce),key).toString('base64')}
  }finally{data.fill(0);fs.closeSync(fd)}
}
function verifyBridge({configId,publicKey},name,nonce,proof){
  requireValid(typeof publicKey==='string'&&typeof proof==='string')
  const der=Buffer.from(publicKey,'base64')
  const signature=Buffer.from(proof,'base64')
  requireValid(der.length===44&&signature.length===64)
  const key=crypto.createPublicKey({key:der,type:'spki',format:'der'})
  requireValid(key.asymmetricKeyType==='ed25519'&&der.equals(key.export({type:'spki',format:'der'})))
  requireValid(crypto.verify(null,message(configId,name,nonce),key,signature))
  return Object.freeze({configId,fingerprint:crypto.createHash('sha256').update(der).digest('hex')})
}
module.exports={bridgeIdentity,verifyBridge,configValid}
