// Prints the live OUTAGE report, without sending a text or needing any keys:
//   npx nx run api:check-outage
// A source that has changed its format shows up as "unavailable" here, with the
// reason logged above the report.
import { loadOutageCommunities } from "../src/config";
import { createOutageReporter } from "../src/outage";

const report = await createOutageReporter(loadOutageCommunities(process.env))();
console.log(`\n${report}\n\n${report.length} characters`);
if (report.includes("unavailable")) process.exitCode = 1;
