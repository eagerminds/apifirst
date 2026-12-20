import { MODULE_API_VERSION, definePack } from '@api-first/core/sdk';
import { phpClient } from './client/generator.js';
import { phpServer } from './server/generator.js';

export { phpClient, phpServer };

/** PHP module pack: server libraries (plain PHP, Slim 4, Symfony) and PSR-18 client libraries. */
export default definePack({
  apiVersion: MODULE_API_VERSION,
  generators: [phpServer, phpClient],
});
