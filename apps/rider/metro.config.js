const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, '../..');

const config = getDefaultConfig(projectRoot);

// `export:embed` (native release bundles) resolves its relative entry file
// against Metro's unstable server root, which Expo defaults to the workspace
// root. Web exports resolve the same entry against that workspace root, so the
// override is scoped to the native embed step only.
if (process.argv.includes('export:embed')) {
  config.server = config.server || {};
  config.server.unstable_serverRoot = projectRoot;
}

config.watchFolders = [workspaceRoot];
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(workspaceRoot, 'node_modules'),
];

// Workspace packages use NodeNext-style "./x.js" specifiers for their ".ts"
// sources. Metro does not rewrite those, so resolve them locally to the real
// TypeScript file without touching the shared packages.
const defaultResolveRequest = config.resolver.resolveRequest;
function resolveDefault(context, moduleName, platform) {
  return defaultResolveRequest
    ? defaultResolveRequest(context, moduleName, platform)
    : context.resolveRequest(context, moduleName, platform);
}

config.resolver.resolveRequest = (context, moduleName, platform) => {
  const origin = context.originModulePath || '';
  const inWorkspacePackage = origin.includes(`${path.sep}packages${path.sep}`)
    || origin.includes(`${path.sep}dist${path.sep}`);
  if (inWorkspacePackage && moduleName.startsWith('.') && moduleName.endsWith('.js')) {
    const base = moduleName.slice(0, -3);
    for (const candidate of [`${base}.ts`, `${base}.tsx`]) {
      try {
        return resolveDefault(context, candidate, platform);
      } catch {
        // Try the next TypeScript extension, then the original request.
      }
    }
  }
  return resolveDefault(context, moduleName, platform);
};

module.exports = config;
