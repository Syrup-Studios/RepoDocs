import { readFile, readdir, lstat } from "node:fs/promises";
import path from "node:path";
import MarkdownIt from "markdown-it";
import hljs from "highlight.js";
import { parse as parseYaml } from "yaml";
import { validateClassification } from "@/lib/classification";
import sanitizeHtml from "sanitize-html";
import { createMarkdown, extractFrontMatter, prepareMarkdown, slugifyHeading, type Heading } from "@/lib/markdown";
import {
  compileCustomCss,
  MAX_PAGE_CUSTOM_CSS_BYTES,
  parseAuthorClassList,
  parseCustomCssConfigPath,
  parsePageCssPaths,
  resolveDocsCssFile,
  sanitizeHtmlClassAttribute,
} from "@/lib/custom-css";
import { parseFooterLinks } from "@/lib/footer";
import {
  parseGameVersions,
  parseLicenses,
  parseLoaders,
  parseModId,
  parseOwners,
  parsePlatforms,
  parseSummary,
  parseTags,
  parseVersions,
} from "@/lib/repository-configs";
import type { CachedPage, CachedProject, DocumentHistory, NavItem, RepositoryFooterLink } from "@/lib/types";
import { readRepositoryFileHistory, type RepositoryDetails } from "@/lib/repository";

export type ProjectConfiguration = {
  documentationFormat: "repodocs" | "moddedmc-v1" | "moddedmc-legacy";
  id: string;
  name: string;
  summary: string | null;
  documentationType: string | null;
  category: string | null;
  modId: string | null;
  owners: string[];
  gameVersions: string[];
  loaders: string[];
  tags: string[];
  licenses: CachedProject["licenses"];
  platforms: CachedProject["platforms"];
  useReadmeFrontPage: boolean;
  footerLinks: RepositoryFooterLink[];
  customCss: string | null;
  versions: Record<string, string>;
  defaultLocale: string;
};

export type DocumentationBuildOptions = {
  assetBasePath?: string;
  configuration?: ProjectConfiguration;
  docsRelativeDirectory?: string;
  includeCustomCss?: boolean;
  includeRootReadme?: boolean;
  locale?: string;
  versionBranch?: string;
  versionId?: string;
};

const validLocale = /^[a-z]{2}(?:[_-][a-z0-9]{2,8})?$/;
const validProjectId = /^[a-z][a-z0-9-]{0,62}$/;
const projectConfigurationKeys = new Set([
  "schema",
  "id",
  "name",
  "summary",
  "platforms",
  "type",
  "category",
  "modId",
  "owners",
  "gameVersions",
  "loaders",
  "tags",
  "licenses",
  "rootREADME",
  "defaultLocale",
  "versions",
  "footer",
  "customCss",
]);

export class MissingDocumentationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MissingDocumentationError";
  }
}

async function readModdedMcProjectConfiguration(
  docsDirectory: string,
  defaults: ProjectConfiguration,
): Promise<ProjectConfiguration> {
  const metadataFile = path.join(docsDirectory, "sinytra-wiki.json");
  let stats: Awaited<ReturnType<typeof lstat>>;
  try {
    stats = await lstat(metadataFile);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return defaults;
    throw new Error("RepoDocs could not read docs/sinytra-wiki.json.", { cause: error });
  }
  if (!stats.isFile() || stats.isSymbolicLink()) {
    throw new Error("docs/sinytra-wiki.json must be a regular file.");
  }

  let parsed: Record<string, unknown>;
  try {
    const value = JSON.parse(await readFile(metadataFile, "utf8")) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Metadata must be a JSON object.");
    }
    parsed = value as Record<string, unknown>;
  } catch (error) {
    throw new Error("docs/sinytra-wiki.json must contain valid JSON metadata.", { cause: error });
  }

  if (parsed.schema !== undefined && parsed.schema !== "1") {
    throw new Error('docs/sinytra-wiki.json schema must be omitted for the legacy format or use the string value "1".');
  }
  if (typeof parsed.id !== "string" || !validProjectId.test(parsed.id)) {
    throw new Error("id in docs/sinytra-wiki.json must start with a lowercase letter and use only lowercase letters, numbers, or hyphens.");
  }
  if (parsed.id !== defaults.id) {
    throw new Error(`Project ID "${parsed.id}" does not match the registered ID "${defaults.id}".`);
  }

  const rawPlatforms = parsed.platforms === undefined
    ? parsed.platform && parsed.slug
      ? { [String(parsed.platform)]: parsed.slug }
      : undefined
    : parsed.platforms;
  if (!rawPlatforms || typeof rawPlatforms !== "object" || Array.isArray(rawPlatforms)) {
    throw new Error("docs/sinytra-wiki.json must define at least one platform project.");
  }
  const platformValues: Record<string, { id: string }> = {};
  for (const [platform, projectId] of Object.entries(rawPlatforms)) {
    if (platform !== "modrinth" && platform !== "curseforge") continue;
    if (typeof projectId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(projectId)) {
      throw new Error(`docs/sinytra-wiki.json platform "${platform}" must define a valid project ID.`);
    }
    platformValues[platform] = { id: projectId };
  }
  if (!platformValues.modrinth && !platformValues.curseforge) {
    throw new Error("docs/sinytra-wiki.json must define a Modrinth or CurseForge project.");
  }

  return {
    ...defaults,
    documentationFormat: parsed.schema === "1" ? "moddedmc-v1" : "moddedmc-legacy",
    id: parsed.id,
    modId: parsed.modid === undefined
      ? defaults.modId
      : parseModId(parsed.modid, "modid in docs/sinytra-wiki.json"),
    owners: parsed.owners === undefined
      ? defaults.owners
      : parseOwners(parsed.owners, "owners in docs/sinytra-wiki.json"),
    licenses: parsed.licenses === undefined
      ? defaults.licenses
      : parseLicenses(parsed.licenses, "licenses in docs/sinytra-wiki.json"),
    platforms: platformValues,
    versions: parsed.versions === undefined
      ? defaults.versions
      : parseVersions(parsed.versions, "docs/sinytra-wiki.json"),
  };
}

export async function readProjectConfiguration(
  docsDirectory: string,
  defaults: ProjectConfiguration,
): Promise<ProjectConfiguration> {
  const compatibleDefaults = await readModdedMcProjectConfiguration(docsDirectory, defaults);
  const configurationFile = path.join(docsDirectory, "repodocs.yml");
  let stats: Awaited<ReturnType<typeof lstat>>;
  try {
    stats = await lstat(configurationFile);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return compatibleDefaults;
    }
    throw new Error("RepoDocs could not read docs/repodocs.yml.", { cause: error });
  }
  if (!stats.isFile() || stats.isSymbolicLink()) {
    throw new Error("docs/repodocs.yml must be a regular file.");
  }

  const parsed = parseYaml(await readFile(configurationFile, "utf8")) as Record<string, unknown> | null;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("docs/repodocs.yml must contain a YAML object.");
  }
  if (parsed.schema !== undefined && parsed.schema !== 1) {
    throw new Error("docs/repodocs.yml must use the numeric value schema: 1.");
  }
  for (const key of Object.keys(parsed)) {
    if (!projectConfigurationKeys.has(key)) throw new Error(`Unknown field in docs/repodocs.yml: ${key}`);
  }
  if ((parsed.type === undefined) !== (parsed.category === undefined)) {
    throw new Error("docs/repodocs.yml must define type and category together.");
  }
  if (parsed.rootREADME !== undefined && typeof parsed.rootREADME !== "boolean") {
    throw new Error("rootREADME in docs/repodocs.yml must be true or false.");
  }
  const versions = parsed.versions === undefined
    ? compatibleDefaults.versions
    : parseVersions(parsed.versions, "docs/repodocs.yml");
  const platforms = parsed.platforms === undefined
    ? compatibleDefaults.platforms
    : parsePlatforms(parsed.platforms, "docs/repodocs.yml");
  const summary = parsed.summary === undefined
    ? compatibleDefaults.summary
    : parseSummary(parsed.summary, "summary in docs/repodocs.yml");
  const modId = parsed.modId === undefined
    ? compatibleDefaults.modId
    : parseModId(parsed.modId, "modId in docs/repodocs.yml");
  const owners = parsed.owners === undefined
    ? compatibleDefaults.owners
    : parseOwners(parsed.owners, "owners in docs/repodocs.yml");
  const gameVersions = parsed.gameVersions === undefined
    ? compatibleDefaults.gameVersions
    : parseGameVersions(parsed.gameVersions, "gameVersions in docs/repodocs.yml");
  const loaders = parsed.loaders === undefined
    ? compatibleDefaults.loaders
    : parseLoaders(parsed.loaders, "loaders in docs/repodocs.yml");
  const tags = parsed.tags === undefined
    ? compatibleDefaults.tags
    : parseTags(parsed.tags, "tags in docs/repodocs.yml");
  const licenses = parsed.licenses === undefined
    ? compatibleDefaults.licenses
    : parseLicenses(parsed.licenses, "licenses in docs/repodocs.yml");
  const name = parsed.name === undefined ? compatibleDefaults.name : parsed.name;
  if (typeof name !== "string" || !name.trim() || name.trim().length > 100 || /[\r\n]/.test(name)) {
    throw new Error("name in docs/repodocs.yml must be one line with 1 to 100 characters.");
  }
  const rawDefaultLocale = parsed.defaultLocale ?? compatibleDefaults.defaultLocale;
  if (typeof rawDefaultLocale !== "string" || !validLocale.test(rawDefaultLocale.toLowerCase())) {
    throw new Error('defaultLocale in docs/repodocs.yml must be a language code such as "en" or "pt-br".');
  }

  let documentationType = compatibleDefaults.documentationType;
  let category = compatibleDefaults.category;
  if (parsed.type !== undefined && parsed.category !== undefined) {
    if (typeof parsed.type !== "string" || typeof parsed.category !== "string") {
      throw new Error("The type and category in docs/repodocs.yml must be strings.");
    }
    documentationType = parsed.type.trim().toLowerCase();
    category = parsed.category.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]*$/.test(documentationType) || !/^[a-z0-9][a-z0-9-]*$/.test(category)) {
      throw new Error("The type and category in docs/repodocs.yml must use lowercase letters, numbers, or hyphens.");
    }
    validateClassification(documentationType, category, "docs/repodocs.yml");
  }
  return {
    documentationFormat: compatibleDefaults.documentationFormat,
    id: compatibleDefaults.id,
    name: name.trim(),
    summary,
    documentationType,
    category,
    modId,
    owners,
    gameVersions,
    loaders,
    tags,
    licenses,
    platforms,
    useReadmeFrontPage: parsed.rootREADME === undefined
      ? compatibleDefaults.useReadmeFrontPage
      : parsed.rootREADME,
    footerLinks: parsed.footer === undefined
      ? compatibleDefaults.footerLinks
      : parseFooterLinks(parsed.footer, "footer in docs/repodocs.yml"),
    customCss: parsed.customCss === undefined
      ? compatibleDefaults.customCss
      : parseCustomCssConfigPath(parsed.customCss, "customCss in docs/repodocs.yml"),
    versions,
    defaultLocale: rawDefaultLocale.toLowerCase().replaceAll("_", "-"),
  };
}

function pagePathFromFile(relativeFile: string): string {
  const withoutExtension = relativeFile.replace(/\.mdx?$/i, "");
  const basename = path.posix.basename(withoutExtension).toLowerCase();
  if (basename === "index" || basename === "readme" || basename === "_index" || basename === "_homepage") {
    const directory = path.posix.dirname(withoutExtension);
    return directory === "." ? "" : directory;
  }
  return withoutExtension;
}

function contentRoot(files: string[]): string {
  if (files.some((file) => /^(?:_?index|_homepage|readme)\.mdx?$/i.test(file))) return "";
  const firstSegments = new Set(files.map((file) => file.split("/")[0]));
  if (firstSegments.size !== 1) return "";
  const [directory] = firstSegments;
  return files.some((file) => new RegExp(`^${directory.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/(?:_?index|_homepage|readme)\\.mdx?$`, "i").test(file))
    ? directory
    : "";
}

function publicPagePath(relativeFile: string, root: string): string {
  const pagePath = pagePathFromFile(relativeFile);
  if (!root) return pagePath;
  if (pagePath === root) return "";
  return pagePath.startsWith(`${root}/`) ? pagePath.slice(root.length + 1) : pagePath;
}

function pageTitle(markdownSource: string, relativeFile: string): string {
  const heading = markdownSource.match(/^#\s+(.+)$/m)?.[1]?.trim()
    ?? markdownSource.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1]
      ?.replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  if (heading) return heading.replace(/[`*_]/g, "");
  const basename = path.basename(relativeFile, path.extname(relativeFile));
  return basename
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function pageDescription(source: string): string {
  return source
    .replace(/^---[\s\S]*?---\s*/m, "")
    .replace(/^#{1,6}\s+.+$/gm, "")
    .replace(/```[\s\S]*?```/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/&nbsp;/gi, " ")
    .replace(/[*_`>#-]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
}

function configureMarkdown(
  markdown: InstanceType<typeof MarkdownIt>,
  currentFile: string,
  routeBase: string,
  pagePaths: Map<string, string>,
  headings: Heading[],
  assetSource: "docs" | "repository",
  assetBasePath: string,
  assetRelativePrefix = "",
): void {
  const usedHeadings = new Map<string, number>();
  const publicAssetPath = (relativePath: string): string => {
    const sourcePrefix = assetSource === "repository" ? "_root/" : "";
    return `${assetBasePath}/${sourcePrefix}${relativePath}`;
  };
  const rewriteLink = (href: string): string => {
    const [target, hash = ""] = href.split("#", 2);
    if (!target || /^[a-z][a-z\d+.-]*:/i.test(target) || target.startsWith("/")) return href;
    const resolved = path.posix.normalize(
      path.posix.join(path.posix.dirname(currentFile), decodeURIComponent(target)),
    );
    const pagePath = pagePaths.get(resolved);
    if (pagePath !== undefined) {
      return `${routeBase}${pagePath ? `/${pagePath}` : ""}/${hash ? `#${hash}` : ""}`;
    }
    const assetFile = path.posix.join(assetRelativePrefix, currentFile);
    const resolvedAsset = path.posix.normalize(
      path.posix.join(path.posix.dirname(assetFile), decodeURIComponent(target)),
    );
    return resolvedAsset.startsWith("../") ? href : `${publicAssetPath(resolvedAsset)}${hash ? `#${hash}` : ""}`;
  };
  const rewriteImage = (source: string): string => {
    if (/^[a-z][a-z\d+.-]*:/i.test(source) || source.startsWith("/")) return source;
    const assetFile = path.posix.join(assetRelativePrefix, currentFile);
    const resolved = path.posix.normalize(
      path.posix.join(path.posix.dirname(assetFile), decodeURIComponent(source)),
    );
    return resolved.startsWith("../") ? source : publicAssetPath(resolved);
  };
  const sanitize = (html: string): string => sanitizeHtml(html, {
    allowedTags: [...sanitizeHtml.defaults.allowedTags, "img", "details", "summary"],
    allowedAttributes: {
      "*": ["class"],
      a: ["href", "name", "target", "rel"],
      img: ["src", "alt", "title", "width", "height", "loading"],
      p: [{ name: "align", values: ["left", "center", "right"] }],
      div: [{ name: "align", values: ["left", "center", "right"] }],
      h1: [{ name: "align", values: ["left", "center", "right"] }],
      h2: [{ name: "align", values: ["left", "center", "right"] }],
      h3: [{ name: "align", values: ["left", "center", "right"] }],
      h4: [{ name: "align", values: ["left", "center", "right"] }],
      h5: [{ name: "align", values: ["left", "center", "right"] }],
      h6: [{ name: "align", values: ["left", "center", "right"] }],
    },
    transformTags: {
      "*": (tagName, attributes) => {
        if (attributes.class === undefined) return { tagName, attribs: attributes };
        const sanitized = sanitizeHtmlClassAttribute(attributes.class);
        const next = { ...attributes };
        if (sanitized) next.class = sanitized;
        else delete next.class;
        return { tagName, attribs: next };
      },
      a: (tagName, attributes) => {
        const href = attributes.href ? rewriteLink(attributes.href) : undefined;
        const external = href ? /^https?:\/\//i.test(href) : false;
        return {
          tagName,
          attribs: {
            ...attributes,
            ...(href ? { href } : {}),
            ...(external ? { target: "_blank", rel: "noreferrer noopener" } : {}),
          },
        };
      },
      img: (tagName, attributes) => ({
        tagName,
        attribs: {
          ...attributes,
          ...(attributes.src ? { src: rewriteImage(attributes.src) } : {}),
        },
      }),
    },
  });
  markdown.renderer.rules.heading_open = (tokens, index, options, env, renderer) => {
    const next = tokens[index + 1];
    const text = next?.content ?? "Section";
    const id = slugifyHeading(text, usedHeadings);
    tokens[index].attrSet("id", id);
    headings.push({ id, text, level: Number(tokens[index].tag.slice(1)) });
    return renderer.renderToken(tokens, index, options);
  };

  markdown.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
    const token = tokens[index];
    const hrefIndex = token.attrIndex("href");
    if (hrefIndex >= 0) {
      const href = String(token.attrs![hrefIndex][1]);
      token.attrs![hrefIndex][1] = rewriteLink(href);
      if (/^https?:\/\//i.test(href)) {
        token.attrSet("target", "_blank");
        token.attrSet("rel", "noreferrer noopener");
      }
    }
    return renderer.renderToken(tokens, index, options);
  };

  markdown.renderer.rules.image = (tokens, index, options, env, renderer) => {
    const token = tokens[index];
    const sourceIndex = token.attrIndex("src");
    if (sourceIndex >= 0) {
      const source = String(token.attrs![sourceIndex][1]);
      token.attrs![sourceIndex][1] = rewriteImage(source);
    }
    return renderer.renderToken(tokens, index, options);
  };
  markdown.renderer.rules.html_block = (tokens, index) => sanitize(tokens[index].content);
  markdown.renderer.rules.html_inline = (tokens, index) => sanitize(tokens[index].content);
}

async function findMarkdownFiles(
  directory: string,
  prefix = "",
  excludedRootDirectories = new Set<string>(),
): Promise<string[]> {
  const entries = await readdir(path.join(directory, prefix), { withFileTypes: true });
  const results: string[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith(".")) continue;
    if (!prefix && entry.isDirectory() && excludedRootDirectories.has(entry.name)) continue;
    const relative = path.posix.join(prefix, entry.name);
    if (entry.isDirectory()) results.push(...(await findMarkdownFiles(directory, relative, excludedRootDirectories)));
    else if (entry.isFile() && /\.mdx?$/i.test(entry.name)) results.push(relative);
  }
  return results;
}

type NavigationContext = {
  docsDirectory: string;
  files: string[];
  validFiles: Set<string>;
  titles: Map<string, string>;
  routePaths: Map<string, string>;
};

function cleanNavigationTitle(title: string): string {
  return title.replace(/<[^>]*>/g, "").trim();
}

function navigationLabel(name: string): string {
  return name
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function resolveNavigationTarget(
  target: string,
  directory: string,
  context: NavigationContext,
): { type: "file"; path: string } | { type: "directory"; path: string } | null {
  const resolved = path.posix.normalize(path.posix.join(directory, target));
  if (resolved === ".." || resolved.startsWith("../")) return null;
  if (context.validFiles.has(resolved)) return { type: "file", path: resolved };
  if (!/\.mdx?$/i.test(resolved)) {
    if (context.validFiles.has(`${resolved}.md`)) return { type: "file", path: `${resolved}.md` };
    if (context.validFiles.has(`${resolved}.mdx`)) return { type: "file", path: `${resolved}.mdx` };
  }
  const prefix = resolved ? `${resolved}/` : "";
  if (context.files.some((file) => file.startsWith(prefix))) {
    return { type: "directory", path: resolved };
  }
  return null;
}

function directNavigationTargets(directory: string, context: NavigationContext): string[] {
  const prefix = directory ? `${directory}/` : "";
  const targets = new Set<string>();
  for (const file of context.files) {
    if (!file.startsWith(prefix)) continue;
    const remainder = file.slice(prefix.length);
    const [first, ...rest] = remainder.split("/");
    targets.add(rest.length ? first : remainder);
  }
  targets.delete("_index.mdx");
  targets.delete("_homepage.mdx");
  return [...targets].sort((a, b) => {
    const aHome = /^(readme|_?index|_homepage)\.mdx?$/i.test(a);
    const bHome = /^(readme|_?index|_homepage)\.mdx?$/i.test(b);
    if (aHome !== bHome) return aHome ? -1 : 1;
    return a.localeCompare(b);
  });
}

async function navigationItemForTarget(
  target: string,
  directory: string,
  context: NavigationContext,
  customTitle?: string,
): Promise<NavItem> {
  const resolved = resolveNavigationTarget(target, directory, context);
  if (!resolved) {
    const location = directory ? `${directory}/${target}` : target;
    throw new Error(`Navigation refers to a missing page or folder: ${location}`);
  }
  if (resolved.type === "file") {
    return {
      type: "page",
      title: cleanNavigationTitle(customTitle ?? context.titles.get(resolved.path) ?? pageTitle("", resolved.path)),
      path: context.routePaths.get(resolved.path) ?? pagePathFromFile(resolved.path),
    };
  }
  const children = await navigationForDirectory(resolved.path, context);
  const indexPage = children[0]?.type === "page" ? children[0] : null;
  return {
    type: "section",
    title: cleanNavigationTitle(customTitle ?? indexPage?.title ?? navigationLabel(path.posix.basename(resolved.path))),
    children,
  };
}

function explicitlyNamedTargets(
  value: unknown[],
  directory: string,
  context: NavigationContext,
): Set<string> {
  const targets = new Set<string>();
  for (const entry of value) {
    let target: unknown = entry;
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      const pairs = Object.entries(entry);
      if (pairs.length === 1) target = pairs[0][1];
    }
    if (typeof target !== "string" || target === "*") continue;
    const resolved = resolveNavigationTarget(target, directory, context);
    if (!resolved) continue;
    const prefix = directory ? `${directory}/` : "";
    targets.add(resolved.path.slice(prefix.length).split("/")[0]);
  }
  return targets;
}

async function parseNavEntry(
  value: unknown,
  directory: string,
  context: NavigationContext,
): Promise<NavItem[]> {
  if (!Array.isArray(value)) throw new Error("The nav value in .nav.yml must be a list.");
  const items: NavItem[] = [];
  const explicitTargets = explicitlyNamedTargets(value, directory, context);
  for (const entry of value) {
    if (entry === "*") {
      for (const target of directNavigationTargets(directory, context)) {
        if (!explicitTargets.has(target)) {
          items.push(await navigationItemForTarget(target, directory, context));
        }
      }
      continue;
    }
    if (typeof entry === "string") {
      items.push(await navigationItemForTarget(entry, directory, context));
      continue;
    }
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error("Each navigation item must be a page or named section.");
    }
    const pairs = Object.entries(entry);
    if (pairs.length !== 1) throw new Error("Each navigation item must have one title.");
    const [rawTitle, target] = pairs[0];
    const title = cleanNavigationTitle(rawTitle);
    if (typeof target === "string") {
      items.push(await navigationItemForTarget(target, directory, context, title));
    } else {
      items.push({
        type: "section",
        title,
        children: await parseNavEntry(target, directory, context),
      });
    }
  }
  return items;
}

async function navigationForDirectory(
  directory: string,
  context: NavigationContext,
): Promise<NavItem[]> {
  const navigationFile = path.join(context.docsDirectory, directory, ".nav.yml");
  try {
    const stats = await lstat(navigationFile);
    if (stats.isFile() && !stats.isSymbolicLink()) {
      const parsed = parseYaml(await readFile(navigationFile, "utf8")) as { nav?: unknown };
      return parseNavEntry(parsed?.nav, directory, context);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  let folderMetadata: Record<string, unknown> | null = null;
  const folderMetadataFile = path.join(context.docsDirectory, directory, "_meta.json");
  try {
    const stats = await lstat(folderMetadataFile);
    if (stats.isFile() && !stats.isSymbolicLink()) {
      const value = JSON.parse(await readFile(folderMetadataFile, "utf8")) as unknown;
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error(`${folderMetadataFile} must contain a JSON object.`);
      }
      folderMetadata = value as Record<string, unknown>;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new Error(`Could not read folder metadata: ${folderMetadataFile}`, { cause: error });
    }
  }

  const targets = directNavigationTargets(directory, context);
  if (folderMetadata) {
    const order = Object.keys(folderMetadata);
    targets.sort((left, right) => {
      const leftIndex = order.indexOf(left);
      const rightIndex = order.indexOf(right);
      if (leftIndex === -1 || rightIndex === -1) return leftIndex === rightIndex ? 0 : leftIndex === -1 ? 1 : -1;
      return leftIndex - rightIndex;
    });
  }
  const items: NavItem[] = [];
  for (const target of targets) {
    const metadata = folderMetadata?.[target];
    const metadataName = typeof metadata === "string"
      ? metadata
      : metadata && typeof metadata === "object" && !Array.isArray(metadata) && typeof (metadata as Record<string, unknown>).name === "string"
        ? String((metadata as Record<string, unknown>).name)
        : undefined;
    items.push(await navigationItemForTarget(target, directory, context, metadataName || undefined));
  }
  return items;
}

function firstPage(items: NavItem[]): string | null {
  for (const item of items) {
    if (item.type === "page") return item.path;
    const nested = firstPage(item.children);
    if (nested !== null) return nested;
  }
  return null;
}

function navigationContainsPage(items: NavItem[], pagePath: string): boolean {
  return items.some((item) => item.type === "page"
    ? item.path === pagePath
    : navigationContainsPage(item.children, pagePath));
}

export async function buildDocumentation(
  repository: RepositoryDetails,
  repositoryDirectory: string,
  revision: string,
  displayName = repository.repository,
  defaultClassification: ProjectConfiguration = {
    documentationFormat: "repodocs",
    id: repository.slug,
    name: displayName,
    summary: null,
    documentationType: null,
    category: null,
    modId: null,
    owners: [],
    gameVersions: [],
    loaders: [],
    tags: [],
    licenses: {},
    platforms: {},
    useReadmeFrontPage: false,
    footerLinks: [],
    customCss: null,
    versions: {},
    defaultLocale: "en",
  },
  routeBase: string,
  historyFallback?: (sourcePath: string) => Promise<DocumentHistory>,
  options: DocumentationBuildOptions = {},
): Promise<CachedProject> {
  const configurationDirectory = path.join(repositoryDirectory, "docs");
  const projectConfiguration = options.configuration
    ?? await readProjectConfiguration(configurationDirectory, defaultClassification);
  const docsRelativeDirectory = options.docsRelativeDirectory
    ?? (projectConfiguration.documentationFormat === "moddedmc-v1" ? "docs/docs" : "docs");
  const docsDirectory = path.join(repositoryDirectory, docsRelativeDirectory);
  let docsStats: Awaited<ReturnType<typeof lstat>>;
  try {
    docsStats = await lstat(docsDirectory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new MissingDocumentationError(`This repository does not have a ${docsRelativeDirectory}/ directory.`);
    }
    throw error;
  }
  if (!docsStats.isDirectory() || docsStats.isSymbolicLink()) {
    throw new MissingDocumentationError(`This repository does not have a valid ${docsRelativeDirectory}/ directory.`);
  }

  const files = await findMarkdownFiles(
    docsDirectory,
    "",
    docsRelativeDirectory === "docs" ? new Set(["translations"]) : new Set(),
  );
  if (!files.length) {
    throw new MissingDocumentationError(`${docsRelativeDirectory}/ does not contain Markdown or MDX files.`);
  }
  const { useReadmeFrontPage, defaultLocale } = projectConfiguration;
  const projectSettings = {
    summary: projectConfiguration.summary,
    documentationType: projectConfiguration.documentationType,
    category: projectConfiguration.category,
    modId: projectConfiguration.modId,
    owners: projectConfiguration.owners,
    gameVersions: projectConfiguration.gameVersions,
    loaders: projectConfiguration.loaders,
    tags: projectConfiguration.tags,
    licenses: projectConfiguration.licenses,
    platforms: projectConfiguration.platforms,
    footerLinks: projectConfiguration.footerLinks,
  };
  const root = contentRoot(files);
  const readHistory = async (sourcePath: string): Promise<DocumentHistory> => {
    try {
      return await readRepositoryFileHistory(repositoryDirectory, sourcePath);
    } catch (error) {
      if (!historyFallback) throw error;
      return historyFallback(sourcePath);
    }
  };

  const pagePaths = new Map<string, string>();
  const routePaths = new Map<string, string>();
  for (const file of files) {
    const pagePath = publicPagePath(file, root);
    routePaths.set(file, pagePath);
    pagePaths.set(file, pagePath);
    pagePaths.set(file.replace(/\.mdx?$/i, ""), pagePath);
    if (/\/(?:_?index|_homepage|readme)\.mdx?$/i.test(file)) {
      pagePaths.set(file.replace(/\/(?:_?index|_homepage|readme)\.mdx?$/i, ""), pagePath);
    } else if (/^(?:_?index|_homepage|readme)\.mdx?$/i.test(file)) {
      pagePaths.set("", pagePath);
    }
  }
  const titles = new Map<string, string>();
  const pages: Record<string, CachedPage> = {};
  const scopeSelector = `[data-repodocs-scope="${repository.slug}"]`;
  const assetBasePath = options.assetBasePath ?? `/repository-assets/${repository.slug}`;

  const compileCssFromDocs = async (baseRelativeDir: string, requestedPath: string, location: string): Promise<string> => {
    const resolved = await resolveDocsCssFile(configurationDirectory, baseRelativeDir, requestedPath, location);
    const cssSource = await readFile(resolved.absolutePath, "utf8");
    return compileCustomCss(cssSource, {
      scopeSelector,
      filePath: path.posix.join("docs", resolved.relativePath),
      docsDirectory: configurationDirectory,
      cssRelativePath: resolved.relativePath,
      assetBasePath,
    });
  };

  let versionCustomCss: string | undefined;
  if (options.includeCustomCss !== false) {
    if (projectConfiguration.customCss) {
      const compiled = await compileCssFromDocs("", projectConfiguration.customCss, "customCss in docs/repodocs.yml");
      if (compiled) versionCustomCss = compiled;
    } else {
      let defaultCssExists = true;
      try {
        await lstat(path.join(configurationDirectory, "custom.css"));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") defaultCssExists = false;
        else throw error;
      }
      if (defaultCssExists) {
        const compiled = await compileCssFromDocs("", "custom.css", "docs/custom.css");
        if (compiled) versionCustomCss = compiled;
      }
    }
  }

  const compilePageCss = async (frontMatter: Record<string, unknown> | null, baseRelativeDir: string, sourcePath: string): Promise<string | undefined> => {
    const cssPaths = parsePageCssPaths(frontMatter?.css, `css in ${sourcePath}`);
    if (!cssPaths.length) return undefined;
    const compiledParts: string[] = [];
    for (const cssPath of cssPaths) {
      const compiled = await compileCssFromDocs(baseRelativeDir, cssPath, `css in ${sourcePath}`);
      if (compiled) compiledParts.push(compiled);
    }
    const combined = compiledParts.join("\n");
    if (Buffer.byteLength(combined, "utf8") > MAX_PAGE_CUSTOM_CSS_BYTES) {
      throw new Error(`Combined page custom CSS in ${sourcePath} exceeds ${MAX_PAGE_CUSTOM_CSS_BYTES} bytes.`);
    }
    return combined || undefined;
  };

  const markdown = createMarkdown((code, language): string => {
    if (language && hljs.getLanguage(language)) {
      return `<pre><code class="hljs language-${language}">${hljs.highlight(code, { language }).value}</code></pre>`;
    }
    return `<pre><code class="hljs">${code
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")}</code></pre>`;
  }, true);
  for (const file of files) {
    const source = await readFile(path.join(docsDirectory, file), "utf8");
    const sourcePath = path.posix.join(docsRelativeDirectory, file);
    const history = await readHistory(sourcePath);
    const { attributes: frontMatter, body: contentSource } = extractFrontMatter(source);
    const pageClasses = parseAuthorClassList(frontMatter?.class, `class in ${sourcePath}`);
    const relativeToDocs = path.posix.relative("docs", sourcePath);
    const pageBaseDir = path.posix.dirname(relativeToDocs);
    const pageCustomCss = await compilePageCss(frontMatter, pageBaseDir === "." ? "" : pageBaseDir, sourcePath);
    const preparedSource = prepareMarkdown(contentSource);
    const title = pageTitle(contentSource, file);
    const headings: Heading[] = [];
    configureMarkdown(
      markdown,
      file,
      routeBase,
      pagePaths,
      headings,
      "docs",
      assetBasePath,
      path.posix.relative("docs", docsRelativeDirectory),
    );
    const pagePath = routePaths.get(file)!;
    titles.set(file, title);
    pages[pagePath] = {
      path: pagePath,
      sourcePath,
      title,
      description: pageDescription(preparedSource),
      html: markdown.render(preparedSource),
      headings: headings.filter((heading) => heading.level === 2 || heading.level === 3),
      history,
      ...(pageClasses.length ? { classes: pageClasses } : {}),
      ...(pageCustomCss ? { customCss: pageCustomCss } : {}),
    };
  }

  if (useReadmeFrontPage && options.includeRootReadme !== false && docsRelativeDirectory === "docs") {
    const readmeFile = path.join(repositoryDirectory, "README.md");
    let readmeStats: Awaited<ReturnType<typeof lstat>>;
    try {
      readmeStats = await lstat(readmeFile);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new Error("rootREADME is enabled, but the repository does not have a root README.md file.", { cause: error });
      }
      throw error;
    }
    if (!readmeStats.isFile() || readmeStats.isSymbolicLink()) {
      throw new Error("rootREADME requires a regular root README.md file.");
    }

    const source = await readFile(readmeFile, "utf8");
    const history = await readHistory("README.md");
    const { attributes: frontMatter, body: contentSource } = extractFrontMatter(source);
    const pageClasses = parseAuthorClassList(frontMatter?.class, "class in README.md");
    const pageCustomCss = await compilePageCss(frontMatter, "", "README.md");
    const preparedSource = prepareMarkdown(contentSource);
    const headings: Heading[] = [];
    const rootPagePaths = new Map(pagePaths);
    for (const [file, pagePath] of pagePaths) rootPagePaths.set(path.posix.join("docs", file), pagePath);
    configureMarkdown(
      markdown,
      "README.md",
      routeBase,
      rootPagePaths,
      headings,
      "repository",
      assetBasePath,
    );
    pages[""] = {
      path: "",
      sourcePath: "README.md",
      title: pageTitle(contentSource, "README.md"),
      description: pageDescription(preparedSource),
      html: markdown.render(preparedSource),
      headings: headings.filter((heading) => heading.level === 2 || heading.level === 3),
      history,
      ...(pageClasses.length ? { classes: pageClasses } : {}),
      ...(pageCustomCss ? { customCss: pageCustomCss } : {}),
    };
  }

  let navigation: NavItem[];
  const navCandidate = path.join(docsDirectory, ".nav.yml");
  let navFile: string | null = null;
  try {
    const candidateStats = await lstat(navCandidate);
    if (candidateStats.isFile() && !candidateStats.isSymbolicLink()) navFile = navCandidate;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  if (navFile) {
    const parsed = parseYaml(
      await readFile(navFile, "utf8"),
    ) as { nav?: unknown };
    navigation = await parseNavEntry(parsed?.nav, "", {
      docsDirectory,
      files,
      validFiles: new Set(files),
      titles,
      routePaths,
    });
  } else {
    navigation = await navigationForDirectory("", {
      docsDirectory,
      files,
      validFiles: new Set(files),
      titles,
      routePaths,
    });
  }

  const rootReadme = pages[""]?.sourcePath === "README.md" ? pages[""] : null;
  if (rootReadme && !navigationContainsPage(navigation, "")) {
    navigation.unshift({ type: "page", title: rootReadme.title, path: "" });
  }

  const defaultPage = pages[""] ? "" : firstPage(navigation);
  if (defaultPage === null) throw new Error("The navigation does not contain a page.");

  const versionId = options.versionId ?? "latest";
  const locale = options.locale ?? defaultLocale;
  const builtAt = new Date().toISOString();
  const localeDocumentation = {
    code: locale,
    label: localeLabel(locale),
    defaultPage,
    navigation,
    pages,
  };
  return {
    slug: repository.slug,
    name: projectConfiguration.name,
    favicon: null,
    repositoryUrl: repository.normalizedUrl.replace(/\.git$/, ""),
    repositoryHost: repository.host,
    repositoryOwner: repository.owner,
    ...projectSettings,
    defaultVersion: versionId,
    defaultLocale,
    versions: {
      [versionId]: {
        id: versionId,
        label: versionLabel(versionId),
        branch: options.versionBranch ?? "default",
        sourceRevision: revision,
        builtAt,
        ...(versionCustomCss ? { customCss: versionCustomCss } : {}),
        locales: { [locale]: localeDocumentation },
      },
    },
  };
}

export function localeLabel(locale: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(locale) ?? locale;
  } catch {
    return locale;
  }
}

export function versionLabel(version: string): string {
  return version === "latest" ? "Latest" : version;
}
