export function canReadBusinessSustainability({
  uid,
  role,
  isSuperAdmin = false,
  membership,
  businessId,
}) {
  if (!uid || !businessId) return false;
  if (isSuperAdmin || role === 'superAdmin') return true;
  return (
    role === 'businessOwner' &&
    membership?.businessId === businessId &&
    membership?.role === 'businessOwner' &&
    membership?.status === 'active'
  );
}

export function canWriteBusinessTrip({
  uid,
  role,
  isSuperAdmin = false,
  membership,
  businessId,
  assignedDelivery,
}) {
  if (!uid || !businessId) return false;
  if (isSuperAdmin || role === 'superAdmin') return true;
  if (
    role === 'businessOwner' &&
    membership?.businessId === businessId &&
    membership?.role === 'businessOwner' &&
    membership?.status === 'active'
  )
    return true;
  return (
    role === 'deliveryPartner' &&
    assignedDelivery?.driverId === uid &&
    assignedDelivery?.businessId === businessId &&
    assignedDelivery?.status === 'delivered'
  );
}
