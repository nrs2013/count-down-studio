// 画面が裏に回っても遅くならない、くり返しの合図。
//
// Chrome は、最小化した・別のタブや窓の陰に入った画面のタイマーを、しばらくすると
// 1 分に 1 回まで間引く。編集画面がそうなると、舞台袖の残り時間も 1 分ごとにしか
// 変わらなかった（実測 04:05 → 03:37 → 02:37 → 01:37）。
// 間引かれない裏方（Worker）に刻ませて、合図だけ受け取る。

const WORKER_SOURCE = `
const timers = new Map();
onmessage = (e) => {
  const { id, ms } = e.data;
  clearInterval(timers.get(id));
  timers.delete(id);
  if (ms) timers.set(id, setInterval(() => postMessage(id), ms));
};`;

let worker: Worker | null | undefined; // undefined = まだ試していない / null = 使えない
let nextId = 1;
const jobs = new Map<number, { run: () => void; ms: number; fallback?: ReturnType<typeof setInterval> }>();

function fallBack() {
  worker = null;
  jobs.forEach((job) => {
    if (job.fallback === undefined) job.fallback = setInterval(job.run, job.ms);
  });
}

function getWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    const url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: "text/javascript" }));
    const w = new Worker(url);
    w.onmessage = (e) => jobs.get(e.data)?.run();
    // 裏方が作れない時は、今まで通りの普通のタイマーで動かす
    w.onerror = () => fallBack();
    worker = w;
  } catch {
    worker = null;
  }
  return worker;
}

export function setSteadyInterval(run: () => void, ms: number): number {
  const id = nextId++;
  const w = getWorker();
  jobs.set(id, { run, ms, fallback: w ? undefined : setInterval(run, ms) });
  w?.postMessage({ id, ms });
  return id;
}

export function clearSteadyInterval(id: number | null | undefined) {
  if (id == null) return;
  const job = jobs.get(id);
  if (!job) return;
  jobs.delete(id);
  if (job.fallback !== undefined) clearInterval(job.fallback);
  worker?.postMessage({ id, ms: 0 });
}
