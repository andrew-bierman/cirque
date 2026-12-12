import pkg from "../package.json";

export const API_PACKAGE_VERSION = pkg.version;

export function resolveEngineVersion(env?: { ENGINE_VERSION?: string }): string {
  return env?.ENGINE_VERSION ?? API_PACKAGE_VERSION;
}
