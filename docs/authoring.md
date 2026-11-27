# Writing documentation

Each source repository owns its pages, navigation, and documentation assets.

All paths in this page are inside the project repository. They are not paths in the RepoDocs website repository. Project owners do not need access to the server-side `repositories/` directory.

## Prepare the source repository

The source repository must have a `docs/` directory at its root. A native RepoDocs package contains its Markdown pages directly in this directory. A shared ModdedMC V1 package uses a different layout under the same directory. See [ModdedMC compatibility](moddedmc-compatibility.md) for that layout.

```text
my-project/
├── docs/
│   ├── index.md
│   ├── getting-started.md
│   ├── guide/
│   │   ├── index.md
│   │   └── configuration.md
│   ├── images/
│   │   └── example.png
│   ├── translations/
│   │   └── de/
│   │       ├── index.md
│   │       └── getting-started.md
│   ├── .nav.yml
│   └── repodocs.yml
```

`index.md` or `README.md` becomes the page for its directory. Other Markdown filenames become route segments without the `.md` extension.

| Source file | Project-relative page path |
| --- | --- |
| `docs/index.md` | `/` |
| `docs/getting-started.md` | `/getting-started/` |
| `docs/guide/index.md` | `/guide/` |
| `docs/guide/configuration.md` | `/guide/configuration/` |

If there is no root index page, RepoDocs uses the first page in the navigation as the project landing page.

## Markdown behavior

RepoDocs uses Markdown-it to render `.md` and `.mdx` files. It supports headings, lists, links, images, block quotes, tables, and fenced code blocks. Code fences get syntax highlighting when the language is known. Safe HTML elements are supported. Unsafe elements, event handlers, and attributes are removed. RepoDocs treats `.mdx` as Markdown and does not execute imports, JavaScript expressions, or React components.

Images can use relative paths. Assets under `docs/` are copied with the documentation. When `rootREADME` is active, images from the root README are copied from the repository and their URLs are rewritten.

The first level-one heading becomes the page title. If the page has no level-one heading, RepoDocs creates a title from the filename. Level-two and level-three headings appear in the page table of contents. Duplicate headings get unique anchors.

RepoDocs normalizes some MkDocs-style content:

- `!!!` and `???` admonitions become block quotes.
- Markdown task list items become visible checked or unchecked symbols.
- Material icon markers and simple MkDocs attribute markers are removed.
- YAML front matter is removed before rendering.

## Links and assets

Use paths relative to the current Markdown file:

```md
[Configuration](guide/configuration.md)
![Example](images/example.png)
```

RepoDocs changes links to known Markdown files into documentation routes. Other relative links become repository asset URLs. It copies all non-Markdown files under `docs/` to `public/repository-assets/<project-slug>/<version>/` and keeps their directory structure.

Links cannot escape the `docs/` directory. Absolute URLs stay external and open in a new browser tab.

## Translate documentation

Set `defaultLocale` in `docs/repodocs.yml` when the source language is not English. Put translated Markdown under `docs/translations/<locale>/`. Underscores and hyphens in locale directory names are normalized to hyphens.

```text
docs/
├── index.md
├── guide/
│   └── setup.md
└── translations/
    ├── de/
    │   ├── index.md
    │   └── guide/
    │       └── setup.md
    └── pt_br/
        └── index.md
```

A translation can contain only some pages. RepoDocs uses the default-language page when a translated page is missing. A translated `.nav.yml` is optional. The language selector lists every locale found on the selected version branch.

Translation assets stay inside their locale directory. RepoDocs copies them with the other version assets and rewrites relative paths.

## Control navigation

Navigation is optional. Without a navigation file, RepoDocs builds a tree from Markdown files and directories. Index and README pages appear first. Other entries follow in alphabetical order.

Add `docs/.nav.yml` to set the order and labels.

```yaml
nav:
  - Home: index.md
  - Getting started: getting-started.md
  - Guide:
      - Overview: guide/index.md
      - Configuration: guide/configuration.md
```

Navigation entries can be:

- A filename or directory name.
- A named page or section with one YAML key.
- A nested list of pages and sections.
- `*`, which inserts all items not named at that level.

This example keeps the home page first and adds all other files automatically:

```yaml
nav:
  - Home: index.md
  - "*"
```

A directory can contain its own `.nav.yml`. RepoDocs uses it when it builds navigation for that directory. A missing target or invalid navigation structure stops the build.

## Page history

Each documentation page shows:

- Its creation date.
- Its last edit date.
- Its authors.
- Its source file path.
- The source commit used for the build.

RepoDocs reads this data with `git log --follow`. It fetches the full history when an older cached clone is shallow. A Markdown file without Git history stops the build. Commit a new page before you publish it.

## Custom CSS and per-page styling

You can style your documentation content with custom CSS files inside `docs/`:

- **Repository-wide stylesheet:** Create `docs/custom.css` to apply styles to all pages in that version, or set `customCss` in `docs/repodocs.yml` to a relative `.css` path inside `docs/`.
- **Per-page styles and classes:** Add YAML front matter to any Markdown file with `css` (a `.css` path or list of up to 4 paths relative to that Markdown file inside `docs/`) and `class` (one or more CSS class names added to that page).
- **Page attribute targeting:** Every rendered page sets `data-page` to the page path (or `"index"` for the landing page), so selectors like `[data-page="guide"] h1` target one page without extra classes.
- **Custom HTML classes:** Safe HTML tags inside Markdown may carry `class` attributes. RepoDocs prefixes all author class names with `rdc-` in both HTML and compiled CSS selectors so they do not conflict with site classes.

For example, in `docs/index.md`:

```markdown
---
class: landing wide-cards
css: ./landing.css
---

# Welcome

<div class="callout-grid">
  <div class="callout-card">First item</div>
  <div class="callout-card">Second item</div>
</div>
```

And in `docs/landing.css`:

```css
:root {
  --brand-accent: #7cc4fa;
}

.landing h1 {
  color: var(--brand-accent);
}

.callout-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
```

### Custom CSS limits and security rules

RepoDocs parses and rewrites all custom CSS during the build. Invalid or disallowed CSS stops the build.

- **Scope:** Selectors are scoped inside your document body. You cannot style `html`, `body`, the site header, sidebar, table of contents, or footers. `:root` and `:scope` match only the root container of your page content.
- **File limits:** Each CSS file must be a regular file inside `docs/` with a size up to 16 KiB. Combined per-page CSS must not exceed 32 KiB.
- **At-rules:** Only `@media` rules with safe viewport and preference queries are allowed. `@import`, `@font-face`, and `@keyframes` are rejected.
- **URLs and images:** External URLs and `data:` URIs are rejected. `url()` is allowed only on `background` and `background-image` and must point to a local `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, or `.avif` file inside `docs/`.
- **Properties:** Safe typography, color, spacing, border, shadow, flex, grid, filter, transition, and table properties are allowed. `position`, `z-index`, `pointer-events`, `transform`, and `animation` are blocked.

## Next step

[Build and deploy RepoDocs](operations.md).
