import { expect, it } from 'vitest';
import { scanComplete, integrationComplete, readiness, testDatabasePair } from './quality.mjs';

const clean = '20:12 INF 181 commits scanned.\n20:12 INF no leaks found';
it('отклоняет оборванный git diff даже при успешном статусе Gitleaks', () => {
  expect(scanComplete(0, `20:12 ERR [git] fatal: unable to read files to diff\n${clean}`)).toBe(false);
  expect(scanComplete(0, 'INF no leaks found')).toBe(false);
  expect(scanComplete(0, `WRN partial scan\n${clean}`)).toBe(false);
  expect(scanComplete(1, clean)).toBe(false);
  expect(scanComplete(0, clean)).toBe(true);
});

it('профиль PostgreSQL требует полный непустой прогон', () => {
  expect(integrationComplete({ numTotalTests: 22, numPassedTests: 21 })).toBe(false);
  expect(integrationComplete({ numTotalTests: 0, numPassedTests: 0 })).toBe(false);
  expect(integrationComplete({ numTotalTests: 22, numPassedTests: 22, numFailedTestSuites: 1 })).toBe(false);
  expect(integrationComplete({ numTotalTests: 22, numPassedTests: 22 })).toBe(true);
});

it('требует две роли одной тестовой БД, отличной от рабочей', () => {
  const user = 'postgres://seo@localhost/qa';
  const admin = 'postgres://admin@localhost/qa';
  expect(testDatabasePair({ TEST_DATABASE_URL: user })).toBe(false);
  const env = { TEST_DATABASE_URL: user, TEST_DATABASE_ADMIN_URL: admin };
  expect(testDatabasePair(env)).toBe(true);
  expect(testDatabasePair({ ...env, DATABASE_URL: admin })).toBe(false);
  expect(testDatabasePair({ ...env, TEST_DATABASE_ADMIN_URL: admin + '2' })).toBe(false);
  expect(testDatabasePair({ ...env, TEST_DATABASE_ADMIN_URL: user })).toBe(false);
});

it('doctor различает проблему БД, отсутствие worker и готовность', () => {
  expect(readiness(503, { problems: ['no_live_worker'] })).toBe('no_live_worker');
  expect(readiness(503, { problems: ['db_unavailable'] })).toBe('db_unavailable');
  expect(readiness(200, {})).toBe('invalid_response');
  expect(readiness(200, { status: 'ok', workers: [{ stale: false }] })).toBe('ok');
});
