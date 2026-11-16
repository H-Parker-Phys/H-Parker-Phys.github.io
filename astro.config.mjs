// @ts-check
import { defineConfig } from 'astro/config';
import mdx from '@astrojs/mdx';
import sitemap from '@astrojs/sitemap';

// `site` is the final GitHub Pages URL. Defaults to the user site; deploy.yml
// passes SITE_URL (the lower-cased repo owner) so a fork or rename still works.
// Used for canonical, Open Graph and Twitter-card URLs.
const site = process.env.SITE_URL || 'https://h-parker-phys.github.io';

export default defineConfig({
  site,
  base: '/',
  trailingSlash: 'ignore',
  // Sitemap of real pages only (the 404 page is left out).
  integrations: [mdx(), sitemap({ filter: (page) => !page.includes('/404') })],
  build: { inlineStylesheets: 'auto' },
  devToolbar: { enabled: false },
});
