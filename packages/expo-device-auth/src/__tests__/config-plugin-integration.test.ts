/// <reference types="node" />

import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";

// The package's Jest transform runs this test as CommonJS.
// oxlint-disable-next-line unicorn/prefer-module
const packageRoot = path.resolve(__dirname, "../..");
const fromPackage = createRequire(path.join(packageRoot, "package.json"));
const faceIDPermission = "Use Face ID to unlock Example.";
const wrapper = [
  "expo-device-auth",
  { configureAndroidBackup: false, faceIDPermission },
] as const;
const standaloneSecureStore = ["expo-secure-store", {}] as const;
type PluginEntry = typeof wrapper | typeof standaloneSecureStore | string;

// Jest's resolver can see the repository's packages from the temporary app.
// Run Expo's config loader under Node so resolution follows the app's layout.
const introspectionScript = `
  const { createRequire } = require("node:module");
  const path = require("node:path");
  const [root] = process.argv.slice(1);
  const fromHost = createRequire(path.join(root, "package.json"));
  const { getConfig } = fromHost("expo/config");
  const { compileModsAsync, History } = fromHost("expo/config-plugins");

  async function inspect() {
    let hostResolvesQuickCrypto = false;
    try {
      fromHost.resolve("react-native-quick-crypto/app.plugin.js");
      hostResolvesQuickCrypto = true;
    } catch (error) {
      if (error.code !== "MODULE_NOT_FOUND") throw error;
    }
    const { exp } = getConfig(root, { isModdedConfig: true });
    const result = await compileModsAsync(exp, {
      introspect: true,
      platforms: ["android", "ios"],
      projectRoot: root,
    });
    const mods = result._internal.modResults;
    process.stdout.write(JSON.stringify({
      hostResolvesQuickCrypto,
      manifestApplication: mods.android.manifest.manifest.application[0].$,
      permission: mods.ios.infoPlist.NSFaceIDUsageDescription,
      quickCrypto: History.getHistoryItem(result, "react-native-quick-crypto")?.name,
    }));
  }
  inspect().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
`;

const introspect = (root: string, plugins: PluginEntry[]) => {
  writeFileSync(
    path.join(root, "app.json"),
    JSON.stringify({
      expo: {
        android: { package: "dev.test.app" },
        ios: { bundleIdentifier: "dev.test.app" },
        name: "Example",
        plugins,
        slug: "example",
      },
    })
  );
  const output = spawnSync(
    process.execPath,
    ["-e", introspectionScript, root],
    {
      cwd: root,
      encoding: "utf-8",
      env: { ...process.env, NODE_PATH: "" },
    }
  );
  if (output.status !== 0) {
    throw new Error(output.error?.message ?? output.stderr);
  }
  const config = JSON.parse(output.stdout) as {
    hostResolvesQuickCrypto: boolean;
    manifestApplication: Record<string, string>;
    permission: string;
    quickCrypto?: string;
  };
  return { ...config, warnings: output.stderr };
};

describe("app config plugin integration", () => {
  let projectRoot: string;

  beforeEach(() => {
    projectRoot = mkdtempSync(path.join(tmpdir(), "expo-device-auth-config-"));
    const modules = path.join(projectRoot, "node_modules");
    mkdirSync(modules);
    for (const name of [
      "expo",
      "expo-local-authentication",
      "expo-secure-store",
    ]) {
      const installedPeer = path.dirname(
        fromPackage.resolve(`${name}/package.json`)
      );
      symlinkSync(installedPeer, path.join(modules, name), "junction");
    }
    symlinkSync(
      packageRoot,
      path.join(modules, "expo-device-auth"),
      "junction"
    );
    writeFileSync(path.join(projectRoot, "package.json"), "{}");
  });

  afterEach(() => {
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("loads the bundled QuickCrypto plugin and applies wrapper options from an isolated app", () => {
    const result = introspect(projectRoot, [wrapper]);

    expect(result).toMatchObject({
      hostResolvesQuickCrypto: false,
      permission: faceIDPermission,
      quickCrypto: "react-native-quick-crypto",
    });
    expect(result.manifestApplication).not.toHaveProperty(
      "android:fullBackupContent"
    );
    expect(result.manifestApplication).not.toHaveProperty(
      "android:dataExtractionRules"
    );
  });

  it.each([true, false])(
    "warns about standalone SecureStore when it runs first = %s",
    (peerFirst) => {
      const plugins = peerFirst
        ? ["expo-secure-store", wrapper]
        : [wrapper, standaloneSecureStore];

      const result = introspect(projectRoot, plugins);

      expect(result.warnings).toContain(
        "Remove the standalone expo-secure-store entry"
      );
      expect(result.manifestApplication["android:fullBackupContent"]).toBe(
        peerFirst ? "@xml/secure_store_backup_rules" : undefined
      );
    }
  );
});
