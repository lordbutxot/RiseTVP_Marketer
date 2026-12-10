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

function renderCitySourceRows(sourceLabel, marketRows, snapshotRows) {
  const values = new Map();
  for (const market of marketRows) {
    for (const item of market.commodities || []) values.set(item.commodity, item);
  }
  for (const item of snapshotRows || []) values.set(item.commodity, item);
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
    appendEmptyRow(body, 10, "No live market, stale market, or screenshot OCR data is available for this city.");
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
  panel.scrollIntoView({ behavior: "smooth", block: "start" });
}

function render() {
  if (!snapshot) return;
  renderTopDeals();
  renderRoute();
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
