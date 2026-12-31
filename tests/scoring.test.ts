import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ageScore,
  assessPatients,
  bloodPressureScore,
  fetchAllPatients,
  temperatureScore,
} from "../src/index.ts";

test("blood pressure boundaries", () => {
  assert.equal(bloodPressureScore("119/79"), 0);
  assert.equal(bloodPressureScore("120/79"), 1);
  assert.equal(bloodPressureScore("129/79"), 1);
  assert.equal(bloodPressureScore("130/79"), 2);
  assert.equal(bloodPressureScore("139/79"), 2);
  assert.equal(bloodPressureScore("140/79"), 3);
  assert.equal(bloodPressureScore("119/80"), 2);
  assert.equal(bloodPressureScore("119/89"), 2);
  assert.equal(bloodPressureScore("119/90"), 3);
});

test("blood pressure uses the higher of systolic/diastolic stages", () => {
  // Systolic is Elevated (1) but diastolic is Stage 1 (2).
  assert.equal(bloodPressureScore("125/85"), 2);
  // Systolic is Stage 1 (2) but diastolic is Stage 2 (3).
  assert.equal(bloodPressureScore("135/95"), 3);
  // Systolic is Stage 2 (3) but diastolic is Normal (0).
  assert.equal(bloodPressureScore("150/70"), 3);
});

test("temperature boundaries", () => {
  assert.equal(temperatureScore(99.5), 0);
  assert.equal(temperatureScore(99.6), 1);
  assert.equal(temperatureScore(100.9), 1);
  assert.equal(temperatureScore(101.0), 2);
  assert.equal(temperatureScore("99.8"), 1); // numeric string
});

test("age boundaries", () => {
  assert.equal(ageScore(39), 0);
  assert.equal(ageScore(40), 1);
  assert.equal(ageScore(65), 1);
  assert.equal(ageScore(66), 2);
  assert.equal(ageScore("53"), 1); // numeric string
});

test("invalid and missing values score null", () => {
  for (const bad of ["150/", "/90", "INVALID", "N/A", "", null, undefined]) {
    assert.equal(bloodPressureScore(bad), null, String(bad));
  } 
  for (const bad of ["TEMP_ERROR", "invalid", "", null, undefined]) {
    assert.equal(temperatureScore(bad), null, String(bad));
  }
  for (const bad of ["fifty-three", "unknown", "", null, undefined]) {
    assert.equal(ageScore(bad), null, String(bad));
  }
  });

test("assessPatients builds the three alert lists", () => {
  const results = assessPatients([
    // BP 3 + temp 2 + age 2 = 7 -> high risk and fever
    { patient_id: "P1", blood_pressure: "150/95", temperature: 101.2, age: 70 },
    // BP 0 + temp 0 + age 0 = 0 -> no lists
    { patient_id: "P2", blood_pressure: "110/70", temperature: 98.6, age: 30 },
    // Invalid BP/temp/age -> data quality only, total 0
    { patient_id: "P3", blood_pressure: "INVALID", temperature: "TEMP_ERROR", age: "unknown" },
    // BP 2 + temp 1 + age 1 = 4 -> high risk (boundary) and fever
    { patient_id: "P4", blood_pressure: "130/80", temperature: 99.6, age: 40 },
    // BP 3 + temp 0 + age 1 = 4 -> high risk, no fever
    { patient_id: "P5", blood_pressure: "140/70", temperature: 99.5, age: 65 },
  ]);
  assert.deepEqual(results.high_risk_patients, ["P1", "P4", "P5"]);
  assert.deepEqual(results.fever_patients, ["P1", "P4"]);
  assert.deepEqual(results.data_quality_issues, ["P3"]);
});

test("fetchAllPatients paginates, retries 429, accepts patients key, de-duplicates", async () => {
  const originalFetch = globalThis.fetch;
  const page = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers });
  const pagination = (p: number) => ({
    page: p, limit: 20, total: 2, totalPages: 2, hasNext: p < 2, hasPrevious: p > 1,
  });
  let calls = 0;
  globalThis.fetch = (async (url: string) => {
    calls++;
    if (calls === 1) return page({}, 429, { "retry-after": "0" });
    if (String(url).includes("page=1")) {
      return page({ data: [{ patient_id: "P1" }], pagination: pagination(1) });
    }
    // Second page uses the inconsistent `patients` key and repeats P1.
    return page({ patients: [{ patient_id: "P2" }, { patient_id: "P1" }], pagination: pagination(2) });
  }) as typeof fetch;
  try {
    const patients = await fetchAllPatients();
    assert.deepEqual(patients.map((p) => p.patient_id), ["P1", "P2"]);
    assert.equal(calls, 3); // 429 + page 1 + page 2
  } finally {
    globalThis.fetch = originalFetch;
  }
});
