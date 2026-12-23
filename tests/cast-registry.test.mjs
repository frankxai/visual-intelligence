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

// Only these rights values clear a character for public use; anything else (pending, unknown, vendor) fails closed.
const CLEARED_RIGHTS = new Set(['owned', 'founder-own-likeness']);

test('public-ready states carry cleared rights', () => {
  for (const c of characters.filter((x) => ['approved-identity', 'canon-locked'].includes(x.state))) {
    assert.ok(CLEARED_RIGHTS.has(c.rights), `${c.id} is ${c.state} but rights are ${c.rights}`);
  }
});

test('an approved identity binds one asset digest', () => {
  for (const c of characters.filter((x) => x.state === 'approved-identity')) {
    if (c.id === 'starlight.house.mini-frank') {
      assert.equal(c.identity_revision, 'V5');
      assert.deepEqual(c.sources, ['vis:AST-MF-V5-SHEET']);
      assert.equal(c.approved_sha256, undefined);
      assert.equal(c.approved_sha256_commitment, 'ffbc71301d7a0aebcd6c0c07eac40d8c0fd07b0adea1345076d2e338094e91a3');
      continue;
    }
    assert.match(c.approved_sha256 ?? '', /^[0-9a-f]{64}$/, `${c.id} is approved without a sha256`);
  }
});

// Pinned from arcanea-ai-app/.arcanea/lore/CANON_LOCKED.md, Tier 2. A change here needs a canon change first.
const CANON_GATES = [
  ['Lyssandria', 'Kaelith'], ['Leyla', 'Veloura'], ['Draconia', 'Draconis'], ['Maylinn', 'Laeylinn'], ['Alera', 'Otome'],
  ['Lyria', 'Yumiko'], ['Aiyami', 'Sol'], ['Elara', 'Vaelith'], ['Ino', 'Kyuro'], ['Shinkami', 'Source'],
];

test('the ten Guardians and their Godbeasts match locked canon exactly', () => {
  const byId = new Map(characters.map((c) => [c.id, c]));
  const guardians = characters.filter((c) => c.family === 'ten-guardians');
  assert.equal(guardians.length, CANON_GATES.length);
  assert.deepEqual(
    guardians.map((c) => c.name).sort(),
    CANON_GATES.map(([god]) => god).sort(),
    'the ten-guardians family must hold exactly the ten locked Guardians',
  );
  for (const [god, beast] of CANON_GATES) {
    const g = byId.get(`arcanea.guardian.${god.toLowerCase()}`);
    assert.ok(g, `missing Guardian ${god}`);
    assert.equal(g.name, god, `${g.id} carries the wrong name`);
    assert.equal(g.family, 'ten-guardians', `${god} must sit in ten-guardians`);
    assert.equal(g.state, 'canon-locked', `${god} must be canon-locked`);
    assert.equal(g.bonded, `arcanea.godbeast.${beast.toLowerCase()}`, `${god} must bond to ${beast}`);
    const b = byId.get(g.bonded);
    assert.ok(b, `missing Godbeast ${beast}`);
    assert.equal(b.name, beast);
  }
});

// Pinned so deleting a specialist or a vendor guest cannot pass silently; change these with the registry and the model doc together.
test('Guardians and Godbeasts are exactly the locked rows, nothing else claims the role', () => {
  const claimsGuardian = characters.filter((c) => /guardian/i.test(c.role) || c.id.startsWith('arcanea.guardian.'));
  assert.deepEqual(claimsGuardian.map((c) => c.family), Array(CANON_GATES.length).fill('ten-guardians'));
  const beasts = characters.filter((c) => c.id.startsWith('arcanea.godbeast.'));
  assert.equal(beasts.length, CANON_GATES.length);
  for (const [god, beast] of CANON_GATES) {
    const b = beasts.find((x) => x.name === beast);
    assert.ok(b, `missing Godbeast ${beast}`);
    assert.equal(b.state, 'canon-locked', b.id);
    assert.equal(b.family, 'godbeasts', `${beast} must sit in godbeasts`);
    assert.ok(b.role.includes(`bonded to ${god}`), `${beast} role must name its Guardian ${god}`);
  }
  for (const house of ['lumina', 'nero']) {
    assert.ok(!characters.some((c) => c.id === `arcanea.guardian.${house}`), `${house} is a House, not a Guardian`);
  }
});

test('vendor guests are exactly the three known ids and every vendor id is a guest', () => {
  const vendorIds = characters.filter((c) => c.id.startsWith('vendor.')).map((c) => c.id).sort();
  assert.deepEqual(vendorIds, ['vendor.anthropic.clawd', 'vendor.github.mona', 'vendor.openai.codex-pets']);
  for (const c of characters.filter((x) => x.id.startsWith('vendor.'))) assert.equal(c.kind, 'vendor-guest', c.id);
});

test('Guardian and Godbeast roles and family sizes are pinned', () => {
  for (const c of characters.filter((x) => x.id.startsWith('arcanea.guardian.'))) assert.match(c.role, /^Guardian of /, c.id);
  assert.equal(characters.filter((c) => c.family === 'godbeasts').length, CANON_GATES.length);
  for (const c of characters.filter((x) => x.family === 'godbeasts')) assert.ok(c.id.startsWith('arcanea.godbeast.'), c.id);
});

test('registry totals match the operating model', () => {
  assert.deepEqual(characters.filter((c) => c.state === 'approved-identity').map((c) => c.id), ['starlight.house.mini-frank']);
  assert.equal(characters.filter((c) => (c.formats_present ?? []).includes('turnaround-v2')).length, 10);
  const codes = characters.filter((c) => c.code).map((c) => c.code).sort();
  assert.deepEqual(codes, Array.from({ length: 30 }, (_, i) => `SL-C${String(i + 1).padStart(3, '0')}`));
  assert.ok(characters.filter((c) => c.code).every((c) => c.id.startsWith('starlight.specialist.')));
  assert.equal(characters.length, 71);
  assert.equal(characters.filter((c) => c.code).length, 30);
  assert.equal(characters.filter((c) => c.kind === 'vendor-guest').length, 3);
  assert.equal(characters.filter((c) => c.state === 'approved-identity').length, 1);
});

test('every source is a surface:label locator from an allowed surface', () => {
  for (const c of characters) {
    for (const s of c.sources) {
      assert.equal(typeof s, 'string', `${c.id} has a non-string source`);
      assert.match(s, /^(drive|figma|repo|vis):[^\s:/\\][^\s\\]*$/, `${c.id} has a malformed source ${s}`);
      // A Figma node id such as 78:98 legitimately holds one colon; a URL scheme or a drive letter never does.
      assert.doesNotMatch(s, /\/\/|\.\.|^[a-z]+:[A-Za-z]:|:\/\/|^[a-z]+:~/, `${c.id} source looks like a URL, drive path or traversal: ${s}`);
    }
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
    /[A-Za-z]:[\\/]/, /\/Users\//, /\/home\/[a-z]/i, /(^|[\s":])~[\\/]/,
    // Opaque storage ids (Drive, Notion) mix upper case and digits; readable kebab labels do not.
    /\b(?=[0-9A-Za-z_-]*\d)(?=[0-9A-Za-z_-]*[A-Z])[0-9A-Za-z_-]{25,}\b/,
  ];
  for (const pattern of forbidden) assert.equal(raw.match(pattern)?.[0], undefined, `private locator matched ${pattern}`);
});
