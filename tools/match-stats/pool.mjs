/** 多线程派活：主线程 runJobs，线程里 serveJobs；两头跑的是同一个脚本文件。 */
import { parentPort, Worker } from 'node:worker_threads';

/** 把 jobs 一件一件派给几个线程（谁空了谁拿下一件），结果按 jobs 原来的顺序返回。 */
export function runJobs(script, workerData, jobs, workerCount) {
  return new Promise((done, fail) => {
    const results = new Array(jobs.length);
    let next = 0;
    let left = jobs.length;
    if (left === 0) done(results);
    const workers = Array.from({ length: Math.min(workerCount, jobs.length) }, () => new Worker(script, { workerData }));
    const feed = (worker) => worker.postMessage(next < jobs.length ? { index: next, job: jobs[next++] } : null);
    for (const worker of workers) {
      worker.on('message', (m) => {
        if (m.ready !== true) {
          results[m.index] = m.result;
          left--;
          if (left === 0) done(results);
        }
        feed(worker);
      });
      worker.on('error', fail);
    }
  });
}

/** 线程里：准备好以后一件一件地做，handle(job) 返回结果。 */
export function serveJobs(handle) {
  parentPort.on('message', (m) => {
    if (m === null) parentPort.close();
    else parentPort.postMessage({ index: m.index, result: handle(m.job) });
  });
  parentPort.postMessage({ ready: true });
}
