# OpenRoute Maps

A free, keyless web map with Apple Maps-style interface, dark mode, live location, turn-by-turn navigation and live Dutch motorway traffic.

## What is inside

| Part | Source | Key needed |
|---|---|---|
| Map renderer | MapLibre GL JS | No |
| Map tiles | OpenFreeMap (OpenStreetMap data) | No |
| Light map style | Apple Maps-inspired style from `markmclaren/map-styles`, loaded at runtime from a pinned commit (the repo has no licence file, so it is not copied here); falls back to OpenFreeMap Liberty | No |
| Dark map style | OpenFreeMap Dark | No |
| Search | Photon (komoot) | No |
| Place details | Nominatim lookup (hours, phone, website) | No |
| Routing | Valhalla demo server (FOSSGIS) | No |
| Weather and rain warning | Open-Meteo | No (non-commercial use) |
| Live traffic | NDW open data, read by `server.py` | No |

## Run locally

    python server.py          # http://localhost:10000
    python -m pytest tests    # backend tests
    node tests/geo.test.js    # geometry tests

Add `?sim=1` to the URL to try navigation from a laptop. It places you at Rotterdam Centraal and drives the route for you.

## Deploy on Render

1. Push this repo to GitHub.
2. In Render choose New > Blueprint and pick the repo (it reads `render.yaml`), or New > Web Service with build command `pip install -r requirements.txt` and start command `python server.py`.
3. A free web service sleeps after 15 minutes without traffic and needs about a minute to wake up.

## How traffic works

`server.py` downloads NDW speed files every 60 seconds (DATEX II v3, with the v2.3 files as fallback), matches each measurement site to its location and serves compact JSON at `/api/traffic`. The map draws one dot per sensor: red below 30 km/h, orange below 60, yellow below 85, green from 85.

For cars the app also estimates a delay: along the route it compares sensor speeds with the speed Valhalla expects and adds the difference to the ETA.

## Limits you should know

- Traffic covers the Netherlands only, mostly motorways and main roads. Elsewhere there is no live traffic.
- Colours are absolute speeds, not relative to the speed limit, so slow sensors on 50 km/h roads show orange.
- The delay estimate is experimental. A sensor can belong to the opposite carriageway, which can cause false delays.
- The public Valhalla and Photon servers are for light use (Valhalla: 1 request per second). Self-host them for a real launch.
- The server parser was tested on small sample files, not yet on NDW's live files.
- This is not Google Maps: no crowdsourced traffic from millions of phones, no business reviews, no Street View.

## Credits

Map data (c) OpenStreetMap contributors. Tiles by OpenFreeMap. Routing by Valhalla / FOSSGIS. Traffic data from NDW (CC0). Weather by Open-Meteo (CC BY 4.0).
