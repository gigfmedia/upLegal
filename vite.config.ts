/// <reference types="vitest" />
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { configDefaults } from 'vitest/config';
import react from '@vitejs/plugin-react-swc';
import path from 'path';
import { readFileSync, existsSync } from 'fs';

// Fase 6C: carga no-bloqueante del CSS global.
// Reemplaza el <link rel="stylesheet"> que inyecta Vite por una estrategia
// async con fallback robusto (no-JS y onload no disparado).
function asyncStylesheetPlugin(): Plugin {
  let fallbackScriptAdded = false;
  return {
    name: 'legalup-async-stylesheet',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        return html.replace(
          /<link\s+rel="stylesheet"([^>]*?)\s*href="([^"]+\.css)"([^>]*?)\/?\s*>/gi,
          (_match, before, href, after) => {
            const cross =
              before.includes('crossorigin') || after.includes('crossorigin')
                ? ' crossorigin'
                : '';
            let out =
              `<link rel="preload" as="style" href="${href}"${cross}>` +
              `<link rel="stylesheet" href="${href}"${cross} media="print" onload="this.onload=null;this.media='all'">` +
              `<noscript><link rel="stylesheet" href="${href}"${cross}></noscript>`;
            if (!fallbackScriptAdded) {
              out +=
                `<script>window.addEventListener('load',function(){` +
                `var l=document.querySelector('link[rel="stylesheet"][media="print"]');` +
                `if(l)l.media='all';});</script>`;
              fallbackScriptAdded = true;
            }
            return out;
          }
        );
      },
    },
  };
}

function loadBuildEnv() {
  const buildFile = path.resolve(import.meta.dirname, '.env.build');
  if (!existsSync(buildFile)) return {};
  const content = readFileSync(buildFile, 'utf-8');
  const vars: Record<string, string> = {};
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    vars[trimmed.slice(0, eqIdx)] = trimmed.slice(eqIdx + 1);
  }
  return vars;
}

const PRIVATE_VITE_KEY_PATTERNS = [
  /SERVICE_ROLE/i,
  /SECRET/i,
  /ACCESS_TOKEN/i,
  /PRIVATE_KEY/i,
  /PASSWORD/i,
  /_API_KEY$/i,
];

function assertNoPrivateViteSecrets(env: Record<string, string>) {
  const unsafe = Object.keys(env).filter(
    (key) =>
      key.startsWith('VITE_') &&
      PRIVATE_VITE_KEY_PATTERNS.some((pattern) => pattern.test(key)),
  );
  if (unsafe.length > 0) {
    throw new Error(
      `Private credentials must not use the VITE_ prefix. Rename them server-side: ${unsafe.sort().join(', ')}`,
    );
  }
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const buildEnv = loadBuildEnv();

  // Merge build env into loaded env (build env takes precedence)
  const merged = { ...env, ...buildEnv };
  assertNoPrivateViteSecrets(merged);

  const buildMeta = {
    VITE_BUILD_ID: buildEnv.VITE_BUILD_ID || env.VITE_BUILD_ID || '',
    VITE_COMMIT_HASH: buildEnv.VITE_COMMIT_HASH || env.VITE_COMMIT_HASH || '',
    VITE_BUILD_TIME: buildEnv.VITE_BUILD_TIME || env.VITE_BUILD_TIME || '',
  };
  const buildMetaDefine = Object.fromEntries(
    Object.entries(buildMeta)
      .filter(([, value]) => value)
      .map(([key, value]) => [`import.meta.env.${key}`, JSON.stringify(value)]),
  );

  return {
    base: '/',
    resolve: {
      alias: [
        {
          find: '@',
          replacement: path.resolve(import.meta.dirname, './src'),
        },
      ],
      extensions: ['.ts', '.tsx', '.js', '.jsx', '.json'],
    },
    optimizeDeps: {
      exclude: ['email-cita-agendada.html', 'email-preview.html'],
      include: [
        'react',
        'react-dom',
        'react-window',
        'react-virtualized-auto-sizer',
      ],
      esbuildOptions: {
        loader: {
          '.js': 'jsx',
          '.ts': 'tsx',
        },
        define: {
          global: 'globalThis',
        },
      },
    },
    define: {
      ...buildMetaDefine,
      __SERVER_FORWARD_CONSOLE__: 'false',
      'import.meta.env.MODE': JSON.stringify(mode),
    },
    server: {
      host: '::',
      port: 3001,
      strictPort: true,
      hmr: {
        port: 3002,
        host: 'localhost',
        protocol: 'ws',
      },
      proxy: {
        '/api': {
          target: 'http://localhost:3000',
          changeOrigin: true,
        },
      },
      allowedHosts: [
        '4b8d111bae68.ngrok-free.app',
        '834703e13045.ngrok-free.app',
        'localhost',
        '127.0.0.1',
        '.ngrok-free.app'
      ],
    },
  preview: {
    port: 8080,
  },
    build: {
      outDir: 'dist',
      assetsDir: 'assets',
      sourcemap: mode === 'development',
      minify: 'oxc',
      chunkSizeWarningLimit: 1000,
    },
    plugins: [react(), asyncStylesheetPlugin()],
    test: {
      globals: true,
      environment: 'happy-dom',
      setupFiles: './src/test/setup.ts',
      css: true,
      exclude: [...configDefaults.exclude, 'supabase/functions/**'],
    },
  };
});