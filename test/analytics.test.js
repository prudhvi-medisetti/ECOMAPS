import test from 'node:test';
import assert from 'node:assert/strict';
import { canReadBusinessSustainability, canWriteBusinessTrip } from '../src/analytics.js';

const activeMembership = {
  businessId: 'business-1',
  role: 'businessOwner',
  status: 'active',
};

test('only an active business owner or a configured super admin can read fleet analytics', () => {
  assert.equal(
    canReadBusinessSustainability({
      uid: 'owner-1',
      role: 'businessOwner',
      membership: activeMembership,
      businessId: 'business-1',
    }),
    true,
  );
  assert.equal(
    canReadBusinessSustainability({
      uid: 'customer-1',
      role: 'customer',
      membership: activeMembership,
      businessId: 'business-1',
    }),
    false,
  );
  assert.equal(
    canReadBusinessSustainability({
      uid: 'owner-1',
      role: 'businessOwner',
      membership: { ...activeMembership, status: 'pending' },
      businessId: 'business-1',
    }),
    false,
  );
  assert.equal(
    canReadBusinessSustainability({
      uid: 'admin-1',
      role: 'superAdmin',
      businessId: 'business-1',
    }),
    true,
  );
});

test('delivery partners can add fleet metrics only for their own delivered assignment', () => {
  const assignedDelivery = {
    driverId: 'driver-1',
    businessId: 'business-1',
    status: 'delivered',
  };
  assert.equal(
    canWriteBusinessTrip({
      uid: 'driver-1',
      role: 'deliveryPartner',
      assignedDelivery,
      businessId: 'business-1',
    }),
    true,
  );
  assert.equal(
    canWriteBusinessTrip({
      uid: 'driver-2',
      role: 'deliveryPartner',
      assignedDelivery,
      businessId: 'business-1',
    }),
    false,
  );
  assert.equal(
    canWriteBusinessTrip({
      uid: 'driver-1',
      role: 'deliveryPartner',
      assignedDelivery: { ...assignedDelivery, status: 'inTransit' },
      businessId: 'business-1',
    }),
    false,
  );
});
