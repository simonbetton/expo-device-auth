const { createRunOncePlugin, withPlugins } = require("@expo/config-plugins");
const pkg = require("./package.json");

const DEFAULT_FACE_ID_PERMISSION = "Allow $(PRODUCT_NAME) to use Face ID.";
const EXPO_PEER_PLUGINS = new Set([
  "expo-local-authentication",
  "expo-secure-store",
]);

const withExpoDeviceAuth = (config, props = {}) => {
  const faceIDPermission = props.faceIDPermission ?? DEFAULT_FACE_ID_PERMISSION;
  const configureAndroidBackup = props.configureAndroidBackup ?? true;

  for (const entry of config.plugins ?? []) {
    const name = Array.isArray(entry) ? entry[0] : entry;
    if (EXPO_PEER_PLUGINS.has(name)) {
      console.warn(
        `expo-device-auth already configures ${name}. Expo applies its options from whichever entry runs first. Remove the standalone ${name} entry from your Expo plugins and set the options on expo-device-auth.`
      );
    }
  }

  return withPlugins(config, [
    [
      "expo-local-authentication",
      {
        faceIDPermission,
      },
    ],
    [
      "expo-secure-store",
      {
        configureAndroidBackup,
        faceIDPermission,
      },
    ],
    require.resolve("react-native-quick-crypto/app.plugin.js"),
  ]);
};

const plugin = createRunOncePlugin(withExpoDeviceAuth, pkg.name, pkg.version);

module.exports = plugin;
module.exports.withExpoDeviceAuth = withExpoDeviceAuth;
module.exports.DEFAULT_FACE_ID_PERMISSION = DEFAULT_FACE_ID_PERMISSION;
