import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CUSTOMER_TITLES, cleanTitle, customerName, customerNameForStaffText, privateLabel, privateRef, salutation, titledName } from '@ejo/utils/customer-name';
import { cleanVehiclePrefix, formatWorkshopNumber, plateOf, vehicleRef, vinOf } from '@ejo/utils/vehicle-ref';
import { maskPrivate } from '../lib/private-mask';

test('the suggested titles are the owner’s list, and free typing is kept', () => {
  assert.deepEqual([...CUSTOMER_TITLES], ['Mr', 'Mrs', 'Miss', 'Ms', 'Dr', 'Prof', 'Engr', 'Arc', 'Barr', 'Chief', 'Alhaji', 'Alhaja', 'Pastor', 'Rev', 'Rev Fr', 'Imam', 'Hon', 'Sen', 'Gen', 'Col', 'Capt', 'HRH']);
  assert.equal(cleanTitle('  Deaconess  '), 'Deaconess');
  assert.equal(cleanTitle('Rev   Fr.'), 'Rev Fr');
  assert.equal(cleanTitle('   '), null);
  assert.equal(cleanTitle(null), null);
  assert.equal(cleanTitle('x'.repeat(40))?.length, 20);
});

test('customerName joins the title and the name once, and hides a private customer from anyone who may not see them', () => {
  assert.equal(customerName({ title: 'Chief', fullName: 'Chiedu Okafor', isPrivate: false, privateNumber: null }, false), 'Chief Chiedu Okafor');
  assert.equal(customerName({ title: null, fullName: 'Tolani Adeyemi', isPrivate: false, privateNumber: null }, false), 'Tolani Adeyemi');
  assert.equal(customerName({ title: 'Dr', fullName: 'Dr Ada Obi', isPrivate: false, privateNumber: null }, false), 'Dr Ada Obi');
  assert.equal(titledName({ title: 'Mrs', fullName: '' }), 'Mrs');
  const vip = { title: 'Chief', fullName: 'Chiedu Okafor', isPrivate: true, privateNumber: 7 };
  assert.equal(customerName(vip, false), 'Private client P-0007');
  assert.equal(customerName(vip, true), 'Chief Chiedu Okafor');
  assert.equal(customerNameForStaffText(vip), 'Private client P-0007');
  assert.equal(privateLabel(null), 'Private client');
  assert.equal(privateRef(12), 'P-0012');
  assert.equal(privateRef(12345), 'P-12345');
  // A customer that is not private shows the same to everyone.
  assert.equal(customerName({ title: 'Mr', fullName: 'Bayo Ade', isPrivate: false, privateNumber: null }, false), 'Mr Bayo Ade');
});

test('salutation: Dear with a title and the surname, Hello and the first name without', () => {
  assert.equal(salutation({ title: 'Chief', fullName: 'Chiedu Okafor' }), 'Dear Chief Okafor,');
  assert.equal(salutation({ title: 'Rev Fr', fullName: 'Paul Ejike Nwosu' }), 'Dear Rev Fr Nwosu,');
  assert.equal(salutation({ title: null, fullName: 'Tolani Adeyemi' }), 'Hello Tolani,');
  assert.equal(salutation({ fullName: 'Dangote Transport Ltd', organisation: true }), 'Hello Dangote Transport Ltd,');
  assert.equal(salutation({ fullName: '' }), 'Hello,');
});

test('vehicleRef: the plate, else the workshop number; a private vehicle shows only its number to others', () => {
  assert.equal(vehicleRef({ plateNumber: 'LAG 123 AA', workshopNumber: null, isPrivate: false }, false), 'LAG 123 AA');
  assert.equal(vehicleRef({ plateNumber: null, workshopNumber: 'DPX-V-0012', isPrivate: false }, false), 'DPX-V-0012');
  // The plate was added later: the plate shows, the number stays on the record.
  assert.equal(vehicleRef({ plateNumber: 'ABC 1 DE', workshopNumber: 'DPX-V-0012', isPrivate: false }, false), 'ABC 1 DE');
  const vip = { plateNumber: 'ABC 1 DE', workshopNumber: 'DPX-V-0003', chassisNumber: 'WVWZZZ1JZXW000001', isPrivate: true };
  assert.equal(vehicleRef(vip, false), 'DPX-V-0003');
  assert.equal(vehicleRef(vip, true), 'ABC 1 DE');
  assert.equal(plateOf(vip, false), null);
  assert.equal(vinOf(vip, false), null);
  assert.equal(vinOf(vip, true), 'WVWZZZ1JZXW000001');
  assert.equal(vehicleRef({ plateNumber: null, workshopNumber: null, chassisNumber: null, isPrivate: false }, false), 'No plate');
  assert.equal(vehicleRef({ plateNumber: null, workshopNumber: null, isPrivate: true }, false), 'Private vehicle');
});

test('workshop numbers read like DPX-V-0012, and the prefix is the MD’s to set', () => {
  assert.equal(formatWorkshopNumber('DPX', 12), 'DPX-V-0012');
  assert.equal(formatWorkshopNumber('DPX', 12345), 'DPX-V-12345');
  assert.equal(cleanVehiclePrefix(' dpx '), 'DPX');
  assert.equal(cleanVehiclePrefix('d-p x'), 'DPX');
  assert.equal(cleanVehiclePrefix('D'), null);
  assert.equal(cleanVehiclePrefix(''), null);
  assert.equal(cleanVehiclePrefix('TOOLONGPREFIX'), null);
});

test('maskPrivate: a private customer and their vehicle are hidden from anyone who may not see them, everything else is untouched', () => {
  const job = {
    id: 'jc1', jobNumber: 'JC-1',
    customer: { id: 'c1', title: 'Chief', fullName: 'Chiedu Okafor', phone: '08031234567', email: 'chief@example.test', address: '1 Hidden Road', isPrivate: true, privateNumber: 7 },
    vehicle: { id: 'v1', plateNumber: 'ABC 1 DE', chassisNumber: 'WVWZZZ1JZXW000001', workshopNumber: 'DPX-V-0003', make: 'Lexus', model: 'LX', isPrivate: true },
    createdAt: new Date('2026-01-01'),
  };
  const seen = maskPrivate(job, false);
  const text = JSON.stringify(seen);
  for (const secret of ['Okafor', 'Chiedu', '08031234567', 'chief@example.test', 'Hidden Road', 'ABC 1 DE', 'WVWZZZ1JZXW000001']) assert.ok(!text.includes(secret), secret);
  assert.equal(seen.customer.fullName, 'Private client P-0007');
  assert.equal(seen.vehicle.workshopNumber, 'DPX-V-0003');
  assert.equal(seen.vehicle.make, 'Lexus');
  assert.ok(seen.createdAt instanceof Date);
  // The MD and the Administrator see all of it; the input is never changed.
  assert.equal(maskPrivate(job, true), job);
  assert.equal(job.customer.fullName, 'Chiedu Okafor');
  // A customer who is not private is not touched, at any depth.
  const open = { rows: [{ customer: { fullName: 'Tolani Adeyemi', phone: '0803', isPrivate: false } }] };
  assert.deepEqual(maskPrivate(open, false), open);
});
