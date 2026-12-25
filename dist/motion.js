export function smoothRouteProgress(state, measurement, accuracy, elapsedSeconds, speedMps, totalMeters) {
  if (![measurement, accuracy, elapsedSeconds, totalMeters].every(Number.isFinite) || accuracy < 0)
    throw new RangeError('Invalid GPS route-progress measurement.');
  const position = Math.max(0, Math.min(totalMeters, measurement));
  if (!state || !Number.isFinite(state.position) || !Number.isFinite(state.variance))
    return { position, variance: Math.max(16, accuracy * accuracy) };

  const dt = Math.max(0, Math.min(10, elapsedSeconds)),
    speed = Number.isFinite(speedMps) && speedMps >= 0 ? speedMps : 0,
    predicted = Math.max(state.position, Math.min(totalMeters, state.position + speed * dt)),
    predictedVariance = state.variance + 16 + dt * 8,
    measurementVariance = Math.max(16, accuracy * accuracy),
    gain = predictedVariance / (predictedVariance + measurementVariance),
    filtered = predicted + gain * (position - predicted);
  return {
    position: Math.max(state.position, Math.min(totalMeters, filtered)),
    variance: Math.max(1, (1 - gain) * predictedVariance),
  };
}
