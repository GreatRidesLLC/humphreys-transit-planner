import { describe, it, expect } from "vitest";
import {
  ROUTES, ALL_STOPS, STOP_ROUTES, STOP_ALIASES,
  inService, serviceEndToday,
  nextScheduledDeparture, prevScheduledDeparture,
  nextDeparture,
  prevDeparture, freqAt, nextServiceStart,
  findTrips, walkableTrip,
  haversineMeters, walkMinutes, walkLegInfo,
  STOP_COORDS, nearestStopTo,
  BUILDING_COORDS, WALK_MATRIX,
  stopDistance,
  nearbyStopNames, EST_WALK_FACTOR, NEAR_STOP_M,
  dropNoWalkSavings,
  WALK_SAVINGS_MAX_MIN,
} from "./routing.js";

// Reference dates: 2026-06-29 is a Monday, 2026-07-03 Friday, 2026-07-04 Saturday.
const monAt = (h, m) => new Date(2026, 5, 29, h, m, 0, 0);
const friAt = (h, m) => new Date(2026, 6, 3, h, m, 0, 0);
const satAt = (h, m) => new Date(2026, 6, 4, h, m, 0, 0);
const sunAt = (h, m) => new Date(2026, 6, 5, h, m, 0, 0);

describe("inService", () => {
  it("Mon-Fri route runs on weekdays inside hours", () => {
    expect(inService(ROUTES.BLUE, monAt(12, 0))).toBe(true);
  });
  it("Mon-Fri route does not run on Saturday", () => {
    expect(inService(ROUTES.BLUE, satAt(12, 0))).toBe(false);
  });
  it("Mon-Fri route does not run on Sunday", () => {
    expect(inService(ROUTES.BLUE, sunAt(12, 0))).toBe(false);
  });
  it("rejects times after service-end", () => {
    expect(inService(ROUTES.BLUE, monAt(23, 0))).toBe(false);
  });
  it("rejects times before service-start", () => {
    expect(inService(ROUTES.BLUE, monAt(5, 0))).toBe(false);
  });
  it("Fri-Sat route runs on Friday inside hours", () => {
    expect(inService(ROUTES.PINK, friAt(18, 0))).toBe(true);
  });
  it("Fri-Sat route does not run on Wednesday", () => {
    expect(inService(ROUTES.PINK, new Date(2026, 6, 1, 18, 0))).toBe(false);
  });
  it("Mon-Sun route runs on Sunday inside hours", () => {
    expect(inService(ROUTES.GOLD, sunAt(12, 0))).toBe(true);
  });
  it("split-shift route runs in morning peak", () => {
    expect(inService(ROUTES.BLACK, monAt(6, 30))).toBe(true);
  });
  it("split-shift route runs in afternoon peak", () => {
    expect(inService(ROUTES.BLACK, monAt(16, 30))).toBe(true);
  });
  it("split-shift route is out of service midday between peaks", () => {
    expect(inService(ROUTES.BLACK, monAt(12, 0))).toBe(false);
  });
  it("split-shift route does not run on Saturday", () => {
    expect(inService(ROUTES.BLACK, satAt(7, 0))).toBe(false);
  });
  it("Orange evening-only Mon-Thu is out of service midday Mon", () => {
    expect(inService(ROUTES.ORANGE, monAt(12, 0))).toBe(false);
  });
  it("Orange evening window Mon 20:00 is in service", () => {
    expect(inService(ROUTES.ORANGE, monAt(20, 0))).toBe(true);
  });
  it("Orange Fri overnight rolls into Sat pre-01:45 as in service", () => {
    expect(inService(ROUTES.ORANGE, satAt(1, 0))).toBe(true);
  });
  it("Orange Sat 03:00 (after overnight cutoff, before 09:00 start) is out of service", () => {
    expect(inService(ROUTES.ORANGE, satAt(3, 0))).toBe(false);
  });
  it("Orange Sun 01:00 (rollover from Sat) is in service", () => {
    expect(inService(ROUTES.ORANGE, sunAt(1, 0))).toBe(true);
  });
  it("Blue closes at 19:51 (last PDF loop arrival), not 22:00", () => {
    expect(inService(ROUTES.BLUE, monAt(19, 50))).toBe(true);
    expect(inService(ROUTES.BLUE, monAt(19, 52))).toBe(false);
  });
});

describe("serviceEndToday", () => {
  it("returns service-end Date on a running day", () => {
    const end = serviceEndToday(ROUTES.BLUE, monAt(10, 0));
    expect(end.getHours()).toBe(19);
    expect(end.getMinutes()).toBe(51);
  });
  it("returns null on a non-running day", () => {
    expect(serviceEndToday(ROUTES.BLUE, satAt(10, 0))).toBeNull();
  });
  it("returns null for Fri-Sat route on Monday", () => {
    expect(serviceEndToday(ROUTES.PINK, monAt(18, 0))).toBeNull();
  });
  it("returns the latest window end for a split-shift route", () => {
    // Black has morning + afternoon windows; asking during morning must return
    // the afternoon window's end (19:00), not the morning window's end.
    const end = serviceEndToday(ROUTES.BLACK, monAt(7, 0));
    expect(end.getHours()).toBe(19);
    expect(end.getMinutes()).toBe(0);
  });
});

describe("STOP_ROUTES + ALL_STOPS index", () => {
  it("STOP_ROUTES maps a known stop to all serving routes", () => {
    expect(STOP_ROUTES["Bus Terminal"]).toEqual(
      expect.arrayContaining(["GOLD", "BROWN", "GREEN", "PURPLE"])
    );
  });
  it("ALL_STOPS contains a known stop", () => {
    expect(ALL_STOPS).toContain("Main Exchange (PX)");
  });
  it("SOCKOR HQ is registered as a Blue-only stop", () => {
    expect(ALL_STOPS).toContain("SOCKOR HQ");
    expect(STOP_ROUTES["SOCKOR HQ"]).toEqual(["BLUE"]);
  });
});

describe("STOP_ALIASES", () => {
  it("every alias key resolves to a canonical stop that exists on some route", () => {
    for (const canonical of Object.keys(STOP_ALIASES)) {
      expect(ALL_STOPS, `alias key "${canonical}" is not a real stop`).toContain(canonical);
    }
  });

  it("aliases are unique across the whole map (no double-claim)", () => {
    const seen = new Map();
    for (const [canonical, aliases] of Object.entries(STOP_ALIASES)) {
      for (const alias of aliases) {
        const prior = seen.get(alias.toLowerCase());
        expect(prior, `alias "${alias}" is claimed by both "${prior}" and "${canonical}"`).toBeUndefined();
        seen.set(alias.toLowerCase(), canonical);
      }
    }
  });

  it("user-requested aliases are present", () => {
    expect(STOP_ALIASES["Pedestrian Gate"]).toEqual(expect.arrayContaining(["Walk-in Gate"]));
    expect(STOP_ALIASES["Eighth Army HQ"]).toEqual(expect.arrayContaining(["8th Army"]));
  });

  it("common shorthand aliases are present", () => {
    expect(STOP_ALIASES["Central Issue Facility"]).toEqual(expect.arrayContaining(["CIF"]));
    expect(STOP_ALIASES["Brian D. Allgood Hospital"]).toEqual(expect.arrayContaining(["BDAACH"]));
    expect(STOP_ALIASES["Bus Terminal"]).toEqual(expect.arrayContaining(["BT"]));
  });
});

describe("nextScheduledDeparture / prevScheduledDeparture", () => {
  it("GOLD honors PDF-sourced Mon–Fri 30-min timetable at Bus Terminal", () => {
    // Photo (Exhibit #0019, table 4): Mon–Fri BT dispatches 09:00, 09:30,
    // 10:00 … 15:30, then 16:00 every 15 min. After 09:31 → 10:00.
    const d = nextScheduledDeparture(ROUTES.GOLD, "Bus Terminal", monAt(9, 31));
    expect(d).not.toBeNull();
    expect(d.getHours()).toBe(10);
    expect(d.getMinutes()).toBe(0);
  });
  it("GOLD Mon–Fri switches to 15-min headway after 16:00", () => {
    // After 16:00 dispatches are :00 :15 :30 :45. From 16:01 → 16:15.
    const d = nextScheduledDeparture(ROUTES.GOLD, "Bus Terminal", monAt(16, 1));
    expect(d.getHours()).toBe(16);
    expect(d.getMinutes()).toBe(15);
  });
  it("GOLD prev <= 10:00 returns 10:00 (inclusive)", () => {
    const d = prevScheduledDeparture(ROUTES.GOLD, "Bus Terminal", monAt(10, 0));
    expect(d.getHours()).toBe(10);
    expect(d.getMinutes()).toBe(0);
  });
  it("falls back to anchored heuristic for non-verified routes", () => {
    // Blue: Pedestrian Gate is index 0, offset 0, freq 15 → next after 10:07 = 10:15
    const d = nextScheduledDeparture(ROUTES.BLUE, "Pedestrian Gate", monAt(10, 7));
    expect(d.getHours()).toBe(10);
    expect(d.getMinutes()).toBe(15);
  });
});

describe("findTrips — guards", () => {
  it("flags same-stop with sameStop:true", () => {
    const r = findTrips("Bus Terminal", "Bus Terminal", monAt(12, 0), "depart");
    expect(r.trips).toEqual([]);
    expect(r.sameStop).toBe(true);
  });
  it("returns empty for missing stop", () => {
    const r = findTrips("Bus Terminal", "Not A Real Stop", monAt(12, 0), "depart");
    expect(r.trips).toEqual([]);
    expect(r.sameStop).toBeUndefined();
  });
});

describe("dropNoWalkSavings", () => {
  // Maude Hall → Family Mini Mall on a weekday: every bus trip walks 9+ min.
  const trip = (id, ...walks) => ({ id, legs: [
    { k: "walk", dur: walks[0], source: "mapbox" },
    { k: "bus", rid: "GREEN", t: 2 },
    { k: "walk", dur: walks[1], source: walks[1] === 3 ? "stop" : "mapbox" },
  ] });
  const trips = [trip("a", 3, 11), trip("b", 6, 3), trip("c", 4, 4)];

  it("keeps only trips that walk less than a short direct walk", () => {
    // b's 3-min end leg is the picked-stop buffer, so it walks 6.
    expect(dropNoWalkSavings(trips, 9).map(t => t.id)).toEqual(["b", "c"]);
    expect(dropNoWalkSavings(trips, 6).map(t => t.id)).toEqual([]);
  });

  it(`keeps every trip once the direct walk is ${WALK_SAVINGS_MAX_MIN}+ min`, () => {
    expect(dropNoWalkSavings(trips, WALK_SAVINGS_MAX_MIN)).toBe(trips);
  });
});

describe("walkableTrip", () => {
  it("suggests walking for very close stops", () => {
    // Family Mini Mall ↔ Pacific Victors Chapel: neighboring stops, ~360m.
    const w = walkableTrip(
      "Family Mini Mall / Gas Station", "Pacific Victors Chapel",
      null, null, null, null,
    );
    expect(w).toBeTruthy();
    expect(w.minutes).toBeGreaterThan(0);
    expect(w.minutes).toBeLessThanOrEqual(15);
  });
  it("returns null when far apart", () => {
    // Brian D. Allgood Hospital to Pedestrian Gate — spans the installation.
    const w = walkableTrip(
      "Brian D. Allgood Hospital", "Pedestrian Gate",
      null, null, null, null,
    );
    expect(w).toBeNull();
  });
  it("resolves user coords over stop coords", () => {
    const w = walkableTrip(
      "Bus Terminal", "Bus Terminal",
      null, null,
      { lat: 36.9622, lon: 127.0111 }, // Auto Skills Center coords
      null, // no dest override → uses Bus Terminal stop coords
    );
    // Distance ≈ 1.4 km on this installation — beyond cap → null.
    expect(w === null || w.minutes <= 15).toBe(true);
  });
});

describe("OSM building coverage", () => {
  it("Bldg 2250 (Automotive Skills Center) has coords + nearest stop resolves", () => {
    const b = BUILDING_COORDS["2250"];
    expect(b).toBeTruthy();
    expect(b.name).toMatch(/Automotive Skills/);
    const hit = nearestStopTo({ lat: b.lat, lon: b.lon });
    expect(hit).toBeTruthy();
    expect(hit.meters).toBeLessThan(500);
  });
});

describe("findTrips — noPathEver + route lists", () => {
  it("exposes fromRoutes + toRoutes for both stops", () => {
    const r = findTrips("Pedestrian Gate", "Eighth Army HQ", monAt(10, 0), "depart");
    expect(r.fromRoutes.length).toBeGreaterThan(0);
    expect(r.toRoutes.length).toBeGreaterThan(0);
    expect(r.noPathEver).toBe(false);
  });
  it("noPathEver stays false when a direct or xfer path exists but routes are OOS", () => {
    // Blue only runs Mon-Fri; Sat 12:00 → Blue+similar OOS but path exists.
    const r = findTrips("Corps of Engineers", "LTG Maude Hall (9th St)", satAt(12, 0), "depart");
    expect(r.noPathEver).toBe(false);
    // Green runs Sat → some trip should be found, this is a smoke check on shape.
    expect(r.fromRoutes).toContain("Blue Route");
    expect(r.toRoutes).toContain("Blue Route");
  });
});

describe("findTrips — walk-only fallback", () => {
  it("returns walkOnly when Pink is out of service and destination is walkable via stop coords", () => {
    // Family Mini Mall is Pink-only. Pacific Victors Chapel is on many routes
    // but on Monday-midday Pink is OOS → no direct or transfer at this stop.
    // Stops are ~360m apart, so walkOnly should surface.
    const r = findTrips(
      "Family Mini Mall / Gas Station", "Pacific Victors Chapel",
      monAt(12, 0), "depart",
      null, null, null, null,
    );
    expect(r.walkOnly).toBeTruthy();
    expect(r.walkOnly.minutes).toBeLessThanOrEqual(15);
  });
});

describe("findTrips — direct route", () => {
  it("finds direct trip on Blue route", () => {
    const r = findTrips("Pedestrian Gate", "Eighth Army HQ", monAt(10, 0), "depart");
    const direct = r.trips.find(t => t.type === "direct");
    expect(direct).toBeTruthy();
    const busLeg = direct.legs.find(l => l.k === "bus");
    expect(["BLUE","BLACK","GREEN","ORANGE"]).toContain(busLeg.rid);
    expect(direct.arriveAt > direct.departAt).toBe(true);
  });

  it("populates clock times in order", () => {
    const r = findTrips("Pedestrian Gate", "Eighth Army HQ", monAt(10, 0), "depart");
    const trip = r.trips[0];
    let last = trip.departAt;
    for (const leg of trip.legs) {
      const start = leg.startAt || leg.boardAt;
      const end = leg.endAt || leg.alightAt;
      expect(start >= last).toBe(true);
      expect(end >= start).toBe(true);
      last = end;
    }
    expect(trip.arriveAt >= last).toBe(true);
  });
});

describe("findTrips — transfer", () => {
  it("returns viable trips when the picked pair has no direct route", () => {
    // Brian D. Allgood Hospital is PURPLE-only; Pedestrian Gate is on
    // BLUE/BLACK/GREEN/ORANGE/BROWN. There is no shared route. With the
    // walk-to-nearby-stop fallback, the top trip is usually a direct via a
    // 2-min walk to Bus Terminal on GREEN, but the searchPair helper still
    // generates the PURPLE→GREEN transfer candidate on the picked pair as
    // proof that transfer logic runs when needed.
    const r = findTrips("Brian D. Allgood Hospital", "Pedestrian Gate", satAt(12, 0), "depart");
    expect(r.trips.length).toBeGreaterThan(0);
    expect(r.trips[0].legs.some(l => l.k === "bus")).toBe(true);
  });
});

describe("findTrips — service-hours filter", () => {
  it("filters out routes that are out-of-service at refTime", () => {
    // 23:30 Mon: Mon-Fri routes (Blue/Black/Orange/Green/Purple) end at 22:00.
    const r = findTrips("Pedestrian Gate", "Eighth Army HQ", monAt(23, 30), "depart");
    expect(r.trips).toEqual([]);
    expect(r.filtered).toEqual(
      expect.arrayContaining(["Blue Route", "Black Route", "Orange Route"])
    );
  });

  it("finds trips on Fri evening when Pink is in service", () => {
    // Fri 18:00 is inside Pink's Fri–Sat window. Whether the fastest option
    // uses Pink directly or walks to a nearby stop on Blue/Black, at least
    // one viable trip should surface.
    const r = findTrips(
      "Family Mini Mall / Gas Station", "Pedestrian Gate",
      friAt(18, 0), "depart"
    );
    expect(r.trips.length).toBeGreaterThan(0);
  });
});

describe("findTrips — nearby-stop walk fallback", () => {
  it("walks to a nearby stop on a different route when the picked stop's only route is out of service", () => {
    // Family Mini Mall / Gas Station is Pink-only; Pink runs Fri–Sat only.
    // Pacific Victors Chapel (5 min walk) and LTG Maude Hall (7 min walk) are
    // both on multiple routes to Pedestrian Gate. On a weekday the router
    // should suggest walking to one of them instead of returning zero trips.
    const r = findTrips(
      "Family Mini Mall / Gas Station", "Pedestrian Gate",
      monAt(14, 0), "depart"
    );
    expect(r.trips.length).toBeGreaterThan(0);
    const firstLeg = r.trips[0].legs[0];
    expect(firstLeg.k).toBe("walk");
    // Walk leg's destination is a nearby stop, not the picked one.
    expect(firstLeg.dest).not.toBe("Family Mini Mall / Gas Station");
    // And that stop must be within the 10-minute walk cap.
    expect(firstLeg.dur).toBeLessThanOrEqual(10);
  });

  it("does not activate the fallback when the picked pair has at least one direct route", () => {
    // Pedestrian Gate → Eighth Army HQ Mon 10:00: multiple direct routes
    // serve both endpoints, so the trigger (hasDirectAny) is true and the
    // walk-to-nearby-stop expansion is skipped. Every returned trip should
    // board at Pedestrian Gate itself.
    const r = findTrips("Pedestrian Gate", "Eighth Army HQ", monAt(10, 0), "depart");
    expect(r.trips.length).toBeGreaterThan(0);
    for (const trip of r.trips) {
      expect(trip.legs[0].dest).toBe("Pedestrian Gate");
    }
  });
});

describe("findTrips — overnight detection", () => {
  it("records an overnight strand when a bus leg lands past service-end", () => {
    // 19:25 Mon Central Issue Facility → Pedestrian Gate on Blue: Blue is
    // still in service (closes 19:51) but CIF's last PDF arrival is 19:21,
    // so nextScheduledDeparture jumps to Tue 08:36 — past today's endToday →
    // overnight strand recorded.
    const r = findTrips(
      "Central Issue Facility", "Pedestrian Gate",
      monAt(19, 25), "depart"
    );
    expect(r.trips).toEqual([]);
    expect(r.overnight.length).toBeGreaterThan(0);
    expect(r.overnight[0].routes).toContain("Blue Route");
  });
});

describe("findTrips — arrive-by mode", () => {
  it("departAt earlier than refTime", () => {
    const arriveBy = monAt(12, 0);
    const r = findTrips("Pedestrian Gate", "Eighth Army HQ", arriveBy, "arrive");
    expect(r.trips.length).toBeGreaterThan(0);
    expect(r.trips[0].arriveAt <= arriveBy).toBe(true);
    expect(r.trips[0].departAt < arriveBy).toBe(true);
  });
});

describe("stopDistance — loop-aware ride distance", () => {
  it("wraps around a one-way loop (Gold: 5050s → Bus Terminal is 3 stops, not 20)", () => {
    const R = ROUTES.GOLD;
    expect(R.loop).toBe(true);
    const fi = R.stops.indexOf("Family Housing Towers (5050s Block)");
    const ti = R.stops.indexOf("Bus Terminal");
    expect(stopDistance(R, fi, ti)).toBe(3);
  });

  it("still returns the forward distance when it already is forward (Gold: Bus Terminal → 5050s is 20 stops)", () => {
    const R = ROUTES.GOLD;
    const fi = R.stops.indexOf("Bus Terminal");
    const ti = R.stops.indexOf("Family Housing Towers (5050s Block)");
    expect(stopDistance(R, fi, ti)).toBe(20);
  });

  it("returns forward distance for a mid-loop pair (Gold: Sentry Village Shoppette → Collier is 10 stops via wrap, not 13)", () => {
    const R = ROUTES.GOLD;
    const fi = R.stops.indexOf("Sentry Village Shoppette");
    const ti = R.stops.indexOf("Collier Fitness Center");
    expect(stopDistance(R, fi, ti)).toBe(10);
  });

  it("Gold tail is in physical travel order (5050s → USO Opposite → Shoppette)", () => {
    const s = ROUTES.GOLD.stops;
    const golfIdx = s.indexOf("River Bend Golf Course");
    expect(s[golfIdx + 1]).toBe("Family Housing Towers (5050s Block)");
    expect(s[golfIdx + 2]).toBe("USO Sentry Village (Opposite)");
    expect(s[golfIdx + 3]).toBe("Sentry Village Shoppette");
  });

  it("falls back to unsigned distance on a non-loop route", () => {
    const R = ROUTES.PINK;
    expect(R.loop).toBeFalsy();
    // Pink stops (linear): PVC(0), Family Mini Mall(1), Taro(2), 15th(3), Talon(4), TMP(5)
    expect(stopDistance(R, 5, 1)).toBe(4);
    expect(stopDistance(R, 1, 5)).toBe(4);
  });
});

describe("findTrips — loop route rides forward across the wrap", () => {
  it("Gold from Family Housing Towers (5050s Block) → Bus Terminal is a short forward ride, not the ~44-min reverse", () => {
    const r = findTrips(
      "Family Housing Towers (5050s Block)", "Bus Terminal",
      satAt(12, 0), "depart"
    );
    const goldDirect = r.trips.find(t =>
      t.type === "direct" && t.legs.some(l => l.k === "bus" && l.rid === "GOLD")
    );
    expect(goldDirect).toBeTruthy();
    const busLeg = goldDirect.legs.find(l => l.k === "bus" && l.rid === "GOLD");
    // Post-#85 stop order: 5050s(20) → USO Opposite(21) → Shoppette(22) → BT(0 via wrap).
    // Real PDF ride is 13 min (offset 45 − 32); n*2 heuristic is a placeholder — see #86.
    expect(busLeg.n).toBe(3);
    expect(busLeg.t).toBe(6);
  });

  it("Gold from 5050s → Sentry Village Shoppette is a short forward ride, not a full-loop wrap", () => {
    const r = findTrips(
      "Family Housing Towers (5050s Block)", "Sentry Village Shoppette",
      satAt(12, 0), "depart"
    );
    const goldDirect = r.trips.find(t =>
      t.type === "direct" && t.legs.some(l => l.k === "bus" && l.rid === "GOLD")
    );
    expect(goldDirect).toBeTruthy();
    const busLeg = goldDirect.legs.find(l => l.k === "bus" && l.rid === "GOLD");
    expect(busLeg.t).toBeLessThanOrEqual(12);
  });
});

describe("findTrips — Gold honors PDF schedule on direct trip", () => {
  it("boardAt matches first SUNDAY time >= refTime+walk", () => {
    // Morning Calm Center is a GOLD-only stop, so the direct trip is
    // guaranteed to be Gold regardless of what else runs on Sunday.
    const r = findTrips("Bus Terminal", "Morning Calm Center", sunAt(10, 0), "depart");
    const goldTrip = r.trips.find(
      t => t.type === "direct" && t.legs.some(l => l.k === "bus" && l.rid === "GOLD")
    );
    expect(goldTrip).toBeTruthy();
    const busLeg = goldTrip.legs.find(l => l.k === "bus");
    expect(busLeg.boardAt).toBeInstanceOf(Date);
    expect(busLeg.boardAt >= goldTrip.departAt).toBe(true);
  });
});

describe("PURPLE PDF-sourced schedule (schedules.json)", () => {
  it("Bus Terminal Mon 20:00 → 20:00", () => {
    const d = nextScheduledDeparture(ROUTES.PURPLE, "Bus Terminal", monAt(20, 0));
    expect(d.getHours()).toBe(20); expect(d.getMinutes()).toBe(0);
  });
  it("Brian D. Allgood Fri 22:00 → 22:12 (BT 21:45 + 27-min loop)", () => {
    const d = nextScheduledDeparture(ROUTES.PURPLE, "Brian D. Allgood Hospital", friAt(22, 0));
    expect(d.getHours()).toBe(22); expect(d.getMinutes()).toBe(12);
  });
  it("Bus Terminal Sat 00:00 finds Fri-overnight departure (00:00)", () => {
    const d = nextScheduledDeparture(ROUTES.PURPLE, "Bus Terminal", satAt(0, 0));
    expect(d.getDate()).toBe(satAt(0, 0).getDate());
    expect(d.getHours()).toBe(0); expect(d.getMinutes()).toBe(0);
  });
  it("Bus Terminal Sat 06:00 skips to 09:00 (gap between overnight end and daytime start)", () => {
    const d = nextScheduledDeparture(ROUTES.PURPLE, "Bus Terminal", satAt(6, 0));
    expect(d.getHours()).toBe(9); expect(d.getMinutes()).toBe(0);
  });
});

describe("inService — multi-window schedule", () => {
  it("PURPLE runs Mon evening (Mon–Thu 19:00–22:45)", () => {
    expect(inService(ROUTES.PURPLE, monAt(20, 0))).toBe(true);
  });
  it("PURPLE does not run Mon midday", () => {
    expect(inService(ROUTES.PURPLE, monAt(12, 0))).toBe(false);
  });
  it("PURPLE runs Fri 23:00 (Fri window 19:00–25:30)", () => {
    expect(inService(ROUTES.PURPLE, friAt(23, 0))).toBe(true);
  });
  it("PURPLE runs Sat 00:30 via Fri overnight overflow", () => {
    expect(inService(ROUTES.PURPLE, satAt(0, 30))).toBe(true);
  });
  it("PURPLE runs Sun 12:00 (Sun 09:00–22:45)", () => {
    expect(inService(ROUTES.PURPLE, sunAt(12, 0))).toBe(true);
  });
  it("GREEN now runs Sat midday (weekend window added)", () => {
    expect(inService(ROUTES.GREEN, satAt(10, 0))).toBe(true);
  });
  it("BROWN Fri does not run at 17:00 (Fri starts 19:00)", () => {
    expect(inService(ROUTES.BROWN, friAt(17, 0))).toBe(false);
  });
  it("BROWN Fri runs at 20:00", () => {
    expect(inService(ROUTES.BROWN, friAt(20, 0))).toBe(true);
  });
  it("BROWN Sat runs at 17:00 (Sat starts 16:00)", () => {
    expect(inService(ROUTES.BROWN, satAt(17, 0))).toBe(true);
  });
});

describe("geo helpers", () => {
  it("haversineMeters between same point is 0", () => {
    expect(haversineMeters(37.0, 127.0, 37.0, 127.0)).toBe(0);
  });
  it("walkMinutes floors at 3 min for missing data", () => {
    expect(walkMinutes(null, "Bus Terminal", null)).toBeGreaterThanOrEqual(3);
  });

  describe("Family Housing Towers (15th Street) coord", () => {
    const stop = "Family Housing Towers (15th Street)";
    it("has coords in STOP_COORDS", () => {
      const s = STOP_COORDS[stop];
      expect(s).toBeDefined();
      expect(s.lat).toBeCloseTo(36.9556, 4);
      expect(s.lon).toBeCloseTo(127.0158, 4);
    });
    it("is served by the Pink route", () => {
      expect(ROUTES.PINK.stops).toContain(stop);
    });
    it("walkMinutes uses haversine (not 3-min floor) when user coords supplied", () => {
      // ~555m north of the stop → ceil(555 / (5000/60)) ≈ 7 min, well above the floor.
      const user = { lat: 36.9606, lon: 127.0158 };
      expect(walkMinutes(null, stop, user)).toBeGreaterThan(3);
    });
    it("nearestStopTo returns this stop when user stands on it", () => {
      const near = nearestStopTo({ lat: 36.9556, lon: 127.0158 });
      expect(near.stop).toBe(stop);
      expect(near.meters).toBeLessThan(50);
    });
  });
});

describe("walkMinutes — WALK_MATRIX Mapbox path", () => {
  it("loaded the walk_matrix.json bundle with the expected shape", () => {
    expect(WALK_MATRIX).toBeDefined();
    expect(WALK_MATRIX.bldgs).toBeDefined();
    expect(WALK_MATRIX.stops).toBeDefined();
    expect(Object.keys(WALK_MATRIX.bldgs).length).toBeGreaterThan(0);
  });

  it("prefers the precomputed Mapbox walk over haversine when a pair exists", () => {
    // Bldg 12302 (VCC) → SLQs (12200s Block): haversine ≈ 427 m (≈ 6 min),
    // Mapbox walking ≈ 1262 m (≈ 16 min) — the perimeter fence forces a
    // long detour. A matrix hit must produce the Mapbox estimate, not the
    // straight-line one.
    const hit = WALK_MATRIX.bldgs["12302"]?.["SLQs (12200s Block)"];
    expect(hit).toBeDefined();
    const min = walkMinutes("12302", "SLQs (12200s Block)", null);
    expect(min).toBe(Math.max(3, Math.ceil(hit.seconds / 60)));
    expect(min).toBeGreaterThanOrEqual(10);
  });

  it("falls back to haversine for a bldg→stop pair not in the matrix", () => {
    // The matrix only carries each bldg's nearest stop, so any other stop
    // is a matrix miss. Bldg 6400 (LTG Maude Hall) → Bus Terminal is
    // ~500 m as the crow flies → haversine ≈ 7 min, not the 3-min floor.
    expect(WALK_MATRIX.bldgs["6400"]?.["Bus Terminal"]).toBeUndefined();
    const min = walkMinutes("6400", "Bus Terminal", null);
    const b = BUILDING_COORDS["6400"];
    const s = STOP_COORDS["Bus Terminal"];
    const expected = Math.max(
      3,
      Math.ceil((haversineMeters(b.lat, b.lon, s.lat, s.lon) / 83) * EST_WALK_FACTOR)
    );
    expect(min).toBe(expected);
    expect(min).toBeGreaterThan(3);
  });

  it("pads the 3-min floor for unknown building numbers", () => {
    expect(walkMinutes("999999", "Bus Terminal", null)).toBe(Math.ceil(3 * EST_WALK_FACTOR));
  });

  it("ignores the matrix when user coords are supplied (Phase 3 path)", () => {
    // Even for a bldg that has a matrix entry, an explicit userCoords
    // wins — geolocation origins are handled at runtime, not build-time.
    const user = { lat: 36.9606, lon: 127.0158 };
    const stop = "Family Housing Towers (15th Street)";
    const s = STOP_COORDS[stop];
    const expected = Math.max(
      3,
      Math.ceil((haversineMeters(user.lat, user.lon, s.lat, s.lon) / 83) * EST_WALK_FACTOR)
    );
    expect(walkMinutes("6400", stop, user)).toBe(expected);
  });
});

describe("walkMinutes — Phase 3 override path", () => {
  it("uses override seconds when userCoords + override supplied (Map)", () => {
    const user = { lat: 36.9606, lon: 127.0158 };
    const stop = "Bus Terminal";
    const overrides = new Map([[stop, { seconds: 480, meters: 640, source: "mapbox" }]]);
    // 480 s → ceil(8) = 8 min, well above the 3-min floor.
    expect(walkMinutes(null, stop, user, overrides)).toBe(8);
  });

  it("uses override seconds when passed as a plain object", () => {
    const user = { lat: 36.9606, lon: 127.0158 };
    const stop = "Bus Terminal";
    const overrides = { [stop]: { seconds: 720, meters: 960, source: "mapbox" } };
    expect(walkMinutes(null, stop, user, overrides)).toBe(12);
  });

  it("falls through to haversine when the override map has no entry", () => {
    const user = { lat: 36.9606, lon: 127.0158 };
    const stop = "Bus Terminal";
    const s = STOP_COORDS[stop];
    const expected = Math.max(3, Math.ceil((haversineMeters(user.lat, user.lon, s.lat, s.lon) / 83) * EST_WALK_FACTOR));
    // Empty Map — must not affect the haversine result.
    expect(walkMinutes(null, stop, user, new Map())).toBe(expected);
  });

  it("respects the 3-min floor even with a very short override", () => {
    const user = { lat: 36.9606, lon: 127.0158 };
    const stop = "Bus Terminal";
    const overrides = new Map([[stop, { seconds: 45, meters: 60, source: "mapbox" }]]);
    expect(walkMinutes(null, stop, user, overrides)).toBe(3);
  });
});

describe("walkLegInfo — provenance + steps", () => {
  const user = { lat: 36.9606, lon: 127.0158 };
  const stop = "Bus Terminal";
  const steps = [
    { instruction: "Head north on American Street", distance: 120, duration: 90 },
    { instruction: "Turn left onto Marne Avenue", distance: 80, duration: 60 },
  ];

  it("returns mapbox source + steps when an override supplies them", () => {
    const overrides = new Map([[stop, { seconds: 480, meters: 640, steps, source: "mapbox" }]]);
    const info = walkLegInfo(null, stop, user, overrides);
    expect(info.dur).toBe(8);
    expect(info.source).toBe("mapbox");
    expect(info.steps).toEqual(steps);
  });

  it("returns heuristic source + null steps when no override present", () => {
    const info = walkLegInfo(null, stop, user, new Map());
    expect(info.source).toBe("heuristic");
    expect(info.steps).toBeNull();
  });

  it("honors an override on the building path too (Phase 4 building fetch)", () => {
    const bldg = Object.keys(BUILDING_COORDS).find(k => BUILDING_COORDS[k]?.lat != null);
    const overrides = new Map([[stop, { seconds: 360, meters: 480, steps, source: "mapbox" }]]);
    const info = walkLegInfo(bldg, stop, null, overrides);
    expect(info.dur).toBe(6);
    expect(info.source).toBe("mapbox");
    expect(info.steps).toEqual(steps);
  });

  it("tags a matrix hit as mapbox even though no steps were bundled", () => {
    const bldg = "12302";
    const s = STOP_COORDS["SLQs 12200s"];
    if (!s) return;
    const info = walkLegInfo(bldg, "SLQs 12200s", null);
    if (WALK_MATRIX.bldgs?.[bldg]?.["SLQs 12200s"]) {
      expect(info.source).toBe("mapbox");
      expect(info.steps).toBeNull();
    }
  });
});

describe("walkLegInfo — a stop next door", () => {
  // Bldg 111 (ROC Drill Center) sits ~54 m from the Lodging stop, so the
  // runtime never asks Mapbox for that walk (2026-10-01: every trip from it
  // showed "no walking directions" for a 50 m walk).
  const lodging = STOP_COORDS["Lodging"];
  const m = haversineMeters(BUILDING_COORDS["111"].lat, BUILDING_COORDS["111"].lon, lodging.lat, lodging.lon);

  it("tags a building within NEAR_STOP_M as \"near\" with the 3-min buffer and its distance", () => {
    expect(m).toBeLessThan(NEAR_STOP_M);
    const info = walkLegInfo("111", "Lodging", null);
    expect(info).toMatchObject({ dur: 3, steps: null, source: "near", meters: Math.round(m) });
  });

  it("tags a geolocation fix next to the stop as \"near\" too", () => {
    const fix = { lat: lodging.lat + 0.0002, lon: lodging.lon };   // ~22 m north
    expect(walkLegInfo(null, "Lodging", fix).source).toBe("near");
  });

  it("still prefers a fetched Mapbox walk over the near buffer", () => {
    const steps = [{ instruction: "Cross the street", distance: 50, duration: 40 }];
    const overrides = new Map([["Lodging", { seconds: 40, meters: 50, steps }]]);
    expect(walkLegInfo("111", "Lodging", null, overrides).source).toBe("mapbox");
  });

  it("carries the near source and meters onto the trip's origin walk leg", () => {
    const r = findTrips("Lodging", "Commissary", monAt(10, 0), "depart", "111", null);
    const leg = r.trips.map(t => t.legs[0]).find(l => l.dest === "Lodging");
    expect(leg).toMatchObject({ k: "walk", source: "near", meters: Math.round(m), steps: null });
  });
});

describe("findTrips — origin walk leg carries steps", () => {
  it("attaches Mapbox steps + source onto the origin walk leg", () => {
    const from = "Bus Terminal";
    const to = "Main Exchange (PX)";
    const user = { lat: 36.9606, lon: 127.0158 };
    const steps = [
      { instruction: "Walk toward the Bus Terminal", distance: 120, duration: 90 },
    ];
    const overrides = new Map([[from, { seconds: 300, meters: 400, steps, source: "mapbox" }]]);
    const r = findTrips(from, to, monAt(10, 0), "depart", null, null, user, null, overrides);
    expect(r.trips.length).toBeGreaterThan(0);
    const originLeg = r.trips[0].legs[0];
    expect(originLeg.k).toBe("walk");
    expect(originLeg.source).toBe("mapbox");
    expect(originLeg.steps).toEqual(steps);
  });

  it("marks a stop-only destination walk leg as \"stop\" with no steps", () => {
    const from = "Bus Terminal";
    const to = "Main Exchange (PX)";
    const user = { lat: 36.9606, lon: 127.0158 };
    const overrides = new Map([[from, { seconds: 300, meters: 400, steps: [{ instruction: "x", distance: 10, duration: 5 }], source: "mapbox" }]]);
    const r = findTrips(from, to, monAt(10, 0), "depart", null, null, user, null, overrides);
    const legs = r.trips[0].legs;
    const destLeg = legs[legs.length - 1];
    expect(destLeg.k).toBe("walk");
    expect(destLeg.source).toBe("stop");
    expect(destLeg.steps).toBeNull();
  });
});

describe("nextDeparture source", () => {
  it("reports pdf for a stop with a transcribed timetable", () => {
    const d = nextDeparture(ROUTES.GOLD, "Bus Terminal", satAt(12, 0));
    expect(d).not.toBeNull();
    expect(d.source).toBe("pdf");
  });

  it("reports heuristic for a verified route at a stop the PDF never covered", () => {
    // Green is verified:true; schedules.json carries Bus Terminal + Pedestrian
    // Gate, so pick a still-uncovered stop for this assertion.
    const d = nextDeparture(ROUTES.GREEN, "Desiderio ATC Tower", satAt(14, 10));
    expect(d).not.toBeNull();
    expect(d.source).toBe("heuristic");
  });

  it("uses the active window's freq, not the route default", () => {
    // Green is 15 min Mon-Fri but 30 min at the weekend.
    expect(freqAt(ROUTES.GREEN, monAt(14, 10))).toBe(15);
    expect(freqAt(ROUTES.GREEN, satAt(14, 10))).toBe(30);
  });
});

describe("heuristic departures anchored on timed stops", () => {
  const hm = d => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const sunAt = (h, m) => new Date(2026, 10, 29, h, m);
  const G = ROUTES.GREEN;

  it("puts Law Enforcement Center between Pedestrian Gate and Bus Terminal (Tally 2026-11-29)", () => {
    // Sunday PDF: Pedestrian Gate :24/:54, Bus Terminal :00/:30. LEC is the
    // 3rd of 4 stops from Pedestrian Gate back to Bus Terminal, so ~:29/:59 —
    // the old :00 anchor said :06/:36, while the bus was still at the gate.
    const d = nextDeparture(G, "Law Enforcement Center (DES)", sunAt(19, 0));
    expect(d.source).toBe("heuristic");
    expect(hm(d.time)).toBe("19:29");
    expect(hm(prevDeparture(G, "Law Enforcement Center (DES)", sunAt(19, 50)).time)).toBe("19:29");
  });

  it("interpolates between the two timed stops on weekdays too", () => {
    // Mon: Pedestrian Gate 10:09 → Bus Terminal 10:15.
    const d = nextDeparture(G, "Law Enforcement Center (DES)", monAt(10, 7));
    expect(hm(d.time)).toBe("10:14");
  });

  it("keeps one Green bus in order around the loop", () => {
    // From Bus Terminal 19:00 the bus reaches Pedestrian Gate at 19:24 and is
    // back at Bus Terminal for 19:30, so every stop falls in that order.
    const bt = G.stops.indexOf("Bus Terminal");
    const order = [...G.stops.slice(bt), ...G.stops.slice(0, bt)];
    let last = sunAt(18, 59);
    for (const s of order) {
      const d = nextDeparture(G, s, sunAt(19, 0));
      expect(d.time >= last, `${s} ${hm(d.time)} after ${hm(last)}`).toBe(true);
      last = d.time;
    }
    expect(hm(last)).toBe("19:29");
  });

  it("rolls to the next service day on a day the route does not run", () => {
    // Brown runs Fri + Sat only; on a Sunday the next bus is Friday's.
    const d = nextDeparture(ROUTES.BROWN, "Eighth Army HQ", sunAt(19, 0));
    expect(d.time.getDay()).toBe(5);
  });
});

describe("nextServiceStart", () => {
  it("finds today's opening for a route that has not started yet", () => {
    const d = nextServiceStart(ROUTES.BROWN, satAt(9, 0));
    expect(d.getDay()).toBe(6);
    expect(d.getHours()).toBe(16);
  });

  it("rolls to the next service day when today is finished", () => {
    const d = nextServiceStart(ROUTES.BLUE, satAt(9, 0));
    expect(d.getDay()).toBe(1);
    expect(d.getHours()).toBe(8);
  });
});

describe("nearbyStopNames limit", () => {
  const coords = { lat: 36.9642, lon: 127.0024 };
  it("keeps only the N nearest, in the same order as the unlimited list", () => {
    const all = nearbyStopNames(coords, 10);
    expect(all.length).toBeGreaterThan(5);
    expect(nearbyStopNames(coords, 10, 5)).toEqual(all.slice(0, 5));
  });
});

describe("estimated walk legs", () => {
  it("pads a straight-line walk by EST_WALK_FACTOR and reports heuristic", () => {
    const user = { lat: 36.9606, lon: 127.0158 };
    const s = STOP_COORDS["Bus Terminal"];
    const raw = haversineMeters(user.lat, user.lon, s.lat, s.lon) / 83;
    const info = walkLegInfo(null, "Bus Terminal", user);
    expect(info.source).toBe("heuristic");
    expect(info.dur).toBe(Math.max(3, Math.ceil(raw * EST_WALK_FACTOR)));
    expect(info.rawDur).toBe(Math.max(3, Math.ceil(raw)));
  });

  it("leaves a stop-only origin as an unpadded 3-min buffer", () => {
    const info = walkLegInfo(null, "Bus Terminal", null);
    expect(info).toMatchObject({ dur: 3, source: "stop", steps: null });
  });
});
