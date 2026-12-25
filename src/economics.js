const finiteNonNegative = (value, label) => {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) throw new RangeError(`${label} must be a non-negative number.`);
  return number;
};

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
