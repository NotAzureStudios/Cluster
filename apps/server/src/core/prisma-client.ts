import { PrismaPg } from "@prisma/adapter-pg";
import { Client } from "pg";
import { PrismaClient } from "../generated/prisma/client.js";
import { databaseResourceBudget } from "./database-resource-budget.js";
import { userIdentityNormalizationExtension } from "./user-identity-normalization.js";

export { PrismaClient };

type GeneratedClientOptions = NonNullable<ConstructorParameters<typeof PrismaClient>[0]>;
type DirectClientOptions = Extract<GeneratedClientOptions, { adapter: unknown }>;
type ClientOptions = Omit<DirectClientOptions, "adapter">;

function positiveInteger(value: string | null, fallback: number) {
  const parsed = Number.parseInt(String(value || ""), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * One connection runs one query at a time. Reading several relations inside a
 * transaction makes Prisma send them side by side; pg queues those for now and
 * refuses them from version 9.
 */
class OrderedClient extends Client {
  private last: Promise<unknown> = Promise.resolve();
  override query(...args: any[]): any {
    const run = (super.query as (...input: any[]) => any).bind(this);
    if (typeof args[args.length - 1] === "function" || typeof args[0]?.submit === "function") return run(...args);
    const result = this.last.then(() => run(...args));
    this.last = result.catch(() => undefined);
    return result;
  }
}

function postgresPoolConfiguration() {
  const raw = String(process.env.DATABASE_URL || "").trim();
  if (!raw) throw new Error("DATABASE_URL is required before Prisma Client can start.");
  const url = new URL(raw);
  const budget = databaseResourceBudget(raw);
  const max = budget.apiPoolMax;
  const connectSeconds = positiveInteger(url.searchParams.get("connect_timeout"), 10);
  url.searchParams.delete("connection_limit");
  url.searchParams.delete("pool_timeout");
  url.searchParams.delete("connect_timeout");
  if (!url.searchParams.has("application_name")) url.searchParams.set("application_name", `cluster-api-${process.pid}`);
  // Every stored time is UTC without a zone, so NOW() has to be UTC too. Otherwise a database
  // set to local time holds queued jobs back, and misreads leases, by its whole offset.
  // A transaction pooler rejects startup options; it has to be set to UTC itself.
  if (budget.poolMode !== "transaction") url.searchParams.set("options", [url.searchParams.get("options"), "-c timezone=UTC"].filter(Boolean).join(" "));
  return {
    connectionString: url.toString(),
    Client: OrderedClient,
    max,
    connectionTimeoutMillis: connectSeconds * 1000,
    idleTimeoutMillis: budget.poolMode === "transaction" ? 2_000 : 10_000,
  };
}

export function createPrismaClient(options: ClientOptions = {}) {
  const adapter = new PrismaPg(postgresPoolConfiguration());
  const clientOptions: DirectClientOptions = { ...options, adapter };
  // The extension only rewrites User identity columns on write, so the
  // extended client is cast back to PrismaClient and every existing call
  // site keeps its type.
  return new PrismaClient(clientOptions).$extends(userIdentityNormalizationExtension) as unknown as PrismaClient;
}
