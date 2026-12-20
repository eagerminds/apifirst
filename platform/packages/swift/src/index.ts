import { MODULE_API_VERSION, definePack } from '@api-first/core/sdk';
import { swiftClient } from './client/generator.js';

export { swiftClient };

/** Swift module pack: client libraries for iOS, macOS and Linux (Swift Package Manager). */
export default definePack({
  apiVersion: MODULE_API_VERSION,
  generators: [swiftClient],
});
