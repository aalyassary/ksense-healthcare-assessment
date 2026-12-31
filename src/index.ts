/**
 * Ksense Healthcare Data System - take-home assessment
 * Fetches every patient from the assessment API (paginated, with retries
 * for transient 500/503 errors and 429 rate limits), scores each patient
 * for blood pressure, temperature and age, and submits the resulting
 * high-risk / fever / data-quality patient lists.
 * Usage (Node 18+, built-in fetch): KSENSE_API_KEY=<key> npx tsx src/index.ts
 */
const BASE_URL = "https://assessment.ksensetech.com/api";
const API_KEY = process.env.KSENSE_API_KEY;
const PAGE_LIMIT = 20;
const MAX_ATTEMPTS = 10;

export interface Patient {
  patient_id: string;
  name?: string;
  age?: number | string | null;
  gender?: string;
  blood_pressure?: string | null;
  temperature?: number | string | null;
  visit_date?: string;
  diagnosis?: string;
  medications?: string;
}
export interface PatientsPage {
  data?: Patient[]; patients?: Patient[];
  pagination: { page: number; limit: number; total: number; totalPages: number; hasNext: boolean; hasPrevious: boolean };
  metadata?: Record<string, unknown>;
}
export interface AssessmentResults {
  high_risk_patients: string[];
  fever_patients: string[];
  data_quality_issues: string[];
}
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function retryDelayMs(response: Response | null, attempt: number): number {
  const retryAfter = response?.headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) return seconds * 1000;
    const dateMs = Date.parse(retryAfter);
    if (!Number.isNaN(dateMs)) return Math.max(0, dateMs - Date.now());
  }
  return Math.min(8000, 500 * 2 ** attempt);
}

async function fetchPatientsPage(page: number): Promise<PatientsPage> {
  let lastError: Error = new Error(`Failed to fetch page ${page}`);
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    let response: Response | null = null;
    try {
      response = await fetch(`${BASE_URL}/patients?page=${page}&limit=${PAGE_LIMIT}`, {
        headers: { "x-api-key": API_KEY as string },
      });
      if (response.status === 429 || response.status >= 500) {
        lastError = new Error(`HTTP ${response.status} on page ${page}`);
        await sleep(retryDelayMs(response, attempt));
        continue;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status} on page ${page}`);
      const body = (await response.json()) as PatientsPage;
      if (!body || !Array.isArray(body.data ?? body.patients) || !body.pagination) {
        lastError = new Error(`Malformed response on page ${page}`);
        await sleep(retryDelayMs(null, attempt));
        continue;
      }
      return { ...body, data: body.data ?? body.patients ?? [] };
    } catch (error) {
      if (error instanceof Error && /^HTTP 4/.test(error.message)) throw error;
      lastError = error instanceof Error ? error : new Error(String(error));
      await sleep(retryDelayMs(response, attempt));
    }
  }
  throw lastError;
}

export async function fetchAllPatients(): Promise<Patient[]> {
  const first = await fetchPatientsPage(1);
  const totalPages = first.pagination.totalPages || 1;
  const all: Patient[] = [...(first.data ?? [])];
  for (let page = 2; page <= totalPages; page++) {
    all.push(...((await fetchPatientsPage(page)).data ?? []));
  }
  const byId = new Map<string, Patient>();
  for (const patient of all) {
    if (patient?.patient_id && !byId.has(patient.patient_id)) byId.set(patient.patient_id, patient);
  }
  return [...byId.values()];
}

export function parseNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

// BP score: Normal 0, Elevated 1, Stage 1 = 2, Stage 2 = 3 (higher of systolic/diastolic category); null if invalid.
export function bloodPressureScore(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = value.trim().match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/);
  if (!match) return null;
  const systolic = Number(match[1]);
  const diastolic = Number(match[2]);
  const systolicScore = systolic < 120 ? 0 : systolic <= 129 ? 1 : systolic <= 139 ? 2 : 3;
  const diastolicScore = diastolic < 80 ? 0 : diastolic <= 89 ? 2 : 3;
  return Math.max(systolicScore, diastolicScore);
}

// Temperature: <=99.5F = 0, 99.6-100.9F = 1, >=101.0F = 2.
export function temperatureScore(value: unknown): number | null {
  const t = parseNumber(value);
  return t === null ? null : t <= 99.5 ? 0 : t < 101 ? 1 : 2;
}

// Age: <40 = 0, 40-65 = 1, >65 = 2.
export function ageScore(value: unknown): number | null {
  const age = parseNumber(value);
  return age === null ? null : age < 40 ? 0 : age <= 65 ? 1 : 2;
}

export function assessPatients(patients: Patient[]): AssessmentResults {
  const results: AssessmentResults = { high_risk_patients: [], fever_patients: [], data_quality_issues: [] };
  for (const patient of patients) {
    const bp = bloodPressureScore(patient.blood_pressure);
    const temp = temperatureScore(patient.temperature);
    const age = ageScore(patient.age);
    const total = (bp ?? 0) + (temp ?? 0) + (age ?? 0);
    if (total >= 4) results.high_risk_patients.push(patient.patient_id);
    const temperature = parseNumber(patient.temperature);
    if (temperature !== null && temperature >= 99.6) results.fever_patients.push(patient.patient_id);
    if (bp === null || temp === null || age === null) results.data_quality_issues.push(patient.patient_id);
  }
  return results;
}

async function submitResults(results: AssessmentResults): Promise<unknown> {
  let lastError: Error = new Error("Failed to submit results");
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    let response: Response | null = null;
    try {
      response = await fetch(`${BASE_URL}/submit-assessment`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-api-key": API_KEY as string },
        body: JSON.stringify(results),
      });
      if (response.status === 429 || response.status >= 500) {
        lastError = new Error(`HTTP ${response.status} on submit`);
        await sleep(retryDelayMs(response, attempt));
        continue;
      }
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(`HTTP ${response.status} on submit: ${JSON.stringify(body)}`);
      return { ...body, data: body.data ?? body.patients ?? [] };
    } catch (error) {
      if (error instanceof Error && /^HTTP 4/.test(error.message)) throw error;
      lastError = error instanceof Error ? error : new Error(String(error));
      await sleep(retryDelayMs(response, attempt));
    }
  }
  throw lastError;
}

async function main(): Promise<void> {
  if (!API_KEY) throw new Error("Set the KSENSE_API_KEY environment variable first.");
  const patients = await fetchAllPatients();
  console.log(`Fetched ${patients.length} patients.`);
  const results = assessPatients(patients);
  console.log("High risk:", results.high_risk_patients);
  console.log("Fever:", results.fever_patients);
  console.log("Data quality issues:", results.data_quality_issues);
  const confirmation = await submitResults(results);
  console.log("Submission response:", JSON.stringify(confirmation, null, 2));
}

if (process.env.KSENSE_API_KEY) main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
