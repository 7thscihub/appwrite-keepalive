import { Client, ID, TablesDB } from "node-appwrite";
import type { KeepaliveResult, ProjectConfig, SiteKeepaliveResult } from "./types.js";

/** User-Agent string sent on Site HTTP keepalive pings */
const SITE_KEEPALIVE_USER_AGENT =
  "appwrite-keepalive/1.1 (+https://github.com/OthmanAdi/appwrite-keepalive)";

/** Timeout (ms) for HTTP keepalive ping against a deployed Appwrite Site */
const SITE_KEEPALIVE_TIMEOUT_MS = 15_000;

/**
 * Sends an HTTP GET to a deployed Appwrite Sites URL.
 *
 * Appwrite Sites pause logic counts site traffic (HTTP visits) independently
 * of project-level API activity. A single GET per keepalive run is enough to
 * register the site as active and keep it deployed.
 */
async function pingSite(url: string): Promise<SiteKeepaliveResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SITE_KEEPALIVE_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: {
        "User-Agent": SITE_KEEPALIVE_USER_AGENT,
        "Cache-Control": "no-cache",
      },
    });

    return {
      url,
      success: response.ok,
      status: response.status,
      message: response.ok
        ? `HTTP ${response.status}`
        : `HTTP ${response.status} (treated as failure)`,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      url,
      success: false,
      message: message || "unknown fetch error",
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Normalizes a siteUrls field into a clean array of URLs.
 *
 * Accepts either a single URL string or an array of URL strings. Strips
 * whitespace, drops empty entries, and de-duplicates. Returns an empty array
 * when nothing is configured.
 */
function normalizeSiteUrls(input: ProjectConfig["siteUrls"]): string[] {
  if (!input) return [];
  const raw = Array.isArray(input) ? input : [input];
  const cleaned: string[] = [];
  const seen = new Set<string>();
  for (const value of raw) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    cleaned.push(trimmed);
  }
  return cleaned;
}

/**
 * Performs a keepalive operation on a single Appwrite project.
 * Creates and deletes a temporary table in an existing database, and
 * optionally pings deployed Sites.
 */
export async function keepaliveProject(config: ProjectConfig): Promise<KeepaliveResult> {
  const { endpoint, projectId, apiKey, name } = config;
  const timestamp = new Date().toISOString();
  const projectLabel = name || projectId;

  // Run the Appwrite table heartbeat (catches "no development activity" pause)
  // and the Site HTTP heartbeat (catches Sites-traffic-based pause) in
  // parallel so a slow site doesn't delay the table operation and vice versa.
  // Both error paths are isolated; one product's failure does not mask the
  // other's success.
  const siteUrls = normalizeSiteUrls(config.siteUrls);
  const [tableResult, siteResults] = await Promise.all([
    runTableHeartbeat({ endpoint, projectId, apiKey, projectLabel }),
    siteUrls.length > 0
      ? runSiteHeartbeat(projectLabel, siteUrls)
      : Promise.resolve<SiteKeepaliveResult[]>([]),
  ]);

  // Roll up. Success = table heartbeat succeeded AND every configured site succeeded.
  // If no sites are configured, success is purely the table heartbeat result.
  const allSitesOk = siteResults.every((r) => r.success);
  const success = tableResult.success && allSitesOk;
  const messages: string[] = [tableResult.message];
  if (siteResults.length > 0) {
    const okCount = siteResults.filter((r) => r.success).length;
    messages.push(`site keepalive ${okCount}/${siteResults.length} ok`);
  }

  return {
    projectId,
    name,
    success,
    message: messages.join("; "),
    timestamp,
    ...(siteResults.length > 0 ? { siteResults } : {}),
  };
}

interface TableHeartbeatArgs {
  endpoint: string;
  projectId: string;
  apiKey: string;
  projectLabel: string;
}

interface TableHeartbeatResult {
  success: boolean;
  message: string;
}

async function runTableHeartbeat(args: TableHeartbeatArgs): Promise<TableHeartbeatResult> {
  const { endpoint, projectId, apiKey, projectLabel } = args;
  try {
    const client = new Client();
    client.setEndpoint(endpoint).setProject(projectId).setKey(apiKey);

    const tablesDB = new TablesDB(client);
    const { databases } = await tablesDB.list();
    const database = databases[0];
    if (!database) {
      throw new Error("No existing database found; cannot create heartbeat table.");
    }

    const tableId = ID.unique();
    await tablesDB.createTable({
      databaseId: database.$id,
      tableId,
      name: "keepalive-heartbeat",
    });
    console.log(`[${projectLabel}] heartbeat table created in ${database.$id}`);

    await tablesDB.deleteTable({ databaseId: database.$id, tableId });
    console.log(`[${projectLabel}] heartbeat table deleted from ${database.$id}`);
    return { success: true, message: "Appwrite table heartbeat sent" };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error(`[${projectLabel}] Appwrite table heartbeat failed: ${errorMessage}`);
    return { success: false, message: `Appwrite table heartbeat failed: ${errorMessage}` };
  }
}

async function runSiteHeartbeat(
  projectLabel: string,
  urls: string[],
): Promise<SiteKeepaliveResult[]> {
  // Fire HTTP pings in parallel for multi-site projects so the run stays fast.
  return Promise.all(urls.map((u) => pingSite(u))).then((results) => {
    for (const r of results) {
      const tag = r.success ? "ok" : "FAIL";
      console.log(`[${projectLabel}] site ${tag}: ${r.url} (${r.message})`);
    }
    return results;
  });
}

/**
 * Loads project configurations from environment variables
 */
export function loadProjectsFromEnv(): ProjectConfig[] {
  const projects: ProjectConfig[] = [];

  // Check for multi-project JSON config
  const projectsJson = process.env.APPWRITE_PROJECTS;
  if (projectsJson) {
    try {
      const parsed = JSON.parse(projectsJson) as ProjectConfig[];
      if (Array.isArray(parsed)) {
        projects.push(...parsed);
        console.log(`Loaded ${parsed.length} projects from APPWRITE_PROJECTS`);
        return projects;
      }
    } catch {
      console.error("Failed to parse APPWRITE_PROJECTS JSON");
    }
  }

  // Fall back to single project config
  const endpoint = process.env.APPWRITE_ENDPOINT;
  const projectId = process.env.APPWRITE_PROJECT_ID;
  const apiKey = process.env.APPWRITE_API_KEY;

  if (endpoint && projectId && apiKey) {
    // Optional site URLs for Appwrite Sites HTTP keepalive. Accepts a
    // comma-separated list so users can keep several deployed sites alive
    // from a single project: APPWRITE_SITE_URLS="https://a.appwrite.network,https://b.appwrite.network"
    const siteUrlsRaw = process.env.APPWRITE_SITE_URLS?.trim();
    const siteUrls = siteUrlsRaw
      ? siteUrlsRaw
          .split(",")
          .map((u) => u.trim())
          .filter((u) => u.length > 0)
      : undefined;
    const config: ProjectConfig = { endpoint, projectId, apiKey };
    if (siteUrls && siteUrls.length > 0) {
      config.siteUrls = siteUrls;
    }
    projects.push(config);
    console.log(
      siteUrls && siteUrls.length > 0
        ? `Loaded single project from env (${siteUrls.length} site URL${siteUrls.length === 1 ? "" : "s"} configured)`
        : "Loaded single project from environment variables",
    );
  }

  return projects;
}
