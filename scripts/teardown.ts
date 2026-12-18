// npm run teardown (decision 62): removes what npm run setup created for the deployment in deployment.json: the Worker
// (with its custom domain, Cron Trigger, and secrets), the D1 database and all its data, the Access application and
// policy, and the scanning tokens it created. Asks for the hostname to confirm; nothing can be undone.
import { parseDeployment } from "../deployment.ts";
import { Prompter, bold, cfJson, cleanup, fail, info, ok, readDeploymentFile, step, warn, type CfOptions } from "./lib.ts";

const HELP = `npm run teardown [-- --confirm <hostname>]

Deletes the deployment described in deployment.json: the Worker, its D1 database and all data, the Access application
and policy that npm run setup created, and the scanning tokens it created. Export anything you need from D1 first.

  --confirm <hostname>   Skip the question (for scripts). The hostname must match deployment.json.`;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const GONE = /not found|does not exist|could not find|10007|7003|\b404\b/i;

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(HELP);
    return;
  }
  const d = parseDeployment(readDeploymentFile());
  const o: CfOptions = { accountId: d.accountId, region: d.complianceRegion };
  const tokens = d.sources.filter((s) => s.tokenId);

  console.log(bold(`Remove the credential expiry monitor at https://${d.hostname}`));
  info("This deletes, in account " + d.accountId + ":");
  info(`- the Worker ${d.workerName}, with its custom domain, Cron Trigger, and secrets`);
  info(`- the D1 database ${d.database.name} (${d.database.id}) and everything in it: alert history, settings, audit log`);
  if (d.access.appId) info(`- the Access application ${d.access.appId}${d.access.policyId ? ` and its policy ${d.access.policyId}` : ""}`);
  for (const s of tokens) info(`- the scanning token for ${s.label ?? s.accountId} (${s.tokenId})`);
  info("An Access application set up by hand, tokens created by hand, user tokens, and Microsoft 365 app registrations stay;");
  info("delete those yourself.");

  const flag = args.indexOf("--confirm");
  const confirmed = flag >= 0 ? args[flag + 1] : await (await Prompter.create(false)).ask("Type the hostname to confirm", undefined);
  if (confirmed?.toLowerCase() !== d.hostname) {
    info("The hostname didn't match. Nothing was deleted.");
    process.exitCode = 1;
    return;
  }

  const problems: string[] = [];
  /** Deletes one thing; something that's already gone counts as done, so teardown can be run again. */
  const remove = (what: string, args: string[], options: CfOptions = o) => {
    try {
      cfJson(args, options);
      ok(`Deleted ${what}.`);
    } catch (error) {
      if (GONE.test(message(error))) {
        ok(`${what[0]?.toUpperCase() ?? ""}${what.slice(1)} was already gone.`);
        return;
      }
      problems.push(what);
      warn(`Couldn't delete ${what}: ${message(error)}`);
    }
  };

  step("Deleting");
  remove(`the Worker ${d.workerName}`, ["workers", "delete", d.workerName, "--force"]);
  remove(`the D1 database ${d.database.name}`, ["d1", "delete", d.database.id, "--force"]);
  if (d.access.appId) remove("the Access application", ["zero-trust", "access", "applications", "delete", d.access.appId, "--force"]);
  if (d.access.policyId) remove("the Access policy", ["zero-trust", "access", "policies", "delete", d.access.policyId, "--force"]);
  for (const s of tokens) {
    remove(`the scanning token for ${s.label ?? s.accountId}`, ["accounts", "tokens", "delete", s.tokenId ?? "", "--force"], { ...o, accountId: s.accountId ?? d.accountId });
  }

  if (problems.length) {
    fail(`Couldn't delete ${problems.join(", ")}. Remove ${problems.length === 1 ? "it" : "them"} in the Cloudflare dashboard, or run npm run teardown again.`);
    process.exitCode = 1;
  } else {
    console.log(`\n${bold("Done.")} deployment.json still describes the removed deployment; npm run setup creates it again.`);
  }
}

main()
  .catch((error: unknown) => {
    fail(message(error));
    process.exitCode = 1;
  })
  .finally(cleanup);
