# Ksense Healthcare Assessment

TypeScript/Node solution for the Ksense take-home: fetch every patient from the DemoMed Healthcare API, score blood pressure, temperature and age, and submit the high-risk, fever and data-quality alert lists.

## Run

Requires Node 18+ (built-in `fetch`).

```bash
npm install
KSENSE_API_KEY=<your key> npm start
```

The API key is read from the `KSENSE_API_KEY` environment variable and is never committed.

## Test

```bash
npm test
```

Tests use the built-in Node test runner via `tsx` and cover scoring boundaries, mixed-stage blood pressure, invalid/missing values, alert-list construction, and a mocked API for pagination, 429 retry, the inconsistent `patients` response key, and de-duplication.

## How it works

- `src/index.ts` fetches `GET /api/patients?page=N&limit=20` for every page reported by `pagination.totalPages`, de-duplicating by `patient_id`.
- Transient failures are retried with exponential backoff: HTTP 429 (honouring `Retry-After` when present), 500/503, network errors, and malformed/inconsistent payloads. Other 4xx responses fail fast.
- Responses are normalized: the patient array may arrive under `data` or, inconsistently, under `patients`.
- Scoring follows the specification exactly. Blood pressure uses the higher of the systolic and diastolic stages. Invalid or missing blood pressure, temperature or age scores 0 for that category and flags the patient as a data-quality issue. Numeric strings (for example `"99.8"` or `"53"`) are accepted; non-numeric strings are not.
- Results are submitted with `POST /api/submit-assessment` using the same retry policy.

## How I verified this

- I checked each scoring rule by hand at its boundaries before encoding it: blood pressure 119/79, 120/79, 129/79, 130/79, 140/79, 119/80 and 119/90; temperature 99.5, 99.6, 100.9 and 101.0; age 39, 40, 65 and 66. Those exact cases are in `tests/scoring.test.ts`.
- I deliberately tried mixed-stage readings (`125/85`, `135/95`, `150/70`) to confirm the higher stage wins, and the invalid examples from the instructions (`150/`, `/90`, `INVALID`, `N/A`, `TEMP_ERROR`, `fifty-three`, empty and null values).
- Against the live API I fetched all pages (47 unique patients), computed the three lists, and cross-checked the counts and IDs page by page before submitting. The submission response reported 20/20 high-risk, 9/9 fever and 8/8 data-quality matches (score 100, PASS).
- During that live run one page returned its array under `patients` instead of `data`; I noticed the shape mismatch, added normalization for both keys, and added a mocked test that reproduces it along with a 429 retry and a duplicated patient.
- With more time I would add tests for 500/503 retries with a fake clock, a malformed-JSON response, and a submission-endpoint failure, plus a typecheck step in CI.

## AI usage

I used an AI coding assistant (Muse) to help draft the integration code, tests and this README, and to run the browser-based verification against the assessment API. One thing the AI initially got wrong: the first version assumed every page returns its array under `data` and would have treated the inconsistent `patients`-key page as malformed forever. I noticed this when a live page fetch returned that shape, changed the client to normalize both keys, and added a regression test with a mocked `patients`-key page. I verified the final result independently by recomputing the alert lists page by page and comparing them with the API submission feedback.
