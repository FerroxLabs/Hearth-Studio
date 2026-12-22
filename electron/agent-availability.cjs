// Only the app's listening preference survives. Each new listener creates a
// fresh socket and every client must pair and receive new grants.
const record = 'local-agent-listener';
const choices = ['A','B','C','D'];
function validWaves(waves) {
  return Array.isArray(waves) && waves.length <= choices.length &&
    waves.every((w,i) => choices.includes(w) && (!i || choices.indexOf(w) > choices.indexOf(waves[i-1]))) &&
    (!waves.includes('D') || waves.length === choices.length);
}
function createAvailability(agent,records) {
  let remembered = null, unreadable = false, error, epoch = 0, pending = Promise.resolve();
  const status = () => ({...agent.status(),resumeListening:remembered!==null,rememberedWaves:remembered?.slice() ?? [],...(error ? {availabilityError:error} : {})});
  // Serialize preference changes, without delaying revocation behind disk I/O.
  function serialize(operation) {
    const ticket = epoch;
    const next = pending.then(()=>operation(ticket));
    pending = next.catch(()=>{});
    return next;
  }
  async function restore(ticket) {
    let waves;
    try {
      const raw = await records.load(record);
      waves = raw === null ? null : JSON.parse(raw);
      if (waves !== null && !validWaves(waves)) throw Error();
    } catch {
      remembered = null;
      unreadable = true;
      error = 'Saved local access settings are unavailable. You can listen for this session only. A prior setting may apply when the profile is unlocked.';
      return;
    }
    unreadable = false;
    error = undefined;
    remembered = waves?.slice() ?? null;
    // A lock can arrive during the read. Retain the validated choices for
    // explicit re-enable without opening a listener after the interruption.
    if (!remembered || ticket !== epoch) return;
    try {
      if (!agent.status().murage) throw Error();
      const active = await agent.start({waves});
      if (!active.murage || JSON.stringify(active.waves)!==JSON.stringify(waves)) throw Error();
    } catch {
      await agent.stop();
      error = 'Could not restore the private listener. Enable local access manually.';
    }
  }
  async function persist(enabled) {
    const current = agent.status();
    if (typeof enabled !== 'boolean' || (enabled && (!current.enabled || !current.murage || !validWaves(current.waves))))
      throw Error('Enable the stable local connection before remembering it.');
    // Session-only use must not try to overwrite a damaged preference. A
    // failed opt-out of a known preference still retries the durable write.
    if (unreadable) {
      if (!enabled) return;
      await agent.stop();
      throw Error(error);
    }
    if (!enabled && !remembered && !error) return;
    try {
      await records.store(record,JSON.stringify(enabled ? current.waves : null));
      remembered = enabled ? current.waves.slice() : null;
      error = undefined;
    } catch {
      await agent.stop();
      error = 'Local access stopped. The previous startup setting may still apply. Unlock the profile and retry.';
      throw Error(error);
    }
  }
  function interrupt() {
    epoch++;
    const stopped = agent.stop();
    return Promise.all([stopped,pending]).then(()=>status());
  }
  const ipc = {
    status,
    start: (options={}) => serialize(async ticket=>{
      if (ticket !== epoch) return status();
      const active = await agent.start({waves:options.waves});
      if (ticket !== epoch) return status();
      if (options.resumeListening===true && !active.murage) {
        await agent.stop();
        throw Error('The stable local connection is unavailable. Check your local profile and Node installation.');
      }
      if (options.resumeListening !== undefined || remembered)
        await persist(options.resumeListening===true);
      return status();
    }),
    setResumeListening: enabled => serialize(async ticket=>{
      if (ticket===epoch || enabled===false) await persist(enabled);
      return status();
    }),
    stop: () => {
      epoch++;
      const stopped = agent.stop();
      return serialize(async()=>{
        await stopped;
        await persist(false);
        return status();
      });
    },
  };
  return {ipc,restore:()=>serialize(restore),interrupt};
}

module.exports = {createAvailability};
