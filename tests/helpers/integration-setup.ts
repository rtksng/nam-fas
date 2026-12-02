import { afterAll, beforeEach } from "vitest";

import { configureTestEnvironment } from "./env";

configureTestEnvironment();

const { resetDatabase, disconnectDatabase } = await import("./db");
const { clearMemoryRateLimits } = await import("@/lib/rate-limit");
const { clearCatalogCache } = await import("@/modules/catalog/catalog.cache");

beforeEach(async () => {
  await resetDatabase();
  clearMemoryRateLimits();
  // Every test starts from an empty database, where the catalog version starts again.
  clearCatalogCache();
});

afterAll(async () => {
  await disconnectDatabase();
});
