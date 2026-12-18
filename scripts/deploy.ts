// npm run deploy (decision 62), after the type check: applies D1 migrations that haven't run yet, then deploys, so a new
// version never reaches the database before the schema it needs. Both go to the account in deployment.json, even when
// the shell exports CLOUDFLARE_ACCOUNT_ID for another account. Extra arguments go to cf deploy (npm run deploy -- --dry-run).
import { join } from "node:path";
import { parseDeployment, type Deployment } from "../deployment.ts";
import { ROOT, cfRun, fail, readDeploymentFile, warn, type CfOptions } from "./lib.ts";

let d: Deployment;
try {
  d = parseDeployment(readDeploymentFile());
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
const o: CfOptions = { accountId: d.accountId, region: d.complianceRegion, inProject: true };
const fromShell = process.env["CLOUDFLARE_ACCOUNT_ID"];
if (fromShell && fromShell !== d.accountId) warn(`CLOUDFLARE_ACCOUNT_ID is set to ${fromShell}; deploying to ${d.accountId} from deployment.json instead.`);

const extra = process.argv.slice(2);
if (!extra.includes("--dry-run")) {
  console.log(`Applying any new migrations to D1 ${d.database.name} (${d.database.id})…`);
  if (!cfRun(["d1", "migrations", "apply", d.database.id, "--dir", join(ROOT, "migrations")], o)) {
    fail("The migrations didn't apply, so nothing was deployed. Fix the error above, then run npm run deploy again.");
    process.exit(1);
  }
}
if (!cfRun(["deploy", ...extra], o)) process.exit(1);
