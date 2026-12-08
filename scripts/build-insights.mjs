/**
 * Build the public article site served at insights.sunrey.xyz (CLAUDE.md v3.8).
 *
 *   insights/articles/YYYY-MM-DD-slug.md   one article per file (front matter + Markdown)
 *   insights/og/slug.png                   1200x630 share image per article (optional)
 *
 * Output goes to public/_insights/, which Next copies into out/_insights/.
 * functions/_middleware.ts serves that folder, and only that folder, to
 * requests for insights.sunrey.xyz — publicly, with no access code. On
 * www.sunrey.xyz the folder stays behind the gate like everything else.
 *
 * The pages are plain HTML with inline CSS: they share none of the gated
 * site's code or bundles, so nothing private can ride along.
 *
 * Runs as part of `npm run build`. To publish an article: add the .md file
 * (and its share image), commit, push.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { marked } from 'marked';

const ROOT = new URL('..', import.meta.url).pathname;
const SRC = join(ROOT, 'insights', 'articles');
const OG_SRC = join(ROOT, 'insights', 'og');
const OUT = join(ROOT, 'public', '_insights');
const ORIGIN = 'https://insights.sunrey.xyz';
const MAIN = 'https://www.sunrey.xyz/';

const DISCLAIMER =
  'SunRey is in development. The services, digital assets and features described here are not yet available, and they will launch only where the law permits. Nothing on this site is an offer to buy or sell any digital asset or investment, and nothing here is investment advice. Forward-looking statements describe intended design and are not commitments.';

const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function parse(file) {
  const raw = readFileSync(join(SRC, file), 'utf8');
  const m = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) throw new Error(`${file}: missing front matter`);
  const meta = {};
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  for (const key of ['title', 'description', 'date', 'author', 'tag']) {
    if (!meta[key]) throw new Error(`${file}: front matter needs "${key}"`);
  }
  const slug = file.replace(/^\d{4}-\d{2}-\d{2}-/, '').replace(/\.md$/, '');
  const words = m[2].split(/\s+/).filter(Boolean).length;
  return { ...meta, slug, body: marked.parse(m[2]), minutes: Math.max(1, Math.round(words / 230)) };
}

const nice = (iso) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

const wordmark = readFileSync(join(ROOT, 'public', 'wordmark.svg'), 'utf8')
  .replace(/<\?xml[^>]*>\s*/, '')
  .replace('<svg ', '<svg class="wm" ');

const CSS = `
@font-face{font-family:Jost;src:url("/fonts/jost-latin-variable.woff2") format("woff2");font-weight:100 900;font-display:swap}
@font-face{font-family:Inter;src:url("/fonts/inter-latin-variable.woff2") format("woff2");font-weight:100 900;font-display:swap}
@font-face{font-family:"JetBrains Mono";src:url("/fonts/jetbrains-mono-latin-variable.woff2") format("woff2");font-weight:100 800;font-display:swap}
:root{--bg:#060505;--raised:#0E0B08;--text:#F6F3ED;--muted:#B9B2A6;--faint:#8C857A;--sun:#FE9A00;--label:#FDC800;--line:rgba(246,243,237,.09);--line-sun:rgba(254,154,0,.28);
--wave:linear-gradient(100deg,#FFE500 0%,#FDC800 24%,#FE9A00 55%,#FD5800 82%,#FB3A00 100%)}
*{box-sizing:border-box}html{color-scheme:dark}
body{margin:0;background:var(--bg);color:var(--text);font-family:Inter,system-ui,-apple-system,"Segoe UI",sans-serif;font-size:17px;line-height:1.75;-webkit-font-smoothing:antialiased}
body:before{content:"";position:fixed;inset:0;pointer-events:none;z-index:0;background:radial-gradient(60% 45% at 50% 0%,rgba(254,154,0,.20) 0%,rgba(253,88,0,.06) 45%,transparent 75%),repeating-linear-gradient(108deg,transparent 0 119px,rgba(254,154,0,.05) 119px 120px)}
a{color:var(--label)}a:hover{color:var(--sun)}
:focus-visible{outline:2px solid var(--sun);outline-offset:3px}
.wrap{position:relative;z-index:1;max-width:1100px;margin:0 auto;padding:0 clamp(20px,5vw,56px)}
header{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:26px 0}
.brand{display:flex;align-items:center;gap:14px;text-decoration:none}
.wm{height:20px;width:auto;display:block;--wm-letter:#F6F3ED}
.brand span{font-family:"JetBrains Mono",ui-monospace,monospace;font-size:11px;letter-spacing:.22em;text-transform:uppercase;color:var(--label);border-left:1px solid var(--line);padding-left:14px}
.out{font-family:Jost,sans-serif;font-size:12px;letter-spacing:.16em;text-transform:uppercase;color:var(--muted);text-decoration:none}
.out:hover{color:var(--text)}
.eyebrow{font-family:"JetBrains Mono",ui-monospace,monospace;font-size:12px;letter-spacing:.2em;text-transform:uppercase;color:var(--label)}
h1,h2,h3{font-family:Jost,"Helvetica Neue",sans-serif;font-weight:300;letter-spacing:-.015em;color:var(--text)}
.hero{padding:clamp(48px,9vh,110px) 0 clamp(28px,5vh,56px)}
.hero h1{font-size:clamp(2.4rem,5.4vw,4.2rem);line-height:1.06;margin:14px 0 0;max-width:18ch}
.hero h1 em{font-style:normal;background:var(--wave);-webkit-background-clip:text;background-clip:text;color:transparent}
.hero .eyebrow{color:var(--label)}
.hero p:not(.eyebrow):not(.meta){color:var(--muted);font-size:clamp(1.05rem,1.4vw,1.2rem);max-width:56ch;margin:18px 0 0}
.list{list-style:none;margin:0;padding:0 0 80px;display:grid;gap:18px}
.card{display:block;text-decoration:none;color:inherit;background:var(--raised);border:1px solid var(--line);border-radius:16px;padding:30px 32px;transition:border-color .22s}
.card:hover{border-color:var(--line-sun);color:inherit}
.card h2{font-size:clamp(1.5rem,2.6vw,2rem);line-height:1.2;margin:10px 0 8px}
.card p{margin:0;color:var(--muted)}
.meta{font-family:"JetBrains Mono",ui-monospace,monospace;font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:var(--faint);margin-top:14px}
article{max-width:68ch;margin:0 auto;padding-bottom:40px}
article .hero{padding-top:clamp(40px,7vh,90px)}
article .hero h1{font-size:clamp(2.1rem,4.6vw,3.4rem);max-width:none}
.bar{height:3px;border-radius:2px;background:var(--wave);margin:28px 0 8px;width:96px}
.prose{color:#D8D2C8}
.prose h2{font-size:clamp(1.5rem,2.6vw,2rem);line-height:1.25;margin:2.2em 0 .4em}
.prose p{margin:1.1em 0}
.prose strong{color:var(--text);font-weight:600}
.prose ul,.prose ol{padding-left:1.3em}
.prose li{margin:.4em 0}
.cta{margin:48px 0 0;background:var(--raised);border:1px solid var(--line-sun);border-radius:16px;padding:32px;position:relative;overflow:hidden}
.cta:before{content:"";position:absolute;left:0;right:0;top:0;height:3px;background:var(--wave)}
.cta h3{font-size:1.7rem;line-height:1.2;margin:10px 0 8px}
.cta p{color:var(--muted);margin:0 0 22px}
.btn{display:inline-block;background:var(--sun);color:#120800;text-decoration:none;font-family:Jost,sans-serif;font-weight:500;font-size:13px;letter-spacing:.18em;text-transform:uppercase;padding:14px 26px;border-radius:10px}
.btn:hover{background:#FFB21F;color:#120800}
.back{display:inline-block;margin-top:36px;font-family:Jost,sans-serif;font-size:12px;letter-spacing:.16em;text-transform:uppercase;color:var(--muted);text-decoration:none}
footer{border-top:1px solid var(--line);padding:32px 0 48px;color:var(--faint);font-size:12.5px;line-height:1.65}
footer p{max-width:80ch;margin:0 0 12px}
footer nav a{color:var(--muted);margin-right:18px;text-decoration:none}
footer nav a:hover{color:var(--text)}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}
`;

function page({ title, description, path, ogImage, type, body, jsonLd }) {
  const url = ORIGIN + path;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<meta name="robots" content="index, follow">
<meta name="theme-color" content="#060505">
<link rel="canonical" href="${url}">
<link rel="alternate" type="application/rss+xml" title="SunRey Insights" href="${ORIGIN}/rss.xml">
<link rel="icon" href="/landing/emblem.png">
<meta property="og:site_name" content="SunRey Insights">
<meta property="og:type" content="${type}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${ORIGIN}${ogImage}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:site" content="@SunRey_official">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}">
<meta name="twitter:image" content="${ORIGIN}${ogImage}">
${jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>` : ''}
<style>${CSS}</style>
</head>
<body>
<div class="wrap">
<header>
  <a class="brand" href="/" aria-label="SunRey Insights home">${wordmark}<span>Insights</span></a>
  <a class="out" href="${MAIN}">sunrey.xyz &rarr;</a>
</header>
<main>
${body}
</main>
<footer>
  <p>${DISCLAIMER}</p>
  <p>&copy; 2026 SunRey Technology Inc. &middot; 30 N Gould St, Sheridan, WY 82801, USA</p>
  <nav aria-label="Footer"><a href="/">All articles</a><a href="${MAIN}">sunrey.xyz</a><a href="/rss.xml">RSS</a></nav>
</footer>
</div>
</body>
</html>
`;
}

const CTA = `<section class="cta" aria-labelledby="cta-title">
  <p class="eyebrow">Private early access</p>
  <h3 id="cta-title">Be among the first to see SunRey rise.</h3>
  <p>Register with your first name and email. Early members are first to use the app, first to meet their own AI agent and first to hear about SunRey&rsquo;s digital assets.</p>
  <a class="btn" href="${MAIN}">Request early access</a>
</section>`;

// ---------------------------------------------------------------------------

rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, 'og'), { recursive: true });

const articles = existsSync(SRC)
  ? readdirSync(SRC).filter((f) => f.endsWith('.md')).sort().reverse().map(parse)
  : [];

copyFileSync(join(ROOT, 'public', 'og.png'), join(OUT, 'og', 'default.png'));

// Social graphics: insights/media/*.png are served at /media/<name>.png so the
// scheduling tool (Buffer) can fetch them by public URL.
const MEDIA_SRC = join(ROOT, 'insights', 'media');
if (existsSync(MEDIA_SRC)) {
  mkdirSync(join(OUT, 'media'), { recursive: true });
  for (const f of readdirSync(MEDIA_SRC)) {
    if (/\.(png|jpe?g|webp)$/i.test(f)) copyFileSync(join(MEDIA_SRC, f), join(OUT, 'media', f));
  }
}

for (const a of articles) {
  const og = join(OG_SRC, `${a.slug}.png`);
  const ogPath = existsSync(og) ? `/og/${a.slug}.png` : '/og/default.png';
  if (existsSync(og)) copyFileSync(og, join(OUT, 'og', `${a.slug}.png`));
  const path = `/${a.slug}/`;
  const body = `<article>
  <div class="hero">
    <p class="eyebrow">${esc(a.tag)} &middot; ${nice(a.date)}</p>
    <h1>${esc(a.title)}</h1>
    <p>${esc(a.description)}</p>
    <div class="bar" aria-hidden="true"></div>
    <p class="meta">${esc(a.author)} &middot; ${a.minutes} min read</p>
  </div>
  <div class="prose">
${a.body}
  </div>
  ${CTA}
  <a class="back" href="/">&larr; All articles</a>
</article>`;
  mkdirSync(join(OUT, a.slug), { recursive: true });
  writeFileSync(
    join(OUT, a.slug, 'index.html'),
    page({
      title: `${a.title} | SunRey Insights`,
      description: a.description,
      path,
      ogImage: ogPath,
      type: 'article',
      body,
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'Article',
        headline: a.title,
        description: a.description,
        datePublished: a.date,
        author: { '@type': 'Organization', name: a.author },
        publisher: { '@type': 'Organization', name: 'SunRey Technology Inc.' },
        image: ORIGIN + ogPath,
        mainEntityOfPage: ORIGIN + path,
      },
    }),
  );
}

const cards = articles
  .map(
    (a) => `<li><a class="card" href="/${a.slug}/">
    <p class="eyebrow">${esc(a.tag)} &middot; ${nice(a.date)}</p>
    <h2>${esc(a.title)}</h2>
    <p>${esc(a.description)}</p>
    <p class="meta">${a.minutes} min read</p>
  </a></li>`,
  )
  .join('\n');

writeFileSync(
  join(OUT, 'index.html'),
  page({
    title: 'SunRey Insights: the financial ecosystem for the post-AI era',
    description:
      'Stories and ideas from the SunRey team on where money, AI and quantum technology are heading next: AI agents that work for you, post-quantum security, digital assets and the post-AI economy.',
    path: '/',
    ogImage: '/og/default.png',
    type: 'website',
    body: `<section class="hero">
  <p class="eyebrow">SunRey Insights</p>
  <h1>Notes from the <em>post-AI economy.</em></h1>
  <p>Stories and ideas from the SunRey team on where money, AI and quantum technology are heading next. What we&rsquo;re building, why it excites us, and what it could mean for you: an AI agent that works around the clock on your behalf, a blockchain designed for the quantum age, and a private vault that keeps your digital life in your hands.</p>
</section>
<ul class="list">
${cards}
</ul>`,
  }),
);

const rssItems = articles
  .map(
    (a) => `<item><title>${esc(a.title)}</title><link>${ORIGIN}/${a.slug}/</link><guid>${ORIGIN}/${a.slug}/</guid><pubDate>${new Date(`${a.date}T09:00:00Z`).toUTCString()}</pubDate><description>${esc(a.description)}</description></item>`,
  )
  .join('');
writeFileSync(
  join(OUT, 'rss.xml'),
  `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>SunRey Insights</title><link>${ORIGIN}/</link><description>Notes from the post-AI economy.</description><language>en</language>${rssItems}</channel></rss>\n`,
);
writeFileSync(
  join(OUT, 'sitemap.xml'),
  `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${ORIGIN}/</loc></url>${articles
    .map((a) => `<url><loc>${ORIGIN}/${a.slug}/</loc><lastmod>${a.date}</lastmod></url>`)
    .join('')}</urlset>\n`,
);
writeFileSync(join(OUT, 'robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${ORIGIN}/sitemap.xml\n`);
writeFileSync(
  join(OUT, '404.html'),
  page({
    title: 'Not found | SunRey Insights',
    description: 'That page does not exist.',
    path: '/404',
    ogImage: '/og/default.png',
    type: 'website',
    body: `<section class="hero"><p class="eyebrow">404</p><h1>Nothing here. <em>Yet.</em></h1><p><a href="/">See all articles</a></p></section>`,
  }),
);

console.log(`insights: built ${articles.length} article(s) into public/_insights/`);
