import fs from "node:fs";
import path from "node:path";
import { Store } from "./store";

// Last resort when both the phone and the recovery codes are gone. Needs
// shell access to the data directory. Stop the service first: a running
// server keeps its state in memory and would write the old setting back.
const dataDir = process.env.DATA_DIR ?? "./data";
if (!fs.existsSync(path.join(dataDir, "fleetdeck.json"))) {
  console.error(`No fleetdeck.json in ${path.resolve(dataDir)}; set DATA_DIR.`);
  process.exit(1);
}
const store = new Store(dataDir);
if (!store.twoFactor) {
  console.log("Two-factor sign-in is already off.");
} else {
  store.setTwoFactor(null);
  store.addAudit("auth.2fa_reset", "Two-factor sign-in turned off from the command line");
  console.log("Two-factor sign-in is off. Start the service and sign in with the password.");
}
