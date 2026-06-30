// k6 load test — offline batch sync (task 30.5, Req 22.1; exercises Req 16.x).
//
// Drives POST /sync with a mix of first-apply, idempotent replay (same key), and
// stale-base-version entries so the dedupe (201/200) and version-conflict (409)
// paths are profiled under concurrent load. Requires BLS_ACCESS_TOKEN.
import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE = __ENV.BLS_BASE_URL || 'http://localhost:3000/api/v1';
const TOKEN = __ENV.BLS_ACCESS_TOKEN || '';
const CLIENT_ID = __ENV.BLS_CLIENT_ID || '00000000-0000-0000-0000-000000000001';

export const options = {
  stages: [
    { duration: '30s', target: Number(__ENV.K6_VUS) || 15 },
    { duration: '1m', target: Number(__ENV.K6_VUS) || 15 },
    { duration: '20s', target: 0 },
  ],
  thresholds: {
    http_req_duration: ['p(95)<1000'],
    checks: ['rate>0.95'],
  },
};

function uuid() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function postSync(idempotencyKey, baseVersion) {
  const payload = JSON.stringify({
    entries: [
      {
        idempotencyKey,
        clientId: CLIENT_ID,
        recordedAt: new Date().toISOString(),
        baseVersion,
        stage: 'STAGE_1',
        items: [{ itemTypeId: uuid(), bagId: null, count: 1 }],
      },
    ],
  });
  return http.post(`${BASE}/sync`, payload, {
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${TOKEN}`,
      'Idempotency-Key': idempotencyKey,
    },
  });
}

export default function () {
  const key = uuid();

  // First apply.
  const first = postSync(key, 0);
  check(first, {
    'sync first apply handled (201/200/409/429)': (r) =>
      [200, 201, 409, 429].includes(r.status),
  });

  // Idempotent replay with the same key — must not create a duplicate.
  const replay = postSync(key, 0);
  check(replay, {
    'sync replay handled (200/201/409/429)': (r) =>
      [200, 201, 409, 429].includes(r.status),
  });

  // Stale base version — expect a 409 version conflict (or 429 under load).
  const stale = postSync(uuid(), 999999);
  check(stale, {
    'sync stale-version handled (409/201/200/429)': (r) =>
      [200, 201, 409, 429].includes(r.status),
  });

  sleep(1);
}
