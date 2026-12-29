import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'path';

/**
 * three's DRACOLoader names its decoder files with `new URL(…, import.meta.url)`, which makes
 * Vite copy 1.3 MB of them into the build although the 3D viewer is pointed at public/draco.
 * This turns those names into plain paths, so nothing extra is emitted. If three changes the
 * line the pattern stops matching and the files come back; the viewer works either way.
 */
function selfHostedDraco() {
  const DECODER_URL = /new URL\(\s*'\.\.\/libs\/draco\/(?:gltf\/)?([\w.]+)',\s*import\.meta\.url\s*\)\.toString\(\)/g;
  return {
    name: 'self-hosted-draco',
    enforce: 'pre' as const,
    transform(code: string, id: string) {
      if (!id.includes('three/examples/jsm/loaders/DRACOLoader')) return null;
      const next = code.replace(DECODER_URL, (_match, file: string) => `'/draco/${file}'`);
      return next === code ? null : { code: next, map: null };
    },
  };
}

export default defineConfig(({ mode }) => {
  // loadEnv (not bare process.env) so API_PORT can live in the gitignored
  // apps/web/.env alongside the other local settings.
  const env = { ...loadEnv(mode, __dirname, ''), ...process.env };

  return {
    plugins: [selfHostedDraco(), tailwindcss(), react()],
    resolve: {
      alias: { '@': path.resolve(__dirname, './src') },
    },
    server: {
      port: Number(env.PORT) || 5173,
      allowedHosts: ['.trycloudflare.com'],
      proxy: {
        '/api': {
          // Follows the API's port so this repo can run alongside other local
          // projects that also want 3001. Hardcoding it meant a port clash
          // silently proxied to whatever else was listening — which surfaces as
          // wrong data rather than an honest failure. Default is unchanged.
          target: `http://localhost:${env.API_PORT || 3001}`,
          changeOrigin: true,
        },
      },
    },
  };
});
