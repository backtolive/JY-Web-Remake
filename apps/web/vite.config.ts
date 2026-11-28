import { defineConfig } from 'vite';
import type { Connect } from 'vite';
import { readFile } from 'node:fs/promises';

const localWorld = new URL('../../assets/generated/world-preview/world-fa9af52a0d2428da.local.json', import.meta.url);
const localCombinedWorld = new URL('../../assets/generated/combined-world/combined-3525eca0ab69c581.local.json', import.meta.url);
const localOriginalSlice = new URL('../../assets/generated/mvp/original-slice-2718220d5738c3ea.local.json', import.meta.url);
const localOriginalEvents = new URL('../../assets/generated/original-events/original-events-18d68a15d8237aee.local.json', import.meta.url);

/** Prevent Vite SPA fallback from returning index.html for shader file requests
 * (e.g. Babylon.js .glsl/.frag/.vert files). Without this, shader fetches get HTML
 * back and WebGL compilation fails with "'<' : syntax error".
 * Only blocks non-standard extensions to avoid interfering with Vite's own assets. */
const SHADER_EXTS = new Set(['glsl', 'frag', 'vert', 'shader', 'hlsl', 'wgsl', 'fx']);
const notFoundForShaderFiles: Connect.NextHandleFunction = (req, res, next) => {
  if (req.method !== 'GET') return next();
  const url = req.url?.split('?')[0] ?? '';
  const ext = url.match(/\.(\w{1,10})$/)?.[1]?.toLowerCase() ?? '';
  if (SHADER_EXTS.has(ext)) {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'text/plain');
    res.end('Not Found');
    return;
  }
  next();
};

const serveLocalWorld: Connect.NextHandleFunction = (req, res, next) => {
  if (req.method !== 'GET') return next();
  const url = req.url ?? '';
  const endpoints: Record<string, URL> = {
    '/__local-world.json': localWorld,
    '/__local-combined-world.json': localCombinedWorld,
    '/__local-original-slice.json': localOriginalSlice,
    '/__local-original-events.json': localOriginalEvents,
  };
  const source = endpoints[url];
  if (source) {
    if (req.headers.host !== '127.0.0.1:4173' && req.headers.host !== '127.0.0.1:5173') {
      res.statusCode = 404;
      return res.end();
    }
    void readFile(source).then(bytes => {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'no-store');
      res.end(bytes);
    }, () => {
      res.statusCode = 404;
      res.end();
    });
    return;
  }
  // Lazy-load scene projected map files: /__local-scene/{filename}
  const sceneMatch = url.match(/^\/__local-scene\/(scene-projected-\d{3}-[a-f0-9]{8}\.local\.json)$/);
  if (sceneMatch) {
    if (req.headers.host !== '127.0.0.1:4173' && req.headers.host !== '127.0.0.1:5173') {
      res.statusCode = 404;
      return res.end();
    }
    const scenePath = new URL(`../../assets/generated/combined-world/${sceneMatch[1]}`, import.meta.url);
    void readFile(scenePath).then(bytes => {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'no-store');
      res.end(bytes);
    }, () => {
      res.statusCode = 404;
      res.end();
    });
    return;
  }
  next();
};

export default defineConfig({
  base: './',
  plugins: [{ name: 'local-world-preview',
    configureServer(server) { server.middlewares.use(notFoundForShaderFiles); server.middlewares.use(serveLocalWorld); },
    configurePreviewServer(server) { server.middlewares.use(notFoundForShaderFiles); server.middlewares.use(serveLocalWorld); },
  }, { name: 'exclude-private-original-content',
    load(id) {
      const normalized=id.replaceAll('\\','/');
      if(['/original/','/assets/generated/','/references/'].some(segment=>normalized.includes(segment))) {
        throw new Error('Original/reference/generated content must be imported locally by players, never bundled.');
      }
      return null;
    },
  }],
  build: { outDir: 'dist', target: 'es2022',
    rollupOptions: { output: { manualChunks: { 'babylon': ['@babylonjs/core/Engines/engine', '@babylonjs/core/scene'],
      'react': ['react', 'react-dom/client'] } } } },
});
