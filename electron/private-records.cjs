const path = require('node:path');
const fs = require('node:fs/promises');
const { atomicWrite, serialize } = require('./files.cjs');

// Only these application records can be accessed. A renderer cannot select a file or encryption purpose.
function privateRecords(directory, protection) {
  const names = new Set(['links','recent','last-vault','local-agent-listener','studio-history','studio-authority','automatic-updates']);
  function target(name) {
    if (!names.has(name)) throw new Error('Unknown profile record.');
    return path.join(directory, name + '.sealed');
  }
  async function read(file, name) {
    let payload;
    try { payload = await fs.readFile(file, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    return protection.open('record:' + name, payload);
  }
  function load(name) {
    const file = target(name);
    return serialize(file, () => read(file, name));
  }
  function store(name, value) {
    const file = target(name);
    return serialize(file, async () => {
      // A locked or damaged record cannot be replaced by a default value.
      await read(file, name);
      const payload = protection.seal('record:' + name, value);
      if (protection.open('record:' + name, payload) !== value) throw new Error('Profile verification failed.');
      await atomicWrite(file, payload, {mode:0o600});
    });
  }
  return {load,store};
}
module.exports = {privateRecords};
