import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateVehicleImpact,
  compareAvailableRoutes,
  compareRouteImpact,
  createVehicleProfile,
  validateVehicleProfile,
} from '../dist/economics.js';

const motorcycle = createVehicleProfile('petrol-motorcycle', {
  efficiencyKmPerUnit: 40,
  fuelPricePerUnit: 105,
});

test('calculates petrol fuel, cost and tailpipe carbon from user rates', () => {
  const impact = calculateVehicleImpact(100, motorcycle);
  assert.equal(impact.energyUnits, 2.5);
  assert.equal(impact.energyUnit, 'L');
  assert.equal(impact.cost, 262.5);
  assert.equal(impact.tailpipeKgCO2, 5.775);
});

test('uses the documented diesel and CNG factors with fuel-specific units', () => {
  const diesel = calculateVehicleImpact(100, createVehicleProfile('diesel-car', {
    efficiencyKmPerUnit: 20,
    fuelPricePerUnit: 90,
  }));
  const cng = calculateVehicleImpact(100, createVehicleProfile('cng-vehicle', {
    efficiencyKmPerUnit: 25,
    fuelPricePerUnit: 80,
  }));
  assert.equal(diesel.tailpipeKgCO2, 13.4);
  assert.equal(cng.energyUnit, 'kg');
  assert.equal(cng.tailpipeKgCO2, 11);
});

test('electric impact is zero tailpipe and only estimates grid emissions with a factor', () => {
  const withoutFactor = calculateVehicleImpact(100, createVehicleProfile('electric-vehicle', {
    efficiencyWhPerKm: 160,
    electricityPricePerKwh: 8,
  }));
  const withFactor = calculateVehicleImpact(100, createVehicleProfile('electric-vehicle', {
    efficiencyWhPerKm: 160,
    electricityPricePerKwh: 8,
    gridEmissionFactorKgPerKwh: 0.7,
  }));
  assert.equal(withoutFactor.energyUnits, 16);
  assert.equal(withoutFactor.cost, 128);
  assert.equal(withoutFactor.tailpipeKgCO2, 0);
  assert.equal(withoutFactor.gridKgCO2, null);
  assert.equal(withFactor.gridKgCO2, 11.2);
});

test('route comparison preserves negative fuel and cost savings', () => {
  const comparison = compareRouteImpact(
    { distanceKm: 10, durationMinutes: 20 },
    { distanceKm: 12, durationMinutes: 17 },
    motorcycle,
    Date.UTC(2026, 0, 1),
  );
  assert.ok(Math.abs(comparison.fuelSavedUnits + 0.05) < 1e-10);
  assert.equal(comparison.moneySaved, -5.25);
  assert.ok(comparison.co2AvoidedKg < 0);
  assert.equal(comparison.timeDifferenceMinutes, 3);
  assert.equal(comparison.selected.arrivalAt, '2026-01-01T00:17:00.000Z');
});

test('route choices use provider metrics and select the fastest baseline and lowest-energy route', () => {
  const result = compareAvailableRoutes(
    [
      { id: 'fast', distanceKm: 12, durationMinutes: 20 },
      { id: 'short', distanceKm: 10, durationMinutes: 27 },
      { id: 'middle', distanceKm: 11, durationMinutes: 23 },
    ],
    motorcycle,
    Date.UTC(2026, 0, 1),
  );
  assert.equal(result.baselineId, 'fast');
  assert.equal(result.fastest.id, 'fast');
  assert.equal(result.shortest.id, 'short');
  assert.equal(result.eco.id, 'short');
  assert.equal(result.shortest.comparison.moneySaved, 5.25);
});

test('rejects invalid mileage, prices and absent route candidates', () => {
  assert.throws(
    () => validateVehicleProfile({ ...motorcycle, efficiencyKmPerUnit: 0 }),
    /greater than zero/,
  );
  assert.throws(
    () => validateVehicleProfile({ ...motorcycle, fuelPricePerUnit: -1 }),
    /non-negative/,
  );
  assert.throws(() => compareAvailableRoutes([], motorcycle), /No routing-provider alternatives/);
});
