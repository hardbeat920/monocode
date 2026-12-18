// Expo SDK 58 defaults CMAKE_OBJECT_PATH_MAX to 1024 for every Android CMake
// module. That disables CMake's long-path hashing, which breaks `ninja` from
// AGP's bundled CMake 3.22.1 on Windows when object paths exceed MAX_PATH
// (codegen sources, react-native-worklets' Common/cpp sources). Opting out
// keeps CMake's platform defaults, so it hashes long object paths instead.
const { withGradleProperties } = require("@expo/config-plugins");

const KEY = "expo.android.cmakeObjectPathMax";

module.exports = function withAndroidCmakePaths(config) {
  return withGradleProperties(config, (mod) => {
    mod.modResults = mod.modResults.filter(
      (item) => !(item.type === "property" && item.key === KEY),
    );
    mod.modResults.push({ type: "property", key: KEY, value: "0" });
    return mod;
  });
};
