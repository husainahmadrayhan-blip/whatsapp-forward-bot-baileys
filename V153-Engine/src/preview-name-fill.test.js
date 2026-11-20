'use strict';

const assert = require('assert');
const fillPreviewNames = require('./preview-name-fill');

function makeTarget() {
  const target = {
    tagName: 'DIV', textContent: '', value: '',
    children: [], style: { setProperty() {} },
    getBoundingClientRect() { return { width: 120 }; },
    appendChild(node) { this.children.push(node); this.textContent += node.textContent || ''; }
  };
  return target;
}

const person = {
  firstNameBn: 'রবীন্দ্র\u200Bনাথ',
  lastNameBn: 'ঠাকুর',
  firstNameEn: 'McDONALD  John',
  lastNameEn: 'O’NEIL'
};
const targets = new Map();
global.document = {
  querySelector() { return null; },
  getElementById(id) {
    if (!targets.has(id)) targets.set(id, makeTarget());
    return targets.get(id);
  },
  querySelectorAll() { return []; },
  createElement() {
    return { textContent: '', style: { cssText: '', marginLeft: '' }, setAttribute() {} };
  }
};

try {
  const report = fillPreviewNames(person);
  assert.strictEqual(report.valid, true);
  assert.deepStrictEqual(report.filled, ['firstBn', 'lastBn', 'firstEn', 'lastEn']);
  assert.strictEqual(targets.get('personFirstNameBn').children[0].textContent, 'রবীন্দ্রনাথ');
  assert.strictEqual(targets.get('personLastNameBn').children[0].textContent, 'ঠাকুর');
  assert.strictEqual(targets.get('personFirstNameEn').children[0].textContent, 'McDONALD John');
  assert.strictEqual(targets.get('personLastNameEn').children[0].textContent, 'O’NEIL');

  const aliasOnly = fillPreviewNames({ nameBn: 'পূর্ণ নাম', nameEn: 'Full Name' });
  assert.strictEqual(aliasOnly.valid, false);
  assert.deepStrictEqual(aliasOnly.emptyJson, ['firstBn', 'lastBn', 'firstEn', 'lastEn']);
  assert.deepStrictEqual(aliasOnly.filled, [], 'full-name aliases must not populate detached preview fields');

  const empty = fillPreviewNames({ ...person, lastNameBn: '  ' });
  assert.strictEqual(empty.valid, false);
  assert(empty.emptyJson.includes('lastBn'));
  assert(!empty.filled.includes('lastBn'));
  console.log('Detached preview strict four-field mapping regression checks passed.');
} finally {
  delete global.document;
}
