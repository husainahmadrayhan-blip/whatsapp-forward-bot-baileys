'use strict';

const assert = require('assert');
const {
  DEFAULT_PREVIEW_VIEWPORT,
  DEFAULT_NAME_COORDINATES,
  resolvePreviewScreenshotLayout
} = require('./preview-screenshot-layout');

const builtIn = resolvePreviewScreenshotLayout('');
assert.deepStrictEqual(builtIn.viewport, { width: 1779, height: 1000 });
assert.strictEqual(builtIn.source, 'built-in-reference-layout');
assert.deepStrictEqual(Object.keys(builtIn.coordinates).sort(), ['firstBn', 'firstEn', 'lastBn', 'lastEn']);
assert.strictEqual(builtIn.coordinates.firstBn.x, 678);
assert.strictEqual(builtIn.coordinates.firstBn.y, 355);
assert.strictEqual(builtIn.coordinates.lastBn.x, 1242);
assert.strictEqual(builtIn.coordinates.lastEn.y, 390);

const override = { firstBn: { x: 10, y: 20, fontSize: 12 } };
const configured = resolvePreviewScreenshotLayout(JSON.stringify(override));
assert.strictEqual(configured.source, 'environment-override');
assert.deepStrictEqual(configured.coordinates, override);
assert.throws(() => resolvePreviewScreenshotLayout('{broken'), /valid JSON/);
assert.throws(() => resolvePreviewScreenshotLayout('[]'), /object হতে হবে/);

console.log('V155 preview screenshot layout tests passed');
