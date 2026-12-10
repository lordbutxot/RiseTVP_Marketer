"use strict";

const SETTINGS_KEY = "rtvp-ship-performance-v1";
const PLANNER_SETTINGS_KEY = "rtvp-planner-settings-v1";
const PANEL_STATE_KEY = "rtvp-panel-state-v1";
const BUILD_PROFILES_KEY = "rtvp-ship-build-profiles-v1";
const MISSION_PRESETS_KEY = "rtvp-mission-presets-v1";
const GAME_DAY_MINUTES = 14 * 60;
const ARJ_PASSENGER_LIMIT = 20;
const SPECIAL_ARJ_TYPES = [
  {
    key: "topLoading",
    id: "top-loading-containers",
    missionMode: "max-top",
    label: "Top-loading",
    unit: "MT",
    detail: "24 MT each; Rare/Precious, Natural Materials, or Fuel Ore only.",
  },
  {
    key: "auxiliaryFuel",
    id: "auxiliary-fuel-containers",
    missionMode: "max-fuel",
    label: "Auxiliary Fuel",
    capacity: 17000,
    unit: "kg",
    detail: "Approximately 17,000 kg of refined Iagreous fuel each.",
  },
  {
    key: "munitions",
    id: "munitions-containers",
    missionMode: "max-munitions",
    label: "Munitions",
    capacity: 8,
    unit: "Longarm missiles",
    detail: "Up to 8 Longarm missiles each.",
  },
];
const VIENEO_RADIUS_KM = 2939.6;
const KM_PER_ANGULAR_DEGREE = (Math.PI * VIENEO_RADIUS_KM) / 180;
const PERFORMANCE_COLUMNS = [
  "ship",
  "base_cargo_mt",
  "max_containers",
  "container_mt",
  "passenger_capacity",
  "max_passenger_containers",
  "passenger_container_capacity",
  "passenger_container_rental_cost_per_day",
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
  "w6_bay0_layout",
];
let snapshot = null;
let performanceOverrides = {};
let buildProfiles = [];
let missionPresets = [];
let activeBuildProfileId = "";
let missionProposal = null;
let settingsWarning = "";
let plannerSettings = {
  shipRented: false,
  containersRented: false,
  passengerContainersRented: false,
  fuelPricePerUnit: null,
  activeBuildProfileId: "",
  w6Bay0Layout: "cargo",
};
let selectedCity = "";
let selectedTradeCommodity = "";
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

function readPanelStates() {
  let states = {};
  try {
    const stored = localStorage.getItem(PANEL_STATE_KEY);
    if (stored) {
      const parsed = JSON.parse(stored);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new TypeError("Saved panel state must be an object.");
      }
      states = parsed;
    }
  } catch {
    settingsWarning =
      settingsWarning || "Panel preferences could not be loaded; default panels are shown.";
  }

  for (const panel of document.querySelectorAll(".collapsible-panel[data-panel]")) {
    const savedState = states[panel.dataset.panel];
    if (typeof savedState === "boolean") panel.open = savedState;
    panel.addEventListener("toggle", savePanelStates);
  }
}

function savePanelStates() {
  const states = {};
  for (const panel of document.querySelectorAll(".collapsible-panel[data-panel]")) {
    states[panel.dataset.panel] = panel.open;
  }
  try {
    localStorage.setItem(PANEL_STATE_KEY, JSON.stringify(states));
  } catch {
    setStatus("Panel preferences could not be saved in this browser.", "error");
  }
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

function readBuildProfiles() {
  try {
    const stored = localStorage.getItem(BUILD_PROFILES_KEY);
    if (!stored) return;
    const parsed = JSON.parse(stored);
    if (!Array.isArray(parsed)) {
      throw new TypeError("Saved build profiles must be a list.");
    }
    buildProfiles = parsed.filter(
      (profile) =>
        profile &&
        typeof profile.id === "string" &&
        typeof profile.name === "string" &&
        typeof profile.ship === "string" &&
        profile.values &&
        typeof profile.values === "object" &&
        !Array.isArray(profile.values),
    );
    if (buildProfiles.length !== parsed.length) {
      settingsWarning =
        "Some saved build profiles were invalid and were not loaded.";
    }
  } catch {
    buildProfiles = [];
    settingsWarning = "Saved build profiles could not be loaded.";
  }
}

function readMissionPresets() {
  try {
    const stored = localStorage.getItem(MISSION_PRESETS_KEY);
    if (!stored) return;
    const parsed = JSON.parse(stored);
    if (!Array.isArray(parsed)) {
      throw new TypeError("Saved mission presets must be a list.");
    }
    missionPresets = parsed.filter(
      (preset) =>
        preset &&
        typeof preset.id === "string" &&
        typeof preset.name === "string" &&
        typeof preset.ship === "string" &&
        preset.allocation &&
        typeof preset.allocation === "object" &&
        !Array.isArray(preset.allocation),
    );
    for (const preset of missionPresets) {
      const special = { ...preset.allocation.special };
      const legacyAftCount = Math.max(
        0,
        Math.floor(numeric(special.aftLoading) ?? 0),
      );
      if (legacyAftCount > 0) {
        preset.allocation.cargo =
          Math.max(0, Math.floor(numeric(preset.allocation.cargo) ?? 0)) +
          legacyAftCount;
      }
      delete special.aftLoading;
      preset.allocation.special = special;
    }
    if (missionPresets.length !== parsed.length) {
      settingsWarning =
        "Some saved mission presets were invalid and were not loaded.";
    }
  } catch {
    missionPresets = [];
    settingsWarning = "Saved mission presets could not be loaded.";
  }
}

function saveBuildProfiles() {
  localStorage.setItem(BUILD_PROFILES_KEY, JSON.stringify(buildProfiles));
}

function saveMissionPresets() {
  localStorage.setItem(MISSION_PRESETS_KEY, JSON.stringify(missionPresets));
}

function getActiveBuildProfile() {
  return buildProfiles.find((profile) => profile.id === activeBuildProfileId) || null;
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
          passengerContainersRented: parsed.passengerContainersRented === true,
          fuelPricePerUnit:
            numeric(parsed.fuelPricePerUnit) !== null &&
            numeric(parsed.fuelPricePerUnit) >= 0
              ? numeric(parsed.fuelPricePerUnit)
              : null,
          activeBuildProfileId:
            typeof parsed.activeBuildProfileId === "string"
              ? parsed.activeBuildProfileId
              : "",
          w6Bay0Layout:
            parsed.w6Bay0Layout === "passenger" ? "passenger" : "cargo",
        };
        activeBuildProfileId = plannerSettings.activeBuildProfileId;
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
  plannerSettings.passengerContainersRented =
    byId("passenger-containers-rented").checked;
  plannerSettings.fuelPricePerUnit = fuelPrice === "" ? null : Number(fuelPrice);
  plannerSettings.w6Bay0Layout = w6Bay0Layout || plannerSettings.w6Bay0Layout;
  plannerSettings.activeBuildProfileId = activeBuildProfileId;
  plannerSettings.w6Bay0Layout = byId("w6-bay0-layout").value;
  try {
    localStorage.setItem(PLANNER_SETTINGS_KEY, JSON.stringify(plannerSettings));
  } catch (error) {
    setStatus("Could not save ownership settings in this browser.", "error");
  }
}

function currentShips() {
  const activeProfile = getActiveBuildProfile();
  return (snapshot?.ship_performance || []).map((ship) => ({
    ...ship,
    ...(performanceOverrides[ship.ship] || {}),
    ...(activeProfile?.ship === ship.ship ? activeProfile.values : {}),
  }));
}

function currentShip() {
  return currentShips().find((item) => item.ship === byId("ship").value) || null;
}

function getArjType(name) {
  return snapshot?.arj_container_types?.find((type) => type.name === name) || null;
}

function getArjTypeCapacity(name, commodity) {
  const type = getArjType(name);
  const capacity = numeric(type?.trade_capacity_mt);
  if (capacity === null || capacity <= 0) return 0;
  if (commodity !== undefined) {
    if (
      type.allowed_commodities?.length &&
      !type.allowed_commodities.includes(commodity)
    ) {
      return 0;
    }
    if (type.excluded_commodities?.includes(commodity)) return 0;
  }
  return capacity;
}

function getCargoArjCapacity(name, ship, commodity) {
  const sourceCapacity = getArjTypeCapacity(name, commodity);
  if (sourceCapacity <= 0) return 0;
  if (name !== "Aft-loading") return sourceCapacity;
  return numeric(ship?.container_mt) ?? sourceCapacity;
}

function getSpecialArjCapacity(type, ship = currentShip()) {
  return type.key === "topLoading"
    ? getCargoArjCapacity("Top-loading", ship)
    : type.capacity;
}

function getSpecialArjDetail(type) {
  return getArjType(type.label)?.detail || type.detail;
}

function getW6Bay0Layout(ship = currentShip()) {
  if (ship?.ship !== "W-6 Manx") return null;
  return byId("w6-bay0-layout").value === "passenger" ? "passenger" : "cargo";
}

function getBaseCargoCapacity(ship = currentShip()) {
  if (!ship) return null;
  if (ship.ship === "W-6 Manx" && getW6Bay0Layout(ship) === "passenger") {
    return 0;
  }
  return numeric(ship.base_cargo_mt);
}

function getInternalPassengerCapacity(ship = currentShip()) {
  if (!ship) return null;
  if (ship.ship === "W-6 Manx" && getW6Bay0Layout(ship) === "cargo") {
    return null;
  }
  return numeric(ship.passenger_capacity);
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

function updateBuildProfileOptions() {
  const select = byId("build-profile");
  select.replaceChildren(new Option("Standard ship profile", ""));
  for (const profile of buildProfiles) {
    const option = new Option(`${profile.name} (${profile.ship})`, profile.id);
    select.append(option);
  }
  if (!buildProfiles.some((profile) => profile.id === activeBuildProfileId)) {
    activeBuildProfileId = "";
  }
  select.value = activeBuildProfileId;
  byId("build-profile-name").value = getActiveBuildProfile()?.name || "";
}

function updateMissionPresetOptions() {
  const select = byId("saved-mission-preset");
  select.replaceChildren(new Option("Choose a saved mission", ""));
  byId("mission-preset-name").value = "";
  const ship = currentShip();
  for (const preset of missionPresets
    .filter(
      (item) =>
        item.ship === ship?.ship &&
        (item.buildProfileId || "") === activeBuildProfileId,
    )
    .sort((first, second) => first.name.localeCompare(second.name))) {
    select.append(new Option(preset.name, preset.id));
  }
}

function saveBuildProfile() {
  const name = byId("build-profile-name").value.trim();
  const ship = currentShip();
  if (!ship) {
    setStatus("Choose a ship before saving a build profile.", "error");
    return;
  }
  if (!name) {
    setStatus("Enter a name for this build profile.", "error");
    return;
  }
  const captured = savePerformanceFields({ captureOnly: true });
  if (!captured) return;

  const existingProfile = getActiveBuildProfile();
  const duplicate = buildProfiles.find(
    (profile) =>
      profile.id !== existingProfile?.id &&
      profile.ship === ship.ship &&
      profile.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
  );
  if (duplicate) {
    setStatus(`A build profile named "${name}" already exists for ${ship.ship}.`, "error");
    return;
  }

  const profile = existingProfile || {
    id: `build-${Date.now()}`,
    name,
    ship: ship.ship,
    values: {},
  };
  profile.name = name;
  profile.values = captured.fields;
  if (!existingProfile) buildProfiles.push(profile);
  activeBuildProfileId = profile.id;
  try {
    saveBuildProfiles();
    savePlannerSettings();
    updateBuildProfileOptions();
    loadPerformanceFields();
    updateCargoCapacity();
    updatePassengerContainerControls();
    updateFleetConfigSummary();
    updateMissionPresetOptions();
    invalidateMissionProposal();
    render();
    setStatus(`Saved build profile "${name}".`, "ready");
  } catch {
    setStatus("Could not save this build profile in browser storage.", "error");
  }
}

function useStandardBuildProfile() {
  activeBuildProfileId = "";
  updateBuildProfileOptions();
  loadPerformanceFields();
  updateCargoCapacity();
  updatePassengerContainerControls();
  updateFleetConfigSummary();
  updateMissionPresetOptions();
  savePlannerSettings();
  render();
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

  const anyDestinationOption = document.createElement("option");
  anyDestinationOption.value = "";
  anyDestinationOption.textContent = "Any destination";
  destinationSelect.append(anyDestinationOption);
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
    `Ticketing data ${snapshot.passenger_demand_fetched_at || snapshot.generated_at || "time unknown"}`;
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
  setOptions(byId("destination"), locations, "Any destination");
  setOptions(byId("ship"), currentShips().map((item) => item.ship), "Choose ship");
  updateBuildProfileOptions();

  if (locations.length) {
    byId("origin").value = locations[0];
    byId("destination").value = locations[1] || "";
  }
  if (currentShips().length) {
    const activeProfile = getActiveBuildProfile();
    const profileShipExists = currentShips().some(
      (item) => item.ship === activeProfile?.ship,
    );
    if (activeProfile && !profileShipExists) {
      activeBuildProfileId = "";
      updateBuildProfileOptions();
    }
    byId("ship").value =
      getActiveBuildProfile()?.ship || currentShips()[0].ship;
    const ship = currentShip();
    byId("containers").max = ship.max_containers;
    byId("containers").value = ship.max_containers;
    loadPerformanceFields();
    updateCargoCapacity();
  }
  byId("ship-rented").checked = plannerSettings.shipRented;
  byId("containers-rented").checked = plannerSettings.containersRented;
  byId("passenger-containers-rented").checked =
    plannerSettings.passengerContainersRented;
  byId("fuel-price").value = plannerSettings.fuelPricePerUnit ?? "";
  updateRentalControls();
  updateFleetConfigSummary();
  updateMissionPresetOptions();
  updateQuickMissionFields();
  byId("market-count").textContent =
    `${(snapshot?.markets || []).length} live markets · ${locations.length} city boundaries`;
  loadPassengerSelectors();
}

function renderArjContainerTypes() {
  const list = byId("arj-container-types");
  list.replaceChildren();
  for (const type of snapshot?.arj_container_types || []) {
    const item = document.createElement("article");
    item.className = "arj-type";
    const heading = document.createElement("strong");
    heading.textContent = type.name;
    const capacity = document.createElement("span");
    capacity.textContent = type.capacity;
    const detail = document.createElement("p");
    detail.textContent = type.detail;
    item.append(heading, capacity, detail);
    list.append(item);
  }
}

function renderMarketTendencies(trends, status) {
  const list = byId("market-tendencies-list");
  list.replaceChildren();
  byId("market-tendencies-status").textContent = status;
  for (const trend of trends) {
    const item = document.createElement("article");
    item.className = "market-tendency";
    const name = document.createElement("strong");
    name.textContent = trend.commodity;
    const change = document.createElement("span");
    change.className = trend.changePercent >= 0 ? "trend-up" : "trend-down";
    const sign = trend.changePercent > 0 ? "+" : "";
    change.textContent = `${sign}${fmt(trend.changePercent, 1)}% average price`;
    const sample = document.createElement("small");
    sample.textContent =
      `${fmt(trend.marketCount)} market${trend.marketCount === 1 ? "" : "s"}`;
    item.append(name, change, sample);
    list.append(item);
  }
}

async function loadMarketTendencies() {
  const historyMarkets = [
    ...new Map(
      (snapshot?.markets || [])
        .filter((market) => market.history_key)
        .map((market) => [market.history_key, market]),
    ).values(),
  ];
  if (!historyMarkets.length) {
    renderMarketTendencies(
      [],
      "Saved price trends will appear after the collector has stored observations.",
    );
    return;
  }

  const histories = await Promise.all(
    historyMarkets.map(async (market) => {
      try {
        const response = await fetch(
          `./data/market-history/${encodeURIComponent(market.history_key)}.json`,
          { cache: "no-store" },
        );
        if (response.status === 404) return { missing: true };
        if (!response.ok) {
          throw new Error(`History request failed (${response.status}).`);
        }
        const history = await response.json();
        if (
          !sameCityName(history.city_name, market.city_name) ||
          !Array.isArray(history.observations)
        ) {
          throw new Error("Published history has an invalid observation list.");
        }
        marketHistoryCache.set(market.history_key, history);
        return { history };
      } catch {
        return { failed: true };
      }
    }),
  );
  const changesByCommodity = new Map();
  let comparedMarkets = 0;
  for (const result of histories) {
    if (!result.history) continue;
    const observations = result.history.observations;
    if (observations.length < 2) continue;
    const previous = observations[observations.length - 2];
    const latest = observations[observations.length - 1];
    let marketCompared = false;
    for (const [commodity, latestValues] of Object.entries(
      latest.commodities || {},
    )) {
      const previousValues = previous.commodities?.[commodity];
      if (!previousValues) continue;
      const marketChanges = [];
      for (const field of ["sell_price", "buy_price"]) {
        const before = numeric(previousValues[field]);
        const after = numeric(latestValues?.[field]);
        if (before === null || before <= 0 || after === null || after < 0) {
          continue;
        }
        marketChanges.push(((after - before) / before) * 100);
      }
      if (marketChanges.length) {
        const commodityChanges = changesByCommodity.get(commodity) || [];
        commodityChanges.push(
          marketChanges.reduce((total, change) => total + change, 0) /
            marketChanges.length,
        );
        changesByCommodity.set(commodity, commodityChanges);
        marketCompared = true;
      }
    }
    if (marketCompared) comparedMarkets += 1;
  }

  const trends = [...changesByCommodity.entries()]
    .map(([commodity, changes]) => ({
      commodity,
      changePercent:
        changes.reduce((total, change) => total + change, 0) / changes.length,
      marketCount: changes.length,
    }))
    .sort(
      (first, second) =>
        Math.abs(second.changePercent) - Math.abs(first.changePercent),
    )
    .slice(0, 5);
  const failedCount = histories.filter((result) => result.failed).length;
  const status = trends.length
    ? `Average price change between the latest two saved observations · ${fmt(comparedMarkets)} markets` +
      (failedCount ? ` · ${fmt(failedCount)} histories unavailable` : "")
    : failedCount
      ? `Saved price trends are unavailable for ${fmt(failedCount)} market histories.`
      : "Price trends appear after at least two hourly saved observations per market.";
  renderMarketTendencies(trends, status);
}

function getContainerLimit(ship = currentShip()) {
  const limit = numeric(ship?.max_containers);
  return limit === null ? null : Math.max(0, Math.floor(limit));
}

function getSpecialArjCounts() {
  return Object.fromEntries(
    SPECIAL_ARJ_TYPES.map((type) => [
      type.key,
      Math.max(0, Math.floor(numeric(byId(type.id).value) ?? 0)),
    ]),
  );
}

function getCargoArjCount() {
  const allocation = updateContainerAllocation();
  return allocation.cargo + (allocation.special.topLoading || 0);
}

function updateContainerAllocation(priority) {
  const ship = currentShip();
  const totalSlots = getContainerLimit(ship);
  const cargoInput = byId("containers");
  const passengerInput = byId("passenger-containers");
  const cargoRequested = Math.max(0, Math.floor(numeric(cargoInput.value) ?? 0));
  const passengerRequested = Math.max(
    0,
    Math.floor(numeric(passengerInput.value) ?? 0),
  );
  const specialRequested = getSpecialArjCounts();
  const configuredPassengerLimit = numeric(ship?.max_passenger_containers);

  if (totalSlots === null) {
    cargoInput.removeAttribute("max");
    passengerInput.removeAttribute("max");
    for (const type of SPECIAL_ARJ_TYPES) {
      byId(type.id).removeAttribute("max");
    }
    return {
      cargo: cargoRequested,
      passenger: passengerRequested,
      special: specialRequested,
      total: null,
    };
  }

  const passengerLimit =
    configuredPassengerLimit === null
      ? totalSlots
      : Math.min(totalSlots, Math.max(0, Math.floor(configuredPassengerLimit)));
  const requested = {
    cargo: cargoRequested,
    passenger: passengerRequested,
    ...specialRequested,
  };
  const keys = Object.keys(requested);
  const priorityKey =
    priority === "passenger" || priority === "cargo"
      ? priority
      : SPECIAL_ARJ_TYPES.find(
            (type) => type.key === priority || type.id === priority,
          )?.key || "cargo";
  const allocation = {};
  const order = [priorityKey, ...keys.filter((key) => key !== priorityKey)];
  let remaining = totalSlots;
  for (const key of order) {
    const limit = key === "passenger" ? passengerLimit : totalSlots;
    allocation[key] = Math.min(requested[key], remaining, limit);
    remaining -= allocation[key];
  }

  const usedExcept = (excludedKey) =>
    keys.reduce(
      (total, key) => total + (key === excludedKey ? 0 : allocation[key]),
      0,
    );
  cargoInput.max = String(Math.max(0, totalSlots - usedExcept("cargo")));
  passengerInput.max = String(
    Math.min(passengerLimit, Math.max(0, totalSlots - usedExcept("passenger"))),
  );
  cargoInput.value = String(allocation.cargo);
  passengerInput.value = String(allocation.passenger);
  for (const type of SPECIAL_ARJ_TYPES) {
    const input = byId(type.id);
    input.max = String(Math.max(0, totalSlots - usedExcept(type.key)));
    input.value = String(allocation[type.key]);
  }
  return {
    cargo: allocation.cargo,
    passenger: allocation.passenger,
    special: Object.fromEntries(
      SPECIAL_ARJ_TYPES.map((type) => [type.key, allocation[type.key]]),
    ),
    total: totalSlots,
  };
}

function updateCargoCapacity(priority = "cargo") {
  const ship = currentShip();
  if (!ship) return;
  updateContainerAllocation(priority);
  const capacity = getCapacity(ship);
  byId("cargo-load").max = String(capacity);
  const currentLoad = numeric(byId("cargo-load").value);
  byId("cargo-load").value = String(
    currentLoad === null ? capacity : Math.min(Math.max(currentLoad, 0), capacity),
  );
  byId("cargo-capacity").textContent =
    `Maximum compatible capacity: ${fmt(capacity)} MT; each route applies commodity limits.`;
  updateRentalControls();
}

function loadPerformanceFields() {
  const ship = currentShip();
  if (!ship) return;
  const isW6 = ship.ship === "W-6 Manx";
  const savedBayLayout =
    ship.w6_bay0_layout === "passenger" || ship.w6_bay0_layout === "cargo"
      ? ship.w6_bay0_layout
      : plannerSettings.w6Bay0Layout;
  byId("w6-bay0-layout").value = savedBayLayout === "passenger" ? "passenger" : "cargo";
  byId("w6-bay0-layout-field").hidden = !isW6;
  byId("base-cargo-mt").disabled = isW6;
  byId("passenger-capacity").disabled = isW6;
  const legacyAngularSpeed = numeric(ship.cruise_speed_units_per_min);
  const cruiseSpeedKm = numeric(ship.cruise_speed_km_per_min);
  byId("base-cargo-mt").value = getBaseCargoCapacity(ship) ?? "";
  byId("max-containers").value = ship.max_containers ?? "";
  byId("container-mt").value = ship.container_mt ?? "";
  byId("cruise-speed").value =
    cruiseSpeedKm ??
    (legacyAngularSpeed === null ? "" : legacyAngularSpeed * KM_PER_ANGULAR_DEGREE);
  byId("fuel-empty").value = ship.fuel_burn_empty_per_min ?? "";
  byId("fuel-per-mt").value = ship.fuel_burn_per_mt_per_min ?? "";
  byId("ship-rent-rate").value = ship.rental_cost_per_day ?? "";
  byId("container-rent-rate").value = ship.container_rental_cost_per_day ?? "";
  byId("passenger-capacity").value = getInternalPassengerCapacity(ship) ?? "";
  byId("passenger-container-slots").value =
    ship.max_passenger_containers ?? "";
  byId("passenger-container-capacity").value =
    ship.passenger_container_capacity ?? "";
  byId("passenger-container-rent-rate").value =
    ship.passenger_container_rental_cost_per_day ?? "";
  const source = byId("ship-source");
  source.replaceChildren();
  const isSet = (value) => value !== "" && value !== null && value !== undefined;
  const internalPassengerStat = isW6
    ? getW6Bay0Layout(ship) === "cargo"
      ? "Internal passenger seats: - (Bay 0 fitted for 7 MT cargo)"
      : "6 internal passenger seats (Bay 0; cargo stowage not fitted)"
    : `Internal passenger seats: ${numeric(ship.passenger_capacity) === null ? "-" : fmt(numeric(ship.passenger_capacity))}`;
  const stats = [
    isSet(ship.wiki_cargo_bays) ? `${ship.wiki_cargo_bays} cargo bays` : "",
    isSet(ship.wiki_avionics_bays) ? `${ship.wiki_avionics_bays} avionics bays` : "",
    ship.wiki_internal_stowage ? `${ship.wiki_internal_stowage} internal stowage` : "",
    internalPassengerStat,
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
  updatePassengerContainerControls();
  updateRentalControls();
}

function updateRentalControls() {
  byId("ship-rental-rate-field").hidden = !byId("ship-rented").checked;
  byId("container-rental-rate-field").hidden =
    !byId("containers-rented").checked || getCargoArjCount() === 0;
  byId("passenger-container-rental-rate-field").hidden =
    !byId("passenger-containers-rented").checked;
}

function updateFleetConfigSummary() {
  const ship = currentShip();
  const containerCount = Math.max(
    0,
    Math.floor(numeric(byId("containers").value) ?? 0),
  );
  const passengerContainerCount = Math.max(
    0,
    Math.floor(numeric(byId("passenger-containers").value) ?? 0),
  );
  const specialCounts = getSpecialArjCounts();
  const specialContainerCount = Object.values(specialCounts).reduce(
    (total, count) => total + count,
    0,
  );
  const totalSlots = getContainerLimit(ship);
  const usedSlots =
    containerCount + passengerContainerCount + specialContainerCount;
  const allocationDescription = [
    `${fmt(containerCount)} aft-loading`,
    `${fmt(passengerContainerCount)} passenger`,
    ...SPECIAL_ARJ_TYPES
      .filter((type) => specialCounts[type.key] > 0)
      .map((type) => `${fmt(specialCounts[type.key])} ${type.label}`),
  ].join(" + ");
  const shipLabel = ship?.ship
    ? `${ship.ship}${getActiveBuildProfile() ? ` · ${getActiveBuildProfile().name}` : ""}`
    : "No ship selected";
  byId("fleet-config-summary").textContent =
    totalSlots === null
      ? `${shipLabel} · ARJ bay limit unknown`
      : `${shipLabel} · ${fmt(usedSlots)}/${fmt(totalSlots)} ARJ bays`;
  byId("container-allocation-summary").textContent =
    totalSlots === null
      ? `Shared ARJ bays: ${allocationDescription}; total limit unknown.`
      : `Shared ARJ bays: ${fmt(usedSlots)}/${fmt(totalSlots)} ` +
        `(${allocationDescription}).`;

  const breakdown = byId("fleet-capacity-breakdown");
  breakdown.replaceChildren();
  const addMetric = (title, value, detail) => {
    const metric = document.createElement("article");
    metric.className = "fleet-capacity-metric";
    const heading = document.createElement("strong");
    heading.textContent = title;
    const result = document.createElement("span");
    result.className = "fleet-capacity-value";
    result.textContent = value;
    const explanation = document.createElement("small");
    explanation.textContent = detail;
    metric.append(heading, result, explanation);
    breakdown.append(metric);
  };
  const describeCapacity = (base, count, perContainer, unit, containerName) => {
    if (base === null && (count === 0 || perContainer === null)) {
      return {
        value: "Unknown",
        detail: "Configure verified ship and container capacity in ship settings.",
      };
    }
    if (base === null) {
      const containerTotal = count * perContainer;
      return {
        value: `${fmt(containerTotal)} ${unit} + unknown ship capacity`,
        detail: `${fmt(count)} ${containerName} × ${fmt(perContainer)} ${unit} each; ship capacity is not configured.`,
      };
    }
    if (count > 0 && perContainer === null) {
      return {
        value: `${fmt(base)} ${unit} + unknown container capacity`,
        detail: `${fmt(base)} ${unit} built in; configure capacity per ${containerName}.`,
      };
    }
    const containerTotal = count * (perContainer ?? 0);
    return {
      value: `${fmt(base + containerTotal)} ${unit}`,
      detail:
        `${fmt(base)} ${unit} built in + ${fmt(count)} ${containerName} × ` +
        `${fmt(perContainer ?? 0)} ${unit} each`,
    };
  };

  const baseCargoCapacity = getBaseCargoCapacity(ship);
  const aftCapacityPerArj = getCargoArjCapacity("Aft-loading", ship);
  const aftCargo = describeCapacity(
    baseCargoCapacity,
    containerCount,
    aftCapacityPerArj,
    "MT",
    "aft-loading ARJs",
  );
  addMetric(
    "Aft-compatible capacity",
    aftCargo.value,
    `${aftCargo.detail}; excludes Refined Fuel.`,
  );
  const topCount = specialCounts.topLoading || 0;
  const topCapacityPerArj = getCargoArjCapacity("Top-loading", ship);
  const bulkCargoValue =
    baseCargoCapacity === null
      ? `${fmt(containerCount * aftCapacityPerArj + topCount * topCapacityPerArj)} MT + unknown Bay 0 capacity`
      : aftCapacityPerArj <= 0 && containerCount > 0
        ? "Unknown aft-loading capacity"
        : `${fmt(baseCargoCapacity + containerCount * aftCapacityPerArj + topCount * topCapacityPerArj)} MT`;
  addMetric(
    "Bulk-commodity capacity",
    bulkCargoValue,
    `${fmt(topCount)} top-loading ARJs × ${fmt(topCapacityPerArj)} MT; ${getArjType("Top-loading")?.detail || "compatibility is unavailable."}`,
  );
  addMetric(
    "Refined Fuel capacity",
    baseCargoCapacity === null ? "Unknown" : `${fmt(baseCargoCapacity)} MT`,
    "Bay 0 cargo stowage only; neither aft- nor top-loading ARJs accept Refined Fuel.",
  );

  const internalPassengerCapacity = getInternalPassengerCapacity(ship);
  const passengerContainerCapacity = numeric(
    ship?.passenger_container_capacity,
  );
  const passenger =
    internalPassengerCapacity === null
      ? passengerContainerCount > 0 && passengerContainerCapacity !== null
        ? {
            value:
              `${fmt(passengerContainerCount * passengerContainerCapacity)} passengers; internal -`,
            detail:
              `${fmt(passengerContainerCount)} passenger ARJs × ` +
              `${fmt(passengerContainerCapacity)} passengers each; ` +
              "internal capacity is not specified and is excluded.",
          }
        : {
            value: "-",
            detail:
              "Internal passenger capacity is not specified. Configure verified seats or a passenger ARJ.",
          }
      : describeCapacity(
          internalPassengerCapacity,
          passengerContainerCount,
          passengerContainerCapacity,
          "passengers",
          "passenger containers",
        );
  addMetric("Passenger capacity", passenger.value, passenger.detail);

  for (const type of SPECIAL_ARJ_TYPES) {
    const count = specialCounts[type.key];
    const capacityPerArj = getSpecialArjCapacity(type, ship);
    const totalCapacity = count * capacityPerArj;
    const value =
      type.unit === "Longarm missiles"
        ? count === 0
          ? "0 allocated"
          : `Up to ${fmt(totalCapacity)} Longarm missiles`
        : `${fmt(totalCapacity)} ${type.unit}`;
    addMetric(
      `${type.label} capacity`,
      value,
      `${fmt(count)} ARJ${count === 1 ? "" : "s"} × ${fmt(capacityPerArj)} ${type.unit} each; ${getSpecialArjDetail(type)}`,
    );
  }

  const arjNote = document.createElement("p");
  arjNote.className = "fleet-capacity-note";
  arjNote.textContent =
    `Trade capacity follows published ARJ data: ${getArjType("Aft-loading")?.detail || "Aft-loading compatibility is unavailable."} ${getArjType("Top-loading")?.detail || "Top-loading compatibility is unavailable."} No unrestricted generic Cargo ARJ payload is assumed.`;
  breakdown.append(arjNote);

  if (ship?.ship === "W-6 Manx") {
    const note = document.createElement("p");
    note.className = "fleet-capacity-note";
    note.textContent =
      getW6Bay0Layout(ship) === "cargo"
        ? "W-6 Bay 0 is fitted as 7 MT cargo stowage; its 6 internal passenger seats are unavailable in this configuration."
        : "W-6 Bay 0 is fitted for 6 internal passengers; its 7 MT cargo stowage is unavailable in this configuration.";
    breakdown.append(note);
  }
}

function updateQuickMissionFields() {
  const mode = byId("mission-mode").value;
  const targets = byId("mission-targets");
  const targetMode = mode === "mixed-targets" || mode === "custom-targets";
  targets.hidden = !targetMode;
  for (const field of targets.querySelectorAll("[data-target]")) {
    field.hidden =
      mode === "mixed-targets" &&
      !["aft", "passengers"].includes(field.dataset.target);
  }
}

function invalidateMissionProposal() {
  missionProposal = null;
  byId("apply-mission").disabled = true;
  byId("mission-preview-summary").textContent =
    "Inputs changed; preview the configuration before applying it.";
}

function getCurrentFleetAllocation() {
  return {
    cargo: Math.max(0, Math.floor(numeric(byId("containers").value) ?? 0)),
    passenger: Math.max(
      0,
      Math.floor(numeric(byId("passenger-containers").value) ?? 0),
    ),
    special: getSpecialArjCounts(),
  };
}

function getAllocationSlotCount(allocation) {
  return (
    allocation.cargo +
    allocation.passenger +
    Object.values(allocation.special).reduce((total, count) => total + count, 0)
  );
}

function validateMissionAllocation(allocation, ship) {
  const totalSlots = getContainerLimit(ship);
  if (totalSlots === null) {
    return { error: "Set a verified maximum ARJ slot count for this ship first." };
  }
  const counts = [
    allocation.cargo,
    allocation.passenger,
    ...SPECIAL_ARJ_TYPES.map((type) => allocation.special[type.key] || 0),
  ];
  if (counts.some((count) => !Number.isInteger(count) || count < 0)) {
    return { error: "ARJ allocations must be non-negative whole numbers." };
  }
  const usedSlots = getAllocationSlotCount(allocation);
  if (usedSlots > totalSlots) {
    return {
      error: `This setup needs ${fmt(usedSlots)} ARJ bays, but ${ship.ship} has ${fmt(totalSlots)}.`,
    };
  }
  const passengerLimit = numeric(ship.max_passenger_containers);
  if (
    passengerLimit !== null &&
    allocation.passenger > Math.max(0, Math.floor(passengerLimit))
  ) {
    return {
      error: `This setup exceeds ${ship.ship}'s configured passenger-container limit.`,
    };
  }
  return { totalSlots, usedSlots };
}

function missionCapacityDescription(ship, allocation) {
  const cargoBase = getBaseCargoCapacity(ship);
  const cargoPerContainer = getCargoArjCapacity("Aft-loading", ship);
  const passengerBase = getInternalPassengerCapacity(ship);
  const passengerPerContainer = numeric(ship.passenger_container_capacity);
  const topCount = allocation.special.topLoading || 0;
  const topCapacityPerArj = getCargoArjCapacity("Top-loading", ship);
  const aftCapacityKnown = allocation.cargo === 0 || cargoPerContainer !== null;
  const aftCapacity =
    cargoBase === null || !aftCapacityKnown
      ? "unknown"
      : `${fmt(cargoBase + allocation.cargo * (cargoPerContainer || 0))} MT`;
  const bulkCapacity =
    cargoBase === null || !aftCapacityKnown
      ? "unknown"
    : `${fmt(cargoBase + allocation.cargo * (cargoPerContainer || 0) + topCount * topCapacityPerArj)} MT`;
  const refinedFuelCapacity =
    cargoBase === null ? "unknown" : `${fmt(cargoBase)} MT`;
  const cargo =
    `${aftCapacity} aft-compatible, ${bulkCapacity} for bulk commodities, ` +
    `${refinedFuelCapacity} for Refined Fuel`;
  const passengers =
    allocation.passenger > 0 && passengerPerContainer === null
      ? "unknown"
      : passengerBase === null
        ? `${fmt(allocation.passenger * (passengerPerContainer || 0))} container places plus unknown ship seats`
        : `${fmt(passengerBase + allocation.passenger * (passengerPerContainer || 0))} passengers`;
  const specialized = SPECIAL_ARJ_TYPES.map((type) => {
    const count = allocation.special[type.key] || 0;
    if (type.unit === "Longarm missiles") {
      return count
        ? `${fmt(count)} munitions ARJ${count === 1 ? "" : "s"} (up to ${fmt(count * type.capacity)} missiles)`
        : "";
    }
    return count
      ? `${fmt(count * getSpecialArjCapacity(type, ship))} ${type.unit} ${type.label.toLowerCase()}`
      : "";
  }).filter(Boolean);
  return [
    `Aft-compatible cargo ${cargo}`,
    `passengers ${passengers}`,
    ...specialized,
  ].join("; ");
}

function formatAllocation(allocation) {
  return [
    `${fmt(allocation.cargo)} aft-loading`,
    `${fmt(allocation.passenger)} passenger`,
    ...SPECIAL_ARJ_TYPES
      .filter((type) => (allocation.special[type.key] || 0) > 0)
      .map((type) => `${fmt(allocation.special[type.key])} ${type.label}`),
  ].join(" + ");
}

function buildTargetAllocation(mode, ship) {
  const targetFields = [
    ["passengers", "target-passengers", true],
    ["aft", "target-aft-mt", false],
    ["top", "target-top-mt", false],
    ["fuel", "target-fuel-kg", false],
    ["munitions", "target-munitions", true],
  ];
  const allowedTargets =
    mode === "mixed-targets"
      ? new Set(["aft", "passengers"])
      : new Set(targetFields.map(([key]) => key));
  const targets = {};
  for (const [key, id, wholeNumber] of targetFields) {
    if (!allowedTargets.has(key)) {
      targets[key] = 0;
      continue;
    }
    const raw = byId(id).value.trim();
    const value = raw === "" ? 0 : numeric(raw);
    if (
      value === null ||
      value < 0 ||
      (wholeNumber && !Number.isInteger(value))
    ) {
      return {
        error: `${id === "target-passengers" ? "Passenger" : "Capacity"} targets must be non-negative${wholeNumber ? " whole numbers" : " numbers"}.`,
      };
    }
    targets[key] = value;
  }
  if (Object.values(targets).every((target) => target === 0)) {
    return { error: "Enter at least one capacity target greater than zero." };
  }
  const allocation = {
    cargo: 0,
    passenger: 0,
    special: Object.fromEntries(SPECIAL_ARJ_TYPES.map((type) => [type.key, 0])),
  };
  const notes = [];
  const cargoBase = getBaseCargoCapacity(ship);
  if (targets.aft > 0) {
    const perContainer = getCargoArjCapacity("Aft-loading", ship);
    if (perContainer <= 0) {
      return { error: "Set aft-loading ARJ capacity in this ship profile first." };
    }
    if (cargoBase === null) {
      notes.push("Unknown built-in cargo is not counted toward the target.");
    }
    allocation.cargo = Math.ceil(
      Math.max(0, targets.aft - (cargoBase ?? 0)) / perContainer,
    );
  }

  const passengerBase = getInternalPassengerCapacity(ship);
  if (targets.passengers > 0) {
    const perContainer = numeric(ship.passenger_container_capacity);
    if (perContainer === null || perContainer <= 0) {
      return {
        error: "Set passenger capacity per container in this ship profile first.",
      };
    }
    if (passengerBase === null) {
      notes.push("Unknown built-in seats are not counted toward the target.");
    }
    allocation.passenger = Math.ceil(
      Math.max(0, targets.passengers - (passengerBase ?? 0)) / perContainer,
    );
  }

  const specialTargets = [
    ["top", "topLoading"],
    ["fuel", "auxiliaryFuel"],
    ["munitions", "munitions"],
  ];
  for (const [targetKey, typeKey] of specialTargets) {
    const type = SPECIAL_ARJ_TYPES.find((item) => item.key === typeKey);
    const target = targets[targetKey];
    if (target > 0) {
      const capacity = getSpecialArjCapacity(type, ship);
      if (capacity <= 0) {
        return { error: `${type.label} capacity is unavailable in the published ARJ data.` };
      }
      allocation.special[typeKey] = Math.ceil(target / capacity);
    }
  }
  return { allocation, notes };
}

function previewMissionConfiguration() {
  const ship = currentShip();
  if (!ship) {
    byId("mission-preview-summary").textContent = "Choose a ship first.";
    byId("apply-mission").disabled = true;
    return;
  }
  const mode = byId("mission-mode").value;
  const totalSlots = getContainerLimit(ship);
  if (totalSlots === null) {
    byId("mission-preview-summary").textContent =
      "Set a verified maximum ARJ slot count for this ship before previewing a setup.";
    byId("apply-mission").disabled = true;
    missionProposal = null;
    return;
  }

  let allocation = {
    cargo: 0,
    passenger: 0,
    special: Object.fromEntries(SPECIAL_ARJ_TYPES.map((type) => [type.key, 0])),
  };
  let notes = [];
  const modeTargets = mode === "mixed-targets" || mode === "custom-targets";
  if (modeTargets) {
    const targetResult = buildTargetAllocation(mode, ship);
    if (targetResult.error) {
      byId("mission-preview-summary").textContent = targetResult.error;
      byId("apply-mission").disabled = true;
      missionProposal = null;
      return;
    }
    allocation = targetResult.allocation;
    notes = targetResult.notes;
  } else {
    const passengerLimit = numeric(ship.max_passenger_containers);
    const maxPassengers =
      passengerLimit === null
        ? totalSlots
        : Math.min(totalSlots, Math.max(0, Math.floor(passengerLimit)));
    if (mode === "max-cargo") allocation.cargo = totalSlots;
    if (mode === "max-passengers") allocation.passenger = maxPassengers;
    const selectedType = SPECIAL_ARJ_TYPES.find(
      (type) => type.missionMode === mode,
    );
    if (selectedType) allocation.special[selectedType.key] = totalSlots;
  }

  const validation = validateMissionAllocation(allocation, ship);
  if (validation.error) {
    byId("mission-preview-summary").textContent = validation.error;
    byId("apply-mission").disabled = true;
    missionProposal = null;
    return;
  }
  missionProposal = {
    ship: ship.ship,
    buildProfileId: activeBuildProfileId,
    allocation,
  };
  const noteText = notes.length ? ` ${notes.join(" ")}` : "";
  byId("mission-preview-summary").textContent =
    `Proposed for ${ship.ship}: ${formatAllocation(allocation)} ` +
    `(${fmt(validation.usedSlots)} of ${fmt(validation.totalSlots)} slots). ` +
    `${missionCapacityDescription(ship, allocation)}.${noteText} Apply to replace the current allocation.`;
  byId("apply-mission").disabled = false;
}

function applyMissionConfiguration() {
  if (
    !missionProposal ||
    missionProposal.ship !== currentShip()?.ship ||
    missionProposal.buildProfileId !== activeBuildProfileId
  ) {
    invalidateMissionProposal();
    return;
  }
  const validation = validateMissionAllocation(
    missionProposal.allocation,
    currentShip(),
  );
  if (validation.error) {
    byId("mission-preview-summary").textContent = validation.error;
    byId("apply-mission").disabled = true;
    return;
  }
  byId("containers").value = String(missionProposal.allocation.cargo);
  byId("passenger-containers").value = String(
    missionProposal.allocation.passenger,
  );
  for (const type of SPECIAL_ARJ_TYPES) {
    byId(type.id).value = String(
      missionProposal.allocation.special[type.key] || 0,
    );
  }
  byId("cargo-load").value = "";
  updateCargoCapacity();
  updatePassengerContainerControls();
  updateFleetConfigSummary();
  render();
  byId("mission-preview-summary").textContent += " Configuration applied.";
  byId("apply-mission").disabled = true;
  missionProposal = null;
}

function previewSavedMissionPreset() {
  const preset = missionPresets.find(
    (item) => item.id === byId("saved-mission-preset").value,
  );
  if (!preset) {
    byId("mission-preview-summary").textContent = "Choose a saved mission preset first.";
    return;
  }
  const ship = currentShip();
  if (!ship) {
    byId("mission-preview-summary").textContent = "Choose a ship first.";
    return;
  }
  const allocation = {
    cargo: preset.allocation.cargo,
    passenger: preset.allocation.passenger,
    special: Object.fromEntries(
      SPECIAL_ARJ_TYPES.map((type) => [
        type.key,
        preset.allocation.special?.[type.key] ?? 0,
      ]),
    ),
  };
  const validation = validateMissionAllocation(allocation, ship);
  if (validation.error) {
    byId("mission-preview-summary").textContent = validation.error;
    byId("apply-mission").disabled = true;
    missionProposal = null;
    return;
  }
  missionProposal = {
    ship: preset.ship,
    buildProfileId: preset.buildProfileId || "",
    allocation,
  };
  byId("mission-preview-summary").textContent =
    `Saved preset "${preset.name}": ${formatAllocation(allocation)} ` +
    `(${fmt(validation.usedSlots)} of ${fmt(validation.totalSlots)} slots). ` +
    `${missionCapacityDescription(ship, allocation)}. Apply to replace the current allocation.`;
  byId("apply-mission").disabled = false;
}

function saveMissionPreset() {
  const name = byId("mission-preset-name").value.trim();
  const ship = currentShip();
  if (!ship || !name) {
    setStatus("Choose a ship and enter a name for the mission preset.", "error");
    return;
  }
  const allocation = getCurrentFleetAllocation();
  const validation = validateMissionAllocation(allocation, ship);
  if (validation.error) {
    setStatus(validation.error, "error");
    return;
  }
  const selectedId = byId("saved-mission-preset").value;
  const existing =
    missionPresets.find(
      (preset) =>
        preset.id === selectedId &&
        preset.ship === ship.ship &&
        (preset.buildProfileId || "") === activeBuildProfileId,
    ) || null;
  const duplicate = missionPresets.find(
    (preset) =>
      preset.id !== existing?.id &&
      preset.ship === ship.ship &&
      (preset.buildProfileId || "") === activeBuildProfileId &&
      preset.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
  );
  if (duplicate) {
    setStatus(`A mission preset named "${name}" already exists for this build.`, "error");
    return;
  }
  const preset = existing || {
    id: `mission-${Date.now()}`,
    name,
    ship: ship.ship,
    buildProfileId: activeBuildProfileId,
    allocation,
  };
  preset.name = name;
  preset.allocation = allocation;
  if (!existing) missionPresets.push(preset);
  try {
    saveMissionPresets();
    updateMissionPresetOptions();
    byId("saved-mission-preset").value = preset.id;
    byId("mission-preset-name").value = preset.name;
    setStatus(`Saved mission preset "${name}".`, "ready");
  } catch {
    setStatus("Could not save this mission preset in browser storage.", "error");
  }
}

function deleteMissionPreset() {
  const presetId = byId("saved-mission-preset").value;
  if (!presetId) {
    setStatus("Choose a saved mission preset to delete.", "error");
    return;
  }
  missionPresets = missionPresets.filter((preset) => preset.id !== presetId);
  try {
    saveMissionPresets();
    updateMissionPresetOptions();
    byId("mission-preset-name").value = "";
    invalidateMissionProposal();
    setStatus("Deleted the saved mission preset.", "ready");
  } catch {
    setStatus("Could not delete the saved mission preset.", "error");
  }
}

function updatePassengerContainerControls(priority = "passenger") {
  const ship = currentShip();
  const allocation = updateContainerAllocation(priority);
  const baseCapacity = getInternalPassengerCapacity(ship);
  const perContainerCapacity = numeric(ship?.passenger_container_capacity);
  const count = allocation.passenger;
  const summary = byId("passenger-capacity-summary");
  if (baseCapacity === null) {
    if (count > 0 && perContainerCapacity !== null) {
      summary.textContent =
        `Internal passenger capacity: - (not specified); configured passenger ARJs provide ` +
        `${fmt(count * perContainerCapacity)} seats.`;
    } else if (count > 0) {
      summary.textContent =
        "Internal passenger capacity: - (not specified); set verified seats per passenger ARJ.";
    } else {
      summary.textContent =
        "Internal passenger capacity: - (not specified). Add a passenger ARJ or enter verified ship seats.";
    }
  } else if (count > 0 && perContainerCapacity === null) {
    summary.textContent =
      `Built-in capacity: ${fmt(baseCapacity)}; set passenger seats per container.`;
  } else if (count > 0 && allocation.total === null) {
    summary.textContent =
      `Built-in capacity: ${fmt(baseCapacity)}; set a shared ARJ bay limit before using passenger ARJs.`;
  } else {
    const additionalCapacity = count * (perContainerCapacity ?? 0);
    summary.textContent =
      `Configured capacity: ${fmt(baseCapacity + additionalCapacity)} passengers`;
  }
}

function savePerformanceFields({ captureOnly = false } = {}) {
  const ship = currentShip();
  if (!ship) return false;
  const w6Bay0Layout = getW6Bay0Layout(ship);
  const fields = {
    base_cargo_mt: byId("base-cargo-mt").value.trim(),
    max_containers: byId("max-containers").value.trim(),
    container_mt: byId("container-mt").value.trim(),
    cruise_speed_km_per_min: byId("cruise-speed").value.trim(),
    fuel_burn_empty_per_min: byId("fuel-empty").value.trim(),
    fuel_burn_per_mt_per_min: byId("fuel-per-mt").value.trim(),
    rental_cost_per_day: byId("ship-rent-rate").value.trim(),
    container_rental_cost_per_day: byId("container-rent-rate").value.trim(),
    passenger_capacity: byId("passenger-capacity").value.trim(),
    max_passenger_containers: byId("passenger-container-slots").value.trim(),
    passenger_container_capacity: byId("passenger-container-capacity").value.trim(),
    passenger_container_rental_cost_per_day:
      byId("passenger-container-rent-rate").value.trim(),
  };
  if (ship.ship === "W-6 Manx") {
    fields.base_cargo_mt = ship.base_cargo_mt ?? "";
    fields.passenger_capacity = ship.passenger_capacity ?? "";
  }
  const integerFields = new Set([
    "max_containers",
    "passenger_capacity",
    "max_passenger_containers",
    "passenger_container_capacity",
  ]);
  for (const [field, value] of Object.entries(fields)) {
    const exceedsPassengerContainerLimit =
      field === "passenger_container_capacity" &&
      value !== "" &&
      numeric(value) > ARJ_PASSENGER_LIMIT;
    if (exceedsPassengerContainerLimit) {
      setStatus(
        `Passenger ARJ capacity cannot exceed ${ARJ_PASSENGER_LIMIT}.`,
        "error",
      );
      return false;
    }
    if (
      value !== "" &&
      (numeric(value) === null ||
        numeric(value) < 0 ||
        (integerFields.has(field) && !Number.isInteger(numeric(value))))
    ) {
      setStatus(`Enter a non-negative number for ${field.replaceAll("_", " ")}.`, "error");
      return false;
    }
    if (value !== "") fields[field] = Number(value);
  }
  if (ship.ship === "W-6 Manx") {
    fields.w6_bay0_layout = w6Bay0Layout;
  }
  const fuelPrice = byId("fuel-price").value.trim();
  if (fuelPrice !== "" && (numeric(fuelPrice) === null || numeric(fuelPrice) < 0)) {
    setStatus("Enter a non-negative fuel price.", "error");
    return false;
  }

  if (captureOnly) return { fields };

  const activeProfile = getActiveBuildProfile();
  if (activeProfile?.ship === ship.ship) {
    activeProfile.values = { ...activeProfile.values, ...fields };
  } else {
    performanceOverrides[ship.ship] = {
      ...performanceOverrides[ship.ship],
      ...fields,
    };
  }
  try {
    if (activeProfile?.ship === ship.ship) {
      saveBuildProfiles();
    } else {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(performanceOverrides));
    }
    plannerSettings.shipRented = byId("ship-rented").checked;
    plannerSettings.containersRented = byId("containers-rented").checked;
    plannerSettings.passengerContainersRented =
      byId("passenger-containers-rented").checked;
    plannerSettings.fuelPricePerUnit = fuelPrice === "" ? null : Number(fuelPrice);
    localStorage.setItem(PLANNER_SETTINGS_KEY, JSON.stringify(plannerSettings));
    setStatus(
      activeProfile?.ship === ship.ship
        ? `Saved browser settings for ${activeProfile.name}.`
        : `Saved browser settings for ${ship.ship}.`,
      "ready",
    );
  } catch (error) {
    setStatus("Could not save settings in this browser; download the CSV instead.", "error");
    return false;
  }
  updateCargoCapacity("passenger");
  updatePassengerContainerControls("passenger");
  updateFleetConfigSummary();
  invalidateMissionProposal();
  render();
  return true;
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

function getRentalCost(tripTime, ship, cargoArjs) {
  const shipRented = byId("ship-rented").checked;
  const containersRented =
    byId("containers-rented").checked && cargoArjs > 0;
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
    cost += dailyRate * cargoArjs * daysRented;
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

function getCapacity(ship, commodity) {
  if (!ship) return 0;
  const allocation = updateContainerAllocation();
  const baseCapacity = getBaseCargoCapacity(ship) ?? 0;
  const aftCapacity =
    allocation.cargo * (getCargoArjCapacity("Aft-loading", ship, commodity) ?? 0);
  const topCapacity =
    (allocation.special.topLoading || 0) *
    (getCargoArjCapacity("Top-loading", ship, commodity) ?? 0);
  return baseCapacity + aftCapacity + topCapacity;
}

function getConfiguredCargo(commodity) {
  const capacity = getCapacity(currentShip(), commodity);
  const requested = numeric(byId("cargo-load").value);
  return requested === null ? capacity : Math.min(capacity, Math.max(0, requested));
}

function getInvestmentLimit() {
  const amount = numeric(byId("investment-amount").value);
  return amount === 0 ? null : amount;
}

function getTrade(source, destination, investmentAmount) {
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
    const shipCapacity = getConfiguredCargo(sourceItem.commodity);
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

function getRankedTradeDeals() {
  const ship = currentShip();
  const investmentAmount = getInvestmentLimit();
  const cargoArjs = getCargoArjCount();
  const markets = snapshot?.markets || [];
  const deals = [];
  let rentalCostUnknown = false;
  let unpricedFuelCount = 0;
  let unknownCreditCount = 0;
  let screenshotCreditCount = 0;
  for (const source of markets) {
    for (const destination of markets) {
      if (source.city_name === destination.city_name) continue;
      const candidates = getTrade(source, destination, investmentAmount) || [];
      for (const deal of candidates) {
        const estimate = getRouteEstimate(source.city_name, destination.city_name, ship);
        const rentalCost = getRentalCost(estimate.tripTime, ship, cargoArjs);
        if (rentalCost === null) {
          rentalCostUnknown = true;
        }
        const fuel = getFuelEstimate(estimate.tripTime, ship, deal.quantity);
        if (fuel.cost === null) unpricedFuelCount += 1;
        if (deal.buyerCreditBalance === null) unknownCreditCount += 1;
        if (deal.buyerCreditSource === "Screenshot OCR") screenshotCreditCount += 1;
        const profitAfterKnownCosts =
          deal.tripProfit - (rentalCost ?? 0) - (fuel.cost ?? 0);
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
  if (rentalCostUnknown) {
    rankingNotes.push(
      "Routes with unknown rental costs remain listed; their rental cost is not deducted from profit after known costs.",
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
  return {
    deals,
    rankingNotes,
  };
}

function renderTopDeals(ranking) {
  const body = byId("top-deals");
  body.replaceChildren();
  byId("deal-ranking-note").textContent = "";
  byId("deal-ranking-note").hidden = true;
  const { deals, rankingNotes } = ranking;
  if (rankingNotes.length) {
    byId("deal-ranking-note").textContent = rankingNotes.join(" ");
    byId("deal-ranking-note").hidden = false;
  }

  if (!deals.length) {
    appendEmptyRow(
      body,
      14,
      "No profitable deals remain after ship/cargo, investment, and known costs.",
    );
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
      deal.rentalCost === null ? "Unknown" : `${fmt(deal.rentalCost, 2)} CR`,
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

function renderResourceRoutes(ranking) {
  const resourceList = byId("resource-list");
  const resources = [
    ...new Set(
      (snapshot?.markets || [])
        .flatMap((market) => (market.commodities || []).map((item) => item.commodity))
        .filter((commodity) => typeof commodity === "string" && commodity.trim()),
    ),
  ].sort((first, second) => first.localeCompare(second));
  if (!resources.includes(selectedTradeCommodity)) selectedTradeCommodity = "";

  const routeCounts = new Map();
  for (const deal of ranking.deals) {
    routeCounts.set(deal.commodity, (routeCounts.get(deal.commodity) || 0) + 1);
  }
  resourceList.replaceChildren();
  for (const commodity of resources) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "resource-option";
    button.dataset.commodity = commodity;
    button.setAttribute("aria-pressed", String(commodity === selectedTradeCommodity));
    const name = document.createElement("span");
    name.textContent = commodity;
    const count = document.createElement("span");
    count.className = "resource-route-count";
    const routeCount = routeCounts.get(commodity) || 0;
    count.textContent = `${routeCount} ${routeCount === 1 ? "route" : "routes"}`;
    button.append(name, count);
    button.addEventListener("click", () => {
      selectedTradeCommodity = commodity;
      render();
      const selectedButton = [...byId("resource-list").querySelectorAll("button")].find(
        (item) => item.dataset.commodity === commodity,
      );
      selectedButton?.focus();
    });
    resourceList.append(button);
  }
  byId("resource-count").textContent =
    `${resources.length} ${resources.length === 1 ? "resource" : "resources"}`;
  if (!resources.length) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "No market resources are available in the published snapshot.";
    resourceList.append(empty);
  }

  const body = byId("resource-routes");
  body.replaceChildren();
  const title = byId("resource-route-title");
  const note = byId("resource-route-note");
  note.textContent = ranking.rankingNotes.join(" ");
  note.hidden = ranking.rankingNotes.length === 0;
  if (!selectedTradeCommodity) {
    title.textContent = "Choose a resource";
    byId("resource-route-count").textContent = "";
    appendEmptyRow(body, 14, "Choose a resource to explore its profitable routes.");
  } else {
    title.textContent = selectedTradeCommodity;
    const deals = ranking.deals.filter(
      (deal) => deal.commodity === selectedTradeCommodity,
    );
    byId("resource-route-count").textContent =
      `${deals.length} profitable ${deals.length === 1 ? "route" : "routes"}`;
    if (!deals.length) {
      appendEmptyRow(
        body,
        14,
        "No profitable routes for this resource with the current ship, cargo, investment, and known-cost settings.",
      );
    } else {
      for (const [index, deal] of deals.entries()) {
        const row = document.createElement("tr");
        [
          String(index + 1),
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
          deal.tripTime === null ? "Unknown" : `${fmt(deal.tripTime, 1)} min`,
          deal.rentalCost === null ? "Unknown" : `${fmt(deal.rentalCost, 2)} CR`,
          deal.fuelCost === null ? "Unknown" : `${fmt(deal.fuelCost, 2)} CR`,
          `${fmt(deal.profitAfterKnownCosts, 2)} CR`,
        ].forEach((value, cellIndex) => {
          const cell = document.createElement("td");
          cell.textContent = value;
          if (cellIndex === 8 || cellIndex === 13) cell.className = "positive";
          row.append(cell);
        });
        body.append(row);
      }
    }
  }
  updateResourceScrollbars();
}

function updateResourceScrollbars() {
  requestAnimationFrame(() => {
    const top = byId("resource-routes-scroll-top");
    const bottom = byId("resource-routes-table-wrap");
    const table = bottom.querySelector("table");
    const spacer = top.firstElementChild;
    if (!table || !spacer) {
      top.hidden = true;
      return;
    }

    const tableWidth = table.scrollWidth;
    spacer.style.width = `${tableWidth}px`;
    top.hidden = tableWidth <= bottom.clientWidth;
    if (!top.hidden) top.scrollLeft = bottom.scrollLeft;
  });
}

function initializeResourceScrollbars() {
  const top = byId("resource-routes-scroll-top");
  const bottom = byId("resource-routes-table-wrap");
  top.addEventListener("scroll", () => {
    if (bottom.scrollLeft !== top.scrollLeft) bottom.scrollLeft = top.scrollLeft;
  });
  bottom.addEventListener("scroll", () => {
    if (top.scrollLeft !== bottom.scrollLeft) top.scrollLeft = bottom.scrollLeft;
  });
  byId("resource-routes-panel").addEventListener(
    "toggle",
    updateResourceScrollbars,
  );
  window.addEventListener("resize", updateResourceScrollbars);
  updateResourceScrollbars();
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
  if (values.limit !== null && !Number.isInteger(values.limit)) {
    return { error: "The boarding/group limit must be a whole number." };
  }
  const rawContainerCount = byId("passenger-containers").value.trim();
  const passengerContainers = rawContainerCount === ""
    ? 0
    : numeric(rawContainerCount);
  if (
    passengerContainers === null ||
    !Number.isInteger(passengerContainers) ||
    passengerContainers < 0
  ) {
    return { error: "Passenger-container count must be a non-negative whole number." };
  }

  const ship = currentShip();
  const shipCapacity = getInternalPassengerCapacity(ship);
  if (
    (shipCapacity !== null &&
      (!Number.isInteger(shipCapacity) || shipCapacity < 0)) ||
    (shipCapacity === null && passengerContainers === 0)
  ) {
    return {
      error:
        "Internal passenger capacity is not specified. Enter verified ship seats or allocate a passenger ARJ with configured seats.",
    };
  }
  const totalContainerLimit = getContainerLimit(ship);
  const cargoContainers = Math.max(
    0,
    Math.floor(numeric(byId("containers").value) ?? 0),
  );
  const specialContainerCount = Object.values(getSpecialArjCounts()).reduce(
    (total, count) => total + count,
    0,
  );
  const configuredPassengerLimit = numeric(ship?.max_passenger_containers);
  if (
    (totalContainerLimit === null &&
      passengerContainers + cargoContainers + specialContainerCount > 0) ||
    (totalContainerLimit !== null &&
      passengerContainers + cargoContainers + specialContainerCount >
        totalContainerLimit) ||
    (configuredPassengerLimit !== null &&
      passengerContainers > configuredPassengerLimit)
  ) {
    return {
      error: "All cargo, passenger, and specialized ARJs must fit within the selected ship's shared ARJ bay limit.",
    };
  }
  if (passengerContainers > 0) {
    const containerCapacity = numeric(ship?.passenger_container_capacity);
    if (
      containerCapacity === null ||
      !Number.isInteger(containerCapacity) ||
      containerCapacity < 0 ||
      containerCapacity > ARJ_PASSENGER_LIMIT
    ) {
      return {
        error: `Set a verified whole-number passenger capacity per container, up to ${ARJ_PASSENGER_LIMIT}, in ship settings.`,
      };
    }
  }
  values.passengerContainers = passengerContainers;
  values.passengerInternalCapacityKnown = shipCapacity !== null;
  values.passengerCapacity =
    (shipCapacity ?? 0) +
    passengerContainers * (numeric(ship?.passenger_container_capacity) ?? 0);
  values.passengerContainersRented =
    byId("passenger-containers-rented").checked;
  return { values };
}

function getPassengerRouteData(originIndex, destinationIndex, inputs) {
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
  const demandCount = Math.floor(availablePassengers);
  const passengers = Math.min(
    demandCount,
    inputs.passengerCapacity,
    inputs.limit ?? Number.POSITIVE_INFINITY,
  );
  return {
    originIndex,
    destinationIndex,
    origin: demand.destinations[originIndex],
    destination: demand.destinations[destinationIndex],
    farePerPassenger: fare,
    demand: demandCount,
    capacity: inputs.passengerCapacity,
    passengers,
    grossRevenue: fare * passengers,
  };
}

function getPassengerRentalCosts(tripTime, ship, inputs) {
  let shipCost = 0;
  if (byId("ship-rented").checked) {
    const dailyRate = numeric(ship?.rental_cost_per_day);
    if (tripTime === null || dailyRate === null) {
      shipCost = null;
    } else {
      shipCost = dailyRate * (tripTime / GAME_DAY_MINUTES);
    }
  }

  let passengerContainerCost = 0;
  if (inputs.passengerContainersRented && inputs.passengerContainers > 0) {
    const dailyRate = numeric(ship?.passenger_container_rental_cost_per_day);
    if (tripTime === null || dailyRate === null) {
      passengerContainerCost = null;
    } else {
      passengerContainerCost =
        dailyRate * inputs.passengerContainers * (tripTime / GAME_DAY_MINUTES);
    }
  }
  return {
    shipCost,
    passengerContainerCost,
    total:
      shipCost === null || passengerContainerCost === null
        ? null
        : shipCost + passengerContainerCost,
  };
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
  const rentals = getPassengerRentalCosts(estimate.tripTime, ship, inputs);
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
    (rentals.total ?? 0) -
    (fuel.cost ?? 0);
  return {
    rentalCost: rentals.total,
    shipRentalCost: rentals.shipCost,
    passengerContainerRentalCost: rentals.passengerContainerCost,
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
  const originIndex = Number(byId("passenger-origin").value);
  const destinationValue = byId("passenger-destination").value;
  if (destinationValue === "") {
    const routes = [];
    for (
      let destinationIndex = 0;
      destinationIndex < snapshot.passenger_demand.destinations.length;
      destinationIndex += 1
    ) {
      const route = getPassengerRouteData(originIndex, destinationIndex, values);
      if (!route || route.passengers <= 0) continue;
      const estimate = getPassengerEstimate(route);
      const economics = getPassengerEconomics(route, estimate, currentShip(), values);
      routes.push({ route, economics });
    }
    if (!routes.length) {
      result.textContent =
        "No published fare and passenger demand are available from this origin with the current passenger capacity.";
      return;
    }
    routes.sort(
      (first, second) =>
        second.economics.profitAfterKnownCosts -
        first.economics.profitAfterKnownCosts,
    );
    const best = routes[0];
    addMetric(result, "Origin", passengerLocationLabel(originIndex));
    addMetric(result, "Destinations with demand", fmt(routes.length));
    addMetric(
      result,
      "Best destination",
      passengerLocationLabel(best.route.destinationIndex),
    );
    addMetric(
      result,
      "Best revenue after known costs",
      `${fmt(best.economics.profitAfterKnownCosts, 2)} CR`,
    );
    return;
  }
  const route = getPassengerRouteData(originIndex, Number(destinationValue), values);
  if (!route) {
    result.textContent =
      "No published fare and passenger demand are available for this non-stop route.";
    return;
  }
  const estimate = getPassengerEstimate(route, true);
  const economics = getPassengerEconomics(route, estimate, currentShip(), values);
  addMetric(result, "Passenger demand", `${fmt(route.demand)} available`);
  addMetric(result, "Configured capacity", `${fmt(route.capacity)} passengers`);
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
    "Ship rental",
    economics.shipRentalCost === null
      ? "Enter rental rate and route time"
      : `${fmt(economics.shipRentalCost, 2)} CR`,
  );
  addMetric(
    result,
    "Passenger-container rental",
    economics.passengerContainerRentalCost === null
      ? "Enter rental rate and route time"
      : `${fmt(economics.passengerContainerRentalCost, 2)} CR`,
  );
  addMetric(
    result,
    "Total rental costs",
    economics.rentalCost === null
      ? "Unknown; required rental rate or route time is unavailable"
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
    `${fmt(economics.profitAfterKnownCosts, 2)} CR`,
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
  const anyDestination =
    Boolean(snapshot?.passenger_demand?.destinations?.length) &&
    byId("passenger-destination").value === "";
  const selectedOrigin = Number(byId("passenger-origin").value);
  byId("passenger-ranking-title").textContent = anyDestination
    ? `Profitable routes from ${passengerLocationLabel(selectedOrigin)}`
    : "Top 10 passenger routes";
  byId("passenger-ranking-description").textContent = anyDestination
    ? "All profitable routes from the selected origin, ranked by revenue after configured costs."
    : "Ranked by revenue after configured costs; unconfigured costs remain excluded and are flagged.";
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
      if (anyDestination && originIndex !== selectedOrigin) continue;
      const route = getPassengerRouteData(
        originIndex,
        destinationIndex,
        values,
      );
      if (!route || route.passengers <= 0) continue;
      const estimate = getPassengerEstimate(route);
      const economics = getPassengerEconomics(route, estimate, currentShip(), values);
      if (economics.rentalCost === null) {
        rentalCostUnknown = true;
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
    warnings.push(
      "Routes with unknown ship or passenger-container rental costs remain listed; those costs are not deducted.",
    );
  }
  if (unpricedFuelCount) {
    warnings.push(`Fuel is unavailable or unpriced for ${unpricedFuelCount} routes.`);
  }
  if (values.payloadMt === null) {
    warnings.push("Passenger payload mass is unset; fuel cost may omit payload burn.");
  }
  if (!values.passengerInternalCapacityKnown) {
    warnings.push(
      "Internal passenger capacity is not specified; estimates include configured passenger ARJs only.",
    );
  }
  if (warnings.length) {
    note.textContent = warnings.join(" ");
    note.hidden = false;
  }

  candidates.sort((first, second) =>
    second.profitAfterKnownCosts - first.profitAfterKnownCosts,
  );
  if (!candidates.length) {
    appendEmptyRow(
      body,
      13,
      anyDestination
        ? "No positive passenger routes from this origin remain after configured costs."
        : "No positive passenger routes remain after configured costs.",
    );
    return;
  }
  const visibleCandidates = anyDestination ? candidates : candidates.slice(0, 10);
  for (const [index, route] of visibleCandidates.entries()) {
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

function renderOriginTradeRoutes(result, originName, ranking, destinationName = "") {
  const deals = ranking.deals.filter((deal) =>
    sameCityName(deal.source, originName) &&
    (!destinationName || sameCityName(deal.destination, destinationName)),
  );
  const routeDescription = destinationName
    ? `from ${originName} to ${destinationName}`
    : `from ${originName}`;
  const heading = document.createElement("div");
  heading.className = "section-heading route-opportunity-heading";
  const title = document.createElement("h3");
  title.textContent = `Profitable cargo trades ${routeDescription}`;
  const count = document.createElement("p");
  count.className = "muted";
  count.textContent = `${deals.length} profitable ${deals.length === 1 ? "route" : "routes"}`;
  heading.append(title, count);
  result.append(heading);

  const note = document.createElement("p");
  note.className = "help";
  note.textContent =
    "Sorted by profit after known costs. Unknown fuel and rental costs are not deducted.";
  result.append(note);

  const tableWrap = document.createElement("div");
  tableWrap.className = "table-wrap";
  const table = document.createElement("table");
  table.innerHTML =
    "<thead><tr><th>#</th><th>Destination</th><th>Commodity</th>" +
    "<th>Origin sell price</th><th>Destination buy price</th><th>Qty (MT)</th>" +
    "<th>Buyer credits</th><th>Investment</th><th>Profit / MT</th>" +
    "<th>Gross profit</th><th>Trip time</th><th>Rental cost</th>" +
    "<th>Fuel cost</th><th>Profit after known costs</th></tr></thead>";
  const body = document.createElement("tbody");
  if (!deals.length) {
    appendEmptyRow(
      body,
      14,
      `No profitable cargo trades ${routeDescription} are available with the current configuration.`,
    );
  } else {
    for (const [index, deal] of deals.entries()) {
      const row = document.createElement("tr");
      [
        String(index + 1),
        deal.destination,
        deal.commodity,
        `${fmt(deal.sourceSellPrice)} CR`,
        `${fmt(deal.destinationBuyPrice)} CR`,
        fmt(deal.quantity),
        deal.buyerCreditBalance === null
          ? "Unknown"
          : `${fmt(deal.buyerCreditBalance)} CR (${deal.buyerCreditSource})`,
        `${fmt(deal.investment)} CR`,
        `${fmt(deal.profitPerMt)} CR`,
        `${fmt(deal.tripProfit)} CR`,
        deal.tripTime === null ? "Unknown" : `${fmt(deal.tripTime, 1)} min`,
        deal.rentalCost === null ? "Unknown" : `${fmt(deal.rentalCost, 2)} CR`,
        deal.fuelCost === null ? "Unknown" : `${fmt(deal.fuelCost, 2)} CR`,
        `${fmt(deal.profitAfterKnownCosts, 2)} CR`,
      ].forEach((value, cellIndex) => {
        const cell = document.createElement("td");
        cell.textContent = value;
        if (cellIndex === 8 || cellIndex === 13) cell.className = "positive";
        row.append(cell);
      });
      body.append(row);
    }
  }
  table.append(body);
  tableWrap.append(table);
  result.append(tableWrap);
}

function renderRoute(tradeRanking) {
  const result = byId("route-result");
  result.replaceChildren();
  result.classList.remove("route-opportunity-result");
  const originName = byId("origin").value;
  const destinationName = byId("destination").value;
  if (!originName) {
    result.textContent = "Choose an origin to see route and trade information.";
    return;
  }
  if (!destinationName) {
    result.classList.add("route-opportunity-result");
    renderOriginTradeRoutes(result, originName, tradeRanking);
    return;
  }
  const source = findMarket(originName);
  const destination = findMarket(destinationName);
  if (sameCityName(originName, destinationName)) {
    result.textContent = "Choose two different settlements.";
    return;
  }

  result.classList.add("route-opportunity-result");
  const routeSummary = document.createElement("div");
  routeSummary.className = "route-summary-grid";
  result.append(routeSummary);
  const cargoLoad = getConfiguredCargo();
  const ship = currentShip();
  const cargoArjs = getCargoArjCount();
  const best = tradeRanking.deals.find(
    (deal) =>
      sameCityName(deal.source, originName) &&
      sameCityName(deal.destination, destinationName),
  );
  const routeCargoCapacity = best
    ? getConfiguredCargo(best.commodity)
    : cargoLoad;
  const route = getRouteEstimate(originName, destinationName, ship, true);
  const rentalCost = getRentalCost(route.tripTime, ship, cargoArjs);

  if (best) {
    addMetric(routeSummary, "Highest-ranked trade", `${best.commodity}: ${best.source} → ${best.destination}`);
    addMetric(routeSummary, "Origin sell price (CR/MT)", `${fmt(best.sourceSellPrice)} CR`);
    addMetric(routeSummary, "Destination buy price (CR/MT)", `${fmt(best.destinationBuyPrice)} CR`);
    addMetric(routeSummary, "Profit / MT", `${fmt(best.profitPerMt)} CR`);
    addMetric(routeSummary, "Gross trip profit", `${fmt(best.tripProfit)} CR`);
    addMetric(routeSummary, "Investment", `${fmt(best.investment)} CR`);
    addMetric(
      routeSummary,
      "Cargo",
      `${fmt(best.quantity)} MT of ${fmt(routeCargoCapacity)} MT compatible capacity`,
    );
  } else {
    addMetric(
      routeSummary,
      "Trade data",
      source && destination
        ? "No profitable commodity for this route"
        : "Markets unavailable; route planning still works",
    );
    addMetric(routeSummary, "Maximum configured cargo", `${fmt(cargoLoad)} MT`);
  }
  const buyerCredits = getAvailableCredits(destinationName);
  addMetric(
    routeSummary,
    "Buyer credit balance",
    buyerCredits.balance === null
      ? "Unknown from captured sources"
      : `${fmt(buyerCredits.balance)} CR (${buyerCredits.source})`,
  );
  if (route.distance !== null) {
    addMetric(routeSummary, "Boundary-center distance", `${fmt(route.distance, 1)} km`);
  }
  if (route.tripTime !== null && route.tripTime >= 0) {
    addMetric(
      routeSummary,
      route.source === "manual" ? "Trip time" : "Estimated time",
      `${fmt(route.tripTime, 1)} min${route.source ? ` (${route.source})` : ""}`,
    );
    addMetric(
      routeSummary,
      "Rental cost",
      rentalCost === null ? "Unknown; enter rental rate" : `${fmt(rentalCost, 2)} CR`,
    );
    if (best) {
      const fuel = getFuelEstimate(route.tripTime, ship, best.quantity);
      addMetric(
        routeSummary,
        "Profit after known costs",
        `${fmt(best.tripProfit - (rentalCost ?? 0) - (fuel.cost ?? 0), 2)} CR`,
      );
    }
    const fuel = getFuelEstimate(
      route.tripTime,
      ship,
      best?.quantity ?? cargoLoad,
    );
    if (fuel.units !== null) {
      addMetric(routeSummary, "Estimated fuel", `${fmt(fuel.units, 2)} units`);
      addMetric(
        routeSummary,
        "Fuel cost",
        fuel.cost === null
          ? "Set fuel price in ship settings"
          : `${fmt(fuel.cost, 2)} CR`,
      );
    } else {
      addMetric(routeSummary, "Fuel", "Add verified rates in ship settings");
    }
  } else {
    addMetric(
      routeSummary,
      "Estimated time",
      "Unavailable for this route; enter a manual time or verified ship speed",
    );
    addMetric(routeSummary, "Fuel", "Requires trip time and verified fuel rates");
  }
  renderOriginTradeRoutes(result, originName, tradeRanking, destinationName);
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

function appendSettlementRows(body, settlements, emptyMessage) {
  body.replaceChildren();
  if (!settlements.length) {
    appendEmptyRow(body, 5, emptyMessage);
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

function renderSettlements() {
  const settlements = getSettlements();
  const isUnavailable = (settlement) => {
    const status = (settlement.status || "").toLocaleLowerCase();
    return (
      !status ||
      status === "unavailable" ||
      status === "no public market data"
    );
  };
  const unavailable = settlements.filter(isUnavailable);
  const publicMarkets = settlements.filter(
    (settlement) => !isUnavailable(settlement),
  );
  appendSettlementRows(
    byId("settlements"),
    publicMarkets,
    settlements.length
      ? "No locations with public market data are listed."
      : "No settlement catalog is available.",
  );
  appendSettlementRows(
    byId("unavailable-settlements"),
    unavailable,
    "No locations without public market data are listed.",
  );
  const unavailablePanel = byId("unavailable-settlements-panel");
  unavailablePanel.hidden = unavailable.length === 0;
  byId("unavailable-settlements-summary").textContent =
    `Markets without public data (${fmt(unavailable.length)})`;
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
}

function loadCityHistoryCommodities(history) {
  const select = byId("city-history-commodity");
  const previous = select.value;
  const cityMarkets = [
    ...(snapshot?.markets || []),
    ...(snapshot?.stale_markets || []),
  ].filter((market) => sameCityName(market.city_name, selectedCity));
  const commodities = [
    ...new Set(
      [
        ...cityMarkets.flatMap((market) =>
          (market.commodities || []).map((item) => item.commodity),
        ),
        ...(findImageSnapshot(selectedCity)?.commodities || []).map(
          (item) => item.commodity,
        ),
        ...(history?.observations || []).flatMap((observation) =>
          Object.keys(observation.commodities || {}),
        ),
      ].filter((commodity) => typeof commodity === "string" && commodity.trim()),
    ),
  ].sort((first, second) => first.localeCompare(second));
  select.replaceChildren();
  if (!commodities.length) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "No commodities available";
    option.disabled = true;
    select.append(option);
    return;
  }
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
    clearCityHistory(
      "Trend history is not published for this city yet. Commodity choices use captured city data; trends require scheduled live-market refreshes.",
    );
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
          clearCityHistory(
            "No trend history file yet. Commodities remain selectable; observations begin with a published refresh.",
          );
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
  loadCityHistoryCommodities(null);
  clearCityHistory("Loading published market history…");
  void loadCityHistory(cityName);
  panel.scrollIntoView({ behavior: "smooth", block: "start" });
}

function render() {
  if (!snapshot) return;
  const tradeRanking = getRankedTradeDeals();
  renderTopDeals(tradeRanking);
  renderResourceRoutes(tradeRanking);
  renderRoute(tradeRanking);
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
  readBuildProfiles();
  readMissionPresets();
  readPlannerSettings();
  readPanelStates();
  try {
    const response = await fetch("./data/market-data.json", { cache: "no-store" });
    if (!response.ok) throw new Error(`Snapshot request failed (${response.status}).`);
    snapshot = await response.json();
    loadSelectors();
    renderArjContainerTypes();
    renderDataHealth();
    render();
    void loadMarketTendencies();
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
    byId("unavailable-settlements").replaceChildren();
    byId("unavailable-settlements-panel").hidden = true;
    appendEmptyRow(byId("top-deals"), 14, "Refresh the CSV catalog and publish docs/data/market-data.json.");
    appendEmptyRow(byId("settlements"), 5, "Refresh the CSV catalog and publish docs/data/market-data.json.");
    appendEmptyRow(byId("unavailable-settlements"), 5, "Refresh the CSV catalog and publish docs/data/market-data.json.");
  }
}

byId("ship").addEventListener("change", () => {
  const activeProfile = getActiveBuildProfile();
  if (activeProfile && activeProfile.ship !== byId("ship").value) {
    activeBuildProfileId = "";
    updateBuildProfileOptions();
    savePlannerSettings();
  }
  const ship = currentShip();
  if (ship) {
    byId("containers").value = ship.max_containers;
    byId("cargo-load").value = "";
    byId("passenger-containers").value = "0";
    for (const type of SPECIAL_ARJ_TYPES) {
      byId(type.id).value = "0";
    }
  }
  updateCargoCapacity();
  loadPerformanceFields();
  updateFleetConfigSummary();
  updateMissionPresetOptions();
  invalidateMissionProposal();
  render();
});
byId("build-profile").addEventListener("change", () => {
  const previousShip = byId("ship").value;
  activeBuildProfileId = byId("build-profile").value;
  const profile = getActiveBuildProfile();
  if (profile) byId("ship").value = profile.ship;
  const ship = currentShip();
  if (!ship) {
    setStatus("The selected build profile refers to an unavailable ship.", "error");
    activeBuildProfileId = "";
    updateBuildProfileOptions();
    return;
  }
  if (ship.ship !== previousShip) {
    byId("containers").value = ship.max_containers;
    byId("passenger-containers").value = "0";
    for (const type of SPECIAL_ARJ_TYPES) {
      byId(type.id).value = "0";
    }
  }
  loadPerformanceFields();
  updateCargoCapacity();
  updatePassengerContainerControls();
  updateFleetConfigSummary();
  updateMissionPresetOptions();
  invalidateMissionProposal();
  savePlannerSettings();
  render();
});
byId("containers").addEventListener("input", () => {
  byId("cargo-load").value = "";
  updateCargoCapacity();
  updatePassengerContainerControls("cargo");
  updateFleetConfigSummary();
  invalidateMissionProposal();
  render();
});
byId("w6-bay0-layout").addEventListener("change", () => {
  const ship = currentShip();
  if (ship?.ship !== "W-6 Manx") return;
  byId("base-cargo-mt").value = getBaseCargoCapacity(ship) ?? "";
  byId("passenger-capacity").value = getInternalPassengerCapacity(ship) ?? "";
  if (!savePerformanceFields()) {
    loadPerformanceFields();
    return;
  }
  updateCargoCapacity();
  updatePassengerContainerControls();
  updateFleetConfigSummary();
  invalidateMissionProposal();
  render();
});
byId("ship-rented").addEventListener("change", () => {
  updateRentalControls();
  updateFleetConfigSummary();
  savePlannerSettings();
  render();
});
byId("containers-rented").addEventListener("change", () => {
  updateRentalControls();
  updateFleetConfigSummary();
  savePlannerSettings();
  render();
});
byId("passenger-containers-rented").addEventListener("change", () => {
  updateRentalControls();
  updateFleetConfigSummary();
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
byId("passenger-containers").addEventListener("input", () => {
  updateCargoCapacity("passenger");
  updatePassengerContainerControls("passenger");
  updateFleetConfigSummary();
  invalidateMissionProposal();
  render();
});
for (const type of SPECIAL_ARJ_TYPES) {
  byId(type.id).addEventListener("input", () => {
    updateCargoCapacity(type.key);
    updatePassengerContainerControls(type.key);
    updateFleetConfigSummary();
    invalidateMissionProposal();
    render();
  });
}
byId("mission-mode").addEventListener("change", () => {
  updateQuickMissionFields();
  invalidateMissionProposal();
});
[
  "target-passengers",
  "target-aft-mt",
  "target-top-mt",
  "target-fuel-kg",
  "target-munitions",
].forEach((id) =>
  byId(id).addEventListener("input", invalidateMissionProposal),
);
byId("preview-mission").addEventListener("click", previewMissionConfiguration);
byId("apply-mission").addEventListener("click", applyMissionConfiguration);
byId("saved-mission-preset").addEventListener("change", () => {
  const preset = missionPresets.find(
    (item) => item.id === byId("saved-mission-preset").value,
  );
  byId("mission-preset-name").value = preset?.name || "";
  invalidateMissionProposal();
});
byId("preview-saved-mission").addEventListener("click", previewSavedMissionPreset);
byId("save-mission-preset").addEventListener("click", saveMissionPreset);
byId("delete-mission-preset").addEventListener("click", deleteMissionPreset);
byId("save-build-profile").addEventListener("click", saveBuildProfile);
byId("use-standard-build").addEventListener("click", useStandardBuildProfile);
byId("city-history-commodity").addEventListener("change", renderCityHistory);
byId("city-history-metric").addEventListener("change", renderCityHistory);
[
  "base-cargo-mt",
  "max-containers",
  "container-mt",
  "cruise-speed",
  "fuel-empty",
  "fuel-per-mt",
  "fuel-price",
  "ship-rent-rate",
  "container-rent-rate",
  "passenger-capacity",
  "passenger-container-slots",
  "passenger-container-capacity",
  "passenger-container-rent-rate",
].forEach((id) =>
  byId(id).addEventListener("input", () => {
    invalidateMissionProposal();
    render();
  }),
);
byId("save-settings").addEventListener("click", savePerformanceFields);
byId("download-settings").addEventListener("click", downloadPerformanceCsv);
byId("close-city-details").addEventListener("click", () => {
  selectedCity = "";
  byId("city-details").hidden = true;
});

initializeResourceScrollbars();
initialize();
