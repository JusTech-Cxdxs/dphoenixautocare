import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanColour, colourSuggestions, COMMON_VEHICLE_COLOURS } from '../lib/vehicle-colours';

const src = (p: string) => readFileSync(join(__dirname, '..', '..', p), 'utf8');

test('a vehicle colour is tidied for saving; blank stays unrecorded', () => {
  assert.equal(cleanColour('  silver '), 'Silver');
  assert.equal(cleanColour('NAVY   BLUE'), 'Navy blue');
  assert.equal(cleanColour('pearl white'), 'Pearl white');
  assert.equal(cleanColour(''), null);
  assert.equal(cleanColour('   '), null);
  assert.equal(cleanColour(undefined), null);
  assert.equal(cleanColour('x'.repeat(60))!.length, 40);
});

test('colour suggestions: recorded colours first (as recorded), then the common ones, never twice', () => {
  const s = colourSuggestions(['pearl white', 'Silver', 'silver', '']);
  assert.deepEqual(s.slice(0, 2), ['Pearl white', 'Silver']);
  assert.equal(s.filter((c) => c.toLowerCase() === 'silver').length, 1);
  for (const c of COMMON_VEHICLE_COLOURS) assert.ok(s.includes(c), c);
  assert.deepEqual(colourSuggestions([]), [...COMMON_VEHICLE_COLOURS]);
});

test('the colour is optional on registering and editing a vehicle, and saved through cleanColour', () => {
  const field = src('components/VehicleColourField.tsx');
  assert.match(field, /name="colour"/);
  assert.doesNotMatch(field, /\brequired\b/);
  assert.match(field, /<datalist/);
  // Next to Make, Model and Engine (inside the picker, under Engine), on both forms.
  assert.match(src('app/(app)/workshop/vehicles/page.tsx'), /<VehicleMakeModelPicker colour=\{<VehicleColourField id="workshop-vehicles-colour" \/>\} \/>/);
  assert.match(src('app/(app)/workshop/vehicles/[id]/edit/page.tsx'), /colour=\{<VehicleColourField id="vehicles-edit-colour"/);
  const picker = src('components/VehicleMakeModelPicker.tsx');
  assert.ok(picker.indexOf('{colour}') > picker.indexOf('name="engineType"'), 'under Engine');
  assert.match(src('app/(app)/workshop/vehicles/[id]/edit/page.tsx'), /<VehicleColourField id="vehicles-edit-colour" defaultValue=\{vehicle\.colour\}/);
  const actions = src('lib/actions/workshop.ts');
  assert.match(actions, /registerVehicleCore\(currentUser\.id, \{ \.\.\.input, make: input\.make \?\? '', model: input\.model \?\? '' \}, cleanColour\(input\.colour\)\)/, 'create');
  assert.match(actions, /colour: cleanColour\(input\.colour\)/, 'update');
  assert.match(src('../../packages/database/prisma/schema.prisma'), /\n  colour       String\?\n  mileage/);
});
