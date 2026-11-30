import { applicationDefault } from 'firebase-admin/app';
import { defineString } from 'firebase-functions/params';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { warn } from 'firebase-functions/logger';

const monitoringServiceAccount = defineString('WORKSPACE_MONITORING_SERVICE_ACCOUNT', {
  description: 'Service account with Cloud Monitoring Viewer access for the organizer dashboard',
});
const HOUR = 3600_000;
const windows = { '24h': { step: HOUR, count: 24 }, '7d': { step: 24 * HOUR, count: 7 } };
const sources = {
  pageRequests: ['gradewise_page_requests', 'firebase_domain'],
  approvedSignIns: ['gradewise_approved_signins', 'cloud_run_revision'],
};
const cache = new Map();

export function validateActivityRequest(auth, data) {
  const token = auth?.token;
  if (token?.workspaceOrganizer !== true || token.schoolTeacher !== true || token.email_verified !== true ||
      token.firebase?.sign_in_provider !== 'password') {
    throw new HttpsError('permission-denied', 'Sign in with your organizer account to view activity.');
  }
  const period = data?.period ?? '24h';
  if (typeof period !== 'string' || !Object.hasOwn(windows, period)) {
    throw new HttpsError('invalid-argument', 'Select a valid time range.');
  }
  return period;
}

async function readMetric(project, accessToken, [metric, resource], start, end, step) {
  const parameters = new URLSearchParams({
    filter: `metric.type = "logging.googleapis.com/user/${metric}" AND resource.type = "${resource}"`,
    'interval.startTime': new Date(start).toISOString(),
    'interval.endTime': new Date(end).toISOString(),
    'aggregation.alignmentPeriod': `${step / 1000}s`,
    'aggregation.perSeriesAligner': 'ALIGN_SUM',
    'aggregation.crossSeriesReducer': 'REDUCE_SUM',
    view: 'FULL',
  });
  const url = `https://monitoring.googleapis.com/v3/projects/${encodeURIComponent(project)}/timeSeries?${parameters}`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(7_000),
  });
  if (!response.ok) throw new Error(`Cloud Monitoring returned ${response.status}`);
  const { timeSeries = [], nextPageToken } = await response.json();
  if (nextPageToken) throw new Error('The aggregated metric exceeded the expected series size');
  const counts = new Map();
  for (const series of timeSeries) {
    for (const point of series.points ?? []) {
      const time = Date.parse(point.interval.endTime);
      const count = Number(point.value.int64Value);
      if (Number.isFinite(time) && Number.isSafeInteger(count) && count >= 0) {
        counts.set(time, (counts.get(time) ?? 0) + count);
      }
    }
  }
  return counts;
}

async function projectActivity(period, now) {
  const project = process.env.GCLOUD_PROJECT ?? process.env.GOOGLE_CLOUD_PROJECT;
  if (!project) throw new HttpsError('failed-precondition', 'The monitoring project has not been set.');
  const { access_token: accessToken } = await applicationDefault().getAccessToken();
  const { step, count } = windows[period];
  const end = Math.ceil(now / step) * step;
  const start = end - count * step;
  const [traffic, signIns] = await Promise.allSettled([
    readMetric(project, accessToken, sources.pageRequests, start, end, step),
    readMetric(project, accessToken, sources.approvedSignIns, start, end, step),
  ]);
  if (traffic.status === 'rejected' || signIns.status === 'rejected') {
    warn('Some workspace activity metrics were unavailable', { traffic: traffic.status, signIns: signIns.status });
  }
  const rows = Array.from({ length: count }, (_, index) => {
    const bucketEnd = start + (index + 1) * step;
    return {
      startTime: bucketEnd - step,
      pageRequests: traffic.status === 'fulfilled' ? (traffic.value.get(bucketEnd) ?? 0) : null,
      approvedSignIns: signIns.status === 'fulfilled' ? (signIns.value.get(bucketEnd) ?? 0) : null,
    };
  });
  return { period, asOf: now, rows };
}

export const getWorkspaceActivity = onCall({
  region: 'us-central1', enforceAppCheck: true, timeoutSeconds: 20, maxInstances: 2,
  serviceAccount: monitoringServiceAccount,
}, async ({ auth, data }) => {
  const period = validateActivityRequest(auth, data);
  const now = Date.now();
  const recent = cache.get(period);
  if (recent && now < recent.expiresAt) return recent.result;
  const result = projectActivity(period, now);
  cache.set(period, { expiresAt: now + 60_000, result });
  try { return await result; }
  catch (error) {
    if (cache.get(period)?.result === result) cache.delete(period);
    throw error;
  }
});
