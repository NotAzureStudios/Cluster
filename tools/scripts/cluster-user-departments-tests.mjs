// People can be in more than one department; access and audiences use all of them.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { departmentIdsForUsers, userIdsInDepartment } from "../../apps/server/src/domains/workforce/user-departments.ts";

const db = {
  employment: { findMany: async ({ where }) => [{ userId: "a", departmentId: "dev" }, { userId: "b", departmentId: null }].filter((row) => where.userId ? where.userId.in.includes(row.userId) : row.departmentId === where.departmentId) },
  userDepartment: { findMany: async ({ where }) => [{ userId: "a", departmentId: "admin" }, { userId: "b", departmentId: "dev" }].filter((row) => where.userId ? where.userId.in.includes(row.userId) : row.departmentId === where.departmentId) },
};
const map = await departmentIdsForUsers(db, ["a", "b"]);
assert.deepEqual(map.get("a"), ["dev", "admin"]);
assert.deepEqual(map.get("b"), ["dev"]);
assert.deepEqual((await userIdsInDepartment(db, "dev")).sort(), ["a", "b"]);

const read = (file) => readFileSync(new URL(`../../apps/server/src/${file}`, import.meta.url), "utf8");
assert.match(read("domains/access/authorization.ts"), /employment\.departmentIds\.includes\(subjectId\)/, "project access rules see every department");
assert.match(read("domains/access/studio-audience.ts"), /context\.departmentIds\?\.has\(id\)/, "audiences see every department");
assert.match(read("domains/library/library-access-service.ts"), /userDepartment\?\.findMany/, "folder grants see every department");
assert.match(read("domains/users/user-directory-routes.ts"), /app\.put\("\/api\/users\/:userId\/departments"/);
assert.match(readFileSync(new URL("../../apps/server/prisma/schema.prisma", import.meta.url), "utf8"), /model UserDepartment \{/);
console.log("user department tests passed");
