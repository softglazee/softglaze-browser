'use strict';
// The New Profile form in a window 1024 to 1279 px wide (the app allows 1180). The page stacks there and scrolls, with the
// overview beside the form's place; as a `flex-1` item the form was squeezed to no height: no name field, no Save button.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

test('the form keeps its own height between lg and xl', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/renderer/pages/ProfilesPage.jsx'), 'utf8');
  const form = /flex flex-col xl:flex-row gap-6">\s*(?:\{\/\*[\s\S]*?\*\/\}\s*)?<div className="([^"]*bg-surface rounded border[^"]*)">/.exec(src);
  assert.ok(form, 'the form follows the stacked page');
  assert.ok(form[1].split(' ').includes('lg:max-xl:flex-none'), form[1]);
});
