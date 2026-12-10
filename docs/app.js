"use strict";

const SETTINGS_KEY = "rtvp-ship-performance-v1";
const PLANNER_SETTINGS_KEY = "rtvp-planner-settings-v1";
const GAME_DAY_MINUTES = 14 * 60;
const VIENEO_RADIUS_KM = 2939.6;
const KM_PER_ANGULAR_DEGREE = (Math.PI * VIENEO_RADIUS_KM) / 180;
const PERFORMANCE_COLUMNS = [
  "ship",
  "base_cargo_mt",
  "max_containers",
  "container_mt",
  "cruise_speed_km_per_min",
  "fuel_burn_empty_per_min",
  "fuel_burn_per_mt_per_min",
  "fuel_price_cr_per_unit",
  "takeoff_min",
  "landing_min",
  "rental_cost_per_day",
  "container_rental_cost_per_day",
  "wiki_cargo_bays",
  "wiki_avionics_bays",
  "wiki_internal_stowage",
  "wiki_fuel_capacity",
  "wiki_maximum_speed",
  "wiki_cruising_speed",
  "wiki_source_url",
];

let snapshot = null;
let performanceOverrides = {};
let settingsWarning = "";
let plannerSettings = {
  shipRented: false,
  containersRented: false,
  fuelPricePerUnit: null,
};
let selectedCity = "";
const marketHistoryCache = new Map();

const byId = (id) => document.getElementById(id);
const numeric = (value) => {
  if (value === "" || value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
const fmt = (value, digits = 0) =>
  new Intl.NumberFormat(undefined, { maximumFractionDigits: digits }).format(value);

function setStatus(message, state) {
  const element = byId("data-status");
  element.textContent = message;
  element.dataset.state = state || "";
}

function readOverrides() {
  try {
    const stored = localStorage.getItem(SETTINGS_KEY);
    performanceOverrides = stored ? JSON.parse(stored) : {};
  } catch (error) {
    performanceOverrides = {};
    settingsWarning = "Browser settings could not be loaded; defaults remain available.";
  }
}

function readPlannerSettings() {
  try {
    const stored = localStorage.getItem(PLANNER_SETTINGS_KEY);
    if (stored) {
      const parsed = JSON.parse(stored);
      if (parsed && typeof parsed === "object") {
        plannerSettings = {
          ...plannerSettings,
          shipRented: parsed.shipRented === true || parsed.shipOwnership === "rented",
          containersRented:
            parsed.containersRented === true || parsed.containerOwnership === "rented",
          fuelPricePerUnit:
            numeric(parsed.fuelPricePerUnit) !== null &&
            numeric(parsed.fuelPricePerUnit) >= 0
              ? numeric(parsed.fuelPricePerUnit)
              : null,
        };
      }
    }
  } catch (error) {
    settingsWarning = "Browser settings could not be loaded; defaults remain available.";
  }
}

function savePlannerSettings() {
  const fuelPrice = byId("fuel-price").value.trim();
  if (fuelPrice !== "" && (numeric(fuelPrice) === null || numeric(fuelPrice) < 0)) {
    setStatus("Enter a non-negative fuel price.", "error");
    return;
  }
  plannerSettings.shipRented = byId("ship-rented").checked;
  plannerSettings.containersRented = byId("containers-rented").checked;
  plannerSettings.fuelPricePerUnit = fuelPrice === "" ? null : Number(fuelPrice);
  try {
    localStorage.setItem(PLANNER_SETTINGS_KEY, JSON.stringify(plannerSettings));
  } catch (error) {
    setStatus("Could not save ownership settings in this browser.", "error");
  }
}

function currentShips() {
  return (snapshot?.ship_performance || []).map((ship) => ({
    ...ship,
    ...(performanceOverrides[ship.ship] || {}),
  }));
}

function currentShip() {
  return currentShips().find((item) => item.ship === byId("ship").value) || null;
}

function setOptions(select, values, placeholder) {
  select.replaceChildren();
  if (placeholder) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = placeholder;
    select.append(option);
  }
  for (const value of values) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = value;
    select.append(option);
  }
}

function passengerLocationLabel(index) {
  const demand = snapshot?.passenger_demand;
  const name = demand?.destinations?.[index] || "";
  const codes = demand?.destination_codes?.[index] || [];
  return codes.length ? `${name} (${codes.join(", ")})` : name;
}

function loadPassengerSelectors() {
  const demand = snapshot?.passenger_demand;
  const originSelect = byId("passenger-origin");
  const destinationSelect = byId("passenger-destination");
  originSelect.replaceChildren();
  destinationSelect.replaceChildren();

  if (!demand?.destinations?.length) {
    setOptions(originSelect, [], "Ticketing data unavailable");
    setOptions(destinationSelect, [], "Ticketing data unavailable");
    byId("passenger-data-status").textContent =
      snapshot?.passenger_demand_error ||
      "No public Ticketing demand was included in this snapshot.";
    return;
  }

  demand.destinations.forEach((name, index) => {
    for (const select of [originSelect, destinationSelect]) {
      const option = document.createElement("option");
      option.value = String(index);
      option.textContent = passengerLocationLabel(index) || name;
      select.append(option);
    }
  });
  originSelect.value = "0";
  const destinationIndex = demand.destinations.findIndex((_, index) =>
    index !== 0 &&
    numeric(demand.rate_table?.[0]?.[index]) !== null &&
    numeric(demand.rate_table[0][index]) > 0 &&
    numeric(demand.passengers?.[0]?.[index]) > 0,
  );
  destinationSelect.value = String(destinationIndex > 0 ? destinationIndex : 1);
  const fareCount = (demand.rate_table || []).reduce(
    (count, row) => count + row.filter((fare) => numeric(fare) !== null).length,
    0,
  );
  byId("passenger-data-status").textContent =
    `${demand.destinations.length} Ticketing locations · ${fareCount} fare entries · ` +
    `snapshot ${snapshot.generated_at || "time unknown"}`;
}

function getSettlements() {
  const settlements = snapshot?.settlements || [];
  if (settlements.length) return settlements;
  return (snapshot?.map_features || [])
    .filter((feature) => feature.feature_type === "boundary" && feature.territory_id)
    .map((feature) => ({
      settlement: feature.name,
      territory_id: feature.territory_id,
      status: "unavailable",
      last_success_at: "",
    }));
}

function loadSelectors() {
  const settlements = getSettlements()
    .map((item) => item.settlement)
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
  const locations = [...new Set(settlements)];
  setOptions(byId("origin"), locations, "Choose origin");
  setOptions(byId("destination"), locations, "Choose destination");
  setOptions(byId("ship"), currentShips().map((item) => item.ship), "Choose ship");

  if (locations.length) {
    byId("origin").value = locations[0];
    byId("destination").value = locations[Math.min(1, locations.length - 1)];
  }
  if (currentShips().length) {
    byId("ship").value = currentShips()[0].ship;
    const ship = currentShip();
    byId("containers").max = ship.max_containers;
    byId("containers").value = ship.max_containers;
    updateCargoCapacity();
    loadPerformanceFields();
  }
  byId("ship-rented").checked = plannerSettings.shipRented;
  byId("containers-rented").checked = plannerSettings.containersRented;
  byId("fuel-price").value = plannerSettings.fuelPricePerUnit ?? "";
  updateRentalControls();
  byId("market-count").textContent =
    `${(snapshot?.markets || []).length} live markets · ${locations.length} city boundaries`;
  loadPassengerSelectors();
}

function updateCargoCapacity() {
  const ship = currentShip();
  if (!ship) return;
  const maxContainers = Number(ship.max_containers) || 0;
  const containers = Math.max(
    0,
    Math.min(maxContainers, numeric(byId("containers").value) ?? maxContainers),
  );
  byId("containers").max = String(maxContainers);
  byId("containers").value = String(containers);
  const capacity =
    (Number(ship.base_cargo_mt) || 0) +
    containers * (Number(ship.container_mt) || 0);
  byId("cargo-load").max = String(capacity);
  const currentLoad = numeric(byId("cargo-load").value);
  byId("cargo-load").value = String(
    currentLoad === null ? capacity : Math.min(Math.max(currentLoad, 0), capacity),
  );
  byId("cargo-capacity").textContent = `Capacity: ${fmt(capacity)} MT`;
}

function loadPerformanceFields() {
  const ship = currentShip();
  if (!ship) return;
  const legacyAngularSpeed = numeric(ship.cruise_speed_units_per_min);
  const cruiseSpeedKm = numeric(ship.cruise_speed_km_per_min);
  byId("cruise-speed").value =
    cruiseSpeedKm ??
    (legacyAngularSpeed === null ? "" : legacyAngularSpeed * KM_PER_ANGULAR_DEGREE);
  byId("fuel-empty").value = ship.fuel_burn_empty_per_min ?? "";
  byId("fuel-per-mt").value = ship.fuel_burn_per_mt_per_min ?? "";
  byId("ship-rent-rate").value = ship.rental_cost_per_day ?? "";
  byId("container-rent-rate").value = ship.container_rental_cost_per_day ?? "";
  const source = byId("ship-source");
  source.replaceChildren();
  const isSet = (value) => value !== "" && value !== null && value !== undefined;
  const stats = [
    isSet(ship.wiki_cargo_bays) ? `${ship.wiki_cargo_bays} cargo bays` : "",
    isSet(ship.wiki_avionics_bays) ? `${ship.wiki_avionics_bays} avionics bays` : "",
    ship.wiki_internal_stowage ? `${ship.wiki_internal_stowage} internal stowage` : "",
    ship.wiki_maximum_speed ? `Maximum: ${ship.wiki_maximum_speed}` : "",
    ship.wiki_cruising_speed ? `Cruise: ${ship.wiki_cruising_speed}` : "",
  ].filter(Boolean);
  source.textContent = stats.length ? `Wiki stats: ${stats.join(" · ")}. ` : "";
  if (ship.wiki_source_url) {
    const link = document.createElement("a");
    link.href = ship.wiki_source_url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "Vehicle source";
    source.append(link);
  }
  updateRentalControls();
}

function updateRentalControls() {
  byId("ship-rental-rate-field").hidden = !byId("ship-rented").checked;
  byId("container-rental-rate-field").hidden =
    !byId("containers-rented").checked;
}

function savePerformanceFields() {
  const ship = currentShip();
  if (!ship) return;
  const fields = {
    cruise_speed_km_per_min: byId("cruise-speed").value.trim(),
    fuel_burn_empty_per_min: byId("fuel-empty").value.trim(),
    fuel_burn_per_mt_per_min: byId("fuel-per-mt").value.trim(),
    rental_cost_per_day: byId("ship-rent-rate").value.trim(),
    container_rental_cost_per_day: byId("container-rent-rate").value.trim(),
  };
  for (const [field, value] of Object.entries(fields)) {
    if (value !== "" && (numeric(value) === null || numeric(value) < 0)) {
      setStatus(`Enter a non-negative number for ${field.replaceAll("_", " ")}.`, "error");
      return;
    }
    if (value !== "") fields[field] = Number(value);
  }
  const fuelPrice = byId("fuel-price").value.trim();
  if (fuelPrice !== "" && (numeric(fuelPrice) === null || numeric(fuelPrice) < 0)) {
    setStatus("Enter a non-negative fuel price.", "error");
    return;
  }

  performanceOverrides[ship.ship] = {
    ...performanceOverrides[ship.ship],
    ...fields,
  };
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(performanceOverrides));
    plannerSettings.shipRented = byId("ship-rented").checked;
    plannerSettings.containersRented = byId("containers-rented").checked;
    plannerSettings.fuelPricePerUnit = fuelPrice === "" ? null : Number(fuelPrice);
    localStorage.setItem(PLANNER_SETTINGS_KEY, JSON.stringify(plannerSettings));
    setStatus(`Saved browser settings for ${ship.ship}.`, "ready");
  } catch (error) {
    setStatus("Could not save settings in this browser; download the CSV instead.", "error");
  }
  render();
}

function downloadPerformanceCsv() {
  const rows = currentShips().map((ship) => ({
    ...ship,
    fuel_price_cr_per_unit: plannerSettings.fuelPricePerUnit ?? "",
  }));
  const csvCell = (value) => {
    const text = value === null || value === undefined ? "" : String(value);
    return `"${text.replaceAll('"', '""')}"`;
  };
  const csv = [
    PERFORMANCE_COLUMNS.join(","),
    ...rows.map((row) => PERFORMANCE_COLUMNS.map((key) => csvCell(row[key])).join(",")),
  ].join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "ship_performance.csv";
  anchor.click();
  URL.revokeObjectURL(url);
}

const CITY_NAME_GROUPS = [
  ["capew", "capewyndmid"],
  ["comstock", "3mcomstock"],
  ["ederar", "ederaroutpost"],
  ["pimli", "pimlico"],
];

function cityKey(name) {
  const normalized = String(name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const group = CITY_NAME_GROUPS.find((aliases) => aliases.includes(normalized));
  return group ? group[0] : normalized;
}

function sameCityName(first, second) {
  return cityKey(first) === cityKey(second);
}

function findMarket(cityName, markets = snapshot?.markets || []) {
  return markets.find((item) => sameCityName(item.city_name, cityName));
}

function findSettlement(cityName) {
  return getSettlements().find((item) => sameCityName(item.settlement, cityName));
}

function findImageSnapshot(cityName) {
  return (snapshot?.image_snapshots || []).find((item) =>
    sameCityName(item.city_name, cityName),
  );
}

function findImageCommodity(cityName, commodity) {
  return findImageSnapshot(cityName)?.commodities?.find(
    (item) => item.commodity === commodity,
  );
}

function getAvailableCredits(cityName) {
  const marketBalance = numeric(findMarket(cityName)?.credit_balance);
  if (marketBalance !== null) {
    return { balance: marketBalance, source: "Portal" };
  }
  const screenshotBalance = numeric(
    findImageSnapshot(cityName)?.totals?.cr_balance,
  );
  return screenshotBalance === null
    ? { balance: null, source: null }
    : { balance: screenshotBalance, source: "Screenshot OCR" };
}

function getCommodity(market, commodity) {
  return (market?.commodities || []).find((item) => item.commodity === commodity);
}

function getMapAngularDistance(originName, destinationName) {
  const origin = findSettlement(originName);
  const destination = findSettlement(destinationName);
  if (!origin || !destination) return null;
  const longitude1 = numeric(origin.center_longitude);
  const latitude1 = numeric(origin.center_latitude);
  const longitude2 = numeric(destination.center_longitude);
  const latitude2 = numeric(destination.center_latitude);
  if ([longitude1, latitude1, longitude2, latitude2].some((value) => value === null)) {
    return null;
  }

  const radians = (degrees) => (degrees * Math.PI) / 180;
  const latitudeDelta = radians(latitude2 - latitude1);
  const longitudeDelta = radians(longitude2 - longitude1);
  const haversine =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(radians(latitude1)) *
      Math.cos(radians(latitude2)) *
      Math.sin(longitudeDelta / 2) ** 2;
  return (2 * Math.asin(Math.sqrt(Math.min(1, haversine))) * 180) / Math.PI;
}

function getMapDistanceKm(originName, destinationName) {
  const angularDistance = getMapAngularDistance(originName, destinationName);
  return angularDistance === null ? null : angularDistance * KM_PER_ANGULAR_DEGREE;
}

function getScheduledFlightMinutes(originName, destinationName) {
  const schedules = snapshot?.flight_schedules || {};
  for (const [scheduledOrigin, destinations] of Object.entries(schedules)) {
    if (!sameCityName(scheduledOrigin, originName)) continue;
    for (const [scheduledDestination, minutes] of Object.entries(destinations)) {
      if (sameCityName(scheduledDestination, destinationName)) return numeric(minutes);
    }
  }
  return null;
}

function getRouteEstimate(originName, destinationName, ship, allowManualInput = false) {
  const manualTime = allowManualInput ? numeric(byId("trip-time").value) : null;
  const distanceOverride = allowManualInput ? numeric(byId("route-distance").value) : null;
  const distance = distanceOverride ?? getMapDistanceKm(originName, destinationName);
  if (manualTime !== null) {
    return { distance, tripTime: manualTime, source: "manual" };
  }

  const scheduledMinutes = getScheduledFlightMinutes(originName, destinationName);
  if (scheduledMinutes !== null) {
    return {
      distance,
      tripTime:
        scheduledMinutes +
        (numeric(ship?.takeoff_min) || 0) +
        (numeric(ship?.landing_min) || 0),
      source: "documented schedule",
    };
  }

  const speed = numeric(ship?.cruise_speed_km_per_min);
  if (distance !== null && speed !== null && speed > 0) {
    return {
      distance,
      tripTime:
        distance / speed +
        (numeric(ship.takeoff_min) || 0) +
        (numeric(ship.landing_min) || 0),
      source: "verified ship speed",
    };
  }
  return { distance, tripTime: null, source: null };
}

function getRentalCost(tripTime, ship, containers) {
  const shipRented = byId("ship-rented").checked;
  const containersRented = byId("containers-rented").checked && containers > 0;
  if (!shipRented && !containersRented) return 0;
  if (tripTime === null) return null;

  const daysRented = tripTime / GAME_DAY_MINUTES;
  let cost = 0;
  if (shipRented) {
    const dailyRate = numeric(ship?.rental_cost_per_day);
    if (dailyRate === null) return null;
    cost += dailyRate * daysRented;
  }
  if (containersRented) {
    const dailyRate = numeric(ship?.container_rental_cost_per_day);
    if (dailyRate === null) return null;
    cost += dailyRate * containers * daysRented;
  }
  return cost;
}

function getFuelEstimate(tripTime, ship, cargoMt) {
  const emptyBurn = numeric(ship?.fuel_burn_empty_per_min);
  const cargoBurn = numeric(ship?.fuel_burn_per_mt_per_min);
  if (
    tripTime === null ||
    tripTime < 0 ||
    emptyBurn === null ||
    cargoBurn === null
  ) {
    return { units: null, cost: null };
  }

  const units = tripTime * (emptyBurn + cargoBurn * Math.max(0, cargoMt));
  const fuelPrice = numeric(byId("fuel-price").value);
  return {
    units,
    cost: fuelPrice === null || fuelPrice < 0 ? null : units * fuelPrice,
  };
}

function getCapacity(ship) {
  if (!ship) return 0;
  const containers = Math.max(
    0,
    Math.min(
      Number(ship.max_containers) || 0,
      numeric(byId("containers").value) ?? (Number(ship.max_containers) || 0),
    ),
  );
  return (
    (Number(ship.base_cargo_mt) || 0) +
    containers * (Number(ship.container_mt) || 0)
  );
}

function getConfiguredCargo() {
  const capacity = getCapacity(currentShip());
  const requested = numeric(byId("cargo-load").value);
  return requested === null ? capacity : Math.min(capacity, Math.max(0, requested));
}

function getInvestmentLimit() {
  const amount = numeric(byId("investment-amount").value);
  return amount === 0 ? null : amount;
}

function getTrade(source, destination, shipCapacity, investmentAmount) {
  if (!source || !destination) return null;
  const deals = [];
  for (const sourceItem of source.commodities || []) {
    const destinationItem = getCommodity(destination, sourceItem.commodity);
    const sourceImageItem = findImageCommodity(source.city_name, sourceItem.commodity);
    const destinationImageItem = findImageCommodity(
      destination.city_name,
      sourceItem.commodity,
    );
    if (
      sourceItem.sell_locked === true ||
      sourceImageItem?.sell_locked === true ||
      destinationItem?.buy_locked === true ||
      destinationImageItem?.buy_locked === true
    ) {
      continue;
    }
    const sourceSellPrice = numeric(sourceItem.sell_price);
    const destinationBuyPrice = numeric(destinationItem?.buy_price);
    if (
      sourceSellPrice === null ||
      destinationBuyPrice === null ||
      sourceSellPrice <= 0 ||
      destinationBuyPrice <= sourceSellPrice
    ) {
      continue;
    }
    const available = Math.max(
      0,
      (numeric(sourceItem.quantity_mt) || 0) - (numeric(sourceItem.reserve_mt) || 0),
    );
    const destinationCapacity = Math.max(
      0,
      (numeric(destinationItem.maximum_mt) || 0) -
        (numeric(destinationItem.quantity_mt) || 0),
    );
    const affordableQuantity =
      investmentAmount === null
        ? Number.POSITIVE_INFINITY
        : Math.floor(investmentAmount / sourceSellPrice);
    const buyerCredits = getAvailableCredits(destination.city_name);
    const creditLimitedQuantity =
      buyerCredits.balance === null
        ? Number.POSITIVE_INFINITY
        : Math.floor(buyerCredits.balance / destinationBuyPrice);
    const quantity = Math.min(
      shipCapacity,
      available,
      destinationCapacity,
      affordableQuantity,
      creditLimitedQuantity,
    );
    if (quantity <= 0) continue;
    deals.push({
      commodity: sourceItem.commodity,
      sourceSellPrice,
      destinationBuyPrice,
      profitPerMt: destinationBuyPrice - sourceSellPrice,
      quantity,
      investment: quantity * sourceSellPrice,
      buyerCreditBalance: buyerCredits.balance,
      buyerCreditSource: buyerCredits.source,
      tripProfit: (destinationBuyPrice - sourceSellPrice) * quantity,
      source: source.city_name,
      destination: destination.city_name,
    });
  }
  return deals.sort((a, b) => b.tripProfit - a.tripProfit);
}

function renderTopDeals() {
  const body = byId("top-deals");
  body.replaceChildren();
  byId("deal-ranking-note").textContent = "";
  byId("deal-ranking-note").hidden = true;
  const capacity = getConfiguredCargo();
  const ship = currentShip();
  const investmentAmount = getInvestmentLimit();
  const containers = numeric(byId("containers").value) || 0;
  const markets = snapshot?.markets || [];
  const deals = [];
  let profitableCandidates = 0;
  let costUncomputable = false;
  let unpricedFuelCount = 0;
  let unknownCreditCount = 0;
  let screenshotCreditCount = 0;
  for (const source of markets) {
    for (const destination of markets) {
      if (source.city_name === destination.city_name) continue;
      const candidates = getTrade(source, destination, capacity, investmentAmount) || [];
      profitableCandidates += candidates.length;
      for (const deal of candidates) {
        const estimate = getRouteEstimate(source.city_name, destination.city_name, ship);
        const rentalCost = getRentalCost(estimate.tripTime, ship, containers);
        if (rentalCost === null) {
          costUncomputable = true;
          continue;
        }
        const fuel = getFuelEstimate(estimate.tripTime, ship, deal.quantity);
        if (fuel.cost === null) unpricedFuelCount += 1;
        if (deal.buyerCreditBalance === null) unknownCreditCount += 1;
        if (deal.buyerCreditSource === "Screenshot OCR") screenshotCreditCount += 1;
        const profitAfterKnownCosts =
          deal.tripProfit - rentalCost - (fuel.cost ?? 0);
        if (profitAfterKnownCosts <= 0) continue;
        deals.push({
          ...deal,
          tripTime: estimate.tripTime,
          rentalCost,
          fuelCost: fuel.cost,
          profitAfterKnownCosts,
        });
      }
    }
  }
  deals.sort((a, b) => b.profitAfterKnownCosts - a.profitAfterKnownCosts);
  const rankingNotes = [];
  if (costUncomputable) {
    rankingNotes.push(
      "Ranking omits routes with rented assets but no verified trip time or rental rate.",
    );
  }
  if (unpricedFuelCount) {
    rankingNotes.push(
      `Fuel cost is unavailable or unpriced for ${unpricedFuelCount} candidates; profit subtracts only configured costs.`,
    );
  }
  if (unknownCreditCount) {
    rankingNotes.push(
      `Buyer credits are unknown for ${unknownCreditCount} candidates, so those quantities are not cash-capped.`,
    );
  }
  if (screenshotCreditCount) {
    rankingNotes.push(
      `${screenshotCreditCount} candidates use screenshot credit caps with unknown capture times.`,
    );
  }
  if (rankingNotes.length) {
    byId("deal-ranking-note").textContent = rankingNotes.join(" ");
    byId("deal-ranking-note").hidden = false;
  }

  if (!deals.length) {
    const message =
      profitableCandidates && costUncomputable && !unpricedFuelCount
        ? "Rankings need rental rates and a documented trip time or verified ship speed."
        : "No profitable deals remain after ship/cargo, investment, and known costs.";
    appendEmptyRow(body, 14, message);
    return;
  }
  for (const [index, deal] of deals.slice(0, 10).entries()) {
    const row = document.createElement("tr");
    [
      String(index + 1),
      deal.commodity,
      deal.source,
      `${fmt(deal.sourceSellPrice)} CR`,
      deal.destination,
      `${fmt(deal.destinationBuyPrice)} CR`,
      fmt(deal.quantity),
      deal.buyerCreditBalance === null
        ? "Unknown"
        : `${fmt(deal.buyerCreditBalance)} CR (${deal.buyerCreditSource})`,
      `${fmt(deal.investment)} CR`,
      `${fmt(deal.profitPerMt)} CR`,
      `${fmt(deal.tripProfit)} CR`,
      `${fmt(deal.rentalCost, 2)} CR`,
      deal.fuelCost === null ? "Unknown" : `${fmt(deal.fuelCost, 2)} CR`,
      `${fmt(deal.profitAfterKnownCosts, 2)} CR`,
    ].forEach((value, cellIndex) => {
      const cell = document.createElement("td");
      cell.textContent = value;
      if (cellIndex === 6) cell.className = "positive";
      row.append(cell);
    });
    body.append(row);
  }
}

function readPassengerInputs() {
  const definitions = [
    ["limit", "passenger-limit", null],
    ["payloadMt", "passenger-load-mt", null],
    ["feePerPassenger", "passenger-fee", null],
    ["taxPercent", "passenger-tax", 100],
    ["otherCost", "passenger-other-cost", null],
  ];
  const values = {};
  for (const [key, id, maximum] of definitions) {
    const raw = byId(id).value.trim();
    if (!raw) {
      values[key] = null;
      continue;
    }
    const value = numeric(raw);
    if (value === null || value < 0 || (maximum !== null && value > maximum)) {
      return { error: `Enter a valid non-negative value for ${byId(id).labels[0].textContent.trim()}.` };
    }
    values[key] = value;
  }
  if (values.limit === null) {
    return { error: "Enter an expected passenger limit; use 0 to model no passengers." };
  }
  values.limit = Math.floor(values.limit);
  return { values };
}

function getPassengerRouteData(originIndex, destinationIndex, passengerLimit) {
  const demand = snapshot?.passenger_demand;
  if (
    !demand ||
    originIndex === destinationIndex ||
    !Number.isInteger(originIndex) ||
    !Number.isInteger(destinationIndex)
  ) {
    return null;
  }
  const fare = numeric(demand.rate_table?.[originIndex]?.[destinationIndex]);
  const availablePassengers = numeric(
    demand.passengers?.[originIndex]?.[destinationIndex],
  );
  if (fare === null || fare <= 0 || availablePassengers === null) return null;
  const passengers = Math.min(
    Math.floor(availablePassengers),
    Math.max(0, passengerLimit),
  );
  return {
    originIndex,
    destinationIndex,
    origin: demand.destinations[originIndex],
    destination: demand.destinations[destinationIndex],
    farePerPassenger: fare,
    demand: Math.floor(availablePassengers),
    passengers,
    grossRevenue: fare * passengers,
  };
}

function getPassengerRentalCost(tripTime, ship) {
  if (!byId("ship-rented").checked) return 0;
  if (tripTime === null) return null;
  const dailyRate = numeric(ship?.rental_cost_per_day);
  return dailyRate === null
    ? null
    : dailyRate * (tripTime / GAME_DAY_MINUTES);
}

function getPassengerFuelEstimate(tripTime, ship, payloadMt) {
  const emptyBurn = numeric(ship?.fuel_burn_empty_per_min);
  const payloadBurn = numeric(ship?.fuel_burn_per_mt_per_min);
  if (
    tripTime === null ||
    tripTime < 0 ||
    emptyBurn === null ||
    payloadBurn === null ||
    (payloadBurn > 0 && payloadMt === null)
  ) {
    return { units: null, cost: null };
  }
  const units = tripTime * (emptyBurn + payloadBurn * (payloadMt ?? 0));
  const fuelPrice = numeric(byId("fuel-price").value);
  return {
    units,
    cost: fuelPrice === null || fuelPrice < 0 ? null : units * fuelPrice,
  };
}

function getPassengerEconomics(route, estimate, ship, inputs) {
  const rentalCost = getPassengerRentalCost(estimate.tripTime, ship);
  const fuel = getPassengerFuelEstimate(
    estimate.tripTime,
    ship,
    inputs.payloadMt,
  );
  const feeCost =
    inputs.feePerPassenger === null
      ? null
      : inputs.feePerPassenger * route.passengers;
  const taxCost =
    inputs.taxPercent === null
      ? null
      : route.grossRevenue * (inputs.taxPercent / 100);
  const otherCost = inputs.otherCost;
  const profitAfterKnownCosts =
    route.grossRevenue -
    (feeCost ?? 0) -
    (taxCost ?? 0) -
    (otherCost ?? 0) -
    (rentalCost ?? 0) -
    (fuel.cost ?? 0);
  return {
    rentalCost,
    fuel,
    feeCost,
    taxCost,
    feesAndTax:
      feeCost === null || taxCost === null ? null : feeCost + taxCost,
    otherCost,
    profitAfterKnownCosts,
  };
}

function getPassengerEstimate(route, allowManualInput = false) {
  const originName = route.origin;
  const destinationName = route.destination;
  const matchesMainRoute =
    sameCityName(originName, byId("origin").value) &&
    sameCityName(destinationName, byId("destination").value);
  return getRouteEstimate(
    originName,
    destinationName,
    currentShip(),
    allowManualInput && matchesMainRoute,
  );
}

function renderPassengerRoute() {
  const result = byId("passenger-route-result");
  result.replaceChildren();
  if (!snapshot?.passenger_demand) {
    result.textContent =
      snapshot?.passenger_demand_error ||
      "Passenger fares are not available in the published snapshot.";
    return;
  }
  const { values, error } = readPassengerInputs();
  if (error) {
    result.textContent = error;
    return;
  }
  const route = getPassengerRouteData(
    Number(byId("passenger-origin").value),
    Number(byId("passenger-destination").value),
    values.limit,
  );
  if (!route) {
    result.textContent =
      "No published fare and passenger demand are available for this non-stop route.";
    return;
  }
  const estimate = getPassengerEstimate(route, true);
  const economics = getPassengerEconomics(route, estimate, currentShip(), values);
  addMetric(result, "Passenger demand", `${fmt(route.demand)} available`);
  addMetric(result, "Expected passengers", fmt(route.passengers));
  addMetric(result, "Fare / passenger", `${fmt(route.farePerPassenger)} CR`);
  addMetric(result, "Gross revenue", `${fmt(route.grossRevenue)} CR`);
  addMetric(
    result,
    "Passenger fees + alliance tax",
    economics.feesAndTax === null
      ? "Incomplete; enter both values"
      : `${fmt(economics.feesAndTax, 2)} CR`,
  );
  addMetric(
    result,
    "Other route costs",
    economics.otherCost === null
      ? "Unknown"
      : `${fmt(economics.otherCost, 2)} CR`,
  );
  addMetric(
    result,
    "Vehicle rental",
    economics.rentalCost === null
      ? "Enter rental rate and route time"
      : `${fmt(economics.rentalCost, 2)} CR`,
  );
  addMetric(
    result,
    "Fuel",
    economics.fuel.cost === null
      ? "Unknown or unpriced"
      : `${fmt(economics.fuel.cost, 2)} CR`,
  );
  addMetric(
    result,
    "Revenue after known costs",
    economics.rentalCost === null
      ? "Unknown; required rental cost is unavailable"
      : `${fmt(economics.profitAfterKnownCosts, 2)} CR`,
  );
  if (estimate.tripTime !== null) {
    addMetric(
      result,
      "Estimated flight time",
      `${fmt(estimate.tripTime, 1)} min (${estimate.source})`,
    );
  } else {
    addMetric(result, "Estimated flight time", "Unavailable for this route");
  }
  if (economics.fuel.units === null) {
    addMetric(result, "Fuel estimate", "Needs verified burn rates and payload mass");
  } else {
    addMetric(result, "Fuel estimate", `${fmt(economics.fuel.units, 2)} units`);
  }
}

function renderPassengerDeals() {
  const body = byId("passenger-deals");
  body.replaceChildren();
  const note = byId("passenger-ranking-note");
  note.textContent = "";
  note.hidden = true;
  if (!snapshot?.passenger_demand) {
    appendEmptyRow(
      body,
      13,
      snapshot?.passenger_demand_error || "Portal Ticketing data is unavailable.",
    );
    return;
  }
  const { values, error } = readPassengerInputs();
  if (error) {
    appendEmptyRow(body, 13, error);
    return;
  }

  const candidates = [];
  let rentalCostUnknown = false;
  let unpricedFuelCount = 0;
  const demand = snapshot.passenger_demand;
  for (let originIndex = 0; originIndex < demand.destinations.length; originIndex += 1) {
    for (
      let destinationIndex = 0;
      destinationIndex < demand.destinations.length;
      destinationIndex += 1
    ) {
      const route = getPassengerRouteData(
        originIndex,
        destinationIndex,
        values.limit,
      );
      if (!route || route.passengers <= 0) continue;
      const estimate = getPassengerEstimate(route);
      const economics = getPassengerEconomics(route, estimate, currentShip(), values);
      if (economics.rentalCost === null) {
        rentalCostUnknown = true;
        continue;
      }
      if (economics.fuel.cost === null) unpricedFuelCount += 1;
      if (economics.profitAfterKnownCosts > 0) {
        candidates.push({
          ...route,
          ...economics,
          tripTime: estimate.tripTime,
        });
      }
    }
  }
  const warnings = [];
  if (values.feePerPassenger === null) {
    warnings.push("Passenger fees are unknown and are not deducted.");
  }
  if (values.taxPercent === null) {
    warnings.push("Alliance tax is unknown and is not deducted.");
  }
  if (values.otherCost === null) {
    warnings.push("Other route costs are unknown and are not deducted.");
  }
  if (rentalCostUnknown) {
    warnings.push("Routes requiring an unknown vehicle rental cost are omitted.");
  }
  if (unpricedFuelCount) {
    warnings.push(`Fuel is unavailable or unpriced for ${unpricedFuelCount} routes.`);
  }
  if (values.payloadMt === null) {
    warnings.push("Passenger payload mass is unset; fuel cost may omit payload burn.");
  }
  if (warnings.length) {
    note.textContent = warnings.join(" ");
    note.hidden = false;
  }

  candidates.sort((first, second) =>
    second.profitAfterKnownCosts - first.profitAfterKnownCosts,
  );
  if (!candidates.length) {
    appendEmptyRow(body, 13, "No positive passenger routes remain after configured costs.");
    return;
  }
  for (const [index, route] of candidates.slice(0, 10).entries()) {
    const values = [
      String(index + 1),
      passengerLocationLabel(route.originIndex),
      passengerLocationLabel(route.destinationIndex),
      fmt(route.demand),
      fmt(route.passengers),
      route.tripTime === null ? "Unknown" : `${fmt(route.tripTime, 1)} min`,
      `${fmt(route.farePerPassenger)} CR`,
      `${fmt(route.grossRevenue)} CR`,
      route.feesAndTax === null
        ? "Incomplete"
        : `${fmt(route.feesAndTax, 2)} CR`,
      route.otherCost === null ? "Unknown" : `${fmt(route.otherCost, 2)} CR`,
      route.rentalCost === null ? "Unknown" : `${fmt(route.rentalCost, 2)} CR`,
      route.fuel.cost === null ? "Unknown" : `${fmt(route.fuel.cost, 2)} CR`,
      `${fmt(route.profitAfterKnownCosts, 2)} CR`,
    ];
    const row = document.createElement("tr");
    values.forEach((value, cellIndex) => {
      const cell = document.createElement("td");
      cell.textContent = value;
      if (cellIndex === 12) cell.className = "positive";
      row.append(cell);
    });
    body.append(row);
  }
}

function renderRoute() {
  const result = byId("route-result");
  result.replaceChildren();
  const originName = byId("origin").value;
  const destinationName = byId("destination").value;
  const source = findMarket(originName);
  const destination = findMarket(destinationName);
  const cargoLoad = getConfiguredCargo();
  const ship = currentShip();
  const investmentAmount = getInvestmentLimit();
  const containers = numeric(byId("containers").value) || 0;

  if (sameCityName(originName, destinationName)) {
    result.textContent = "Choose two different settlements.";
    return;
  }

  const best =
    source && destination
      ? (getTrade(source, destination, cargoLoad, investmentAmount) || [])[0]
      : null;
  const route = getRouteEstimate(originName, destinationName, ship, true);
  const rentalCost = getRentalCost(route.tripTime, ship, containers);

  if (best) {
    addMetric(result, "Best trade", `${best.commodity}: ${best.source} → ${best.destination}`);
    addMetric(result, "Origin sell price (CR/MT)", `${fmt(best.sourceSellPrice)} CR`);
    addMetric(result, "Destination buy price (CR/MT)", `${fmt(best.destinationBuyPrice)} CR`);
    addMetric(result, "Profit / MT", `${fmt(best.profitPerMt)} CR`);
    addMetric(result, "Gross trip profit", `${fmt(best.tripProfit)} CR`);
    addMetric(result, "Investment", `${fmt(best.investment)} CR`);
    addMetric(result, "Cargo", `${fmt(best.quantity)} MT of ${fmt(cargoLoad)} MT`);
  } else {
    addMetric(
      result,
      "Trade data",
      source && destination
        ? "No profitable commodity for this route"
        : "Markets unavailable; route planning still works",
    );
    addMetric(result, "Configured cargo", `${fmt(cargoLoad)} MT`);
  }
  const buyerCredits = getAvailableCredits(destinationName);
  addMetric(
    result,
    "Buyer credit balance",
    buyerCredits.balance === null
      ? "Unknown from captured sources"
      : `${fmt(buyerCredits.balance)} CR (${buyerCredits.source})`,
  );
  if (route.distance !== null) {
    addMetric(result, "Boundary-center distance", `${fmt(route.distance, 1)} km`);
  }
  if (route.tripTime !== null && route.tripTime >= 0) {
    addMetric(
      result,
      route.source === "manual" ? "Trip time" : "Estimated time",
      `${fmt(route.tripTime, 1)} min${route.source ? ` (${route.source})` : ""}`,
    );
    if (rentalCost !== null) {
      addMetric(result, "Rental cost", `${fmt(rentalCost, 2)} CR`);
      if (best) {
        const fuel = getFuelEstimate(route.tripTime, ship, best.quantity);
        addMetric(
          result,
          "Profit after known costs",
          `${fmt(best.tripProfit - rentalCost - (fuel.cost ?? 0), 2)} CR`,
        );
      }
    } else {
      addMetric(result, "Rental cost", "Enter the required rental rate");
    }
    const fuel = getFuelEstimate(
      route.tripTime,
      ship,
      best?.quantity ?? cargoLoad,
    );
    if (fuel.units !== null) {
      addMetric(result, "Estimated fuel", `${fmt(fuel.units, 2)} units`);
      addMetric(
        result,
        "Fuel cost",
        fuel.cost === null
          ? "Set fuel price in ship settings"
          : `${fmt(fuel.cost, 2)} CR`,
      );
    } else {
      addMetric(result, "Fuel", "Add verified rates in ship settings");
    }
  } else {
    addMetric(
      result,
      "Estimated time",
      "Unavailable for this route; enter a manual time or verified ship speed",
    );
    addMetric(result, "Fuel", "Requires trip time and verified fuel rates");
  }
}

function addMetric(container, label, value) {
  const metric = document.createElement("div");
  metric.className = "metric";
  const strong = document.createElement("strong");
  strong.textContent = value;
  const caption = document.createElement("span");
  caption.textContent = label;
  metric.append(strong, caption);
  container.append(metric);
}

function appendEmptyRow(body, columns, message) {
  const row = document.createElement("tr");
  const cell = document.createElement("td");
  cell.colSpan = columns;
  cell.className = "empty";
  cell.textContent = message;
  row.append(cell);
  body.append(row);
}

function renderSettlements() {
  const body = byId("settlements");
  body.replaceChildren();
  const settlements = getSettlements();
  if (!settlements.length) {
    appendEmptyRow(body, 5, "No settlement catalog is available.");
    return;
  }
  for (const settlement of settlements) {
    const row = document.createElement("tr");
    const portalBalance = numeric(settlement.credit_balance);
    const credits = portalBalance === null
      ? getAvailableCredits(settlement.settlement)
      : {
          balance: portalBalance,
          source: settlement.status === "stale" ? "Stale Portal" : "Portal",
        };
    const marketStatus =
      settlement.status === "unavailable"
        ? "No public market data"
        : settlement.status || "No public market data";
    const values = [
      settlement.settlement || "—",
      settlement.territory_id ?? "—",
      marketStatus,
      credits.balance === null
        ? "Unknown"
        : `${fmt(credits.balance)} CR (${credits.source})`,
      settlement.last_success_at || "—",
    ];
    values.forEach((value, index) => {
      const cell = document.createElement("td");
      cell.textContent = value ?? "—";
      if (index === 2) cell.className = settlement.status || "unavailable";
      if (index === 0) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "city-link";
        button.textContent = value ?? "—";
        button.setAttribute("aria-controls", "city-details");
        button.addEventListener("click", () => showCityDetails(settlement.settlement));
        cell.replaceChildren(button);
      }
      row.append(cell);
    });
    body.append(row);
  }
}

function formatCityValue(value, suffix = "") {
  const number = numeric(value);
  return number === null ? "—" : `${fmt(number)}${suffix}`;
}

function getLivePriceAverage(commodity, field) {
  const prices = [];
  for (const market of snapshot?.markets || []) {
    const item = getCommodity(market, commodity);
    const price = numeric(item?.[field]);
    if (price === null || price <= 0) continue;
    const imageItem = findImageCommodity(market.city_name, commodity);
    const locked =
      field === "sell_price"
        ? item?.sell_locked === true || imageItem?.sell_locked === true
        : item?.buy_locked === true || imageItem?.buy_locked === true;
    if (!locked) prices.push(price);
  }
  return prices.length
    ? prices.reduce((total, price) => total + price, 0) / prices.length
    : null;
}

function formatPriceVsAverage(price, average, isLive) {
  const value = numeric(price);
  if (!isLive) return "Not averaged";
  if (value === null || average === null) return "—";
  const difference = ((value - average) / average) * 100;
  return `${difference >= 0 ? "+" : ""}${fmt(difference, 1)}% (${fmt(average)} mean)`;
}

function renderCitySourceRows(sourceLabel, marketRows, snapshotRows) {
  const values = new Map();
  for (const market of marketRows) {
    for (const item of market.commodities || []) values.set(item.commodity, item);
  }
  for (const item of snapshotRows || []) values.set(item.commodity, item);
  const isLive = sourceLabel.startsWith("Live ");
  for (const [commodity, item] of values) {
    const row = document.createElement("tr");
    const sellPrice = numeric(item.sell_price);
    const buyPrice = numeric(item.buy_price);
    const stock = numeric(item.quantity_mt);
    const reserve = numeric(item.reserve_mt);
    const maximum = numeric(item.maximum_mt);
    const available = numeric(item.sell_capacity_mt) ??
      (stock === null || reserve === null ? null : Math.max(0, stock - reserve));
    const cityBuyCapacity = numeric(item.buy_capacity_mt) ??
      (maximum === null || stock === null ? null : Math.max(0, maximum - stock));
    const sellState = item.sell_locked ? "City sales locked" : "City sales open";
    const buyState = item.buy_locked ? "City purchases locked" : "City purchases open";
    const cells = [
      sourceLabel,
      commodity,
      formatCityValue(stock, " MT"),
      formatCityValue(reserve, " MT"),
      `${formatCityValue(sellPrice)}${item.sell_locked ? " (locked)" : ""}`,
      `${formatCityValue(buyPrice)}${item.buy_locked ? " (locked)" : ""}`,
      formatCityValue(maximum, " MT"),
      formatCityValue(available, " MT"),
      formatCityValue(cityBuyCapacity, " MT"),
      formatPriceVsAverage(
        sellPrice,
        getLivePriceAverage(commodity, "sell_price"),
        isLive && !item.sell_locked,
      ),
      formatPriceVsAverage(
        buyPrice,
        getLivePriceAverage(commodity, "buy_price"),
        isLive && !item.buy_locked,
      ),
      `${sellState}; ${buyState}`,
    ];
    for (const value of cells) {
      const cell = document.createElement("td");
      cell.textContent = value;
      row.append(cell);
    }
    byId("city-market-data").append(row);
  }
}

function getHistoryMarket(cityName) {
  return [...(snapshot?.markets || []), ...(snapshot?.stale_markets || [])].find(
    (market) => sameCityName(market.city_name, cityName),
  );
}

function clearCityHistory(message) {
  byId("city-history-status").textContent = message;
  byId("city-history-chart").replaceChildren();
  byId("city-history-commodity").replaceChildren();
}

function loadCityHistoryCommodities(history) {
  const select = byId("city-history-commodity");
  const previous = select.value;
  const commodities = [
    ...new Set(
      (history.observations || []).flatMap((observation) =>
        Object.keys(observation.commodities || {}),
      ),
    ),
  ].sort((first, second) => first.localeCompare(second));
  select.replaceChildren();
  for (const commodity of commodities) {
    const option = document.createElement("option");
    option.value = commodity;
    option.textContent = commodity;
    select.append(option);
  }
  if (commodities.includes(previous)) select.value = previous;
  else if (commodities.length) select.value = commodities[0];
}

function renderCityHistory() {
  const historyMarket = getHistoryMarket(selectedCity);
  const history = historyMarket?.history_key
    ? marketHistoryCache.get(historyMarket.history_key)
    : null;
  const chart = byId("city-history-chart");
  chart.replaceChildren();
  if (!history) return;

  const commodity = byId("city-history-commodity").value;
  const metric = byId("city-history-metric").value;
  const metricLabels = {
    stock_mt: "Stock (MT)",
    sellable_mt: "Available to sell (MT)",
    sell_price: "City sells (CR/MT)",
    buy_price: "City buys (CR/MT)",
  };
  const observations = (history.observations || [])
    .map((observation) => {
      const item = observation.commodities?.[commodity];
      if (!item) return null;
      const value =
        metric === "sellable_mt"
          ? numeric(item.stock_mt) === null || numeric(item.reserve_mt) === null
            ? null
            : Math.max(0, item.stock_mt - item.reserve_mt)
          : numeric(item[metric]);
      return value === null
        ? null
        : { timestamp: observation.fetched_at, value };
    })
    .filter(Boolean);
  if (!observations.length) {
    byId("city-history-status").textContent =
      `No ${metricLabels[metric].toLowerCase()} observations for ${commodity}.`;
    return;
  }

  const width = 640;
  const height = 190;
  const padding = { top: 16, right: 18, bottom: 30, left: 18 };
  const values = observations.map((point) => point.value);
  const minimum = Math.min(...values);
  const maximum = Math.max(...values);
  const plotWidth = width - padding.left - padding.right;
  const plotHeight = height - padding.top - padding.bottom;
  const points = observations.map((point, index) => {
    const x =
      padding.left +
      (observations.length === 1 ? plotWidth / 2 : (index / (observations.length - 1)) * plotWidth);
    const y =
      padding.top +
      plotHeight -
      (maximum === minimum ? plotHeight / 2 : ((point.value - minimum) / (maximum - minimum)) * plotHeight);
    return { ...point, x, y };
  });
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("role", "img");
  const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
  title.textContent = `${selectedCity} ${commodity} ${metricLabels[metric]} history`;
  svg.append(title);
  const axis = document.createElementNS("http://www.w3.org/2000/svg", "line");
  axis.setAttribute("class", "chart-axis");
  axis.setAttribute("x1", String(padding.left));
  axis.setAttribute("x2", String(width - padding.right));
  axis.setAttribute("y1", String(height - padding.bottom));
  axis.setAttribute("y2", String(height - padding.bottom));
  svg.append(axis);
  const line = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
  line.setAttribute("class", "chart-line");
  line.setAttribute("points", points.map((point) => `${point.x},${point.y}`).join(" "));
  svg.append(line);
  const latest = points[points.length - 1];
  const marker = document.createElementNS("http://www.w3.org/2000/svg", "circle");
  marker.setAttribute("class", "chart-point");
  marker.setAttribute("cx", String(latest.x));
  marker.setAttribute("cy", String(latest.y));
  marker.setAttribute("r", "5");
  svg.append(marker);
  for (const [point, anchor] of [
    [points[0], "start"],
    [latest, "end"],
  ]) {
    const label = document.createElementNS("http://www.w3.org/2000/svg", "text");
    label.setAttribute("class", "chart-label");
    label.setAttribute("text-anchor", anchor);
    label.setAttribute(
      "x",
      String(anchor === "start" ? padding.left : width - padding.right),
    );
    label.setAttribute("y", String(height - 7));
    label.textContent = new Date(point.timestamp).toLocaleString();
    svg.append(label);
  }
  chart.append(svg);

  const first = points[0];
  const change = latest.value - first.value;
  const percentChange =
    first.value === 0 ? null : (change / Math.abs(first.value)) * 100;
  const changeText =
    percentChange === null
      ? `${fmt(change, 2)} from first observation`
      : `${change >= 0 ? "+" : ""}${fmt(change, 2)} (${percentChange >= 0 ? "+" : ""}${fmt(percentChange, 1)}%)`;
  byId("city-history-status").textContent =
    `${points.length} live observations · ${metricLabels[metric]}: ${fmt(latest.value, 2)} latest · ` +
    `${changeText} since ${new Date(first.timestamp).toLocaleString()}.`;
}

async function loadCityHistory(cityName) {
  const historyMarket = getHistoryMarket(cityName);
  if (!historyMarket?.history_key) {
    clearCityHistory("No live-market history is available for this city yet.");
    return;
  }
  const historyKey = historyMarket.history_key;
  if (!marketHistoryCache.has(historyKey)) {
    byId("city-history-status").textContent = "Loading published market history…";
    try {
      const response = await fetch(
        `./data/market-history/${encodeURIComponent(historyKey)}.json`,
        { cache: "no-store" },
      );
      if (response.status === 404) {
        if (selectedCity === cityName) {
          clearCityHistory("No history file yet; observations begin with the next published refresh.");
        }
        return;
      }
      if (!response.ok) {
        throw new Error(`History request failed (${response.status}).`);
      }
      const history = await response.json();
      if (
        !sameCityName(history.city_name, cityName) ||
        !Array.isArray(history.observations)
      ) {
        throw new Error("Published history has an invalid city or observation list.");
      }
      marketHistoryCache.set(historyKey, history);
    } catch (error) {
      if (selectedCity === cityName) {
        clearCityHistory(`Could not load market history: ${error.message}`);
      }
      return;
    }
  }
  if (selectedCity !== cityName) return;
  loadCityHistoryCommodities(marketHistoryCache.get(historyKey));
  renderCityHistory();
}

function showCityDetails(cityName) {
  selectedCity = cityName;
  const panel = byId("city-details");
  panel.hidden = false;
  byId("city-details-title").textContent = cityName;
  const liveMarkets = (snapshot?.markets || []).filter((market) =>
    sameCityName(market.city_name, cityName),
  );
  const staleMarkets = (snapshot?.stale_markets || []).filter((market) =>
    sameCityName(market.city_name, cityName),
  );
  const imageSnapshot = findImageSnapshot(cityName);
  const body = byId("city-market-data");
  body.replaceChildren();

  if (liveMarkets.length) {
    renderCitySourceRows(
      liveMarkets[0].source === "Deois" ? "Live Deois market" : "Live Portal market",
      liveMarkets,
      [],
    );
  } else if (staleMarkets.length) {
    renderCitySourceRows("Stale Portal data", staleMarkets, []);
  }
  if (imageSnapshot) {
    renderCitySourceRows("Screenshot OCR", [], imageSnapshot.commodities || []);
  }
  if (!liveMarkets.length && !staleMarkets.length && !imageSnapshot) {
    appendEmptyRow(body, 12, "No live market, stale market, or screenshot OCR data is available for this city.");
  }

  const dataStatus = liveMarkets.length
    ? `Live market data refreshed ${snapshot.generated_at || "at the latest snapshot"}.`
    : staleMarkets.length
      ? "No current market response; showing the last captured market values as stale."
      : "No live or cached market data is available.";
  const ocrStatus = imageSnapshot
    ? ` Screenshot OCR processed ${imageSnapshot.processed_at || imageSnapshot.refreshed_at || "at the latest snapshot"}; image capture time is unknown, so its balance may be stale.`
    : " No screenshot OCR snapshot is available.";
  byId("city-details-status").textContent = dataStatus + ocrStatus;

  const totals = imageSnapshot?.totals;
  const portalCredits = numeric(findMarket(cityName)?.credit_balance);
  const stalePortalCredits =
    findSettlement(cityName)?.status === "stale"
      ? numeric(findSettlement(cityName)?.credit_balance)
      : null;
  const screenshotCredits = numeric(totals?.cr_balance);
  const creditDetails = [];
  if (portalCredits !== null) {
    creditDetails.push(`Current Portal balance: ${fmt(portalCredits)} CR`);
  } else if (stalePortalCredits !== null) {
    creditDetails.push(`Last known Portal balance: ${fmt(stalePortalCredits)} CR (stale)`);
  }
  if (screenshotCredits !== null) {
    creditDetails.push(`Screenshot balance: ${fmt(screenshotCredits)} CR (capture time unknown)`);
  }
  byId("city-market-balance").textContent = creditDetails.length
    ? creditDetails.join(" · ")
    : "Available credits: unknown from captured sources.";
  byId("city-snapshot-totals").textContent = totals
    ? `Screenshot totals: ${formatCityValue(totals.mt_occupied, " MT")} occupied · ${formatCityValue(totals.mt_available, " MT")} available · ${formatCityValue(totals.mt_free, " MT")} free.`
    : imageSnapshot
      ? "Screenshot footer totals were not recognized."
      : "";
  clearCityHistory("Loading published market history…");
  void loadCityHistory(cityName);
  panel.scrollIntoView({ behavior: "smooth", block: "start" });
}

function render() {
  if (!snapshot) return;
  renderTopDeals();
  renderRoute();
  renderPassengerRoute();
  renderPassengerDeals();
  renderSettlements();
}

function renderDataHealth() {
  const settlements = getSettlements();
  const staleCount = (snapshot?.stale_markets || []).length;
  const unavailableCount = settlements.filter(
    (item) => item.status === "unavailable",
  ).length;
  const unknownCreditCount = settlements.filter(
    (item) => getAvailableCredits(item.settlement).balance === null,
  ).length;
  byId("data-health").textContent =
    `${(snapshot?.markets || []).length} live markets · ${staleCount} stale · ` +
    `${unavailableCount} without readable market data · ` +
    `${unknownCreditCount} balances unknown. Screenshot capture times are unavailable.`;
}

async function initialize() {
  readOverrides();
  readPlannerSettings();
  try {
    const response = await fetch("./data/market-data.json", { cache: "no-store" });
    if (!response.ok) throw new Error(`Snapshot request failed (${response.status}).`);
    snapshot = await response.json();
    loadSelectors();
    renderDataHealth();
    render();
    const generated = snapshot.generated_at || "unknown time";
    setStatus(
      settingsWarning || `Snapshot refreshed ${generated}`,
      settingsWarning ? "error" : "ready",
    );
  } catch (error) {
    setStatus(`Could not load market snapshot: ${error.message}`, "error");
    byId("market-count").textContent = "No markets loaded";
    byId("data-health").textContent = "Published snapshot is unavailable.";
    byId("top-deals").replaceChildren();
    byId("settlements").replaceChildren();
    appendEmptyRow(byId("top-deals"), 14, "Refresh the CSV catalog and publish docs/data/market-data.json.");
    appendEmptyRow(byId("settlements"), 5, "Refresh the CSV catalog and publish docs/data/market-data.json.");
  }
}

byId("ship").addEventListener("change", () => {
  const ship = currentShip();
  if (ship) {
    byId("containers").value = ship.max_containers;
    byId("cargo-load").value = "";
  }
  updateCargoCapacity();
  loadPerformanceFields();
  render();
});
byId("containers").addEventListener("input", () => {
  byId("cargo-load").value = "";
  updateCargoCapacity();
  render();
});
byId("ship-rented").addEventListener("change", () => {
  updateRentalControls();
  savePlannerSettings();
  render();
});
byId("containers-rented").addEventListener("change", () => {
  updateRentalControls();
  savePlannerSettings();
  render();
});
[
  "origin",
  "destination",
  "cargo-load",
  "investment-amount",
  "trip-time",
  "route-distance",
].forEach((id) => byId(id).addEventListener("input", render));
[
  "passenger-origin",
  "passenger-destination",
  "passenger-limit",
  "passenger-load-mt",
  "passenger-fee",
  "passenger-tax",
  "passenger-other-cost",
].forEach((id) =>
  byId(id).addEventListener(
    id === "passenger-origin" || id === "passenger-destination"
      ? "change"
      : "input",
    render,
  ),
);
byId("city-history-commodity").addEventListener("change", renderCityHistory);
byId("city-history-metric").addEventListener("change", renderCityHistory);
["cruise-speed", "fuel-empty", "fuel-per-mt", "fuel-price", "ship-rent-rate", "container-rent-rate"].forEach((id) =>
  byId(id).addEventListener("input", render),
);
byId("save-settings").addEventListener("click", savePerformanceFields);
byId("download-settings").addEventListener("click", downloadPerformanceCsv);
byId("close-city-details").addEventListener("click", () => {
  selectedCity = "";
  byId("city-details").hidden = true;
});

initialize();
