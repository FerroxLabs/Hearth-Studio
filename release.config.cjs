// Only the release configuration embeds a GitHub update feed.
// Build natively on each target. Never upload as a side effect of a build.
const {version} = require('./package.json')
const {channel} = require('./electron/updates.cjs')
const track = channel(version)
if (!track) throw Error('Use a stable version or X.Y.Z-beta.N')
const mac = process.platform === 'darwin'
const windows = process.platform === 'win32'
module.exports = {
  extends: './electron-builder.yml',
  directories: {output:'release-signed/'+version},
  publish: [{provider:'github',owner:'FerroxLabs',repo:'Hearth-Studio',channel:track,releaseType:'draft'}],
  forceCodeSigning: mac || windows,
  artifactName:'Hearth-Studio-${version}-${os}-${arch}.${ext}',
  mac: {
    target:[{target:'zip',arch:['arm64']},{target:'dmg',arch:['arm64']}],
    identity:'Ferrox Labs, LLC', hardenedRuntime:true,
    binaries:['Contents/Resources/mcp-runtime/murage-pairing'],
    notarize:Boolean(process.env.APPLE_KEYCHAIN_PROFILE || process.env.APPLE_API_KEY || process.env.APPLE_ID),
  },
  dmg:{sign:true},
  win: {
    target:[{target:'nsis',arch:['x64']}],
    azureSignOptions:{
      publisherName:'Ferrox Labs, LLC',
      endpoint:'https://eus.codesigning.azure.net',
      codeSigningAccountName:'ferrox-labs-signing',
      certificateProfileName:'ferroxlabs',
      fileDigest:'SHA256',timestampDigest:'SHA256',timestampRfc3161:'http://timestamp.acs.microsoft.com'
    }
  },
  linux:{artifactName:'Hearth-Studio-${version}-linux-x64.${ext}',target:[{target:'AppImage',arch:['x64']}]},
}
