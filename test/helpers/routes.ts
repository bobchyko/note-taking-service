/** Lists the API's routes, so tests can check that none is undocumented or untested. */
import { createApiMounts } from '../../src/app.js';
import type { AppDeps } from '../../src/deps.js';

export interface MountedRoute {
  /** Lower case, as in the OpenAPI document. */
  method: string;
  /** In OpenAPI form, such as `/api/v1/teams/{teamId}`. */
  path: string;
}

/** Reads every method and path from the real routers, so a new route cannot be missed. */
export function listApiRoutes(deps: AppDeps): MountedRoute[] {
  return createApiMounts(deps).flatMap((mount) =>
    mount.router.stack.flatMap(({ route }) => {
      // Entries without a route are plain middleware.
      if (!route) return [];
      const fullPath = `${mount.path}${route.path === '/' ? '' : route.path}`;
      const path = fullPath.replace(/:(\w+)/g, '{$1}');
      // Each handler of a route has its own entry, so the methods repeat.
      const methods = new Set(route.stack.map((layer) => layer.method));
      return [...methods].map((method) => ({ method, path }));
    }),
  );
}
