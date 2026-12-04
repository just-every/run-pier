import { constants } from "node:fs";
import { access, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  operatorInstaller,
  developmentTarget,
  previewTarget,
} from "@runeditrun/rer/operator-installer";
import { selectLocalState } from "@runeditrun/rer/local/state";
import { commandAdapter as createCommandAdapter } from "@runeditrun/rer/adapter";
import { ownerDeploy } from "@runeditrun/rer/deploy";
import { localPortability } from "@runeditrun/rer/portability";
import * as model from "./ui/seed.mjs";
import { commandFailure } from "@runeditrun/rer/failures";

export { selectLocalState };
const lifecycle = operatorInstaller({
  database: "inventory-pier",
  features: model.features,
  async prepare({ root, input, store }) {
    // export and import run prepare without answers; the saved branding stays.
    if (input.APP_NAME === undefined && input.PRIMARY_COLOR === undefined)
      return;
    await store.step("Saving application branding");
    try {
      const path = join(root, "src/branding.json");
      const before = await readFile(path, "utf8");
      const branding = JSON.parse(before);
      const next = JSON.stringify({
        ...branding,
        name: input.APP_NAME ?? branding.name,
        primaryColor: input.PRIMARY_COLOR ?? branding.primaryColor,
      }, null, 2) + "\n";
      if (next === before) await access(path, constants.W_OK);
      else await writeFile(path, next);
    } catch (error) {
      const owner = String(input.OWNER_EMAIL).replaceAll("'", "'\\''");
      const retry = `rer setup --owner-email '${owner}' --non-interactive`;
      if (["EACCES", "EPERM", "EROFS"].includes(error.code))
        throw commandFailure(`Pier cannot save its appearance because the checkout is read-only. Run chmod u+w src/branding.json && ${retry}.`);
      if (error.code === "ENOSPC")
        throw commandFailure(`Pier cannot save its appearance because the disk is full. Free space on this disk, then run ${retry}.`);
      throw error;
    }
  },
});
export const adapter = lifecycle;
export const { install } = lifecycle;
export const commandAdapter = createCommandAdapter(lifecycle, {
  dev: developmentTarget,
  preview: previewTarget,
  verify: ["pnpm", ["run", "verify:app"]],
  deploy: ownerDeploy("deploy.json", lifecycle),
  mailOffSignIn: "rer signin",
  portability: localPortability({
    database: "inventory-pier",
    policyModule: "scripts/installer/archive-policy.mjs",
    transient: ["local runtime caches and logs"],
  }),
  setup: { manifestFile: "rer-setup.json" },
  browserModule: "scripts/installer/ui/seed.mjs",
  // The run site (rer build --site, rer deploy --site, RER_SITE): the homepage,
  // /run and the docs from src/site/pages.tsx, written to the ignored dist/site;
  // its domain is in deploy-site.json.
  site: {
    entry: "src/site/pages.tsx",
    output: "dist/site",
    declaration: "deploy-site.json",
    config: "vite.site.config.ts",
  },
  // Local dev identity: the local-only Worker entry, the build output rer build
  // scans for the dev layer, and the kept end-to-end email-link test.
  devIdentity: {
    entry: "src/server.dev.ts",
    output: ["dist"],
    emailLinkTest: "tests/email-link.mjs",
  },
  localOnlyKeys: ["RER_DEV_ORIGIN", "RER_DEV_IDENTITY"],
  product: model.product.name,
  input: {
    names: { email: "OWNER_EMAIL", name: "displayName" },
    async defaults(root) {
      const branding = JSON.parse(
        await readFile(join(root, "src/branding.json"), "utf8"),
      );
      return { APP_NAME: branding.name, PRIMARY_COLOR: branding.primaryColor };
    },
  },
});
