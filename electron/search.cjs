// A pathological regular expression must never block the desktop process.
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { search } = require('./files.cjs');

if (!isMainThread) {
  search(...workerData).then(matches => parentPort.postMessage({matches}))
    .catch(error => parentPort.postMessage({error:error.message}));
}

module.exports = function searchFolder(directory, query, regex = false, matchCase = false, signal) {
  return new Promise((resolve,reject) => {
    const worker = new Worker(__filename, {workerData:[directory,query,regex,matchCase]});
    const cancel = () => {
      reject(new Error('Folder search cancelled.'));
      void worker.terminate();
    };
    if (signal?.aborted) cancel();
    else signal?.addEventListener('abort', cancel, {once:true});
    const timer = setTimeout(() => {
      reject(new Error('Search timed out. Narrow the folder or simplify the pattern.'));
      void worker.terminate();
    }, 30000);
    worker.once('message', ({matches,error}) => error ? reject(new Error(error)) : resolve(matches));
    worker.once('error', reject);
    worker.once('exit', () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      reject(new Error('Folder search ended before returning results.'));
    });
  });
};
