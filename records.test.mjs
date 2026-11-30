import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

test("上调调用发生时另车未实插，实际净响应要对计划功率。", async () => {
  const source = new URL('./fixtures/records.json', import.meta.url);
  const records = JSON.parse(await readFile(source, 'utf8'));
  assert.ok(records.events[3].span[1]<records.events[6].at);
  assert.ok(records.events[4].actual>0 && records.events[4].base<0);
});
