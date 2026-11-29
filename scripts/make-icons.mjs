#!/usr/bin/env node
// Renders icons/icon.svg to the PNG sizes the manifest, iOS and browsers ask for.
// Needs Chrome: set CHROME_PATH if it isn't at /usr/bin/google-chrome.
import fs from 'node:fs/promises';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { root } from './build-config.mjs';

const svg = await fs.readFile(path.join(root, 'icons/icon.svg'), 'utf8');
const sizes = { 'icon-512.png': 512, 'icon-192.png': 192, 'apple-touch-icon.png': 180, 'favicon.png': 32 };
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--headless=new', '--no-sandbox'] });
try {
  const page = await browser.newPage();
  for (const [file, size] of Object.entries(sizes)) {
    await page.setViewport({ width: size, height: size, deviceScaleFactor: 1 });
    await page.setContent(`<style>html,body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
    await page.screenshot({ path: path.join(root, 'icons', file), omitBackground: false });
    console.log(`icons/${file} (${size}px)`);
  }
} finally {
  await browser.close();
}
