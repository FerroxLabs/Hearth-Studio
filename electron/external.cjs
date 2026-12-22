function webAddress(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value) || /[\\\u0000-\u001f]/.test(value)) throw new Error('Only web links can be opened externally.')
  const url = new URL(value)
  if (!['https:', 'http:'].includes(url.protocol) || !url.hostname || url.username || url.password)
    throw new Error('Choose a web address without credentials.')
  return url.href
}
module.exports = { webAddress }
