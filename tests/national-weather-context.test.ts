import { describe, expect, it } from "vitest";
import { summarizeNationalWeather } from "@/lib/domains/weather/national-weather-context";
import type { ClusterMetrics } from "@/lib/types";

function fakeCluster(overrides: Partial<ClusterMetrics> = {}): ClusterMetrics {
  return {
    cluster_id: 1,
    slug: "test-cluster",
    state_label: "Test",
    cluster_name: "Test Cluster",
    geo_zone: "North-West",
    latitude: 0,
    longitude: 0,
    total_precip_mm: 10,
    avg_humidity_pct: 50,
    avg_wind_kmh: 5,
    avg_temp_c: 30,
    max_temp_c: 35,
    min_temp_c: 20,
    total_sunshine_hrs: 8,
    sunshine_data_available: true,
    temp_data_available: true,
    humidity_data_available: true,
    precip_data_available: true,
    wind_data_available: true,
    hourly: [],
    risk_flags: [],
    ...overrides,
  };
}

describe("summarizeNationalWeather", () => {
  it("returns a no-data message for an empty report list", () => {
    const text = summarizeNationalWeather([]);
    expect(text.toLowerCase()).toContain("no observed weather telemetry");
  });

  it("returns a no-data message when reports carry no cluster metrics", () => {
    const text = summarizeNationalWeather([{ obs_date: "2026-11-28", cluster_metrics: [] }]);
    expect(text.toLowerCase()).toContain("no observed weather telemetry");
  });

  it("averages temperature, humidity, and rainfall across clusters and days", () => {
    const text = summarizeNationalWeather([
      {
        obs_date: "2026-11-28",
        cluster_metrics: [
          fakeCluster({ avg_temp_c: 30, avg_humidity_pct: 40, total_precip_mm: 0 }),
          fakeCluster({ avg_temp_c: 32, avg_humidity_pct: 60, total_precip_mm: 4 }),
        ],
      },
    ]);
    expect(text).toContain("31.0°C");
    expect(text).toContain("50%");
    expect(text).toContain("2.0 mm/cluster/day");
    expect(text).toContain("last 1 day(s)");
  });

  // ADDED 2026-12-04: a missing reading used to default to 0 and silently
  // drag the national average toward zero — the same bug class as the
  // sunshine incident, just affecting the scenario-generation weather
  // context instead of the nightly AI brief. Each metric is now gated on
  // its own *_data_available flag with its own denominator.
  it("excludes a cluster-day's precipitation from the average when precip_data_available is false, without dropping its temperature/humidity", () => {
    const text = summarizeNationalWeather([
      {
        obs_date: "2026-11-28",
        cluster_metrics: [
          fakeCluster({ avg_temp_c: 30, avg_humidity_pct: 40, total_precip_mm: 0, precip_data_available: false }),
          fakeCluster({ avg_temp_c: 32, avg_humidity_pct: 60, total_precip_mm: 4 }),
        ],
      },
    ]);
    // Rainfall average is over the ONE cluster-day with a real reading (4mm),
    // not diluted by the unavailable one's defaulted 0.
    expect(text).toContain("4.0 mm/cluster/day");
    expect(text).toContain("31.0°C");
    expect(text).toContain("50%");
  });

  it("omits a metric from the summary entirely (rather than reporting a hollow average) when no cluster-day has a usable reading for it", () => {
    const text = summarizeNationalWeather([
      {
        obs_date: "2026-11-28",
        cluster_metrics: [
          fakeCluster({ precip_data_available: false }),
          fakeCluster({ precip_data_available: false }),
        ],
      },
    ]);
    expect(text).not.toContain("mm/cluster/day");
    expect(text).toContain("°C"); // temperature/humidity still reported
  });

  it("reports that provider data was unavailable throughout, rather than a hollow summary, when every metric for every cluster-day is unavailable", () => {
    const text = summarizeNationalWeather([
      {
        obs_date: "2026-11-28",
        cluster_metrics: [
          fakeCluster({
            temp_data_available: false,
            humidity_data_available: false,
            precip_data_available: false,
          }),
        ],
      },
    ]);
    expect(text.toLowerCase()).toContain("unavailable");
  });
});
