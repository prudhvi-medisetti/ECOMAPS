import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} from '@firebase/rules-unit-testing';
import { readFile } from 'node:fs/promises';
import { GeoPoint } from 'firebase/firestore';

let testEnv;

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: 'maps-8d189',
    firestore: {
      rules: await readFile(new URL('../firestore.rules', import.meta.url), 'utf8'),
      host: '127.0.0.1',
      port: 8080,
    },
  });
});

after(async () => {
  await testEnv?.cleanup();
});

async function seedRole(uid, role) {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await context.firestore().collection('users').doc(uid).set({
      uid,
      email: `${uid}@example.com`,
      displayName: uid,
      photoURL: '',
      role,
      status: 'active',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  });
}

test('anonymous and role escalation access are denied', async () => {
  await seedRole('customer-1', 'customer');
  const anonymous = testEnv.unauthenticatedContext().firestore();
  await assertFails(anonymous.collection('users').doc('anonymous').get());

  const customer = testEnv.authenticatedContext('customer-1').firestore();
  await assertSucceeds(customer.collection('users').doc('customer-1').get());
  await assertFails(
    customer.collection('users').doc('customer-1').set({
      uid: 'customer-1',
      role: 'superAdmin',
      status: 'active',
    }),
  );
});

test('customers own private locations and cannot read another customer location', async () => {
  await seedRole('customer-1', 'customer');
  await seedRole('customer-2', 'customer');
  const db = testEnv.authenticatedContext('customer-1').firestore();

  await assertSucceeds(
    db.collection('savedLocations').doc('customer-1-place').set({
      userId: 'customer-1',
      name: 'Home',
      location: new GeoPoint(12.97, 77.59),
    }),
  );
  await assertFails(
    testEnv.authenticatedContext('customer-2').firestore()
      .collection('savedLocations').doc('customer-1-place').get(),
  );
});

test('approved businesses and active products are public, pending businesses are private', async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await db.collection('businesses').doc('approved').set({
      businessId: 'approved',
      ownerUid: 'owner-1',
      status: 'active',
      name: 'Approved shop',
      createdAt: new Date().toISOString(),
    });
    await db.collection('businesses').doc('pending').set({
      businessId: 'pending',
      ownerUid: 'owner-1',
      status: 'pending',
      name: 'Pending shop',
      createdAt: new Date().toISOString(),
    });
    await db.collection('products').doc('public-product').set({
      businessId: 'approved',
      active: true,
      name: 'Coffee',
      price: 100,
    });
  });

  const anonymous = testEnv.unauthenticatedContext().firestore();
  await assertSucceeds(anonymous.collection('businesses').doc('approved').get());
  await assertFails(anonymous.collection('businesses').doc('pending').get());
  await assertSucceeds(anonymous.collection('products').doc('public-product').get());
});

test('customer order privacy and immutable audit records', async () => {
  await seedRole('customer-1', 'customer');
  await seedRole('customer-2', 'customer');
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await context.firestore().collection('orders').doc('order-1').set({
      customerId: 'customer-1',
      businessId: 'approved',
      status: 'pending',
    });
  });

  const customerOne = testEnv.authenticatedContext('customer-1').firestore();
  const customerTwo = testEnv.authenticatedContext('customer-2').firestore();
  await assertSucceeds(customerOne.collection('orders').doc('order-1').get());
  await assertFails(customerTwo.collection('orders').doc('order-1').get());
  await assertFails(customerOne.collection('auditLogs').doc('audit-1').set({ action: 'fake' }));
});

test('delivery partner can read assigned delivery but customer cannot', async () => {
  await seedRole('delivery-1', 'deliveryPartner');
  await seedRole('customer-1', 'customer');
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await context.firestore().collection('deliveries').doc('delivery-1').set({
      id: 'delivery-1',
      driverId: 'delivery-1',
      businessId: 'approved',
      status: 'assigned',
    });
  });

  await assertSucceeds(
    testEnv.authenticatedContext('delivery-1').firestore()
      .collection('deliveries').doc('delivery-1').get(),
  );
  await assertFails(
    testEnv.authenticatedContext('customer-1').firestore()
      .collection('deliveries').doc('delivery-1').get(),
  );
});

test('Super Admin can read audit logs and pending businesses', async () => {
  await seedRole('super-admin', 'superAdmin');
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await context.firestore().collection('auditLogs').doc('audit-1').set({
      action: 'business.approved',
    });
  });
  const admin = testEnv.authenticatedContext('super-admin').firestore();
  await assertSucceeds(admin.collection('auditLogs').doc('audit-1').get());
  await assertSucceeds(admin.collection('businesses').doc('pending').get());
});
