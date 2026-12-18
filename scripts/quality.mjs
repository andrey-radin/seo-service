export function scanComplete(status, log) {
  return status === 0 && !/\b(ERR|FTL|ERROR|fatal|WRN|WARN)\b/i.test(log)
    && /\b[1-9]\d* commits? scanned\b/.test(log) && /\bno leaks found\b/.test(log);
}

export function integrationComplete(report) {
  return report.numTotalTests > 0 && report.numPassedTests === report.numTotalTests
    && !report.numFailedTestSuites && !report.numPendingTests && !report.numTodoTests;
}

export function testDatabasePair(env) {
  try {
    const runtime = new URL(env.TEST_DATABASE_URL);
    const admin = new URL(env.TEST_DATABASE_ADMIN_URL);
    const address = (url) => `${url.hostname.replace(/^localhost$/, '127.0.0.1')}:${url.port || 5432}${decodeURIComponent(url.pathname)}`;
    return [runtime, admin].every(url => /^postgres(ql)?:$/.test(url.protocol) && url.username && url.hostname && url.pathname.length > 1)
      && runtime.username !== admin.username && address(runtime) === address(admin)
      && (!env.DATABASE_URL || address(runtime) !== address(new URL(env.DATABASE_URL)));
  } catch {
    return false;
  }
}

export function readiness(status, data) {
  if (status === 200 && data?.status === 'ok' && data.workers?.some(worker => worker.stale === false)) return 'ok';
  return ['db_unavailable', 'no_live_worker'].find(code => data?.problems?.includes(code)) ?? 'invalid_response';
}
