import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const raw = readFileSync(new URL('../docs/character-canon/cast-registry.v1.json', import.meta.url), 'utf8');
const registry = JSON.parse(raw);
const { characters, enums } = registry;

test('every character has the required fields', () => {
  for (const c of characters) {
    for (const key of ['id', 'name', 'house', 'role', 'kind', 'state', 'rights']) {
      assert.ok(typeof c[key] === 'string' && c[key].length > 0, `${c.id ?? '?'} is missing ${key}`);
    }
    assert.ok(Array.isArray(c.sources) && c.sources.length > 0, `${c.id} has no source`);
  }
});

test('ids and specialist codes are unique', () => {
  const ids = characters.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  const codes = characters.filter((c) => c.code).map((c) => c.code);
  assert.equal(new Set(codes).size, codes.length);
});

test('kind and state use the declared enums', () => {
  for (const c of characters) {
    assert.ok(enums.kind.includes(c.kind), `${c.id} has unknown kind ${c.kind}`);
    assert.ok(enums.state.includes(c.state), `${c.id} has unknown state ${c.state}`);
  }
});

test('vendor guests can never be canon', () => {
  for (const c of characters.filter((x) => x.kind === 'vendor-guest')) {
    assert.equal(c.state, 'excluded-from-canon', c.id);
    assert.match(c.rights, /^vendor-owned:/, c.id);
  }
});

test('public-ready states never carry pending rights', () => {
  for (const c of characters.filter((x) => ['approved-identity', 'canon-locked'].includes(x.state))) {
    assert.doesNotMatch(c.rights, /pending/, `${c.id} is ${c.state} but rights are ${c.rights}`);
  }
});

test('bonded references resolve and point back to the guardian', () => {
  const byId = new Map(characters.map((c) => [c.id, c]));
  for (const c of characters.filter((x) => x.bonded)) {
    const beast = byId.get(c.bonded);
    assert.ok(beast, `${c.id} bonds to missing ${c.bonded}`);
    assert.match(beast.role, new RegExp(c.name), `${beast.id} does not name ${c.name}`);
  }
});

test('every family used by a character is declared', () => {
  for (const c of characters.filter((x) => x.family)) {
    assert.ok(registry.families[c.family], `${c.id} uses undeclared family ${c.family}`);
  }
});

test('the public file leaks no private locators', () => {
  const forbidden = [
    /drive\.google\.com/i, /docs\.google\.com/i, /chatgpt\.com/i, /notion\.(so|com)/i,
    /[A-Za-z]:\\/, /\/Users\//,
    // Opaque storage ids (Drive, Notion) mix upper case and digits; readable kebab labels do not.
    /\b(?=[0-9A-Za-z_-]*\d)(?=[0-9A-Za-z_-]*[A-Z])[0-9A-Za-z_-]{25,}\b/,
  ];
  for (const pattern of forbidden) assert.equal(raw.match(pattern)?.[0], undefined, `private locator matched ${pattern}`);
});
