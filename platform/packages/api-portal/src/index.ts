import { MODULE_API_VERSION, definePack } from '@api-first/core/sdk';
import { apiPortal } from './generator.js';

export { apiPortal };

/** Documentation module pack: the Swagger UI portal of the API, with every published version of its contract. */
export default definePack({
  apiVersion: MODULE_API_VERSION,
  generators: [apiPortal],
});
