import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateTripCosts, compareTripCosts } from '../src/economics.js';
import { smoothRouteProgress } from '../src/motion.js';

const settings = {
  orderCount: 3,
  earningsPerOrder: 80,
  incentives: 25,
  vehicleType: 'petrol',
  mileage: 20,
  energyPrice: 100,
  maintenancePerKm: 1.5,
  tolls: 20,
  parking: 10,
  other: 5,
};

test('calculates user-provided delivery earnings and expenses without hiding a loss', () => {
  const costs = calculateTripCosts(30, settings);
  assert.equal(costs.totalEarnings, 265);
  assert.equal(costs.fuelConsumed, 1.5);
  assert.equal(costs.fuelCost, 150);
  assert.equal(costs.maintenanceCost, 45);
  assert.equal(costs.totalExpenses, 230);
  assert.equal(costs.netProfit, 35);
  assert.ok(calculateTripCosts(100, { ...settings, earningsPerOrder: 1 }).netProfit < 0);
});

test('electric costs use the supplied distance-per-kWh and energy price', () => {
  const result = calculateTripCosts(60, {
    ...settings,
    vehicleType: 'electric',
    mileage: 6,
    energyPrice: 9,
  });
  assert.equal(result.fuelConsumed, 10);
  assert.equal(result.fuelCost, 90);
});

test('compares route profit and retains negative savings', () => {
  const result = compareTripCosts(20, 25, 50, 45, settings);
  assert.equal(result.distanceSavedKm, -5);
  assert.equal(result.timeSavedMinutes, 5);
  assert.equal(result.additionalProfit, -32.5);
});

test('rejects invalid costs and mileage', () => {
  assert.throws(() => calculateTripCosts(3, { ...settings, mileage: 0 }), /greater than zero/);
  assert.throws(() => calculateTripCosts(3, { ...settings, energyPrice: -1 }), /non-negative/);
});

test('GPS route progress smooths noisy measurements and never moves backwards', () => {
  const first = smoothRouteProgress(null, 100, 4, 1, 0, 1000),
    second = smoothRouteProgress(first, 160, 30, 1, 10, 1000),
    third = smoothRouteProgress(second, 80, 5, 1, 0, 1000);
  assert.ok(second.position > first.position && second.position < 160);
  assert.equal(third.position, second.position);
});
