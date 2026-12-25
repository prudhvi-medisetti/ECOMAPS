# EcoRoute Drive

A delivery navigation website with a separate multi-stop optimisation dashboard.

## Start in VS Code on Windows

1. Extract the ZIP. In VS Code, open the EcoRoute-Drive folder that contains package.json.
2. Use Node.js 22.9 or later. Open Terminal in VS Code and run the following.

```powershell
node --version
npm install
npm start
```

3. Open http://localhost:8000 in Edge or Chrome. The server runs until you press Ctrl+C. Demo mode uses Node built-ins and no API key; `npm install` installs the optional Firebase Admin dependency.
4. If port 8000 is busy, use the commands below and open http://localhost:8100.

```powershell
$env:PORT = "8100"
npm start
```

For a phone, use the private HTTPS site in your own account or host the static dist folder on HTTPS. Localhost on a phone refers to the phone itself. Opening index.html as a file will not load the application.

## Try the example

- Choose Preview route or the blue play icon on a phone. The example starts on 5th Cross Road in Indiranagar, Bengaluru. It uses a saved Valhalla motorcycle route with a pickup at Kerala Pavilion and a sample pin in Defence Colony.
- Use Next turn to advance. Confirm pickup starts the customer leg. The example stops at the mapped road near the destination and opens the building view. Select Back to navigation and Mark delivered to finish.
- Select 3D drop-off view to inspect the building in advance. Rotate changes the bearing. Adjust pin lets you refine a location. The dotted segment shows the difference between a mapped road endpoint and the selected pin. It does not provide a walking route.
- Use the speaker to mute or unmute. The menu includes Test spoken directions. English speech uses your browser's available voice, preferring an Indian English voice.
- Select Shortest route and Refresh from road server to request new directions for the displayed stops.
- On the navigation page, EcoRoute requests a one-time current-location fix on open. It displays GPS readiness and accuracy without showing or reverse-geocoding the address, then recentres after permission is granted. The explicit “Where am I?” feature can still look up and speak an approximate place through Photon. Continuous GPS tracking starts only after the driver starts live navigation and stops when navigation ends; moving the map disables follow mode, and the locate control recentres it. GPS requires localhost or HTTPS. Permission denial, unavailable/weak GPS and timeouts are reported without substituting coordinates. Preview is explicitly simulated and is not live GPS.
- Firebase mode starts without the bundled sample stops or preview and requires real route locations. If the Firebase web configuration is missing, the local app shows a setup-required state and refuses history/authentication requests instead of falling back to demo mode. Demo mode remains loopback-only.

## Plan your own delivery

1. Open the menu and select New delivery. Choose Use my location or search for your starting point. If the browser denies GPS, review the site's location permission or use a map pin for route planning.
2. Select the pickup and drop-off rows. Search for a business with its city, enter latitude then longitude, or position a pin by dragging the map. Put the customer pin at the entrance. Optionally add a landmark. Keep private entry codes out of notes.
3. Choose Find shortest route. Change the vehicle as needed. Motorcycle, car, bicycle and walking use distinct Valhalla profiles. The server uses distance as the routing cost. The driver must visit the restaurant before the customer. Estimates exclude live traffic, pickup time and the final walk.
4. Start navigation and choose Use GPS and start. This calculates again from the device's current position. Keep the tab visible, the screen awake and location enabled. Check route and vehicle restrictions locally. Stop safely before interacting with controls.
5. Spoken and written directions use the active leg. The blue marker follows the road when GPS matches it. A sustained deviation requests a new route. After pickup, only the customer remains. Always check the building, house number and entrance with the customer.

## Map styles and 3D

The delivery map uses MapLibre GL JS with OpenFreeMap's OpenMapTiles vector styles. The Layers button offers **Standard Map**, **Detailed Street Map**, **3D Building Map**, **Night Mode** and **3D Terrain Map**. Styles are keyless and do not send requests to Google Maps. Roads, place names, businesses and other points of interest appear when available in OpenStreetMap data and the selected tile coverage.

The 3D Building Map extrudes mapped building footprints. A recorded OSM height is shown in blue; an estimate from floor count is amber; tile/default estimates are gray. Click a footprint to see its height source. Data completeness and detail vary by area; default estimates are not surveyed heights, and a footprint does not verify an address or entrance. Terrain uses public Mapzen Terrarium elevation tiles hosted on AWS; availability and resolution are not guaranteed. Terrain is elevation shading, not satellite imagery or photorealistic 3D.

EcoRoute's GPS, route progress, stop markers, rerouting and voice navigation remain separate from the basemap. Browser location requires permission, a foreground tab and HTTPS outside localhost. Public OSRM/Valhalla/Photon services are for low-volume tests; configure authorized providers for production.

## Online services and privacy

The device supplies position fixes. When served by this Node app, delivery navigation and the planner send route optimization, Valhalla directions and Photon place lookups through the same-origin backend. Configure `OSRM_URL`, `VALHALLA_URL` and `PHOTON_URL` in `.env` to use your own or authorized providers. The standalone static edition retains direct browser-to-provider requests. The demo includes one local map tile and a saved route. Other locations, refreshed routes and place search need internet access. The map loads relevant tile areas from OpenFreeMap. Guidance runs in the current tab. The delivery note stays in that tab. Speech support and processing depend on the browser and voice provider.

This build is for demonstrations and low-volume trials. The public Photon and Valhalla instances have usage limits. Before fleet rollout, use appropriate hosted or self-managed providers, conduct on-road GPS and voice tests, and review user access, privacy and data retention. There is no background tracking or live dispatch service.

## Intelligent multi-stop planner

Open [Route planner](http://localhost:8000/planner.html) for Food delivery partner, Courier delivery partner and Traveller planning. Enter stops manually or use the synthetic food/courier samples. Food routes support paired pickup/delivery order IDs, priority, order age, deadlines, preparation wait and visit duration. The constrained greedy optimizer uses OSRM road matrices when selected, enforces pickup-before-delivery, and reports infeasible deadlines. Balanced scoring weights are configurable; shortest-distance mode still chooses the nearest feasible road stop. Plans support up to 100 stops inclusive of the start, subject to the selected provider's limits.

The Algorithm walkthrough shows the route matrix and greedy decisions. CSV exports report metrics and segments; Print / Save PDF opens the browser print dialog. These are planning estimates, not verified savings or live dispatch. Firebase setup and current persistence scope are documented in [PLANNER.md](./PLANNER.md) and [.env.example](./.env.example). No real credentials are supplied. Keep any service account outside this project and outside dist. The separate [Delivery navigation](http://localhost:8000/) retains its existing 3D map, GPS rerouting and voice flow; multi-stop planner itineraries do not yet drive that live navigation view. Vercel deployment uses `vercel.json` and a same-origin serverless API; configure Firebase web values and server-only Admin credentials in Vercel's Sensitive environment settings.

## Tests

```powershell
npm test
```

Tests cover route order, map data, projection of sample GPS fixes onto a route, voice prompts with a simulated speech engine, rerouting, pickup confirmation, delivery completion and the previous greedy optimiser. A physical-device road trial is still needed.

## Source and attribution

- dist/drive.js controls the delivery workflow. dist/navigation.js handles Valhalla, Photon and position matching. dist/maplibre-city.js integrates MapLibre and navigation overlays; dist/map-config.js defines free map styles, terrain data and height classifications. dist/icons.js contains the interface icons.
- dist/indiranagar.pbf is the bundled OpenFreeMap tile at zoom 14, x 11725, y 7596. Map data © OpenStreetMap contributors under the ODbL. Tile schema by OpenMapTiles. Directions by Valhalla, using OpenStreetMap. The bundled example is a demonstration and implies no relationship with a business or residency at any pin.
- https://www.openstreetmap.org/copyright
- https://openfreemap.org/ and https://openmaptiles.org/
- https://valhalla.github.io/valhalla/api/route/api-reference/ and https://valhalla.github.io/valhalla/start/introduction/
- https://github.com/komoot/photon
- dist/vector.js bundles @mapbox/vector-tile, @mapbox/point-geometry and pbf. Licences are included in dist/THIRD-PARTY.txt.

## Voice and motion update

Select Menu → Where am I? → Locate and speak to hear an approximate area before navigation. This optional lookup sends your position rounded to four decimal places to Photon. If no place name is available, it reads approximate coordinates.

While following a route, tap Where am I? to hear the matched road and remaining road distance to the active stop. During preview this reports the simulated position. Automatic street announcements are combined with turn guidance when there is enough distance. A weak signal or deviation suppresses road guesses. No continuous reverse-geocoding service is used. The speaker button mutes automatic guidance. Asking for a reading enables it again.

The map reuses the streets already drawn during short moves. Only the display interpolates between fixes. Routing and spoken cues use the latest accepted location. The device's reduced-motion setting disables interpolation.

When the browser speech engine reports a failure, the site loads a separate English voice worker on demand. This backup generates a WAV locally using the included meSpeak sources. Tap a voice control if the browser requires interaction before it allows audio. Keep the tab in the foreground and check media volume.
