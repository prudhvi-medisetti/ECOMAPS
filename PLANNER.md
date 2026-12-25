# EcoRoute Pro — intelligent route optimization

A full-stack, single-vehicle transportation decision-support prototype. Responsive green glass dashboard, Node.js HTTP REST API, Firebase Google sign-in and Firestore storage. Designed for academic demonstration and further production engineering.

## Run immediately in VS Code (Windows)

Install Node.js 22+ from https://nodejs.org/. Extract the ZIP, open the folder containing `package.json` in VS Code, open PowerShell terminal:

```powershell
node --version
npm install
npm start
```

Open http://localhost:8000/planner.html. The default demo needs no Firebase configuration and binds to loopback. Demo history is isolated by a random browser session ID, kept in server memory and cleared on restart. Don't expose demo mode to the internet. Map tiles require internet; a local schematic remains available without Leaflet.

The planner includes manual Food delivery partner, Courier delivery partner and Traveller modes. Use Add stop or the map to enter locations. For food orders, create one Restaurant pickup and one Customer delivery with the same order ID; the optimizer enforces pickup first. Courier stops accept tracking IDs. Priority is 1–5, order age increases effective priority by one every 30 minutes (capped at 5), deadlines are minutes after departure, and visit, preparation and ready times contribute to estimates. Use Load sample in food/courier mode for clearly synthetic Mumbai demo stops. Use Use my location for a GPS start where browser permissions allow it.

Road mode requests a real OSRM distance/duration matrix and route geometry; it sends entered coordinates to the configured provider. Estimate mode is explicitly labeled and uses straight-line distance at 30 km/h. The map can use Leaflet/OSM tiles when available. Start with the Delivery navigation link for the existing 3D map, GPS tracking and voice directions. That navigation workflow remains the original single-pickup/single-drop-off flow; planner routes do not automatically become active GPS navigation.

## Connect YOUR Firebase project (persistent full-stack mode)

1. Create a separate project at https://console.firebase.google.com/ and register a Web app. Copy the Firebase web config fields into `.env` (API key, auth domain, project ID, app ID). Do NOT reuse an unrelated Firebase project's rules.
2. Authentication → Sign-in method → Google → Enable, select support email. Authentication → Settings → Authorized domains → add `localhost` if absent and your final HTTPS deployment hostname when applicable.
3. Firestore Database → Create database → choose your region → production mode. Under Rules, publish the supplied `firestore.rules` in this dedicated project. Direct client access is intentionally denied; all database writes are through backend Admin SDK.
4. For local development, use Application Default Credentials. A deployed Vercel function cannot see your local ADC directory. If your organization permits service-account keys, supply the JSON only as Vercel's server-side Sensitive environment variable `FIREBASE_SERVICE_ACCOUNT_JSON`; never put it in Git, `dist/`, a `VITE_` variable, or browser configuration. If key creation is prohibited, host the Admin SDK API on a Google Cloud runtime with an attached least-privilege service identity and proxy `/api` to that backend instead.
5. Edit `.env`:

```dotenv
APP_MODE=firebase
PORT=8000
FIREBASE_PROJECT_ID=your-project-id
FIREBASE_API_KEY=your-web-api-key
FIREBASE_AUTH_DOMAIN=your-project-id.firebaseapp.com
FIREBASE_APP_ID=your-web-app-id
GOOGLE_APPLICATION_CREDENTIALS=C:/Users/YourName/.secrets/ecoroute-service-account.json
OSRM_URL=https://router.project-osrm.org
```

For Vercel, set `APP_MODE=firebase` and the Firebase web variables in Project Settings → Environment Variables. Configure `FIREBASE_SERVICE_ACCOUNT_JSON` only as a server-side Sensitive secret when allowed by your organization; do not set the local `GOOGLE_APPLICATION_CREDENTIALS` path there. Add the deployment hostname under Firebase Authentication → Settings → Authorized domains. The repository's `vercel.json` builds the `dist/` app and vendor files into `public/`, and `api/[...path].js` serves same-origin backend routes. The map starts centered on Bengaluru if geolocation is pending or denied.

6. Install backend dependency and run:

```powershell
npm install
npm start
```

If the Firebase web configuration is missing, Firebase mode serves a local setup-required state, blocks user-data APIs, and does not fall back to demo. Complete `.env` and Application Default Credentials setup before signing in. Firebase mode also hides bundled sample routes and preview navigation.

7. Sign in with Google, optimize, save, refresh, and check Firestore console: `users/{firebase uid}/routes/{route id}`. Sign out and use a second Google account to verify isolation. If sign-in fails, check authorized domains and browser popup settings. If Firestore fails, verify project ID, service account IAM and database creation. The app never silently falls back to demo in Firebase mode.

After Google sign-in, a user can register a business from the workspace header. Registration assigns the owner role on the server, creates a unique business ID, and starts in `pending` state. A Super Admin UID must be placed in the server-only `SUPER_ADMIN_UIDS` environment variable to access `GET /api/admin/businesses` and approve a registration with `POST /api/admin/businesses/{id}/approve`. Roles are never accepted from the browser. The current Firestore rules deny all direct client reads and writes; the Admin SDK backend is the only data access path.

The registration request is `POST /api/businesses` with JSON `{ "name": "Example Logistics" }`. Do not send a role; the backend derives the owner UID from the verified Firebase token and assigns `businessOwner`. Business listing and status are returned from `GET /api/me` and `GET /api/businesses`. Approval is atomic across the business and both membership records.

## Architecture

Browser HTML/CSS/JS → same-origin REST API (Node.js 22) → verified Firebase ID token → greedy optimizer / OSRM road provider → Firestore Admin SDK.

Firestore path: `users/{uid}/routes/{id}`. Documents store input stops, vehicle, objective, source, baseline and greedy order/metrics/geometry, distance and duration matrices, decision trace, deadline warnings, projected savings and createdAt. Geometry and matrix rows are stored as maps rather than nested arrays for Firestore compatibility. API isolates all routes by the verified UID. Server calculates results; save accepts only a short-lived server-generated analysis ID belonging to the caller. Firebase web config is public by design; service account keys are server-only.

Account/workspace records:

- `users/{uid}` stores the server-created profile and personal account status.
- `users/{uid}/memberships/{businessId}` links a verified account to its business role and approval status.
- `businesses/{businessId}` stores the business name, owner UID, status and approval audit fields.
- `businesses/{businessId}/members/{uid}` stores the server-assigned business role and membership status.
- Only UIDs listed in `SUPER_ADMIN_UIDS` may access the business approval API. A user cannot assign themselves roles through the public registration request.

| Method | API | Purpose |
|---|---|---|
| GET | /api/health | Process health (not a Firebase or routing connectivity probe) |
| GET | /api/config | Public web config and app mode |
| GET | /api/me | Verified account profile and business memberships |
| GET, POST | /api/businesses | List memberships or register a pending business |
| GET | /api/businesses/:id | Read the caller's own business membership |
| GET | /api/admin/businesses | Super Admin business review queue (up to 100) |
| POST | /api/admin/businesses/:id/approve | Super Admin approval for a pending business |
| POST | /api/optimize | Validates input, creates comparison and short-lived analysis ID |
| POST | /api/routes | Saves previously calculated result by analysis ID |
| GET | /api/routes | Latest 100 saved Firebase analyses (demo: 30) |
| DELETE | /api/routes/:id | Deletes owned route |
| POST | /api/navigation/optimize | Delivery navigation optimization via configured OSRM; IP rate limited |
| POST | /api/navigation/route | Delivery turn-by-turn route via configured Valhalla; IP rate limited |
| GET | /api/navigation/search, /api/navigation/reverse | Delivery place lookup via configured Photon; IP rate limited |

Navigation provider endpoints are intentionally separate from authenticated route history and do not save user data. They are public in both app modes and have application-level IP limits; put an authenticated gateway or equivalent ingress limits in front of them before exposing a deployment publicly. The frontend uses these same-origin endpoints when served by Node and retains direct-provider access when hosted as static files.

## Constraint-aware greedy algorithm

The optimizer accepts up to 100 stops including the start (99 destinations), subject to the configured routing provider's lower limits. OSRM Table supplies asymmetric road-distance and travel-time matrices. The greedy selection repeats until all required stops are visited; a delivery is ineligible until its matching pickup has been completed. An original-order comparison is made from the same stops, constraints and optional return, using a stable topological ordering to preserve pickup-before-delivery.

Shortest-distance mode selects the closest road-distance feasible stop; shortest-time mode selects the least-time feasible stop. Balanced mode normalizes candidate distance, duration, deadline urgency, effective priority, restaurant waiting, incremental detour and fuel consumption against the largest candidate component, then minimizes `sum(weight[k] * normalizedComponent[k])`. User weights are normalized to sum to 1. Effective priority is `min(5, priority + floor(orderAgeMinutes / 30))`. Deadlines are checked against estimated arrival including configured waiting and service time. If no remaining deadline is feasible, the least-cost stop is still chosen and late stops are reported rather than silently omitted. The Algorithm walkthrough displays decisions and the distance matrix. Complexity is O(n²) after matrix retrieval, excluding routing requests; Greedy is a heuristic and does not guarantee a globally shortest route.

Negative savings are retained. OSRM road paths and estimates do not include live traffic; provider responses and coverage vary. If routing fails, no fake road result is returned. Estimate mode uses Haversine distances and assumes 30 km/h. For fixed positive efficiency and emissions factor, emissions cost is proportional to distance. Vehicle defaults are illustrative assumptions; diesel/petrol tailpipe CO₂ and electric grid estimates exclude lifecycle and upstream fuel emissions. Savings are projected, not physically verified. Cost excludes labor, tolls and maintenance. CSV exports metrics, stop sequence and matrix-derived segments. Print / Save PDF opens the browser print flow; choose Save as PDF. Actual travelled GPS distance is not recorded by the planner.

## Real-world scope and deployment

Food, courier and traveller sequencing are manual route-planning demonstrations; food orders require matching pickup/delivery IDs. No third-party carrier or restaurant APIs are integrated. The planner does not implement vehicle capacity, live incoming orders, accept/reject offers, cancellation/rescheduling workflows, user profiles, a standalone orders database, multi-stop live GPS navigation, or persistence of GPS tracking sessions. The existing Delivery navigation page retains its GPS/voice/3D functionality for its original single-pickup/single-drop-off flow, including deviation rerouting. Ride-sharing and emergency routing are simulations, not passenger scheduling or dispatch. Never use for emergencies.

Firebase mode currently authenticates users and stores their saved route analyses under `users/{uid}/routes`; it does not persist separate order, profile, preference or GPS-session collections. Configure and test your own Firebase credentials before using persistent mode.

OSRM demo endpoint is for reasonable non-commercial low-volume use; it has no SLA and may reject requests. Route coordinates are sent to the configured routing provider. For real customers, configure your own OSRM or an authorized provider, review privacy, obtain permission for actual addresses, configure HTTPS, rate limits at an ingress, monitoring, backups, IAM, retention and load testing. Set `NODE_ENV=production` and `APP_MODE=firebase`; demo is blocked in production. Vercel uses serverless functions and requires Firebase Admin credentials available to that runtime; local ADC is not uploaded or assumed. In-memory analysis and rate-limit state is per function instance. External map tiles require internet; respect OSM tile usage policy. No guarantee of production readiness without integration and security review.

References: https://project-osrm.org/docs/ ; https://firebase.google.com/docs/auth/admin/verify-id-tokens ; https://firebase.google.com/docs/firestore/security/get-started ; https://operations.osmfoundation.org/policies/tiles/

## Tests

`npm test` runs Node's built-in test runner. It covers legacy and constrained greedy routes, pickup-before-delivery, age/priority, deadline reporting, 20 parcel destinations, traveller service-time estimates, validation, road-matrix and provider failures, GPS/navigation and voice behavior. Firebase live sign-in/database and actual external OSRM connectivity require your own credentials/network and must be tested locally.
