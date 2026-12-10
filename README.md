# Rise TVP — Trade Planner

The browser planner in `docs/` is the primary product. The desktop OCR and
Excel workflow remains in the repository as a legacy utility and is no longer
the target for feature changes.

---

## How screenshots are parsed

### City images (`CityName_1.png`, `CityName_2.png`, …)

Every city screen always shows **exactly 7 commodity rows in a fixed order**:

| Row | Commodity |
|-----|-----------|
| 1 | Rare/Precious |
| 2 | Foodstuffs |
| 3 | Natural Materials |
| 4 | Fuel Ore |
| 5 | Consumer Goods |
| 6 | Fabricated Material |
| 7 | Refined Fuel |

The script uses **positional parsing** — each row is mapped directly to its
commodity by index, not by trying to read the OCR name. This makes extraction
robust even when Tesseract mis-reads a character.

Each row yields five numbers in column order:

| Col | Field |
|-----|-------|
| 0 | Quantity MT (currently in city) |
| 1 | Reserve MT (locked, not tradeable) |
| 2 | Selling CR/MT (price to **buy from** this city) |
| 3 | Buying CR/MT (price this city will **pay**) |
| 4 | Maximum MT (maximum the city will accept) |

The **Totals** line (e.g. `Totals  64,345 / 65,535 MT  97,339,730 CR`) is read
from the screenshot and, when recognized, shown in a summary table at the
bottom of the Cities sheet with MT used, MT free, and CR in the city.

### EasyDock image (`EasyDock_1.png`)

EasyDock commodities are not in a fixed order, so name-prefix + positional
column parsing is used. Rows with a non-zero buying or selling price are kept.

### Skipped images

Files whose base name starts with `tvi` (case-insensitive) are automatically
skipped — these are newspaper/header assets, not city data.

---

## Requirements

### 1. Tesseract OCR

Download and install from: https://github.com/UB-Mannheim/tesseract/wiki

On Windows the script auto-detects the default install locations. On Linux/macOS
it uses the `tesseract` command from PATH (`sudo apt install tesseract-ocr`).

### 2. Python packages

Use Python 3.10 or newer.

```bash
# Windows
py -3.12 -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt

# Linux / macOS
pip install -r requirements.txt
```

The project uses `pytesseract`, `Pillow`, `openpyxl`, `numpy`,
`opencv-python`, `matplotlib`, `reportlab`, and `PyMuPDF`. Matplotlib is only
used by the optional calibration view; ReportLab and PyMuPDF power the news PDF.

---

## Usage

Place screenshots in the `images/` folder, then run:

```bash
# Windows
run_trade.bat

# Linux / macOS
bash ln_run_trade.sh
```

You will be prompted to choose a mode:

| Mode | Description |
|------|-------------|
| **1 — Regular Trade** | All opportunities from all cities |
| **2 — City-Specific** | All opportunities + a filtered sheet from your origin |
| **3 — Trade Route** | Multi-hop chained routes (A → B → C → origin) |

Then answer the prompts for ship, containers, rental, origin city, and budget.

### Automated online workflow

On Windows, run `run_all.bat` to fetch the public sources, combine them with any
screenshots in `images/`, calculate trade opportunities, and create both the
Excel workbook and newspaper PDF. The workflow still asks for ship and trade
configuration. The equivalent CLI command is:

```bash
python ocr_to_excel.py --auto
```

Online-only runs do not require an `images/` folder. Use `--output` and
`--pdf-output` to choose output paths, and pass normal ship/trade arguments to
run without prompts.

Each automated refresh also writes a local CSV catalog under `data/` and a
static-site snapshot to `docs/data/market-data.json`. The CSV files are the
editable local catalog; the JSON file is a generated copy for the browser app.
Use `--catalog-dir` and `--pages-data` to choose different paths.

The automated workflow reads:

* **Portal:** public settlement boundaries and their read-only market data, plus
  public contract offerings. No account credentials or state-changing actions
  are used.
* **Deois:** commodity stock, buy/sell quantities and prices, plus public
  contracts. Deois commodity data is treated as its own trade location.
* **Market:** local and offworld province-wide index indicators. These are
  contextual only and are not used as settlement prices in trade calculations.

For a settlement present in both screenshots and online data, the live Portal
snapshot takes precedence. Deois data takes precedence for the Deois location.
Source tables are included in the workbook for reference. Public source changes
or network errors are reported and stop the automated run rather than silently
producing a partial workbook.

The Portal map is collected in one full-extent GeoJSON request; zooming through
sectors is not needed. `data/portal_map_features.csv` records all returned map
feature types, including regions, boundaries, TDZs, fixes, FAFs, and POIs.
Full geometry is retained in the companion `data/portal_map_features.geojson`
so very large polygons do not become oversized CSV cells.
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
live or stale market data alongside any separately labeled screenshot OCR
values and recognized screenshot totals. Current Portal cash balances are
published for settlements where the market endpoint exposes them; screenshot
OCR balances supplement unavailable Portal values and are marked as potentially
stale. Private or inaccessible settlements without either source remain
unknown. Red-cell lock flags detected from screenshots exclude locked buy/sell
directions from browser deals.
OCR values are not represented as current Portal data. A deal buys at the
origin's sell price and sells at the
destination's buy price; gross profit per MT is destination buy price minus
origin sell price. Trade quantities are limited by source stock, destination
demand, configured cargo, a positive investment limit (zero means no limit),
and available buyer-credit data when captured. If buyer credits are unknown,
the planner cannot apply a cash cap and flags those recommendations. Screenshot
balances and lock flags can be stale because their capture times are not
available. Fuel cost is deducted only when fuel burn rates, route time, and an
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
are retained for 30 days (up to 744 observations per city); screenshot OCR is
not treated as dated history. New deployments begin accumulating this history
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

To publish the browser app with branch-based Pages, publish the repository root;
the root `index.html` forwards visitors to `docs/`. Alternatively, set
**Repository Settings → Pages → Build and deployment → Source** to **GitHub
Actions** to publish the `docs/` artifact directly. The included workflow
publishes `docs/` on pushes to `main`, `master`, or `new-new-main` and runs a
public-data refresh hourly on the default branch. The scheduled job installs
Tesseract and the Python requirements,
refreshes Portal/Deois/Market data and local screenshot OCR, commits the
generated CSV/JSON catalogs when they change, then deploys the updated page.
Refresh requests retry transient network and server errors with bounded
backoff. A workflow summary reports refresh, commit, and deployment outcomes
plus snapshot counts. New runs do not cancel an in-progress refresh.
GitHub may delay scheduled jobs; OCR only reprocesses images already committed
in `images/`, so it does not create new screenshots or make their balances
current.

You can also run without prompts by providing the ship, container count, status,
and any city or route settings required by the selected mode:

```bash
python ocr_to_excel.py --ship "E-10 Saint" --containers 6 --status purchased --origin Kansas --mode regular --non-interactive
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
| **Cities** | All city commodity rows + recognized Totals summary table |
| **EasyDock** | EasyDock commodity rows |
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
| `market_catalog.csv` | Portal and Deois commodity prices, stock, capacity, source status, and refresh timestamps |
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

### Cities Totals summary

At the bottom of the **Cities** sheet a summary table shows, per city:

- **MT Used / MT Total** — storage fill level (highlighted red if > 90 % full)
- **MT Free** — remaining capacity
- **CR in City** — money currently held in the city treasury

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

The newspaper generator is a **separate script** and is no longer called
automatically by `ocr_to_excel.py`. Run it independently when needed:

```bash
python generate_news_pdf.py --workbook final_trade.xlsx
```

Output is written to `TVI_Output/The_Vieneo_Index.pdf` and each page is also
exported as a PNG image in the same folder.

Optional arguments:

```
--workbook PATH      Source workbook (default: final_trade.xlsx)
--output PATH        PDF output path
--header-image PATH  Custom masthead image
--image-output-dir   Folder for per-page PNG exports
```
