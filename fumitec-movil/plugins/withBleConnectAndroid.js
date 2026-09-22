const { withAndroidManifest } = require('@expo/config-plugins');

const EXTRA = [
  'android.permission.BLUETOOTH',
  'android.permission.BLUETOOTH_ADMIN',
  'android.permission.BLUETOOTH_CONNECT',
];

module.exports = function withBleConnectAndroid(config) {
  return withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults;
    if (!Array.isArray(manifest.manifest['uses-permission'])) {
      manifest.manifest['uses-permission'] = [];
    }
    for (const name of EXTRA) {
      const already = manifest.manifest['uses-permission'].some(
        (item) => item.$ && item.$['android:name'] === name
      );
      if (!already) {
        const entry = { $: { 'android:name': name } };
        if (name === 'android.permission.BLUETOOTH_CONNECT') {
          entry.$['tools:targetApi'] = '31';
        }
        manifest.manifest['uses-permission'].push(entry);
      }
    }
    manifest.manifest.$ = manifest.manifest.$ || {};
    manifest.manifest.$['xmlns:tools'] =
      manifest.manifest.$['xmlns:tools'] || 'http://schemas.android.com/tools';
    return cfg;
  });
};