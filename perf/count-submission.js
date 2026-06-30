// k6 load test — Stage 1 pickup count submission (task 30.5, Req 22.1, 22.2).
//
// Drives POST /lots/stage1 with an Idempotency-Key so the create-once semantics
// (Req 8.9) hold under concurrent load. Requires a valid worker access token in
// BLS_ACCESS_TOKEN. Profiles the per-request RLS transaction pattern under load.
import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE = __ENV.BLS_BASE_URL || 'http://localhost:3000/api/v1';
const TOKEN = __ENV.BLS_ACCESS_TOKEN || '';
const CLIENT_ID = __ENV.BLS_CLIENT_ID || '00000000-0000-0000-0000-000000000001';
const ITEM_TYPE_ID = __ENV.BLS_ITEM_TYPE_ID || '00000000-0000-0000-0000-000000000002';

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

export default function () {
  const idempotencyKey = uuid();
  const payload = JSON.stringify({
    clientId: CLIENT_ID,
    idempotencyKey,
    recordedAt: new Date().toISOString(),
    signatureMediaId: uuid(),
    gps: { lat: 19.076, lng: 72.8777 },
    items: [{ itemTypeId: ITEM_TYPE_ID, bagId: null, count: Math.floor(Math.random() * 50) }],
  });

  const res = http.post(`${BASE}/lots/stage1`, payload, {
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${TOKEN}`,
      'Idempotency-Key': idempotencyKey,
    },
  });

  check(res, {
    'stage1 accepted or replayed (201/200) or limited (429)': (r) =>
      [200, 201, 429].includes(r.status),
  });

  sleep(1);
}
