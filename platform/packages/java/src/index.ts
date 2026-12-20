import { MODULE_API_VERSION, definePack } from '@api-first/core/sdk';
import { javaClient } from './client/generator.js';
import { springServer } from './spring/generator.js';

export { javaClient, springServer };

/** Java module pack: Spring Boot server libraries and Java HTTP client libraries. */
export default definePack({
  apiVersion: MODULE_API_VERSION,
  generators: [springServer, javaClient],
});
