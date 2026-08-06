import react from '@astrojs/react'
import starlight from '@astrojs/starlight'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'astro/config'
import process from 'node:process'

// GitHub Pages serves this repository under a path; anything else can override both.
const base = process.env.LTL_SITE_BASE ?? '/ltl/'
const site = process.env.LTL_SITE_URL ?? 'https://rhysbalevicius.github.io'

export default defineConfig({
  site,
  base,
  trailingSlash: 'ignore',
  integrations: [
    react(),
    starlight({
      title: 'ltl',
      description: 'Runtime verification for Mastra agents and workflows: stop a violating side effect before it happens.',
      customCss: ['./src/styles/site.css'],
      social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/rhysbalevicius/ltl' }],
      sidebar: [
        { label: 'The demo', link: '/demo', attrs: { target: '_self' } },
        { label: 'Start here', items: [{ autogenerate: { directory: 'start' } }] },
        { label: 'Writing rules', items: [{ autogenerate: { directory: 'rules' } }] },
        { label: 'Running it', items: [{ autogenerate: { directory: 'running' } }] },
        { label: 'Verifying', items: [{ autogenerate: { directory: 'verifying' } }] },
        { label: 'Static analysis', items: [{ autogenerate: { directory: 'analysis' } }] },
        { label: 'Reference', items: [{ autogenerate: { directory: 'reference' } }] },
        { label: 'Concepts', items: [{ autogenerate: { directory: 'concepts' } }] },
        { label: 'Contributing', items: [{ autogenerate: { directory: 'contributing' } }] },
      ],
      pagination: false,
    }),
  ],
  vite: {
    plugins: [tailwindcss()],
    // The workspace packages publish a source condition, so the site renders against the code rather than a stale build.
    resolve: { conditions: ['ltl-source'] },
    ssr: { noExternal: ['@rhysbalevicius/ltl-demo'] },
  },
})
