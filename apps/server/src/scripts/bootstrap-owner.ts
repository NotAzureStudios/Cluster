import "dotenv/config";
import { normalizeAuthUsername } from "../core/auth.js";
import { createPrismaClient } from "../core/prisma-client.js";
import { issueAdministratorRecoveryCredential } from "../core/instance-setup.js";

// Gets an owner or admin back in from the server itself. The Server Manager
// uses --list and --json; without them it reads as a command-line tool.
const prisma = createPrismaClient();
const ROLES = ["owner", "admin"];

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--list")) {
    const rows = await prisma.user.findMany({
      where: { archived: false, memberships: { some: { role: { in: ROLES } } } },
      select: { username: true, memberships: { select: { role: true } } }, orderBy: { username: "asc" }, take: 50,
    });
    const accounts = rows.map((row: any) => ({ username: row.username, owner: row.memberships.some((membership: any) => membership.role === "owner") }));
    console.log(JSON.stringify(accounts.sort((a, b) => Number(b.owner) - Number(a.owner))));
    return;
  }
  const rawUsername = args.find((value) => !value.startsWith("--"));
  if (!rawUsername) throw new Error("Usage: npm run auth:bootstrap-owner -w @cluster/server -- <username>");
  const username = normalizeAuthUsername(rawUsername);
  const user = await prisma.user.findUnique({ where: { username }, include: { memberships: true } }) as any;
  if (!user) throw new Error(`No Cluster account exists for ${username}.`);
  if (!user.memberships.some((membership: any) => ROLES.includes(String(membership.role)))) {
    throw new Error("Password recovery from this command is limited to owner or admin accounts.");
  }
  const credential = await issueAdministratorRecoveryCredential(prisma, { userId: user.id });
  if (args.includes("--json")) {
    console.log(JSON.stringify({ username: credential.username, temporaryPassword: credential.temporaryPassword }));
    return;
  }
  console.log("Local administrator recovery (temporary sign-in password)");
  console.log(`Username: ${credential.username}`);
  console.log(`Temporary password: ${credential.temporaryPassword}`);
  console.log("Sign in normally. Cluster will require a new permanent password immediately.");
  console.log("All existing sessions for this account were revoked.");
}

main()
  .catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; })
  .finally(async () => prisma.$disconnect());
