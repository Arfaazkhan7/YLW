const assert = require('node:assert/strict');
const { selectVideoTarget } = require('../dist-electron/spatial/video-target.js');

const visible = (name, overrides = {}) => ({ AutomationId: 'video-title', ControlType: 'ControlType.Hyperlink', Name: name, Visible: true, Enabled: true, ...overrides });
const selectedFirst = selectVideoTarget([
  visible('Hidden earlier result', { Visible: false }),
  visible('Disabled earlier result', { Enabled: false }),
  visible('First visible result'),
  visible('Second visible result'),
], 'first');
assert.equal(selectedFirst.status, 'selected');
assert.equal(selectedFirst.control.Name, 'First visible result');

const uniqueTitle = selectVideoTarget([
  visible('Wanted video with extra context'),
  visible('Unrelated video'),
], 'title-prefix', 'wanted video');
assert.equal(uniqueTitle.status, 'selected');
assert.equal(uniqueTitle.control.Name, 'Wanted video with extra context');

const ambiguousTitle = selectVideoTarget([
  visible('Wanted video part one'),
  visible('Wanted video part two'),
], 'title-prefix', 'wanted video');
assert.deepEqual(ambiguousTitle, { status: 'ambiguous', count: 2 });

assert.deepEqual(selectVideoTarget([visible('Not a YouTube result', { AutomationId: 'other' })], 'first'), { status: 'missing' });
assert.deepEqual(selectVideoTarget([visible('Any title')], 'title-prefix', ''), { status: 'missing' });
console.log('Embodied YouTube target selection: passed (visible/enabled, unique title, first result, ambiguity).');
