/**
 * Connection URLs for the test databases (shared by Vitest and Playwright; no test-runner imports).
 *
 * The app under test connects as the restricted app user (TEST_DATABASE_URL, E2E_DATABASE_URL), exactly
 * like production. Preparing a test database (migrations, the reset between tests) needs the table
 * owner: the user and password of MIGRATION_DATABASE_URL, on the test database.
 */

/** `url` with the user and password of `credentialsFrom` (host, port, database and parameters kept). */
export function withCredentialsOf(url: string, credentialsFrom: string): string {
  const target = new URL(url);
  const source = new URL(credentialsFrom);
  target.username = source.username;
  target.password = source.password;
  return target.toString();
}

/**
 * The table owner's URL for the database of `appUrl`, or `appUrl` itself when there is no separate owner
 * (MIGRATION_DATABASE_URL unset: one database user for everything).
 */
export function ownerUrlFor(appUrl: string, migrationUrl: string | undefined): string {
  return migrationUrl ? withCredentialsOf(appUrl, migrationUrl) : appUrl;
}

/** The database name in a connection URL. */
export function databaseName(url: string): string {
  return decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
}
