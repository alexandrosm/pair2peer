#!/usr/bin/env node
// Development server: serves the repository root, with app.js / app.css bundled on the fly.
// No service worker in dev builds, so every reload picks up your changes.
//
//   npm run dev                 -> http://localhost:8000/
//   HOST=0.0.0.0 npm run dev    -> reachable from other devices (but see README: phones need
//                                  HTTPS for the camera)

import { context } from 'esbuild';
import { root, esbuildOptions } from './build-config.mjs';

const ctx = await context({ ...esbuildOptions({ dev: true }), outdir: root, sourcemap: 'inline' });
const host = process.env.HOST || '127.0.0.1';
const { port } = await ctx.serve({ servedir: root, host, port: Number(process.env.PORT) || 8000 });
console.log(`pair2peer dev server on http://${host === '0.0.0.0' ? 'localhost' : host}:${port}/`);
