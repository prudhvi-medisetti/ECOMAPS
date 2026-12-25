const finiteNonNegative = (value, label) => {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) throw new RangeError(`${label} must be a non-negative number.`);
  return number;
};

const optionalNonNegative = (value, label) =>
  value === null || value === undefined || value === ''
    ? null
    : finiteNonNegative(value, label);

export const VEHICLE_CATEGORIES = Object.freeze([
  { id: 'petrol-motorcycle', label: 'Petrol motorcycle', fuelType: 'petrol', efficiencyKmPerUnit: 40 },
  { id: 'petrol-scooter', label: 'Petrol scooter', fuelType: 'petrol', efficiencyKmPerUnit: 45 },
  { id: 'petrol-car', label: 'Petrol car', fuelType: 'petrol', efficiencyKmPerUnit: 15 },
  { id: 'diesel-car', label: 'Diesel car', fuelType: 'diesel', efficiencyKmPerUnit: 18 },
  { id: 'diesel-van', label: 'Diesel van', fuelType: 'diesel', efficiencyKmPerUnit: 12 },
  { id: 'delivery-truck', label: 'Delivery truck', fuelType: 'diesel', allowedFuelTypes: ['diesel', 'cng', 'electric'], efficiencyKmPerUnit: 4, efficiencyWhPerKm: 900 },
  { id: 'cng-vehicle', label: 'CNG vehicle', fuelType: 'cng', efficiencyKmPerUnit: 25 },
  { id: 'hybrid-vehicle', label: 'Hybrid vehicle', fuelType: 'petrol', allowedFuelTypes: ['petrol', 'diesel'], efficiencyKmPerUnit: 22 },
  { id: 'electric-vehicle', label: 'Electric vehicle', fuelType: 'electric', efficiencyWhPerKm: 180 },
  { id: 'bicycle', label: 'Bicycle', fuelType: 'none' },
  { id: 'walking', label: 'Walking', fuelType: 'none' },
].map((category) => Object.freeze(category)));

const emissionFactorsKgPerUnit = Object.freeze({
  petrol: 2.31,
  diesel: 2.68,
  cng: 2.75,
});

export function createVehicleProfile(categoryId, values = {}) {
  const category = VEHICLE_CATEGORIES.find((entry) => entry.id === categoryId);
  if (!category) throw new RangeError('Choose a supported vehicle category.');
  const fuelType = values.fuelType || category.fuelType;
  return validateVehicleProfile({
    name: values.name || category.label,
    category: category.id,
    fuelType,
    efficiencyKmPerUnit:
      values.efficiencyKmPerUnit ??
      (fuelType === 'cng' && category.id === 'delivery-truck'
        ? 1.5
        : category.efficiencyKmPerUnit ?? null),
    fuelPricePerUnit: values.fuelPricePerUnit ?? null,
    efficiencyWhPerKm:
      values.efficiencyWhPerKm ??
      (fuelType === 'electric' ? category.efficiencyWhPerKm ?? 180 : null),
    electricityPricePerKwh: values.electricityPricePerKwh ?? null,
    batteryCapacityKwh: values.batteryCapacityKwh ?? null,
    gridEmissionFactorKgPerKwh: values.gridEmissionFactorKgPerKwh ?? null,
    vehicleLoadKg: values.vehicleLoadKg ?? null,
    estimateBasis: values.estimateBasis || 'illustrative-defaults',
    id: values.id,
  });
}

export function validateVehicleProfile(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new RangeError('Enter a vehicle profile.');
  const category = VEHICLE_CATEGORIES.find((entry) => entry.id === value.category);
  if (!category) throw new RangeError('Choose a supported vehicle category.');
  const name = typeof value.name === 'string' ? value.name.trim() : '';
  if (name.length < 2 || name.length > 60) throw new RangeError('Vehicle name must be 2–60 characters.');
  const fuelType = value.fuelType;
  if (!['petrol', 'diesel', 'cng', 'electric', 'none'].includes(fuelType))
    throw new RangeError('Choose a supported fuel type.');
  if (!(category.allowedFuelTypes || [category.fuelType]).includes(fuelType))
    throw new RangeError('Fuel type must match the selected vehicle category.');
  const profile = {
    ...(typeof value.id === 'string' && value.id.length <= 80 ? { id: value.id } : {}),
    name,
    category: category.id,
    fuelType,
    estimateBasis:
      value.estimateBasis === 'illustrative-defaults' ? 'illustrative-defaults' : 'user-configured',
    vehicleLoadKg: optionalNonNegative(value.vehicleLoadKg, 'Vehicle load'),
  };
  if (['petrol', 'diesel', 'cng'].includes(fuelType)) {
    const efficiencyKmPerUnit = finiteNonNegative(value.efficiencyKmPerUnit, 'Vehicle efficiency');
    if (efficiencyKmPerUnit <= 0) throw new RangeError('Vehicle efficiency must be greater than zero.');
    profile.efficiencyKmPerUnit = efficiencyKmPerUnit;
    profile.fuelPricePerUnit = optionalNonNegative(value.fuelPricePerUnit, 'Fuel price');
  } else if (fuelType === 'electric') {
    const efficiencyWhPerKm = finiteNonNegative(value.efficiencyWhPerKm, 'Electric efficiency');
    if (efficiencyWhPerKm <= 0 || efficiencyWhPerKm > 3000)
      throw new RangeError('Electric efficiency must be between 0 and 3,000 Wh/km.');
    profile.efficiencyWhPerKm = efficiencyWhPerKm;
    profile.electricityPricePerKwh = optionalNonNegative(value.electricityPricePerKwh, 'Electricity price');
    profile.batteryCapacityKwh = optionalNonNegative(value.batteryCapacityKwh, 'Battery capacity');
    profile.gridEmissionFactorKgPerKwh = optionalNonNegative(
      value.gridEmissionFactorKgPerKwh,
      'Grid emission factor',
    );
    if (
      profile.gridEmissionFactorKgPerKwh !== null &&
      profile.gridEmissionFactorKgPerKwh > 5
    )
      throw new RangeError('Grid emission factor must not exceed 5 kg CO₂/kWh.');
  }
  return profile;
}

export function calculateVehicleImpact(distanceKm, vehicle) {
  const distance = finiteNonNegative(distanceKm, 'Distance'),
    profile = validateVehicleProfile(vehicle);
  let energyUnits = 0,
    energyUnit = 'none',
    cost = 0,
    tailpipeKgCO2 = 0,
    gridKgCO2 = null;
  if (['petrol', 'diesel', 'cng'].includes(profile.fuelType)) {
    energyUnits = distance / profile.efficiencyKmPerUnit;
    energyUnit = profile.fuelType === 'cng' ? 'kg' : 'L';
    cost =
      profile.fuelPricePerUnit === null
        ? null
        : energyUnits * profile.fuelPricePerUnit;
    tailpipeKgCO2 = energyUnits * emissionFactorsKgPerUnit[profile.fuelType];
  } else if (profile.fuelType === 'electric') {
    energyUnits = (distance * profile.efficiencyWhPerKm) / 1000;
    energyUnit = 'kWh';
    cost =
      profile.electricityPricePerKwh === null
        ? null
        : energyUnits * profile.electricityPricePerKwh;
    if (profile.gridEmissionFactorKgPerKwh !== null)
      gridKgCO2 = energyUnits * profile.gridEmissionFactorKgPerKwh;
  }
  return {
    distanceKm: distance,
    energyUnits,
    energyUnit,
    cost,
    tailpipeKgCO2,
    gridKgCO2,
    estimatedKgCO2: tailpipeKgCO2 + (gridKgCO2 || 0),
    emissionsScope: profile.fuelType === 'electric'
      ? gridKgCO2 === null
        ? 'zero tailpipe; grid factor not configured'
        : 'zero tailpipe; user-provided electricity-generation estimate'
      : profile.fuelType === 'none'
        ? 'no vehicle fuel emissions modelled'
        : 'estimated tailpipe emissions',
  };
}

export function compareRouteImpact(baselineRoute, selectedRoute, vehicle, departureAt = Date.now()) {
  const route = (value, label) => {
    const distanceKm = finiteNonNegative(value?.distanceKm, `${label} distance`),
      durationMinutes = finiteNonNegative(value?.durationMinutes, `${label} travel time`);
    if (distanceKm <= 0) throw new RangeError(`${label} route distance must be greater than zero.`);
    return {
      ...calculateVehicleImpact(distanceKm, vehicle),
      durationMinutes,
      arrivalAt: new Date(departureAt + durationMinutes * 60000).toISOString(),
    };
  };
  const baseline = route(baselineRoute, 'Baseline'),
    selected = route(selectedRoute, 'Selected'),
    baselineEnergy = baseline.energyUnits,
    fuelSavedUnits = baselineEnergy - selected.energyUnits,
    moneySaved = baseline.cost === null || selected.cost === null
      ? null
      : baseline.cost - selected.cost,
    co2AvoidedKg = baseline.estimatedKgCO2 - selected.estimatedKgCO2;
  return {
    baseline,
    selected,
    fuelSavedUnits,
    fuelSavedPercent: baselineEnergy > 0 ? (fuelSavedUnits / baselineEnergy) * 100 : null,
    moneySaved,
    co2AvoidedKg,
    carbonReductionPercent:
      baseline.estimatedKgCO2 > 0 ? (co2AvoidedKg / baseline.estimatedKgCO2) * 100 : null,
    distanceDifferenceKm: baseline.distanceKm - selected.distanceKm,
    timeDifferenceMinutes: baseline.durationMinutes - selected.durationMinutes,
  };
}

export function compareAvailableRoutes(routes, vehicle, departureAt = Date.now()) {
  if (!Array.isArray(routes) || routes.length === 0)
    throw new RangeError('No routing-provider alternatives are available to compare.');
  const candidates = routes.map((route) => {
    const distanceKm = finiteNonNegative(route.distanceKm, 'Route distance'),
      durationMinutes = finiteNonNegative(route.durationMinutes, 'Route travel time');
    if (distanceKm <= 0) throw new RangeError('Route distance must be greater than zero.');
    return {
      ...route,
      distanceKm,
      durationMinutes,
      impact: calculateVehicleImpact(distanceKm, vehicle),
    };
  });
  const fastest = candidates.reduce((a, b) => (a.durationMinutes <= b.durationMinutes ? a : b)),
    shortest = candidates.reduce((a, b) => (a.distanceKm <= b.distanceKm ? a : b)),
    eco = candidates.reduce((a, b) =>
      a.impact.energyUnits < b.impact.energyUnits ||
      (a.impact.energyUnits === b.impact.energyUnits && a.distanceKm <= b.distanceKm)
        ? a
        : b,
    );
  const compare = (candidate) =>
    compareRouteImpact(fastest, candidate, vehicle, departureAt);
  return {
    baselineId: fastest.id,
    fastest: { ...fastest, label: 'Fastest', comparison: compare(fastest) },
    shortest: { ...shortest, label: 'Shortest', comparison: compare(shortest) },
    eco: { ...eco, label: 'Eco-friendly', comparison: compare(eco) },
    available: candidates.map((candidate) => ({
      ...candidate,
      comparison: compare(candidate),
    })),
  };
}

export function calculateTripCosts(distanceKm, settings) {
  const distance = finiteNonNegative(distanceKm, 'Distance'),
    orderCount = finiteNonNegative(settings.orderCount, 'Order count'),
    earningsPerOrder = finiteNonNegative(settings.earningsPerOrder, 'Earnings per order'),
    incentives = finiteNonNegative(settings.incentives, 'Incentives'),
    mileage = finiteNonNegative(settings.mileage, 'Vehicle mileage'),
    energyPrice = finiteNonNegative(settings.energyPrice, 'Fuel or electricity price'),
    maintenancePerKm = finiteNonNegative(settings.maintenancePerKm, 'Maintenance cost'),
    tolls = finiteNonNegative(settings.tolls, 'Tolls'),
    parking = finiteNonNegative(settings.parking, 'Parking'),
    other = finiteNonNegative(settings.other, 'Other expenses');
  if (!['petrol', 'diesel', 'electric'].includes(settings.vehicleType))
    throw new RangeError('Choose petrol, diesel or electric.');
  if (mileage === 0) throw new RangeError('Vehicle mileage must be greater than zero.');

  const totalEarnings = orderCount * earningsPerOrder + incentives,
    fuelConsumed = distance / mileage,
    fuelCost = fuelConsumed * energyPrice,
    maintenanceCost = distance * maintenancePerKm,
    totalExpenses = fuelCost + maintenanceCost + tolls + parking + other;
  return {
    distanceKm: distance,
    orderCount,
    totalEarnings,
    fuelConsumed,
    fuelCost,
    maintenanceCost,
    tolls,
    parking,
    other,
    totalExpenses,
    netProfit: totalEarnings - totalExpenses,
  };
}

export function compareTripCosts(originalKm, optimizedKm, originalMinutes, optimizedMinutes, settings) {
  const original = calculateTripCosts(originalKm, settings),
    optimized = calculateTripCosts(optimizedKm, settings);
  return {
    original,
    optimized,
    distanceSavedKm: original.distanceKm - optimized.distanceKm,
    timeSavedMinutes: finiteNonNegative(originalMinutes, 'Original time') -
      finiteNonNegative(optimizedMinutes, 'Optimized time'),
    fuelSaved: original.fuelConsumed - optimized.fuelConsumed,
    additionalProfit: optimized.netProfit - original.netProfit,
  };
}
