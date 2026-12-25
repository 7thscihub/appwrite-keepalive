/**
 * Tests for the Appwrite Sites HTTP keepalive and table heartbeat paths.
 * Site requests are stubbed, and the SDK tables/database methods are mocked so
 * tests run without contacting a real Appwrite endpoint.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { TablesDB } from "node-appwrite";
import { loadProjectsFromEnv } from "./keepalive.js";

const originalFetch = globalThis.fetch;
const originalDatabaseList = TablesDB.prototype.list;
const originalCreateTable = TablesDB.prototype.createTable;
const originalDeleteTable = TablesDB.prototype.deleteTable;

function stubTablesApi(databases = [{ $id: "db-1" }, { $id: "db-2" }]) {
  const listMock = mock(() => Promise.resolve({ total: databases.length, databases }));
  const createMock = mock((_params: { databaseId: string; tableId: string; name: string }) =>
    Promise.resolve({}),
  );
  const deleteMock = mock((_params: { databaseId: string; tableId: string }) =>
    Promise.resolve({}),
  );
  TablesDB.prototype.list = listMock as typeof TablesDB.prototype.list;
  TablesDB.prototype.createTable = createMock as typeof TablesDB.prototype.createTable;
  TablesDB.prototype.deleteTable = deleteMock as typeof TablesDB.prototype.deleteTable;
  return { listMock, createMock, deleteMock };
}

describe("loadProjectsFromEnv", () => {
  const envBackup: Record<string, string | undefined> = {};
  const envKeys = [
    "APPWRITE_ENDPOINT",
    "APPWRITE_PROJECT_ID",
    "APPWRITE_API_KEY",
    "APPWRITE_PROJECTS",
    "APPWRITE_SITE_URLS",
  ];

  beforeEach(() => {
    for (const k of envKeys) envBackup[k] = process.env[k];
    for (const k of envKeys) delete process.env[k];
  });

  afterEach(() => {
    for (const k of envKeys) {
      if (envBackup[k] === undefined) delete process.env[k];
      else process.env[k] = envBackup[k];
    }
  });

  test("loads single project with no site URLs when env vars unset", () => {
    process.env.APPWRITE_ENDPOINT = "https://cloud.appwrite.io/v1";
    process.env.APPWRITE_PROJECT_ID = "p1";
    process.env.APPWRITE_API_KEY = "k1";
    const projects = loadProjectsFromEnv();
    expect(projects.length).toBe(1);
    expect(projects[0]).toEqual({
      endpoint: "https://cloud.appwrite.io/v1",
      projectId: "p1",
      apiKey: "k1",
    });
    expect(projects[0]?.siteUrls).toBeUndefined();
  });

  test("attaches siteUrls when APPWRITE_SITE_URLS is set to a single URL", () => {
    process.env.APPWRITE_ENDPOINT = "https://cloud.appwrite.io/v1";
    process.env.APPWRITE_PROJECT_ID = "p1";
    process.env.APPWRITE_API_KEY = "k1";
    process.env.APPWRITE_SITE_URLS = "https://demo.appwrite.network";
    const projects = loadProjectsFromEnv();
    expect(projects[0]?.siteUrls).toEqual(["https://demo.appwrite.network"]);
  });

  test("parses comma-separated site URLs and trims whitespace", () => {
    process.env.APPWRITE_ENDPOINT = "https://cloud.appwrite.io/v1";
    process.env.APPWRITE_PROJECT_ID = "p1";
    process.env.APPWRITE_API_KEY = "k1";
    process.env.APPWRITE_SITE_URLS = " https://a.appwrite.network , https://b.appwrite.network ,, ";
    const projects = loadProjectsFromEnv();
    expect(projects[0]?.siteUrls).toEqual([
      "https://a.appwrite.network",
      "https://b.appwrite.network",
    ]);
  });

  test("ignores APPWRITE_SITE_URLS when single-project env is incomplete", () => {
    // No endpoint / projectId / apiKey → single-project loader does nothing
    process.env.APPWRITE_SITE_URLS = "https://demo.appwrite.network";
    const projects = loadProjectsFromEnv();
    expect(projects.length).toBe(0);
  });

  test("multi-project JSON preserves per-project siteUrls field", () => {
    process.env.APPWRITE_PROJECTS = JSON.stringify([
      {
        endpoint: "https://cloud.appwrite.io/v1",
        projectId: "p1",
        apiKey: "k1",
        siteUrls: ["https://a.appwrite.network", "https://b.appwrite.network"],
      },
      {
        endpoint: "https://cloud.appwrite.io/v1",
        projectId: "p2",
        apiKey: "k2",
      },
    ]);
    const projects = loadProjectsFromEnv();
    expect(projects.length).toBe(2);
    expect(projects[0]?.siteUrls).toEqual([
      "https://a.appwrite.network",
      "https://b.appwrite.network",
    ]);
    expect(projects[1]?.siteUrls).toBeUndefined();
  });
});

describe("pingSite (via fetch stub)", () => {
  beforeEach(() => {
    stubTablesApi();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    TablesDB.prototype.list = originalDatabaseList;
    TablesDB.prototype.createTable = originalCreateTable;
    TablesDB.prototype.deleteTable = originalDeleteTable;
  });

  test("HTTP 200 response is recorded as success", async () => {
    const fetchMock = mock(() =>
      Promise.resolve(new Response("ok", { status: 200, statusText: "OK" })),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    // Re-import to use the live module against the stub.
    const { keepaliveProject } = await import("./keepalive.js");
    const result = await keepaliveProject({
      endpoint: "https://invalid-endpoint-for-test.example",
      projectId: "p1",
      apiKey: "k1",
      siteUrls: ["https://demo.appwrite.network"],
    });

    expect(fetchMock).toHaveBeenCalled();
    expect(result.siteResults).toBeDefined();
    expect(result.siteResults?.length).toBe(1);
    expect(result.siteResults?.[0].success).toBe(true);
    expect(result.siteResults?.[0].status).toBe(200);
  });

  test("HTTP 500 response is recorded as failure", async () => {
    const fetchMock = mock(() =>
      Promise.resolve(new Response("bad", { status: 500, statusText: "ERR" })),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { keepaliveProject } = await import("./keepalive.js");
    const result = await keepaliveProject({
      endpoint: "https://invalid-endpoint-for-test.example",
      projectId: "p1",
      apiKey: "k1",
      siteUrls: ["https://demo.appwrite.network"],
    });

    expect(result.siteResults?.[0].success).toBe(false);
    expect(result.siteResults?.[0].status).toBe(500);
  });

  test("network error is recorded as failure with message", async () => {
    const fetchMock = mock(() => Promise.reject(new Error("ENOTFOUND")));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { keepaliveProject } = await import("./keepalive.js");
    const result = await keepaliveProject({
      endpoint: "https://invalid-endpoint-for-test.example",
      projectId: "p1",
      apiKey: "k1",
      siteUrls: ["https://demo.appwrite.network"],
    });

    expect(result.siteResults?.[0].success).toBe(false);
    expect(result.siteResults?.[0].message).toContain("ENOTFOUND");
  });

  test("multiple site URLs are pinged in parallel", async () => {
    let callCount = 0;
    const fetchMock = mock(() => {
      callCount += 1;
      return Promise.resolve(new Response("ok", { status: 200 }));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { keepaliveProject } = await import("./keepalive.js");
    const result = await keepaliveProject({
      endpoint: "https://invalid-endpoint-for-test.example",
      projectId: "p1",
      apiKey: "k1",
      siteUrls: [
        "https://a.appwrite.network",
        "https://b.appwrite.network",
        "https://c.appwrite.network",
      ],
    });

    expect(callCount).toBe(3);
    expect(result.siteResults?.length).toBe(3);
    expect(result.siteResults?.every((r) => r.success)).toBe(true);
  });

  test("no siteUrls means no fetch calls, no siteResults field", async () => {
    let fetchCalls = 0;
    globalThis.fetch = (() => {
      fetchCalls += 1;
      return Promise.resolve(new Response("ok", { status: 200 }));
    }) as unknown as typeof fetch;

    const { keepaliveProject } = await import("./keepalive.js");
    const result = await keepaliveProject({
      endpoint: "https://invalid-endpoint-for-test.example",
      projectId: "p1",
      apiKey: "k1",
    });

    expect(fetchCalls).toBe(0);
    expect(result.siteResults).toBeUndefined();
  });
});

describe("Appwrite table heartbeat", () => {
  afterEach(() => {
    TablesDB.prototype.list = originalDatabaseList;
    TablesDB.prototype.createTable = originalCreateTable;
    TablesDB.prototype.deleteTable = originalDeleteTable;
  });

  test("creates and deletes a unique table in the first existing database", async () => {
    const { listMock, createMock, deleteMock } = stubTablesApi();

    const { keepaliveProject } = await import("./keepalive.js");
    const result = await keepaliveProject({
      endpoint: "https://cloud.appwrite.io/v1",
      projectId: "p1",
      apiKey: "k1",
    });

    expect(result.success).toBe(true);
    expect(listMock).toHaveBeenCalledTimes(1);
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(deleteMock).toHaveBeenCalledTimes(1);
    const created = createMock.mock.calls[0]?.[0];
    const deleted = deleteMock.mock.calls[0]?.[0];
    expect(created?.databaseId).toBe("db-1");
    expect(created?.tableId).toBeTruthy();
    expect(deleted).toEqual({ databaseId: "db-1", tableId: created?.tableId });
  });

  test("fails without creating a database when no database exists", async () => {
    const { createMock, deleteMock } = stubTablesApi([]);

    const { keepaliveProject } = await import("./keepalive.js");
    const result = await keepaliveProject({
      endpoint: "https://cloud.appwrite.io/v1",
      projectId: "p1",
      apiKey: "k1",
    });

    expect(result.success).toBe(false);
    expect(result.message).toContain("No existing database found");
    expect(createMock).not.toHaveBeenCalled();
    expect(deleteMock).not.toHaveBeenCalled();
  });
});
