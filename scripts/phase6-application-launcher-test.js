const assert = require('node:assert/strict');
const { EmbodiedApplicationLauncher } = require('../dist-electron/spatial/application-launcher.js');

let stage = 'taskbar';
let query = '';
let secondaryOnly = false;
let searchFieldAvailable = true;
const actions = [];
const pointerFallbackStages = [];
const targetHandles = [];
const win = (handle, title, process, className, foreground = false) => ({ handle, title, process, className, foreground, bounds: { X: 0, Y: 0, Width: 900, Height: 700 } });
const windows = () => {
  const result = [win(10, '', 'explorer', 'Shell_TrayWnd')];
  if (secondaryOnly) result.push(win(11, '', 'explorer', 'Shell_SecondaryTrayWnd'));
  if (stage !== 'taskbar') {
    const appName = query.toLocaleLowerCase() === 'vscode' ? 'Visual Studio Code' : 'Excel';
    result.push(win(20, stage === 'app' ? appName : 'Search', stage === 'app' ? (appName === 'Excel' ? 'EXCEL' : 'Code') : 'SearchHost', stage === 'app' ? 'XLMAIN' : 'Windows.UI.Core.CoreWindow', stage === 'app'));
  }
  return result;
};
const automation = {
  async request(request) {
    if (request.operation === 'windows') return { Ok: true, Data: windows() };
    if (request.operation === 'controls') {
      if (request.handle === 10 && !secondaryOnly) return { Ok: true, Data: [{ name: 'Search', automationId: 'SearchButton', controlType: 'ControlType.Button', visible: true, enabled: true, bounds: { X: 10, Y: 10, Width: 40, Height: 40 } }] };
      if (request.handle === 11 && secondaryOnly) return { Ok: true, Data: [{ name: 'Start', automationId: 'StartButton', controlType: 'ControlType.Button', visible: true, enabled: true, bounds: { X: 10, Y: 10, Width: 40, Height: 40 } }] };
      if (request.handle === 20 && stage === 'search' && searchFieldAvailable) return { Ok: true, Data: [{ name: 'Search', automationId: 'SearchTextBox', controlType: 'ControlType.Edit', visible: true, enabled: true, bounds: { X: 100, Y: 40, Width: 500, Height: 40 } }] };
      if (request.handle === 20 && stage === 'result') return { Ok: true, Data: [{ name: query.toLocaleLowerCase() === 'vscode' ? 'Visual Studio Code' : 'Excel', automationId: 'AppResult', controlType: 'ControlType.ListItem', visible: true, enabled: true, invokable: true, bounds: { X: 100, Y: 120, Width: 500, Height: 64 } }] };
      return { Ok: true, Data: [] };
    }
    if (request.operation === 'activate' && (request.handle === 10 || request.handle === 11)) { stage = 'search'; return { Ok: true }; }
    if (request.operation === 'set-value') { query = request.text; stage = 'result'; return { Ok: true }; }
    if (request.operation === 'read-value') return { Ok: true, Data: { value: query } };
    if (request.operation === 'activate' && request.handle === 20) { stage = 'app'; return { Ok: true }; }
    return { Ok: false, Message: `Unexpected operation ${request.operation}` };
  },
  cancel() {},
};

async function run() {
  const launcher = new EmbodiedApplicationLauncher(automation, async (actionId, input, action, _signal, mayMovePointer) => {
    assert.match(actionId, /^task:(launcher|query|result):\d+$/);
    assert.ok(input.handle > 0);
    targetHandles.push(input.handle);
    actions.push(actionId);
    pointerFallbackStages.push(mayMovePointer);
    const result = await action();
    return result;
  });
  const result = await launcher.launch('Excel', 'task', new AbortController().signal);
  assert.equal(result.ok, true, result.message);
  assert.equal(query, 'Excel');
  assert.equal(actions.length, 3, 'launcher, text entry, and result each pass through the embodied interaction callback');
  assert.equal(new Set(actions).size, 3, 'each physical action has a unique synchronization ID');
  assert.deepEqual(pointerFallbackStages, [true, false, false], 'pointer monitoring must be paused only when discovered controls lack InvokePattern and native activation can synthesize a mouse click');
  stage = 'taskbar'; query = ''; actions.length = 0; pointerFallbackStages.length = 0; targetHandles.length = 0; secondaryOnly = true;
  const secondaryResult = await new EmbodiedApplicationLauncher(automation, async (_id, input, action) => { targetHandles.push(input.handle); return action(); }).launch('Excel', 'secondary', new AbortController().signal);
  assert.equal(secondaryResult.ok, true, secondaryResult.message);
  assert.equal(targetHandles[0], 11, 'When Search is absent from the primary taskbar, a live Start control from the secondary taskbar is discovered.');
  secondaryOnly = false; stage = 'taskbar'; query = ''; actions.length = 0; pointerFallbackStages.length = 0; searchFieldAvailable = false;
  const fallbackResult = await new EmbodiedApplicationLauncher(automation, async (actionId, _input, action) => { actions.push(actionId); return action(); }).launch('Excel', 'fallback', new AbortController().signal);
  assert.equal(fallbackResult.ok, true, fallbackResult.message);
  assert.match(fallbackResult.message, /registered application handler will launch and independently verify Excel/);
  assert.equal(actions.length, 1, 'A discovered launcher contact may hand off to the existing verified application handler when Windows hides its Search field from UIA.');
  searchFieldAvailable = true; stage = 'taskbar'; query = ''; actions.length = 0; pointerFallbackStages.length = 0;
  const aliasResult = await new EmbodiedApplicationLauncher(automation, async (_id, _input, action) => action()).launch('vscode', 'alias', new AbortController().signal);
  assert.equal(aliasResult.ok, true, aliasResult.message);
  assert.equal(query, 'vscode');
  console.log('Embodied application launch sequencing passed with dynamically discovered taskbar, search field, result, and foreground verification.');
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
