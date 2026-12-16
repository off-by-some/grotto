# Grotto

Grotto is a toolbox of small, standalone web tools. Each directory in `tools/`
has a `build.mjs` entry point and source HTML, CSS, and JavaScript in `src/`.
The shared build helper inlines the CSS and JavaScript into one
`dist/<tool-slug>/index.html` file per tool.

## Run locally

```sh
npm run dev
```

Open [http://localhost:4173](http://localhost:4173) for the toolbox, or visit
any tool directly, such as [http://localhost:4173/counter/](http://localhost:4173/counter/).
The local server builds the tools before it starts.

## Build and test

```sh
npm run build
npm test
```

Each tool can also be built on its own with `node tools/<slug>/build.mjs`.
Generated files go to `dist/` and are not committed.

## Add a tool

1. Create `tools/<slug>/src/index.html`, `styles.css`, and `main.js`.
2. Put `<!-- title -->`, `<!-- styles -->`, and `<!-- script -->` in the HTML
   where the generated title and inline assets should go.
3. Add `tools/<slug>/build.mjs` that exports a `build()` function and calls the
   shared `buildTool` helper, as the existing tools do.
4. Add a link to the tool in `site/index.html`.

The HTML should use relative links (for example `../` to return to the toolbox)
so it works at both the local root and the GitHub Pages project path.

## Publish

The workflow in `.github/workflows/pages.yml` builds and tests every push and
pull request targeting `main`. A push to `main` also publishes `dist/` to
GitHub Pages. In the repository settings, set **Pages → Build and deployment →
Source** to **GitHub Actions** once.
