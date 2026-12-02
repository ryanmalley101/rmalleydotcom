import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseApplianceOption, computeComparison, computeSolution, drivesForArray, retentionMultiplier, type ApplianceOption, type SolutionInputs } from "../model";
import { defaultSolution, normalizeScenario, normalizeSolution, withAnalytics } from "../defaults";
import { seedOnprem, seedVerkada, scenario, round, NO_ESCALATION } from "./helpers";

// Pins the headline numbers of the comparison a first-time visitor sees
// (on-prem Milestone/Axis incumbent vs. Verkada). Any change to these is a
// change to what the tool tells people, so update them deliberately and
// note the new totals in the commit message.
test("default comparison snapshot", () => {
  const c = computeComparison(scenario({ incumbent: "a" }), seedOnprem("a"), seedVerkada("b"));
  assert.deepEqual(
    { a: round(c.a.total), b: round(c.b.total), crossover: c.crossoverYear },
    // B was 520,015 before Verkada's connector models: the CC500-8TB fits its
    // 20-camera sites for less than the CC700 it used to be priced at. Both
    // rose by the same 15,515 when electricity was added (equal by default).
    // A was 995,387 and B 519,496 before discounts defaulted to 0% (from 25%
    // on-prem and 30% cloud), pricing both sides at list.
    { a: 1065314, b: 624811, crossover: 2 },
  );
});

test("electricity is equal for both solutions by default, so it never moves the gap", () => {
  const scn = scenario({ incumbent: "a" });
  const a = seedOnprem("a"), b = seedVerkada("b");
  const c = computeComparison(scn, a, b);
  assert.ok(c.a.totalsByCategory.Electricity > 0);
  assert.equal(round(c.a.totalsByCategory.Electricity), round(c.b.totalsByCategory.Electricity));
  const off = computeComparison({ ...scn, electricityRatePerKwh: 0 }, a, b);
  assert.equal(round(c.a.total - c.b.total), round(off.a.total - off.b.total));
});

test("electricity is cameras x watts x 8,760 hours x rate, from year 1", () => {
  const scn = scenario({ incumbent: "a", cameras: 100, electricityRatePerKwh: 0.2, laborEscalationPct: 0, horizonYears: 3 });
  const a = { ...seedOnprem("a"), powerWattsPerCam: 25 }, b = { ...seedVerkada("b"), powerWattsPerCam: 10 };
  const c = computeComparison(scn, a, b);
  assert.equal(c.a.byYear[0].Electricity, 0);
  assert.equal(round(c.a.byYear[1].Electricity), round(100 * 25 * 8.76 * 0.2));
  assert.equal(round(c.a.totalsByCategory.Electricity - c.b.totalsByCategory.Electricity), round(3 * 100 * 15 * 8.76 * 0.2));
});

test("staff time is reported separately and sums back to the total", () => {
  const c = computeComparison(scenario({ incumbent: "a" }), seedOnprem("a"), seedVerkada("b"));
  for (const r of [c.a, c.b]) {
    assert.equal(round(r.cashTotal + r.staffTimeTotal), round(r.total));
    assert.equal(round(r.staffTimeTotal), round(r.totalsByCategory["Admin labor"] + r.totalsByCategory["Investigations"]));
  }
});

test("a fresh deployment's first refresh comes one full cycle after year 0", () => {
  const scn = scenario({ ...NO_ESCALATION, horizonYears: 10 });
  const onprem = seedOnprem("a"); // 5-year cycle, 2 years until next refresh
  const fresh = computeSolution(scn, onprem, false);
  const onePurchase = fresh.byYear[0]["Hardware (initial & refresh)"];
  // Years 0 and 5, not 0, 2, and 7.
  assert.equal(round(fresh.totalsByCategory["Hardware (initial & refresh)"]), round(onePurchase * 2));

  const cloud = seedVerkada("b"); // 7-year cycle, 2 years until next refresh
  const freshCloud = computeSolution(scn, cloud, false);
  const cloudOne = freshCloud.byYear[0]["Hardware (initial & refresh)"];
  assert.equal(round(freshCloud.totalsByCategory["Hardware (initial & refresh)"]), round(cloudOne * 2)); // years 0 and 7
});

test("the incumbent still refreshes on its own offset", () => {
  const scn = scenario({ ...NO_ESCALATION, horizonYears: 10 });
  const onprem = seedOnprem("a");
  const inc = computeSolution(scn, onprem, true);
  const onePurchase = computeSolution(scn, onprem, false).byYear[0]["Hardware (initial & refresh)"];
  assert.equal(round(inc.totalsByCategory["Hardware (initial & refresh)"]), round(onePurchase * 2)); // years 2 and 7
});

const yearZero = (sol: Parameters<typeof computeSolution>[1], overrides = {}) =>
  computeSolution(scenario({ ...NO_ESCALATION, ...overrides }), sol, false).byYear[0];

test("on a new site every newly deployed side buys its cameras", () => {
  const onprem = seedOnprem("a");
  const verkada = seedVerkada("b");
  const greenfield = { existingCamerasReusable: false };
  assert.equal(round(yearZero(onprem, greenfield)["Cameras"]), round(100 * onprem.cameraCost * (1 - onprem.discountPct / 100)));
  const cloud = yearZero(verkada, greenfield);
  assert.equal(round(cloud["Cameras"]), round(100 * verkada.cameraCost * (1 - verkada.discountPct / 100)));
  assert.ok(cloud["Hardware (initial & refresh)"] > 0, "a connector setup still needs its connectors");
});

test("with reusable cameras, only sides that choose to replace them buy cameras", () => {
  const onprem = seedOnprem("a");
  assert.equal(yearZero(onprem)["Cameras"], 0);
  assert.ok(yearZero({ ...onprem, onpremCameraStrategy: "replace" })["Cameras"] > 0);
  assert.equal(yearZero(seedVerkada("b"))["Cameras"], 0);
  const rip = yearZero({ ...seedVerkada("b"), migrationStrategy: "ripReplace" });
  assert.ok(rip["Cameras"] > 0);
  assert.equal(rip["Installation"], 100 * seedVerkada("b").bulkInstallLaborCost, "install labor is reported as Installation");
  assert.equal(rip["Hardware (initial & refresh)"], 0, "native cameras need no connector");
});

test("a connector only inherits the incumbent's fleet when cameras are reused", () => {
  const onprem = { ...seedOnprem("a"), fleetHalfLifeYears: 3, warrantyYears: 0 };
  const verkada = seedVerkada("b");
  const reused = computeComparison(scenario({ incumbent: "a" }), onprem, verkada);
  const greenfield = computeComparison(scenario({ incumbent: "a", existingCamerasReusable: false }), onprem, verkada);
  const purchase = 100 * verkada.cameraCost * (1 - verkada.discountPct / 100);
  const greenfieldReplacements = greenfield.b.totalsByCategory["Cameras"] - purchase;
  // Reused: failures follow the incumbent's short half-life and lapsed warranty.
  // New site: Verkada's own, longer-lived, in-warranty fleet.
  assert.ok(reused.b.totalsByCategory["Cameras"] > greenfieldReplacements * 2);
});

test("purchases that outlast the horizon are credited for their unused share", () => {
  const sol = { ...seedVerkada("b"), supportAddonPerCamYr: 0, migrationStrategy: "ripReplace" as const };
  const scn = scenario({ ...NO_ESCALATION, horizonYears: 6 });
  const r = computeSolution(scn, sol, false);
  const term = sol.tierPrice * (1 - sol.discountPct / 100) * 100;
  // Terms bought at years 0 and 5; the second serves only year 6 of its five.
  assert.equal(round(r.totalsByCategory["Residual value (credit)"]), round(-term * 4 / 5));
  assert.equal(round(r.cumulative[6]), round(r.total));

  const off = computeSolution({ ...scn, creditResidualValue: false }, sol, false);
  assert.equal(off.totalsByCategory["Residual value (credit)"], 0);
  assert.equal(round(off.total - r.total), round(term * 4 / 5));
});

test("credits show up in the category breakdown", () => {
  const c = computeComparison(scenario({ incumbent: "a" }), seedOnprem("a"), seedVerkada("b"));
  assert.ok(c.activeCategories.includes("Residual value (credit)"));
});

test("replacement cameras can fail again", () => {
  const sol = { ...seedOnprem("a"), fleetHalfLifeYears: 7 };
  const r = computeSolution(scenario({ horizonYears: 10 }), sol, false);
  const originalOnly = 100 * (1 - Math.pow(0.5, 10 / 7));
  // Constant hazard with replacement: about 100 * (1 - 0.5^(1/7)) * 10 swaps.
  assert.ok(r.hardware.cameraSwaps > originalOnly * 1.3);
  assert.equal(round(r.hardware.originalFleetReplacedPct), round(originalOnly));
});

test("an old incumbent fleet is out of warranty from year 1", () => {
  const sol = { ...seedOnprem("a"), warrantyYears: 3 };
  const fresh = computeSolution(scenario({ horizonYears: 1 }), sol, true);
  const old = computeSolution(scenario({ horizonYears: 1, existingFleetAgeYears: 5 }), sol, true);
  assert.ok(old.totalsByCategory["Cameras"] > fresh.totalsByCategory["Cameras"] * 2);
});

test("a side reusing the incumbent's cameras starts on the incumbent's reliability", () => {
  const verkada = seedVerkada("b");
  const shortLived = { ...seedOnprem("a"), fleetHalfLifeYears: 2, warrantyYears: 0 };
  const c = computeComparison(scenario({ incumbent: "a" }), shortLived, verkada);
  const ownFleet = computeSolution(scenario(), verkada, false);
  assert.ok(c.b.hardware.cameraSwaps > ownFleet.hardware.cameraSwaps * 2);
});

test("misc items apply to the incumbent and can land in a chosen year", () => {
  const scn = scenario({ ...NO_ESCALATION });
  const base = { ...seedOnprem("a"), miscItems: [] };
  const withItems = {
    ...base,
    miscItems: [
      { id: "1", label: "Replace EOL NVRs", amount: 50000, timing: "upfront" as const },
      { id: "2", label: "VMS upgrade", amount: 20000, timing: "once" as const, year: 3 },
      { id: "3", label: "Insurance credit", amount: -1000, timing: "recurring" as const },
    ],
  };
  const before = computeSolution(scn, base, true);
  const after = computeSolution(scn, withItems, true);
  assert.equal(round(after.total - before.total), 50000 + 20000 - 1000 * 10);
  assert.equal(round(after.cumulative[3] - after.cumulative[2] - (before.cumulative[3] - before.cumulative[2])), 20000 - 1000);
});

test("cleared or invalid inputs can't break the totals", () => {
  const broken = { ...seedOnprem("a"), fleetHalfLifeYears: 0, refreshCycleYears: 0, serverCapacity: 0, tierYears: Number.NaN };
  const r = computeSolution(scenario({ horizonYears: 0, cameras: 0 }), broken, false);
  assert.equal(r.cumulative.length, 2, "a zero horizon is clamped to one year");
  assert.ok(Number.isFinite(r.total));
  const c = computeComparison(scenario({ horizonYears: 10.6 as number }), broken, seedVerkada("b"));
  assert.equal(c.labels.length, 12, "horizon rounds to a whole number of years");
  assert.ok(Number.isFinite(c.a.total) && Number.isFinite(c.b.total));
});

test("zero spare servers means zero", () => {
  const sol = seedOnprem("a");
  const none = computeSolution(scenario({ spareServers: 0 }), sol, false).hardware.units;
  const one = computeSolution(scenario({ spareServers: 1 }), sol, false).hardware.units;
  assert.equal(one - none, 1);
});

test("the per-year breakdown sums to the total", () => {
  const c = computeComparison(scenario({ incumbent: "a" }), seedOnprem("a"), seedVerkada("b"));
  const sum = c.a.byYear.reduce((t, yr) => t + Object.values(yr).reduce((a, b) => a + b, 0), 0);
  assert.equal(round(sum), round(c.a.total));
});

test("an incumbent cloud license renews when its current term ends", () => {
  const sol = { ...seedVerkada("b"), supportAddonPerCamYr: 0 };
  const scn = scenario({ ...NO_ESCALATION, creditResidualValue: false });
  const term = sol.tierPrice * (1 - sol.discountPct / 100) * 100;
  const asBefore = computeSolution(scn, sol, true);
  assert.equal(round(asBefore.totalsByCategory["Licenses/subscription"]), round(term), "default: renews at year 5 only");
  const soon = computeSolution(scn, { ...sol, yearsUntilLicenseRenewal: 1 }, true);
  assert.equal(round(soon.totalsByCategory["Licenses/subscription"]), round(term * 2), "renews at years 1 and 6");
  const fresh = computeSolution(scn, { ...sol, yearsUntilLicenseRenewal: 1 }, false);
  assert.equal(round(fresh.totalsByCategory["Licenses/subscription"]), round(term * 2), "ignored for a new purchase: years 0 and 5");
});

test("an old link's single escalation rate carries into all three", () => {
  const legacy: Record<string, unknown> = { ...scenario(), annualEscalationPct: 5 };
  delete legacy.laborEscalationPct;
  delete legacy.hardwareEscalationPct;
  delete legacy.licenseEscalationPct;
  const n = normalizeScenario(legacy as never);
  assert.deepEqual([n.laborEscalationPct, n.hardwareEscalationPct, n.licenseEscalationPct], [5, 5, 5]);
  assert.equal("annualEscalationPct" in n, false);
});

test("each escalation rate only moves its own costs", () => {
  const sol = seedOnprem("a");
  const base = computeSolution(scenario({ ...NO_ESCALATION }), sol, true);
  const hwOnly = computeSolution(scenario({ ...NO_ESCALATION, hardwareEscalationPct: 10 }), sol, true);
  assert.equal(round(hwOnly.totalsByCategory["Admin labor"]), round(base.totalsByCategory["Admin labor"]));
  assert.equal(round(hwOnly.totalsByCategory["Licenses/subscription"]), round(base.totalsByCategory["Licenses/subscription"]));
  assert.ok(hwOnly.totalsByCategory["Hardware (initial & refresh)"] > base.totalsByCategory["Hardware (initial & refresh)"]);
});

test("RAID levels buy the right number of drives", () => {
  // 100 TB usable on 16 TB drives = 7 data drives.
  assert.equal(drivesForArray(100, "none", 16, 8), 7);
  assert.equal(drivesForArray(100, "raid1", 16, 8), 14);
  assert.equal(drivesForArray(100, "raid5", 16, 8), 8); // one 8-drive array: 7 data + 1 parity
  assert.equal(drivesForArray(100, "raid6", 16, 8), 11); // 7 data drives need two arrays (6 data each max), 2 parity each
  assert.equal(drivesForArray(1, "raid10", 16, 8), 4, "minimum array size");
  assert.equal(drivesForArray(1, "raid6", 16, 8), 4, "minimum array size");
});

test("each active recording server gets its own array", () => {
  const sol = { ...seedOnprem("a"), raidLevel: "raid10" as const };
  const r = computeSolution(scenario({ cameras: 20, sites: 5 }), sol, false);
  // 5 sites -> 5 active servers + 1 spare; each needs a 4-drive RAID 10 array.
  assert.equal(r.hardware.storageTB, 5 * 4 * 16);
});

test("retention pricing: no discount below 30 days, and flat vendors don't scale", () => {
  assert.equal(retentionMultiplier(7), 1);
  assert.ok(retentionMultiplier(90) > 1.5);
  const sol: SolutionInputs = { ...seedVerkada("b"), supportAddonPerCamYr: 0, retentionPricing: "scaled" };
  const lic = (s: SolutionInputs, days: number) => computeSolution(scenario({ retentionDays: days }), s, false).byYear[0]["Licenses/subscription"];
  assert.ok(lic(sol, 90) > lic(sol, 30));
  assert.equal(lic({ ...sol, retentionPricing: "flat" }, 90), lic(sol, 30));
});

test("server software and management servers ride along with every server purchase", () => {
  const sol = seedOnprem("a");
  const scn = scenario({ ...NO_ESCALATION, creditResidualValue: false });
  const base = computeSolution(scn, sol, false);
  const extra = computeSolution(scn, { ...sol, serverSoftwareCost: 1000, managementServers: 1 }, false);
  const disc = 1 - sol.discountPct / 100;
  // Software on all recording servers plus the management server, and the management server itself.
  const perPurchase = (1000 * (base.hardware.units + 1) + sol.serverCost) * disc;
  // Two purchases in ten years: year 0 and the year-5 refresh.
  assert.equal(round(extra.totalsByCategory["Hardware (initial & refresh)"] - base.totalsByCategory["Hardware (initial & refresh)"]), round(perPurchase * 2));
  assert.equal(extra.hardware.managementServers, 1);
});

test("network cost is charged per site every year", () => {
  const sol = { ...seedVerkada("b"), networkCostPerSiteYr: 600 };
  const r = computeSolution(scenario({ ...NO_ESCALATION }), sol, false);
  assert.equal(round(r.totalsByCategory["Network / bandwidth"]), 600 * 5 * 10);
});

test("on-prem analytics is off by default and brings its cost and faster search together", () => {
  const sol = seedOnprem("a");
  assert.equal(sol.analyticsEnabled, false);
  const scn = scenario({ ...NO_ESCALATION });
  const off = computeSolution(scn, sol, false);
  const onSol = withAnalytics(sol, true);
  assert.equal(onSol.investigationHrsPerIncident, 0.75, "faster with-search hours");
  const on = computeSolution(scn, onSol, false);
  assert.ok(on.totalsByCategory["Hardware (initial & refresh)"] > off.totalsByCategory["Hardware (initial & refresh)"]);
  assert.ok(on.totalsByCategory["Investigations"] < off.totalsByCategory["Investigations"]);
  assert.equal(withAnalytics(onSol, false).investigationHrsPerIncident, 3, "switching off restores the default");
  assert.equal(withAnalytics({ ...sol, investigationHrsPerIncident: 2 }, true).investigationHrsPerIncident, 2, "a user's own value stands");
});

test("analytics hardware is sized by cameras, not sites", () => {
  const sol = { ...seedOnprem("a"), analyticsEnabled: true, analyticsApplianceCapacity: 50 };
  const hw = (sites: number) => computeSolution(scenario({ ...NO_ESCALATION, sites }), { ...sol, serverCost: 0, storageCostPerTB: 0 }, false).byYear[0]["Hardware (initial & refresh)"];
  assert.equal(round(hw(1)), round(hw(50)));
});

test("older links that carried analytics costs keep analytics on", () => {
  const { analyticsEnabled: _omit, ...legacy } = seedOnprem("a");
  void _omit;
  assert.equal(normalizeSolution(legacy as never).analyticsEnabled, true);
});

test("incumbent pays nothing at year 0", () => {
  const r = computeSolution(scenario(), seedOnprem("a"), true);
  assert.equal(r.cumulative[0], 0);
});

test("non-incumbent on-prem pays its perpetual license at year 0", () => {
  const sol = seedOnprem("a");
  const r = computeSolution(scenario({ ...NO_ESCALATION }), sol, false);
  const expected = (sol.baseLicense + sol.deviceLicense * 100) * (1 - sol.discountPct / 100);
  assert.equal(round(r.byYear[0]["Licenses/subscription"]), round(expected));
  const withAnalytics = computeSolution(scenario({ ...NO_ESCALATION }), { ...sol, analyticsEnabled: true }, false);
  assert.equal(round(withAnalytics.byYear[0]["Licenses/subscription"]), round(expected + sol.analyticsSoftwareCostPerCam * 100 * (1 - sol.discountPct / 100)));
});

test("cloud license is billed as a lump sum at purchase and each renewal", () => {
  const sol = { ...seedVerkada("b"), supportAddonPerCamYr: 0 };
  const scn = scenario({ ...NO_ESCALATION, horizonYears: 10 });
  const r = computeSolution(scn, sol, false);
  const term = sol.tierPrice * (1 - sol.discountPct / 100) * 100;
  // Year 0 and year 5; the year-10 renewal falls on the horizon's last year and is skipped.
  assert.equal(round(r.totalsByCategory["Licenses/subscription"]), round(term * 2));
  assert.equal(round(r.cumulative[0] - 0), round(r.cumulative[0]));
});

test("incumbent cloud skips its first term but still renews", () => {
  const sol = { ...seedVerkada("b"), supportAddonPerCamYr: 0 };
  const r = computeSolution(scenario({ ...NO_ESCALATION }), sol, true);
  const term = sol.tierPrice * (1 - sol.discountPct / 100) * 100;
  assert.equal(round(r.totalsByCategory["Licenses/subscription"]), round(term));
});

test("crossover search starts at year 0", () => {
  const c = computeComparison(scenario({ incumbent: "a" }), seedOnprem("a"), seedVerkada("b"));
  // A starts at $0 (incumbent) below B, then passes it.
  assert.ok(c.a.cumulative[0] < c.b.cumulative[0]);
  assert.equal(c.crossoverYear, 2);
  assert.deepEqual(c.laterCrossoverYears, []);
});

test("normalizeSolution backfills missing fields and migrates legacy misc costs", () => {
  const legacy = { id: "a", name: "Old", model: "onprem", miscUpfrontCost: 500, miscAnnualCost: 50 } as never;
  const n = normalizeSolution(legacy);
  assert.equal(n.serverCost, defaultSolution("a", "Old", "onprem").serverCost);
  assert.deepEqual(n.miscItems.map((i) => [i.amount, i.timing]), [[500, "upfront"], [50, "recurring"]]);
});

// ---------------------------------------------------------------------------
// An incumbent whose refresh or renewal is due now

test("an incumbent whose server refresh is due now buys at year 0, then every cycle", () => {
  const scn = scenario({ incumbent: "a" });
  const due = computeSolution(scn, { ...seedOnprem("a"), yearsUntilNextRefresh: 0 }, true);
  const hw = due.byYear.map((y) => y["Hardware (initial & refresh)"] > 0);
  assert.deepEqual(hw.map((b, y) => (b ? y : -1)).filter((y) => y >= 0), [0, 5]);
  // Its perpetual license is still owned: nothing at year 0 but the hardware.
  assert.equal(due.byYear[0]["Licenses/subscription"], 0);
});

test("an incumbent cloud side due now renews its license and connectors at year 0", () => {
  const scn = scenario({ incumbent: "b" });
  const sol = { ...seedVerkada("b"), yearsUntilLicenseRenewal: 0, yearsUntilNextApplianceRefresh: 0 };
  const due = computeSolution(scn, sol, true);
  const later = computeSolution(scn, { ...sol, yearsUntilLicenseRenewal: 1, yearsUntilNextApplianceRefresh: 1 }, true);
  assert.ok(due.byYear[0]["Licenses/subscription"] > 0);
  assert.ok(due.byYear[0]["Hardware (initial & refresh)"] > 0);
  assert.equal(later.byYear[0]["Licenses/subscription"], 0);
  assert.equal(later.byYear[0]["Hardware (initial & refresh)"], 0);
});

// ---------------------------------------------------------------------------
// Connector models

const MODELS: ApplianceOption[] = [
  { id: "s30", label: "Small 30d", cost: 4499, capacity: 10, retentionDays: 30 },
  { id: "m30", label: "Mid 30d", cost: 6999, capacity: 25, retentionDays: 30 },
  { id: "m60", label: "Mid 60d", cost: 7999, capacity: 25, retentionDays: 60 },
  { id: "l30", label: "Large 30d", cost: 9999, capacity: 50, retentionDays: 30 },
];

test("the cheapest connector model that covers the cameras is used", () => {
  // 20 cameras a site: one mid unit each beats one large or two small.
  assert.equal(chooseApplianceOption(MODELS, { cameras: 100, sites: 5, retentionDays: 30 })!.option.id, "m30");
  // 400 cameras at one site: 8 large (79,992) beats 16 mid (111,984).
  assert.equal(chooseApplianceOption(MODELS, { cameras: 400, sites: 1, retentionDays: 30 })!.option.id, "l30");
  assert.equal(chooseApplianceOption([], { cameras: 100, sites: 5, retentionDays: 30 }), null);
});

test("retention past a model's days spreads its storage over fewer cameras", () => {
  // At 60 days a 30-day mid unit holds 12 cameras, so 20-camera sites need two
  // (13,998 a site); the 60-day mid tier still holds 25 (7,999).
  const pick = chooseApplianceOption(MODELS, { cameras: 100, sites: 5, retentionDays: 60 })!;
  assert.equal(pick.option.id, "m60");
  assert.equal(pick.units, 5);
  // A model without retention days doesn't care.
  const flat = chooseApplianceOption([{ ...MODELS[1], retentionDays: null }], { cameras: 100, sites: 5, retentionDays: 90 })!;
  assert.equal(flat.units, 5);
});

test("connector models replace the single connector price, and an empty list falls back to it", () => {
  const scn = scenario({ ...NO_ESCALATION, incumbent: "none", creditResidualValue: false, horizonYears: 5 });
  const sol = { ...seedVerkada("b"), applianceOptions: MODELS };
  const disc = 1 - sol.discountPct / 100;
  assert.equal(round(computeSolution(scn, sol, false).byYear[0]["Hardware (initial & refresh)"]), round(6999 * disc * 5));
  const single = computeSolution(scn, { ...sol, applianceOptions: [] }, false);
  assert.equal(round(single.byYear[0]["Hardware (initial & refresh)"]), round(sol.applianceCost * disc * 5));
  assert.equal(computeSolution(scn, sol, false).hardware.unitsModel, "Mid 30d");
});

test("Verkada's license is flat, and longer retention costs connector hardware instead", () => {
  const sol = seedVerkada("b");
  const at = (days: number) => computeSolution(scenario({ incumbent: "none", retentionDays: days }), sol, false).totalsByCategory;
  assert.equal(at(60)["Licenses/subscription"], at(30)["Licenses/subscription"]);
  assert.ok(at(60)["Hardware (initial & refresh)"] > at(30)["Hardware (initial & refresh)"]);
});

// ---------------------------------------------------------------------------
// Separate hardware and license discounts

test("the license discount moves only license lines, the hardware discount only hardware", () => {
  const scn = scenario({ incumbent: "none" });
  for (const base of [seedOnprem("a"), seedVerkada("b")]) {
    const t = computeSolution(scn, base, false).totalsByCategory;
    const lic = computeSolution(scn, { ...base, licenseDiscountPct: base.licenseDiscountPct + 10 }, false).totalsByCategory;
    assert.ok(lic["Licenses/subscription"] < t["Licenses/subscription"], base.model);
    assert.equal(lic["Hardware (initial & refresh)"], t["Hardware (initial & refresh)"], base.model);
    assert.equal(lic["Cameras"], t["Cameras"], base.model);
    const hw = computeSolution(scn, { ...base, discountPct: base.discountPct + 10 }, false).totalsByCategory;
    assert.equal(hw["Licenses/subscription"], t["Licenses/subscription"], base.model);
    assert.ok(hw["Hardware (initial & refresh)"] < t["Hardware (initial & refresh)"], base.model);
  }
});

test("an old link's single discount carries into the license discount", () => {
  const old = { ...seedVerkada("b"), discountPct: 17 } as Partial<ReturnType<typeof seedVerkada>>;
  delete old.licenseDiscountPct;
  delete old.applianceOptions;
  const sol = normalizeSolution(old as ReturnType<typeof seedVerkada>);
  assert.equal(sol.licenseDiscountPct, 17);
  assert.deepEqual(sol.applianceOptions, []);
  // And even without normalizing, the model reads it the same way.
  const scn = scenario({ incumbent: "none" });
  assert.equal(computeSolution(scn, old as ReturnType<typeof seedVerkada>, false).total, computeSolution(scn, sol, false).total);
});
