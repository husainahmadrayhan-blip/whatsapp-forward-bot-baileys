'use strict';
// Lightweight diagnostics to separate provider/network wait from local event-loop/CPU pressure.
const os = require('os');
const { monitorEventLoopDelay, performance } = require('perf_hooks');
let started = false;
function start({label='BOT', intervalMs=30000}={}) {
  if (started || process.env.RUNTIME_DIAGNOSTICS === '0') return;
  started = true;
  const loop = monitorEventLoopDelay({ resolution: 20 });
  loop.enable();
  let previousCpu = process.cpuUsage();
  let previousAt = performance.now();
  console.log(`[RUNTIME DIAG] enabled label=${label} intervalMs=${intervalMs} pid=${process.pid} cpus=${os.cpus().length}`);
  const timer = setInterval(() => {
    const now = performance.now();
    const elapsedMs = Math.max(1, now - previousAt);
    const cpu = process.cpuUsage(previousCpu);
    const mem = process.memoryUsage();
    const lagP95Ms = Number((loop.percentile(95) / 1e6).toFixed(1));
    const lagMaxMs = Number((loop.max / 1e6).toFixed(1));
    const cpuPct = Number((((cpu.user + cpu.system) / 1000) / elapsedMs * 100).toFixed(1));
    const heapMb = Number((mem.heapUsed / 1048576).toFixed(1));
    const rssMb = Number((mem.rss / 1048576).toFixed(1));
    const freeMb = Number((os.freemem() / 1048576).toFixed(0));
    console.log(`[RUNTIME DIAG] label=${label} cpuPct=${cpuPct} eventLoopP95Ms=${lagP95Ms} eventLoopMaxMs=${lagMaxMs} rssMb=${rssMb} heapMb=${heapMb} freeRamMb=${freeMb} load1=${Number(os.loadavg()[0].toFixed(2))}`);
    loop.reset(); previousCpu = process.cpuUsage(); previousAt = now;
  }, intervalMs);
  timer.unref?.();
}
module.exports = { start };
