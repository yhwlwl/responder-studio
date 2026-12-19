import { mergeConfig } from 'vite';
import base from './vite.config.js';

// Deployment-only profile: normal Vite assets, with no AI server or shared key.
export default mergeConfig(base, {
  define: { __HOSTED_DIRECT_AI__: JSON.stringify(true) },
  server: { proxy: {} },
});
