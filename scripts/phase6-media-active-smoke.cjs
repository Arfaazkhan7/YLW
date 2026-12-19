const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { app } = require('electron');
const { MediaSessionService } = require('../dist-electron/media/media-session.js');
const { MediaMonitor } = require('../dist-electron/media/media-monitor.js');
const { LocalIntentRouter } = require('../dist-electron/local/intent-router.js');
const { SecurityEngine } = require('../dist-electron/local/security-engine.js');
const { RestrictedFilesystemPolicy } = require('../dist-electron/local/filesystem-policy.js');
const { LocalSkills } = require('../dist-electron/tasks/local-skills.js');
const { WorkflowEngine } = require('../dist-electron/tasks/workflow-engine.js');

const executable = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const wave = Buffer.alloc(44 + 32_000);
wave.write('RIFF', 0); wave.writeUInt32LE(wave.length - 8, 4); wave.write('WAVEfmt ', 8);
wave.writeUInt32LE(16, 16); wave.writeUInt16LE(1, 20); wave.writeUInt16LE(1, 22);
wave.writeUInt32LE(8_000, 24); wave.writeUInt32LE(16_000, 28);
wave.writeUInt16LE(2, 32); wave.writeUInt16LE(16, 34);
wave.write('data', 36); wave.writeUInt32LE(32_000, 40);
for (let sample = 0; sample < 16_000; sample += 1) wave.writeInt16LE(Math.round(180 * Math.sin(sample * Math.PI * 2 * 440 / 8_000)), 44 + sample * 2);

app.whenReady().then(async () => {
  assert.ok(fs.existsSync(executable), 'Chrome is unavailable for the media-session fixture.');
  let observedPlaying = false;
  const server = http.createServer((request, response) => {
    if (request.url?.startsWith('/state')) {
      if (request.url.includes('playing=1')) observedPlaying = true;
      response.writeHead(204); response.end();
    } else if (request.url === '/silence.wav') {
      response.writeHead(200, { 'content-type': 'audio/wav', 'cache-control': 'no-store' });
      response.end(wave);
    } else {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><title>YLW Media Fixture</title><audio id="track" autoplay loop src="/silence.wav"></audio><script>const audio=document.getElementById("track"); if (navigator.mediaSession) { navigator.mediaSession.metadata = new MediaMetadata({title: "YLW Silent Media Fixture", artist: "YLW test"}); navigator.mediaSession.setActionHandler("pause",()=>audio.pause()); navigator.mediaSession.setActionHandler("play",()=>audio.play()); audio.addEventListener("pause",()=>navigator.mediaSession.playbackState="paused"); audio.addEventListener("play",()=>navigator.mediaSession.playbackState="playing"); } audio.play().catch(()=>{}); setInterval(()=>fetch("/state?playing="+(audio.paused?0:1)).catch(()=>{}),500);</script>');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const temporaryRoot = path.resolve(fs.mkdtempSync(path.join(os.tmpdir(), 'ylw-media-fixture-')));
  if (!temporaryRoot.startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('Unsafe temporary browser profile.');
  const browser = spawn(executable, [`--user-data-dir=${temporaryRoot}`, '--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required', '--new-window', `http://127.0.0.1:${server.address().port}/`], { windowsHide: false, stdio: 'ignore' });
  try {
    const service = new MediaSessionService();
    let current;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 400));
      current = await service.request('snapshot');
      if (current.available && /chrome/i.test(current.application ?? '') && current.status === 'Playing') break;
    }
    assert.ok(observedPlaying, 'The controlled Chrome page did not report audio playback.');
    assert.ok(current?.available && /chrome/i.test(current.application ?? '') && current.status === 'Playing', `Isolated Chrome playback was not exposed as the current Windows media session: ${JSON.stringify(current)}`);
    const router = new LocalIntentRouter();
    const mediaEvents = [];
    const monitor = new MediaMonitor(service, () => ({ mediaAwarenessEnabled: true }), (event) => mediaEvents.push(event));
    await monitor.poll();
    assert.equal(mediaEvents[0]?.kind, 'started');
    const workflow = new WorkflowEngine(new SecurityEngine(), new LocalSkills(new RestrictedFilesystemPolicy(), undefined, undefined, service), () => ({ mediaAwarenessEnabled: true }), () => {});
    const run = async (command) => { const task = workflow.plan(router.route(command)); return workflow.execute(task.id); };
    const observed = await run("what's playing");
    assert.equal(observed.status, 'completed', observed.message);
    assert.match(observed.message, /YLW Silent Media Fixture/);
    const paused = await run('pause media');
    assert.equal(paused.status, 'completed', paused.message);
    assert.match(paused.message, /Paused/);
    await monitor.poll();
    assert.equal(mediaEvents[1]?.kind, 'stopped');
    const resumed = await run('resume media');
    assert.equal(resumed.status, 'completed', resumed.message);
    assert.match(resumed.message, /Playing/);
    await monitor.poll();
    assert.equal(mediaEvents[2]?.kind, 'started');
    monitor.dispose();
    console.log(`Windows media session detection, pause and resume: passed; title=${current.title || '[unavailable]'}`);
  } finally {
    try { execFileSync('taskkill', ['/PID', String(browser.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch { /* Already closed. */ }
    await new Promise((resolve) => setTimeout(resolve, 350));
    fs.rmSync(temporaryRoot, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
    server.close();
  }
  app.quit();
}).catch((error) => { console.error(error); app.exit(1); });
