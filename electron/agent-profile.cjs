const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const directoryName = "agent-connection";
const fileName = "profile.json";
const maxBytes = 4096;
const unavailable = () => Error("Hearth private local connection is unavailable.");

function privateStat(file, kind, mode) {
  const stat = fs.lstatSync(file);
  if (!stat[kind]() || stat.uid !== process.getuid() || (stat.mode & 0o7777) !== mode) throw unavailable();
  return stat;
}

function connectionFile(profile) {
  if (!path.isAbsolute(profile)) throw unavailable();
  const stat = fs.lstatSync(profile);
  if (!stat.isDirectory() || stat.uid !== process.getuid()) throw unavailable();
  return path.join(fs.realpathSync(profile), directoryName, fileName);
}

function validateWaves(waves) {
  if (!Array.isArray(waves) || waves.length > 4 || new Set(waves).size !== waves.length ||
      (waves.includes("D") && waves.join("") !== "ABCD") || waves.some(wave => !["A", "B", "C", "D"].includes(wave))) throw unavailable();
  return [...waves];
}

function socketPath(endpoint) {
  if (typeof endpoint !== "string" || !path.isAbsolute(endpoint) || endpoint.includes("\0")) throw unavailable();
  privateStat(path.dirname(endpoint), "isDirectory", 0o700);
  privateStat(endpoint, "isSocket", 0o600);
  return fs.realpathSync(endpoint);
}

function readProfile(file) {
  if (typeof file !== "string" || !path.isAbsolute(file) || fs.realpathSync(file) !== file) throw unavailable();
  privateStat(path.dirname(file), "isDirectory", 0o700);
  const stat = privateStat(file, "isFile", 0o600);
  if (stat.nlink !== 1 || stat.size > maxBytes) throw unavailable();
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const opened = fs.fstatSync(fd);
    if (opened.dev !== stat.dev || opened.ino !== stat.ino || !opened.isFile() || opened.uid !== process.getuid() ||
        (opened.mode & 0o7777) !== 0o600 || opened.nlink !== 1) throw unavailable();
    const bytes = Buffer.alloc(maxBytes + 1);
    const count = fs.readSync(fd, bytes, 0, bytes.length, 0);
    if (count > maxBytes) throw unavailable();
    const descriptor = JSON.parse(bytes.subarray(0, count).toString("utf8"));
    if (!descriptor || Object.keys(descriptor).length !== 2 || typeof descriptor.endpoint !== "string") throw unavailable();
    return {endpoint:descriptor.endpoint, waves:validateWaves(descriptor.waves)};
  } finally { fs.closeSync(fd); }
}

function publish(profile, endpoint, waves) {
  const file = connectionFile(profile);
  const directory = path.dirname(file);
  const descriptor = {endpoint:socketPath(endpoint), waves:validateWaves(waves)};
  try { fs.mkdirSync(directory, {mode:0o700}); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  privateStat(directory, "isDirectory", 0o700);
  // The application holds a single-instance lock. Synchronous pointer updates
  // serialize start/stop within it and readers see a complete old or new file.
  try {
    if (privateStat(file, "isFile", 0o600).nlink !== 1) throw unavailable();
  } catch (error) { if (error.code !== "ENOENT") throw error; }
  const temp = path.join(directory, randomUUID() + ".tmp");
  const fd = fs.openSync(temp, "wx", 0o600);
  try {
    try { fs.writeFileSync(fd, JSON.stringify(descriptor) + "\n"); }
    finally { fs.closeSync(fd); }
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, {force:true});
  }
  return file;
}

function clear(profile, endpoint) {
  try {
    const file = connectionFile(profile);
    const current = readProfile(file);
    // Compare against the canonical endpoint while the listener is still up.
    // A delayed stop for an older listener must leave its replacement alone.
    const canonical = socketPath(endpoint);
    if (current.endpoint !== canonical) return false;
    fs.unlinkSync(file);
    return true;
  } catch { return false; }
}

function resolveProfile(file) {
  try {
    const descriptor = readProfile(file);
    if (descriptor.endpoint !== socketPath(descriptor.endpoint)) throw unavailable();
    return descriptor;
  } catch { throw unavailable(); }
}

module.exports = {publish, clear, resolveProfile};
