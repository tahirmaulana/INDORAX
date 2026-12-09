const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
const reactNativePath = path.dirname(
  require.resolve('react-native/package.json', { paths: [__dirname] })
);
const virtualizedListsPath = path.dirname(
  require.resolve('@react-native/virtualized-lists/package.json', {
    paths: [reactNativePath]
  })
);
const moduleRoots = {
  'react-native': reactNativePath,
  '@react-native/virtualized-lists': virtualizedListsPath
};

config.watchFolders = [path.resolve(__dirname, '../..')];
config.resolver.nodeModulesPaths = [
  path.resolve(__dirname, 'node_modules'),
  path.resolve(__dirname, '../../node_modules')
];
config.resolver.disableHierarchicalLookup = true;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const moduleRoot = Object.keys(moduleRoots).find(
    (name) => moduleName === name || moduleName.startsWith(`${name}/`)
  );
  if (moduleRoot) {
    return context.resolveRequest(
      context,
      path.join(moduleRoots[moduleRoot], moduleName.slice(moduleRoot.length)),
      platform
    );
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
