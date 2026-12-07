/**
 * Regenerate functions/landing.ts from landing/landing.html.
 *
 * The entry page (CLAUDE.md §11.8, v3.7) is served by the Pages Function to
 * every visitor without a session, so its HTML has to live inside the Function
 * bundle. Edit landing/landing.html, then run:
 *
 *   node scripts/inline-landing.mjs
 *
 * {{TOKENS}} in the HTML are filled in per request by functions/_middleware.ts.
 */
import { readFileSync, writeFileSync } from 'node:fs';

const html = readFileSync('landing/landing.html', 'utf8');

writeFileSync(
  'functions/landing.ts',
  `/**
 * The public entry page — CLAUDE.md §11.8 (v3.7).
 *
 * GENERATED from landing/landing.html. Do not hand-edit: change the HTML and
 * re-run \`node scripts/inline-landing.mjs\`.
 */

export const LANDING_TEMPLATE = ${JSON.stringify(html)};
`,
);
