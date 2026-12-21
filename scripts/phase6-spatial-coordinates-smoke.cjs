const assert = require('node:assert/strict');
const { app, screen } = require('electron');
const { SpatialCoordinateEngine } = require('../dist-electron/spatial/coordinate-engine.js');

app.whenReady().then(() => {
  const engine = new SpatialCoordinateEngine();
  const displays = engine.displays();
  assert.ok(displays.length > 0, 'Windows did not expose any displays.');
  const results = [];
  for (const display of displays) {
    const dip = {
      x: display.workArea.x + display.workArea.width / 2 - 48,
      y: display.workArea.y + display.workArea.height / 2 - 24,
      width: 96,
      height: 48,
    };
    const physicalTopLeft = screen.dipToScreenPoint({ x: dip.x, y: dip.y });
    const physicalBottomRight = screen.dipToScreenPoint({ x: dip.x + dip.width, y: dip.y + dip.height });
    const physical = {
      x: physicalTopLeft.x,
      y: physicalTopLeft.y,
      width: physicalBottomRight.x - physicalTopLeft.x,
      height: physicalBottomRight.y - physicalTopLeft.y,
    };
    const plan = engine.planReach(
      { x: display.workArea.x + display.workArea.width / 2, y: display.workArea.y + display.workArea.height / 2 },
      { id: `display-${display.id}`, label: 'synthetic accessible control', bounds: physical, displayId: display.id, source: 'uia', revision: 1 },
    );
    assert.equal(plan.displayId, display.id, `Physical UIA bounds were assigned to the wrong display (${display.id}).`);
    assert.ok(Math.abs(plan.target.bounds.x - dip.x) <= 2, `DPI conversion changed x too far on display ${display.id}.`);
    assert.ok(Math.abs(plan.target.bounds.y - dip.y) <= 2, `DPI conversion changed y too far on display ${display.id}.`);
    assert.ok(Math.abs(plan.target.bounds.width - dip.width) <= 2, `DPI conversion changed width too far on display ${display.id}.`);
    assert.ok(Math.abs(plan.target.bounds.height - dip.height) <= 2, `DPI conversion changed height too far on display ${display.id}.`);
    assert.equal(plan.reachable, true, `A visible target in display ${display.id}'s work area was marked unreachable.`);
    assert.ok(plan.destination.x >= display.workArea.x + 32 && plan.destination.x <= display.workArea.x + display.workArea.width - 32);
    assert.ok(plan.destination.y >= display.workArea.y + 32 && plan.destination.y <= display.workArea.y + display.workArea.height - 32);
    const localPlan = engine.planReach({ x: dip.x, y: dip.y }, { id: 'local', label: 'local target', bounds: dip, source: 'local-task', revision: 1 });
    assert.deepEqual(localPlan.target.bounds, dip, 'Already-DIP local bounds must not be scaled again.');
    results.push({ displayId: display.id, scaleFactor: display.scaleFactor, boundsRoundTrip: true, reachable: plan.reachable });
  }
  console.log(JSON.stringify({ result: 'passed', displayCount: displays.length, displays: results, perDisplayRoundTrip: true, coverage: displays.length > 1 ? 'all connected displays exercised' : 'one display attached; multi-monitor hardware behavior remains unverified' }));
  app.quit();
}).catch((error) => { console.error(error); app.exit(1); });
