const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

const moduleUrl = pathToFileURL(
  path.resolve(__dirname, '../../src/renderer/garden/species-details.js'),
).href;
const moduleReady = import(moduleUrl);
const kind = Object.freeze({
  id: 'test-flower',
  botany: Object.freeze({ introductions: Object.freeze(['花的外形', '季节变化', '生长环境']) }),
});

function inTimezone(timezone, source) {
  // Separate processes exercise real timezone rules without changing the test
  // runner's clock or affecting other tests.
  return execFileSync(process.execPath, ['--input-type=module', '-e', source], {
    env: { ...process.env, TZ: timezone },
    encoding: 'utf8',
  }).trim();
}

test('a local day stays stable through reopening, species switching and a fresh module', async () => {
  const { dailyIntroduction } = await moduleReady;
  const date = new Date(2026, 10, 2);
  const expected = dailyIntroduction(kind, date);
  for (const hour of [0, 6, 12, 18, 23]) {
    const now = new Date(2026, 10, 2, hour, 59, 59, 999);
    assert.equal(dailyIntroduction(kind, now), expected);
    dailyIntroduction({ botany: { introductions: ['另一种花的一', '二', '三'] } }, now);
    assert.equal(dailyIntroduction(kind, now), expected);
  }
  const reopened = await import(moduleUrl + '?reopened');
  assert.equal(reopened.dailyIntroduction(kind, date), expected);
  assert.equal(kind.botany.introductions.length, 3);
});

test('each local midnight advances once and the three paragraphs repeat after three dates', async () => {
  const { dailyIntroduction } = await moduleReady;
  for (const start of [new Date(2026, 9, 31), new Date(2026, 11, 31)]) {
    const results = Array.from({ length: 7 }, (_, offset) =>
      dailyIntroduction(
        kind,
        new Date(start.getFullYear(), start.getMonth(), start.getDate() + offset),
      ),
    );
    assert.equal(new Set(results.slice(0, 3)).size, 3);
    for (let i = 0; i < 4; i++) assert.equal(results[i], results[i + 3]);
  }
});

test('the change follows local midnight rather than UTC midnight', () => {
  inTimezone(
    'Asia/Shanghai',
    `import assert from 'node:assert/strict';
     import { dailyIntroduction } from ${JSON.stringify(moduleUrl)};
     const kind = ${JSON.stringify(kind)};
     const before = new Date(2026, 10, 2, 23, 59, 59, 999);
     const after = new Date(2026, 10, 3);
     assert.equal(before.getUTCDate(), after.getUTCDate());
     assert.notEqual(dailyIntroduction(kind, before), dailyIntroduction(kind, after));
     assert.equal(dailyIntroduction(kind, new Date(2026, 10, 2, 7, 59)),
                  dailyIntroduction(kind, new Date(2026, 10, 2, 8, 1)));`,
  );
});

test('23-hour and 25-hour DST days each advance exactly one paragraph', () => {
  inTimezone(
    'America/New_York',
    `import assert from 'node:assert/strict';
     import { dailyIntroduction } from ${JSON.stringify(moduleUrl)};
     const kind = ${JSON.stringify(kind)};
     for (const [month, day, hours] of [[2, 8, 23], [10, 1, 25]]) {
       const dates = [-1, 0, 1, 2].map(offset => new Date(2026, month, day + offset));
       assert.equal((dates[2] - dates[1]) / 3600000, hours);
       const indices = dates.map(date => kind.botany.introductions.indexOf(dailyIntroduction(kind, date)));
       for (let i = 1; i < indices.length; i++)
         assert.equal(indices[i], (indices[i - 1] + 1) % 3);
       const lastMoment = new Date(dates[2].getTime() - 1);
       assert.equal(dailyIntroduction(kind, dates[1]), dailyIntroduction(kind, lastMoment));
     }`,
  );
});

test('separate application processes show the same paragraph for the same local date', () => {
  const source = `import { dailyIntroduction } from ${JSON.stringify(moduleUrl)};
    console.log(dailyIntroduction(${JSON.stringify(kind)}, new Date(2026, 10, 2, 12)));`;
  assert.equal(inTimezone('Asia/Shanghai', source), inTimezone('Asia/Shanghai', source));
});

test('different species use only their own copy without modifying the catalogue', async () => {
  const { dailyIntroduction } = await moduleReady;
  const other = { id: 'other', botany: { introductions: ['甲', '乙', '丙'] } };
  const before = structuredClone([kind, other]);
  for (let day = 1; day <= 6; day++) {
    const date = new Date(2026, 10, day);
    assert.ok(kind.botany.introductions.includes(dailyIntroduction(kind, date)));
    assert.ok(other.botany.introductions.includes(dailyIntroduction(other, date)));
    assert.notEqual(dailyIntroduction(kind, date), dailyIntroduction(other, date));
  }
  assert.deepEqual([kind, other], before);
});

test('all selectable species rotate three complete botanical introductions without sharing fallback copy', async () => {
  const { dailyIntroduction } = await moduleReady;
  const catalog = require('../../src/data/species.json');
  assert.ok(catalog.length >= 20);
  const before = structuredClone(catalog),
    allParagraphs = [];
  for (const species of catalog) {
    for (const key of ['genus', 'taxon', 'habitat'])
      assert.ok(typeof species.botany[key] === 'string' && species.botany[key].trim(), species.id);
    const expected = species.botany.introductions;
    assert.equal(expected.length, 3, species.id);
    const displayed = [1, 2, 3].map((day) => dailyIntroduction(species, new Date(2026, 10, day)));
    assert.deepEqual([...displayed].sort(), [...expected].sort(), species.id);
    assert.equal(new Set(displayed).size, 3, species.id);
    for (const paragraph of displayed) {
      assert.ok(paragraph.trim(), species.id);
      assert.doesNotMatch(paragraph, /陪伴|相伴|陪你|电量|电池|电源/);
    }
    allParagraphs.push(...displayed);
  }
  assert.equal(new Set(allParagraphs).size, catalog.length * 3);
  assert.deepEqual(catalog, before, 'daily display never rewrites the species data');
});

test('missing copy and invalid dates return an empty string', async () => {
  const { dailyIntroduction } = await moduleReady;
  for (const value of [undefined, null, {}, { botany: {} }, { botany: { introductions: [] } }])
    assert.equal(dailyIntroduction(value), '');
  assert.equal(dailyIntroduction({ botany: { introductions: 'not-an-array' } }), '');
  for (const date of [NaN, Infinity, 'not-a-date']) assert.equal(dailyIntroduction(kind, date), '');
});
