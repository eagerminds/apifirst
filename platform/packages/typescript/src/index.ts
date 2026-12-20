import { MODULE_API_VERSION, definePack } from '@api-first/core/sdk';
import { angularClient } from './angular/generator.js';
import { typescriptClient } from './client/generator.js';
import { honoServer } from './hono/generator.js';
import { javascriptClient } from './javascript/generator.js';
import { reactClient } from './react/generator.js';

export { angularClient, honoServer, javascriptClient, reactClient, typescriptClient };

/**
 * TypeScript module pack: client libraries for backends, React, Angular and plain JavaScript, and the
 * Hono server library.
 */
export default definePack({
  apiVersion: MODULE_API_VERSION,
  generators: [typescriptClient, angularClient, reactClient, javascriptClient, honoServer],
});
