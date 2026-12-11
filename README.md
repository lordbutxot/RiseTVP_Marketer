# Rise TVP Trade Planner

The browser planner in `docs/` is the primary product. It consumes a published
JSON snapshot of public market data; the browser does not call data APIs
directly. The collector prefers the anonymous economy snapshot API when
available and retains the older Portal/Deois collector as a compatibility
fallback if the new endpoint returns HTTP 404.

## Hourly data refresh and Pages deployment

The GitHub Actions workflow attempts a public-data refresh every hour and on
manual dispatch. It stages the fetched data separately and uses an authoritative
non-empty economy snapshot when the API is available. The older collector uses
a Portal-coverage check. If fetching or validation fails, it deploys the last
published snapshot instead. An ETag lets unchanged API data skip regeneration.
Pushes deploy the checked-in snapshot without fetching.

The economy endpoint is anonymous and requires no tokens, cookies, or
authorization headers. The older Portal collector has received HTTP 403 on
GitHub-hosted runners. For local refreshes, run
`scripts/refresh-public-data.ps1` from a clean checkout on
`main`, `master`, or `new-new-main`, on a machine that can reach Portal and has
Git push credentials configured.

For a review-first manual refresh from any branch, run:

```powershell
.\.venv\Scripts\python.exe -B scripts\manual_refresh_public_data.py
```

It requires `data/` and `docs/data/` to have no pending changes, writes the
validated refresh locally, and leaves it unstaged and uncommitted for review.
After reviewing, stage and commit `data/` and `docs/data/`, then push to a
deployment branch to publish the update.

## Local workbook report

The optional Excel/PDF report uses fetched public data and no longer reads
screenshots or runs OCR. Install Python 3.10+ and the packages in
`requirements.txt`:

```powershell
py -3.12 -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt
```

Run `run_all.bat` on Windows or use `python ocr_to_excel.py --auto`. The
interactive report launcher asks for ship and trade settings. Add
`--non-interactive` and the required ship arguments to run without prompts.

The automated workflow prefers the anonymous economy snapshot API, which
includes active public locations and markets, passenger routes, public contract
offers, and market indices. It keeps the old public-source collector only as a
404 compatibility fallback:

* **Portal:** public settlement boundaries and their read-only market data, plus
  public contract offerings. No account credentials or state-changing actions
  are used.
* **Deois:** commodity stock, buy/sell quantities and prices, plus public
  contracts. Deois commodity data is treated as its own trade location.
* **Market:** local and offworld province-wide index indicators. These are
  contextual only and are not used as settlement prices in trade calculations.

The economy snapshot is canonical and includes exact whole-MT player buy/sell
capacities, plus each location's persistent ID and site data. In fallback mode,
the separate Deois feed is used where Portal data is unavailable. Source tables
are included in the workbook for reference. Unavailable Portal settlements are
recorded as stale or unavailable rather than presented as current; broader
source failures are reported by the refresh.

`data/portal_map_features.csv` records the active API locations and colony
sites. Location and site coordinates are retained as point geometries in the
companion GeoJSON export. The legacy fallback collects the full-extent Portal
map GeoJSON, including regions, boundaries, TDZs, fixes, FAFs, and POIs.
`data/portal_settlements.csv` records settlement boundaries, market
availability, and live Portal cash balances when exposed by the API.
`data/market_catalog.csv` also stores each market's credit balance. The web
planner and GitHub Pages app show and select only city and settlement
boundaries; non-city map features remain available in the local CSV/GeoJSON
exports but are not shown in the planner. Boundary locations remain available
for route planning when no live market exists; they need a manually entered
trip time or distance and verified ship speed. Where the API
explicitly has no readable market response, the catalog preserves any last-good
values as `stale` (not used for current trade calculations) or records the
location as having no public market data. An HTTP 403 for one territory is
reported as unavailable while the refresh continues; any last-good values are
preserved as stale. Such settlements may be private or temporarily inaccessible;
the API does not identify which, and their absence is not by itself a refresh
failure. The condition is also reported during refresh.

### Browser planner and ship settings

`docs/index.html` is a static GitHub Pages planner. It loads only the published
JSON snapshot, ranks the top 10 deals by profit after known costs for the selected ship,
container count, cargo load, and optional investment amount, and provides
origin/destination and trip-performance inputs. Clicking a settlement opens its
live or stale API market data. Current Portal cash balances are published for
settlements where the market endpoint exposes them. The planner does not use
screenshots or OCR for market prices, balances, or lock flags. A deal buys at the
origin's sell price and sells at the
destination's buy price; gross profit per MT is destination buy price minus
origin sell price. Trade quantities are limited by source stock, destination
demand, configured cargo, a positive investment limit (zero means no limit),
and available buyer-credit data. If buyer credits are unknown,
the planner cannot apply a cash cap and flags those recommendations. Fuel
cost is deducted only when fuel burn rates, route time, and an
optional user-entered fuel price are all known; rankings otherwise show profit
after known costs and mark fuel cost unknown. Rented-asset routes remain
visible when a rental rate or trip time is missing; the unknown rental is not
deducted from profit after known costs. The resource route explorer lets
players select a commodity and see its profitable origin-destination trades
under the same cargo, investment, credit, rental, and fuel settings. The trip
planner's destination can be set to **Any destination** to list profitable
trades from the selected origin; choosing a specific destination lists all
profitable commodities for that city pair. Vehicle and ARJ selection and their
owned/rented states are configured once in the shared Fleet & cargo setup
panel, along with ship performance, rental rates, and ARJ counts. Cargo,
passenger, aft-loading, top-loading, auxiliary-fuel, and munitions ARJs share
the selected vehicle's total bay limit. The passenger analyzer inherits the
selected vehicle and its configured passenger capacity. The fleet panel shows
source-backed cargo compatibility: aft-loading ARJs carry any commodity except
Refined Fuel (17 MT each), and top-loading ARJs carry only Rare/Precious,
Natural Materials, or Fuel Ore (24 MT each). The app does not assume an
unrestricted generic Cargo ARJ payload. The W-6's Bay 0 selector chooses
either 7 MT cargo stowage or 6 internal passenger seats; the unused fit is
excluded from capacity and passenger calculations.
Named vehicle/build profiles are saved in browser storage and can be reused for
the same vehicle/build. Route locations and unknown costs remain user-entered.
Its destination can also be set to **Any destination** to list profitable routes
from the selected origin. In the City Catalog, locations with no public market
data are grouped in a collapsed dropdown; they remain selectable for route
planning. The trip planner, shared fleet setup, passenger
analyzer, deal rankings, resource route explorer, and city catalog can each be collapsed independently;
their open/closed choices are saved in the current browser. No live API access
or credentials are required by the website.

The fleet setup also lists the six supplied ARJ container specifications:
unspecified generic cargo; aft-loading (17 MT, excluding Refined Fuel);
top-loading (24 MT of Rare/Precious, Natural Materials, or Fuel Ore); passenger (up to 20
people at 102.5 kg statistical weight each, including carry-on baggage);
auxiliary fuel (about 17,000 kg of refined Iagreous fuel, consuming about 1 kg
per day for containment and beacon); and munitions (up to 8 Longarm missiles).
Passenger capacity per ARJ defaults to 20 and can be configured from 0 to 20.

The Passenger transport analyzer uses the public Portal Ticketing FROM/TO
matrix for non-stop fares and route passenger demand; the collector records
both for each origin-destination pair. Expected passengers are
capped by demand, configured ship capacity, passenger containers, and an
optional boarding/group limit. The game may board fewer passengers based on
reputation and group-size rules. Passenger-container slots, seats, and rental
rates are configurable per vehicle; unverified ship capacity and passenger-
container slot counts are left blank rather than inferred from cargo-container
bays. Each passenger ARJ holds up to 20 passengers. The W-6's published specification
lists six passengers in Bay 0 instead of cargo. Passenger payload (including
container mass), vehicle/container rental, fuel, per-passenger fees, alliance
tax, and other route costs are included only when known. Blank costs or payload
remain unknown and are called out beside the ranking.

Clicking a city also shows sell/buy prices relative to the current mean of live
markets with a known, unlocked price. Its history chart tracks stock,
sellable stock, and buy/sell prices from live collector snapshots. Histories
are retained for 30 days (up to 744 observations per city). New deployments begin accumulating this history
from their first successful refresh. The commodity selector lists captured
city commodities even before trend history is published; trend plots require
live-market observations from scheduled refreshes. A compact Market tendencies
bar compares average commodity sell/buy price changes between the latest two
saved live-market observations; it appears once hourly snapshots have
accumulated.

The desktop refresh creates `data/ship_performance.csv` with each vehicle's cargo
configuration, source-backed wiki stats, editable passenger capacity and
passenger-container slots/seats/rental fields, and performance settings. The
supported vehicle profiles have total ARJ bay limits of 6 (E-10 Saint), 6
(E-11 Saint), 0 (P-13 Prowler), 3 (W-6 Manx), 1 (A-4 Wanderer), and 1 (T-19
Stratomaster); T-120 Steerhead has one documented ARJ bay. Cargo and passenger
ARJs draw from the same limit. The T-19's
ARJ specification lists one bay; its four avionics bays are not cargo bays.
The T-120's built-in cargo capacity is unspecified and excluded from
calculations; its ARJ bay count comes from the
[ARJ specifications](https://www.risetvp.com/ARJ).
The W-6 profile includes six built-in passenger seats when Bay 0 is fitted for
passengers; the published specification says Bay 0 can hold either 7 MT of
stowage or 6 passengers. Other vehicle passenger capacities
and passenger-container slots remain blank unless verified. Passenger ARJ
capacity is 20 per container.
The W-6's published 539 m/s cruise speed at 15 km is converted to 32.34 km/min;
other vehicle speeds remain blank until verified. Enter verified values for
cruise speed (km/min), empty fuel burn (units/minute),
incremental fuel burn (units/MT/minute), and any rental rates. Rental charges
are entered per 14-hour in-game day and prorated by calculated trip time for
both the ship and each rented container. Ship and container rental are
independently enabled with unchecked-by-default **Rented** checkboxes.

Boundary centers are calculated from settlement polygons. Great-circle
distance is converted to kilometers using Vieneo's 2,939.6 km mean radius
(surface area about 108.59 million km²). The planner only shows trip times for
manual overrides, documented schedule directions, or a configured verified
ship speed; it does not infer a general speed from unrelated routes. Fuel
consumption is shown only when time and required rates are present; fuel cost is
included when a fuel price is also entered. Browser-edited ship settings and
fuel price can be downloaded as a CSV.

You can also run without prompts by providing the ship, container count, status,
and any city or route settings required by the selected mode:

```bash
python ocr_to_excel.py --auto --ship "E-10 Saint" --containers 6 --status purchased --origin Kansas --mode regular --non-interactive
```

For route mode, optional `--commodities` accepts comma-separated commodity names
and `--max-hops` accepts 2–5 intermediate stops. Without those options,
interactive mode prompts for them; non-interactive mode uses all commodities
and 3 stops by default. A budget is unlimited when omitted, and `--budget 0`
allows no purchases.

---

## Output — `final_trade.xlsx`

| Sheet | Contents |
|-------|----------|
| **Config** | Selected ship, capacity, origin, budget, rental info |
| **Cities** | Public API market rows and prices |
| **Opportunities** | Every profitable A→B route, graded A–D, with ROI colour |
| **Top 10 Deals** | Highest trip-profit deals within commodity-compatible cargo capacity |
| **From CityName** | *(City mode only)* Opportunities originating from your city |
| **Trade Routes CityName** | *(Route mode only)* Multi-hop routes ordered by total profit |
| **MACRO** | Province-wide summary: top cities, best sellers/buyers per commodity |
| **Market Board / Deois Contracts / Portal Contracts** | *(Automated workflow only)* Public source context and contract offers |

Automated runs also create `TVI_Output/The_Vieneo_Index.pdf`.

### CSV catalog files

| File | Contents |
|------|----------|
| `market_catalog.csv` | Economy API or fallback Portal/Deois commodity prices, stock, exact trade capacities, source status, and refresh timestamps |
| `portal_map_features.csv` | All fetched Portal map features and properties |
| `portal_map_features.geojson` | Full map feature geometries, including large polygons |
| `portal_settlements.csv` | Settlement boundaries, geometry, and market availability |
| `market_index.csv` | Local and offworld province-wide index indicators |
| `docs/data/market-history/` | Per-city live stock and price history for the web planner |
| `deois_contracts.csv` | Public Deois contract listings |
| `portal_contracts.csv` | Public Portal contract offerings |
| `ship_performance.csv` | Ship cargo and passenger capacity, passenger-container slots/seats/rates, editable speed/fuel settings, and wiki stats/source links |

### Opportunity grades

| Grade | Meaning |
|-------|---------|
| **A** | Top 25 % of profitable trips by CR earned |
| **B** | 25–50 % |
| **C** | 50–75 % |
| **D** | Bottom 25 % |

### ROI colour scale (Trip ROI column)

| Colour | ROI |
|--------|-----|
| 🟢 Dark green | > 100 % |
| 🟢 Light green | 50–100 % |
| 🟡 Yellow | 20–50 % |
| 🟠 Orange | 0–20 % |
| 🔴 Red | negative |

---

## Ships and ARJ carriers

### AIR AND SPACE

| Ship | Base MT | Max containers | Container MT | Max capacity | Cargo bays | Avionics bays |
|------|---------|---------------|--------------|-------------|------------|---------------|
| E-10 Saint | 7 | 6 | 17 | 109 MT | 6 | 4 |
| E-11 Saint | 7 | 6 | 17 | 109 MT | 6 | 5 |
| P-13 Prowler | 1 | 0 | — | 1 MT | 0 | 3 |
| W-6 Manx | 7 | 3 | 17 | 58 MT | 3 | 4 |

### ONLY AIR

| Ship | Base MT | Max containers | Container MT | Max capacity | Cargo bays | Avionics bays |
|------|---------|---------------|--------------|-------------|------------|---------------|
| A-4 Wanderer | 1 | 1 | 17 | 18 MT | 1 | 2 |
| T-19 Stratomaster | 1 | 1 | 17 | 18 MT | 1 | 4 |

### GROUND VEHICLES

| Vehicle | Base MT | Max containers | Container MT | Known ARJ cargo | Cargo bays | Avionics bays |
|---------|---------|---------------|--------------|----------------|------------|---------------|
| T-120 Steerhead | — (unspecified) | 1 | 17 | At least 17 MT | 1 | — |

Capacity formula: `Base MT + (containers carried × 17 MT)`

This table and formula describe the legacy desktop workbook's single-size
container model. The browser planner uses the documented aft/top-loading ARJ
types and their commodity restrictions.
The T-120's known ARJ cargo figure excludes any unspecified built-in capacity.

---

## Flight times

Travel time = **5 min takeoff + flight + 10 min landing**.

Known flight times (flight minutes only, not including takeoff/landing):

**From Delois Spot:**
Alphaville 60 · Comstock 55 · Deadwood 60 · Ederar 60 · Erie 60 ·
Freedom 150 · Gettysburg 60 · Kansas 150 · Lancaster 120 · Pimli 35 ·
SovietUnion 60 · Terrazul 60 · Sharney 1 60 · Sharney 2 120 · Sharney 3 180

**From Kansas:**
Alphaville 35 · Comstock 30 · Deadwood 25 · Ederar 20 · Erie 45 ·
Freedom 15 · Gettysburg 40 · Lancaster 50 · Pimli 10 ·
SovietUnion 65 · Terrazul 60 · Sharney 1 30 · Sharney 2 60 · Sharney 3 90

The planner uses these exact documented directions when available. Elsewhere,
it shows distance only unless a manual trip time or verified ship speed is
provided; it does not substitute schematic map coordinates or a default time.

---

## Rental cost

One in-game day = **14 hours**.  
If you rent a ship, the Config sheet shows the minimum profit per hour and per
day needed to cover the rental cost. The Opportunities sheet gains a
**Covers Rental?** column (green = yes, red = no).

---

## News PDF (`generate_news_pdf.py`)

The automated `ocr_to_excel.py --auto` report also creates the newspaper PDF.
You can run the generator independently when needed:

```bash
python generate_news_pdf.py --workbook final_trade.xlsx
```

Output is written to `TVI_Output/The_Vieneo_Index.pdf` and each page is also
exported as a PNG image in the same folder.
Optional masthead and rotating advertisement artwork for the report lives in
`report_assets/`; the PDF still runs if those images are absent.

Optional arguments:

```
--workbook PATH      Source workbook (default: final_trade.xlsx)
--output PATH        PDF output path
--header-image PATH  Custom masthead image
--image-output-dir   Folder for per-page PNG exports
```
