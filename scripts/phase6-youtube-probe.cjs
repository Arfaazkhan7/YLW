const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app } = require('electron');
const { UiAutomationService } = require('../dist-electron/native/uia-service.js');
const { MediaSessionService } = require('../dist-electron/media/media-session.js');

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const helper = path.join(root, 'native', 'YlwUiAutomation', 'publish', 'YlwUiAutomation.exe');
  const profile = path.resolve(fs.mkdtempSync(path.join(os.tmpdir(), 'ylw-youtube-probe-')));
  if (!profile.startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('Unsafe browser profile path.');
  const browser = spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', [`--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--force-renderer-accessibility', '--mute-audio', '--new-window', 'https://www.youtube.com/results?search_query=OpenAI'], { windowsHide: false, stdio: 'ignore' });
  const service = new UiAutomationService(helper);
  try {
    let window;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const windows = await service.request({ id: `youtube-window-${attempt}`, operation: 'windows', maxElements: 200 });
      window = windows.Data?.find((entry) => entry.processId === browser.pid && entry.process === 'chrome' && /YouTube/i.test(entry.title));
      if (window) break;
    }
    if (!window) throw new Error('Signed-out isolated Chrome did not expose a YouTube window.');
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    const controls = await service.request({ id: 'youtube-controls', operation: 'controls', handle: window.handle, maxElements: 200 });
    if (!controls.Ok) throw new Error(JSON.stringify({ message: controls.Message, diagnostics: controls.Data }));
    const interesting = (controls.Data ?? []).filter((entry) => /Search|YouTube|Sign in|Accept|Reject|Skip|Home|OpenAI|Video|channel/i.test(String(entry.Name))).slice(0, 45).map((entry) => ({ type: entry.ControlType, name: String(entry.Name).slice(0, 100), automationId: entry.AutomationId }));
    const links = (controls.Data ?? []).filter((entry) => entry.ControlType === 'ControlType.Hyperlink' && entry.Name).slice(0, 45).map((entry) => ({ name: String(entry.Name).slice(0, 110), automationId: entry.AutomationId }));
    console.log(JSON.stringify({ title: window.title, controlCount: controls.Data.length, interesting, links }, null, 2));
    const channel = await service.request({ id: 'youtube-channel-open', operation: 'invoke', handle: window.handle, target: { automationId: 'main-link', namePrefix: 'OpenAI Verified', controlType: 'hyperlink' } });
    console.log('channel invoke:', channel.Ok, channel.Message);
    if (channel.Ok) {
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      const page = await service.request({ id: 'youtube-channel-controls', operation: 'controls', handle: window.handle, maxElements: 200 });
      console.log(JSON.stringify({ channelControls: page.Ok ? page.Data.filter((entry) => /Video|Latest|Popular|Oldest|OpenAI/i.test(String(entry.Name))).slice(0, 45).map((entry) => ({ type: entry.ControlType, name: String(entry.Name).slice(0, 100), automationId: entry.AutomationId })) : { error: page.Message, diagnostics: page.Data } }, null, 2));
      const videos = await service.request({ id: 'youtube-videos-tab', operation: 'select-tab', handle: window.handle, target: { name: 'Videos', controlType: 'tabitem' } });
      console.log('videos tab:', videos.Ok, videos.Message);
      {
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        const address = await service.request({ id: 'youtube-videos-address', operation: 'read-value', handle: window.handle, target: { namePrefix: 'Address and search bar', controlType: 'edit' } });
        console.log('videos address:', address.Ok, address.Data?.value);
        const listing = await service.request({ id: 'youtube-videos-list', operation: 'controls', handle: window.handle, maxElements: 200 });
        console.log(JSON.stringify({ videosControls: listing.Ok ? listing.Data.filter((entry) => /Latest|Popular|Oldest|Sort|Video|GPT/i.test(String(entry.Name))).slice(0, 55).map((entry) => ({ type: entry.ControlType, name: String(entry.Name).slice(0, 100), automationId: entry.AutomationId })) : { error: listing.Message, diagnostics: listing.Data } }, null, 2));
        const latest = await service.request({ id: 'youtube-sort-latest', operation: 'select-tab', handle: window.handle, target: { name: 'Latest', controlType: 'tabitem' } });
        console.log('latest tab:', latest.Ok, latest.Message);
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        const ordered = await service.request({ id: 'youtube-sorted-list', operation: 'controls', handle: window.handle, maxElements: 200 });
        console.log('first video links:', ordered.Ok ? ordered.Data.filter((entry) => entry.ControlType === 'ControlType.Hyperlink' && entry.AutomationId === 'video-title').slice(0, 5).map((entry) => entry.Name) : ordered.Message);
        console.log('first ordered links:', ordered.Ok ? ordered.Data.filter((entry) => entry.ControlType === 'ControlType.Hyperlink' && entry.Name).slice(0, 28).map((entry) => ({ name: String(entry.Name).slice(0, 95), id: entry.AutomationId })) : ordered.Message);
        const firstVideo = ordered.Ok && ordered.Data.find((entry) => entry.ControlType === 'ControlType.Hyperlink' && /\b(?:minute|second|hour)s?\b/i.test(String(entry.Name)));
        if (firstVideo) {
          const scrolled = await service.request({ id: 'youtube-video-scroll', operation: 'scroll-into-view', handle: window.handle, target: { name: firstVideo.Name, controlType: 'hyperlink' } });
          console.log('video scroll:', scrolled.Ok, scrolled.Message);
          const opened = await service.request({ id: 'youtube-open-first-video', operation: 'invoke', handle: window.handle, target: { name: firstVideo.Name, controlType: 'hyperlink' } });
          console.log('video invoke:', firstVideo.Name, opened.Ok, opened.Message);
          await new Promise((resolve) => setTimeout(resolve, 5_000));
          const watchAddress = await service.request({ id: 'youtube-watch-address', operation: 'read-value', handle: window.handle, target: { namePrefix: 'Address and search bar', controlType: 'edit' } });
          console.log('watch address:', watchAddress.Ok, watchAddress.Data?.value);
          const media = await new MediaSessionService().request('snapshot');
          console.log('watch media:', JSON.stringify(media));
        }
      }
    }
  } finally {
    service.dispose();
    try { execFileSync('taskkill', ['/PID', String(browser.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch { /* Already closed. */ }
    await new Promise((resolve) => setTimeout(resolve, 350));
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
  }
  app.quit();
}).catch((error) => { console.error(error); app.exit(1); });
