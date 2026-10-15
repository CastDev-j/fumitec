// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require("eslint-config-expo/flat");

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ["dist/*", ".check/*"],
  },
  {
    // Scripts de desarrollo ejecutados con node, no con Metro.
    files: ["scripts/**/*.js"],
    languageOptions: {
      globals: {
        __dirname: "readonly",
        require: "readonly",
        module: "readonly",
        console: "readonly",
        process: "readonly",
        Buffer: "readonly",
        Atomics: "readonly",
        SharedArrayBuffer: "readonly",
      },
    },
  },
]);
