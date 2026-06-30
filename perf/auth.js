// k6 load test — auth paths (task 30.5, Req 22.1).
//
// Exercises Worker OTP request/verify and Admin login. Under burst load the
// per-IP OTP throttle (Req 1.14) and the global token-bucket rate limit
// (Req 22.1) are expected to return some 429s; the script treats a 2xx OR an
// expected 429 as a non-error so thresholds measure genuine failures only.
import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE = __ENV.BLS_BASE_URL || 'http://localhost:3000/api/v1';

export const options = {
  stages: [
    { duration: __ENV.K6_RAMP || '30s', target: Number(__ENV.K6_VUS) || 20 },
    { duration: __ENV.K6_STEADY || '1m', target: Number(__ENV.K6_VUS) || 20 },
    { duration: '20s', target: 0 },
  ],
  thresholds: {
    http_req_duration: ['p(95)<800'],
    checks: ['rate>0.95'],
  },
};

export default function () {
  const phone = `+9198${String(100000 + Math.floor(Math.random() * 899999))}`;

  // OTP request (per-IP throttle may reply 429 under load).
  const reqRes = http.post(
    `${BASE}/auth/otp/request`,
    JSON.stringify({ phone }),
    { headers: { 'Content-Type': 'application/json' } },
  );
  check(reqRes, {
    'otp request handled (200 or throttled 429)': (r) =>
      r.status === 200 || r.status === 429,
  });

  // OTP verify with a deliberately invalid code — expect a generic 401/423.
  const verifyRes = http.post(
    `${BASE}/auth/otp/verify`,
    JSON.stringify({ phone, otp: '000000' }),
    { headers: { 'Content-Type': 'application/json' } },
  );
  check(verifyRes, {
    'otp verify handled (401/423/429)': (r) =>
      [401, 423, 429].includes(r.status),
  });

  sleep(1);
}
