import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import postcss, { type AtRule, type Declaration, type Rule } from "postcss";

export const CUSTOM_CSS_CLASS_PREFIX = "rdc-";
export const MAX_CUSTOM_CSS_BYTES = 16 * 1024;
export const MAX_PAGE_CUSTOM_CSS_BYTES = 32 * 1024;
export const MAX_PAGE_CSS_FILES = 4;
export const MAX_RULES = 200;
export const MAX_DECLARATIONS = 1000;
export const MAX_VALUE_LENGTH = 512;
export const MAX_SELECTORS_PER_RULE = 20;
export const MAX_CLASSES_PER_ELEMENT = 16;

const MAX_SELECTOR_NESTING = 2;
const MAX_VALUE_PAREN_DEPTH = 6;
const MAX_MEDIA_QUERIES = 6;
const VALID_CLASS_TOKEN = /^[a-zA-Z_-][a-zA-Z0-9_-]{0,63}$/;
const VALID_CUSTOM_PROPERTY = /^--[a-zA-Z0-9_-]{1,64}$/;
const BLOCKED_CUSTOM_PROPERTY_PREFIX = /^--(?:docs|site)-/i;
const RASTER_IMAGE_EXTENSION = /\.(?:png|jpe?g|webp|gif|avif)$/i;
const URL_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:/i;

const ALLOWED_SELECTOR_TAGS = new Set([
  "*",
  "h1", "h2", "h3", "h4", "h5", "h6",
  "p", "a", "ul", "ol", "li", "dl", "dt", "dd",
  "blockquote", "pre", "code", "hr", "br",
  "strong", "em", "b", "i", "u", "s", "small", "mark", "del", "ins",
  "sub", "sup", "kbd", "samp", "var", "abbr", "cite", "q", "time",
  "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption", "colgroup", "col",
  "img", "figure", "figcaption", "div", "span", "section", "article",
  "aside", "header", "footer", "nav", "details", "summary",
  "address", "hgroup", "ruby", "rt", "rp", "bdi", "bdo", "data", "dfn", "wbr",
]);

const ALLOWED_SELECTOR_ATTRS = new Set([
  "data-page", "target", "align", "open", "colspan", "rowspan", "alt", "title", "href",
]);

const ALLOWED_ATTR_OPERATORS = ["~=", "|=", "^=", "$=", "*=", "="];

const ALLOWED_PSEUDO_ELEMENTS = new Set([
  "before", "after", "first-line", "first-letter", "marker", "selection",
]);

const LEGACY_PSEUDO_ELEMENTS = new Set([
  "before", "after", "first-line", "first-letter",
]);

const ALLOWED_SIMPLE_PSEUDO_CLASSES = new Set([
  "hover", "focus", "focus-visible", "focus-within", "active",
  "visited", "link", "first-child", "last-child", "only-child",
  "first-of-type", "last-of-type", "only-of-type", "empty",
]);

const ALLOWED_NTH_PSEUDO_CLASSES = new Set([
  "nth-child", "nth-last-child", "nth-of-type", "nth-last-of-type",
]);

const ALLOWED_FUNCTIONAL_PSEUDO_CLASSES = new Set([
  "not", "is", "where", "has",
]);

const ALLOWED_CSS_PROPERTIES = new Set([
  // Colors and backgrounds
  "color", "background", "background-color", "background-image", "background-clip",
  "background-size", "background-position", "background-repeat", "opacity",
  "accent-color", "caret-color",
  // Typography
  "font-family", "font-size", "font-weight", "font-style", "font-variant",
  "line-height", "letter-spacing", "word-spacing", "text-align",
  "text-decoration", "text-decoration-color", "text-decoration-style",
  "text-decoration-thickness", "text-underline-offset", "text-transform",
  "text-indent", "text-shadow", "text-wrap", "white-space", "word-break",
  "overflow-wrap", "hyphens", "vertical-align",
  // Spacing and sizing
  "margin", "margin-top", "margin-right", "margin-bottom", "margin-left",
  "margin-inline", "margin-inline-start", "margin-inline-end",
  "margin-block", "margin-block-start", "margin-block-end",
  "padding", "padding-top", "padding-right", "padding-bottom", "padding-left",
  "padding-inline", "padding-inline-start", "padding-inline-end",
  "padding-block", "padding-block-start", "padding-block-end",
  "width", "min-width", "max-width", "height", "min-height", "max-height",
  "aspect-ratio", "box-sizing",
  // Borders, outlines, and shadows
  "border", "border-top", "border-right", "border-bottom", "border-left",
  "border-inline", "border-inline-start", "border-inline-end",
  "border-block", "border-block-start", "border-block-end",
  "border-width", "border-top-width", "border-right-width", "border-bottom-width", "border-left-width",
  "border-style", "border-top-style", "border-right-style", "border-bottom-style", "border-left-style",
  "border-color", "border-top-color", "border-right-color", "border-bottom-color", "border-left-color",
  "border-radius", "border-top-left-radius", "border-top-right-radius",
  "border-bottom-right-radius", "border-bottom-left-radius",
  "outline", "outline-color", "outline-style", "outline-width", "outline-offset",
  "box-shadow",
  // Content layout
  "display", "flex", "flex-direction", "flex-wrap", "flex-flow",
  "flex-grow", "flex-shrink", "flex-basis",
  "grid", "grid-template", "grid-template-columns", "grid-template-rows", "grid-template-areas",
  "grid-auto-columns", "grid-auto-rows", "grid-auto-flow",
  "grid-column", "grid-column-start", "grid-column-end",
  "grid-row", "grid-row-start", "grid-row-end", "grid-area",
  "gap", "row-gap", "column-gap",
  "justify-content", "justify-items", "justify-self",
  "align-content", "align-items", "align-self",
  "place-content", "place-items", "place-self",
  "order", "float", "clear", "overflow", "overflow-x", "overflow-y",
  "columns", "column-count", "column-width", "column-rule", "break-inside",
  "border-collapse", "border-spacing", "table-layout", "caption-side", "empty-cells",
  "list-style", "list-style-type", "list-style-position",
  // Media and polish
  "object-fit", "object-position", "image-rendering", "filter",
  "transition", "transition-property", "transition-duration",
  "transition-timing-function", "transition-delay", "content",
]);

const ALLOWED_DISPLAY_VALUES = new Set([
  "block", "inline", "inline-block", "flex", "inline-flex", "grid", "inline-grid",
  "table", "table-row", "table-cell", "list-item", "contents", "flow-root", "none",
]);

const ALLOWED_FILTER_FUNCTIONS = new Set([
  "blur", "brightness", "contrast", "drop-shadow", "grayscale",
  "hue-rotate", "invert", "opacity", "saturate", "sepia",
]);

const ALLOWED_GENERAL_FUNCTIONS = new Set([
  "rgb", "rgba", "hsl", "hsla", "hwb", "lab", "lch", "oklab", "oklch",
  "color", "color-mix", "light-dark",
  "linear-gradient", "radial-gradient", "conic-gradient",
  "repeating-linear-gradient", "repeating-radial-gradient", "repeating-conic-gradient",
  "calc", "min", "max", "clamp", "minmax", "fit-content", "repeat",
]);

export type CustomCssCompileOptions = {
  scopeSelector: string;
  filePath: string;
  docsDirectory: string;
  cssRelativePath: string;
  assetBasePath: string;
};

export function sanitizeAuthorClassName(token: string): string | null {
  const trimmed = token.trim();
  return VALID_CLASS_TOKEN.test(trimmed) ? `${CUSTOM_CSS_CLASS_PREFIX}${trimmed}` : null;
}

export function sanitizeHtmlClassAttribute(value: string): string | null {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const part of value.split(/\s+/)) {
    if (!part) continue;
    const prefixed = sanitizeAuthorClassName(part);
    if (!prefixed || seen.has(prefixed)) continue;
    seen.add(prefixed);
    result.push(prefixed);
    if (result.length >= MAX_CLASSES_PER_ELEMENT) break;
  }
  return result.length ? result.join(" ") : null;
}

export function parseAuthorClassList(value: unknown, location: string): string[] {
  if (value === undefined) return [];
  let tokens: string[];
  if (typeof value === "string") {
    if (!value.trim()) throw new Error(`${location} must not be empty.`);
    tokens = value.trim().split(/\s+/);
  } else if (Array.isArray(value)) {
    if (value.length === 0) return [];
    tokens = [];
    for (const item of value) {
      if (typeof item !== "string" || !item.trim()) {
        throw new Error(`${location} must contain non-empty class names.`);
      }
      tokens.push(item.trim());
    }
  } else {
    throw new Error(`${location} must be a class name string or list of class names.`);
  }

  const result: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    const prefixed = sanitizeAuthorClassName(token);
    if (!prefixed) {
      throw new Error(`${location} contains an invalid CSS class name: "${token}".`);
    }
    if (!seen.has(prefixed)) {
      seen.add(prefixed);
      result.push(prefixed);
    }
  }
  if (result.length > MAX_CLASSES_PER_ELEMENT) {
    throw new Error(`${location} can define at most ${MAX_CLASSES_PER_ELEMENT} classes.`);
  }
  return result;
}

export function parseCustomCssConfigPath(value: unknown, location: string): string {
  if (typeof value !== "string") throw new Error(`${location} must be a CSS file path string.`);
  const trimmed = value.trim();
  if (trimmed.length < 5 || trimmed.length > 200) {
    throw new Error(`${location} must be between 5 and 200 characters.`);
  }
  if (/[\r\n\0\\]/.test(trimmed) || trimmed.startsWith("/") || URL_SCHEME_PATTERN.test(trimmed)) {
    throw new Error(`${location} must be a relative path inside docs/.`);
  }
  if (trimmed.split("/").includes("..")) {
    throw new Error(`${location} cannot use ".." path segments.`);
  }
  if (!/\.css$/i.test(trimmed)) {
    throw new Error(`${location} must end with .css.`);
  }
  const normalized = path.posix.normalize(trimmed);
  if (!normalized || normalized === "." || normalized.startsWith("../") || normalized.startsWith("/")) {
    throw new Error(`${location} must point inside docs/.`);
  }
  return normalized;
}

export function parsePageCssPaths(value: unknown, location: string): string[] {
  if (value === undefined) return [];
  let entries: unknown[];
  if (typeof value === "string") {
    entries = [value];
  } else if (Array.isArray(value)) {
    if (value.length === 0 || value.length > MAX_PAGE_CSS_FILES) {
      throw new Error(`${location} must list between 1 and ${MAX_PAGE_CSS_FILES} CSS files.`);
    }
    entries = value;
  } else {
    throw new Error(`${location} must be a CSS path string or list of CSS paths.`);
  }

  const result: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (typeof entry !== "string") throw new Error(`${location} entries must be strings.`);
    const trimmed = entry.trim();
    if (!trimmed || trimmed.length > 200) {
      throw new Error(`${location} entries must be non-empty paths up to 200 characters.`);
    }
    if (/[\r\n\0\\]/.test(trimmed) || trimmed.startsWith("/") || URL_SCHEME_PATTERN.test(trimmed)) {
      throw new Error(`${location} contains an invalid path: "${trimmed}".`);
    }
    if (!/\.css$/i.test(trimmed)) {
      throw new Error(`${location} entries must end with .css: "${trimmed}".`);
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      result.push(trimmed);
    }
  }
  if (result.length > MAX_PAGE_CSS_FILES) {
    throw new Error(`${location} can include at most ${MAX_PAGE_CSS_FILES} CSS files.`);
  }
  return result;
}

export async function resolveDocsCssFile(
  docsDirectory: string,
  baseRelativeDirectory: string,
  requestedPath: string,
  location: string,
): Promise<{ absolutePath: string; relativePath: string }> {
  if (!requestedPath || /[\r\n\0\\]/.test(requestedPath) || requestedPath.startsWith("/")) {
    throw new Error(`${location}: invalid CSS path "${requestedPath}".`);
  }
  const normalized = path.posix.normalize(path.posix.join(baseRelativeDirectory, requestedPath));
  if (!normalized || normalized === "." || normalized === ".." || normalized.startsWith("../") || normalized.startsWith("/") || !/\.css$/i.test(normalized)) {
    throw new Error(`${location}: CSS path "${requestedPath}" escapes docs/ or is not a .css file.`);
  }
  const candidate = path.resolve(docsDirectory, normalized);
  let stats: Awaited<ReturnType<typeof lstat>>;
  try {
    stats = await lstat(candidate);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`${location}: CSS file does not exist (${normalized}).`, { cause: error });
    }
    throw error;
  }
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new Error(`${location}: CSS file must be a regular file (${normalized}).`);
  }
  if (stats.size > MAX_CUSTOM_CSS_BYTES) {
    throw new Error(`${location}: CSS file ${normalized} exceeds the ${MAX_CUSTOM_CSS_BYTES} byte limit.`);
  }
  const [realDocsDir, realFile] = await Promise.all([realpath(docsDirectory), realpath(candidate)]);
  if (!realFile.startsWith(`${realDocsDir}${path.sep}`)) {
    throw new Error(`${location}: CSS file ${normalized} resolves outside docs/.`);
  }
  return { absolutePath: realFile, relativePath: normalized };
}

class SelectorParser {
  private pos = 0;

  constructor(
    private readonly input: string,
    private readonly scopeSelector: string,
    private readonly location: string,
  ) {}

  parse(): string {
    if (/[\\<\0{};&|]/.test(this.input)) {
      throw new Error(`${this.location}: selector contains disallowed characters: "${this.input}".`);
    }
    this.skipWs();
    const list = this.parseSelectorList(0, false);
    this.skipWs();
    if (!this.eof()) {
      throw new Error(`${this.location}: unexpected selector token near "${this.input.slice(this.pos)}".`);
    }
    return list;
  }

  private eof(): boolean {
    return this.pos >= this.input.length;
  }

  private peek(offset = 0): string {
    return this.input[this.pos + offset] ?? "";
  }

  private skipWs(): boolean {
    const start = this.pos;
    while (!this.eof() && /\s/.test(this.input[this.pos])) this.pos += 1;
    return this.pos > start;
  }

  private matchRegex(pattern: RegExp): string | null {
    const slice = this.input.slice(this.pos);
    const match = pattern.exec(slice);
    if (!match) return null;
    this.pos += match[0].length;
    return match[0];
  }

  private parseSelectorList(depth: number, allowLeadingCombinator: boolean): string {
    const selectors: string[] = [];
    while (true) {
      this.skipWs();
      selectors.push(this.parseComplexSelector(depth, allowLeadingCombinator));
      if (selectors.length > MAX_SELECTORS_PER_RULE) {
        throw new Error(`${this.location}: rule exceeds ${MAX_SELECTORS_PER_RULE} selectors.`);
      }
      this.skipWs();
      if (this.peek() === ",") {
        this.pos += 1;
        this.skipWs();
        if (this.eof() || this.peek() === ")" || this.peek() === ",") {
          throw new Error(`${this.location}: invalid trailing comma in selector.`);
        }
        continue;
      }
      break;
    }
    return selectors.join(", ");
  }

  private parseComplexSelector(depth: number, allowLeadingCombinator: boolean): string {
    let leadingCombinator = "";
    if (allowLeadingCombinator && (this.peek() === ">" || this.peek() === "+" || this.peek() === "~")) {
      leadingCombinator = `${this.peek()} `;
      this.pos += 1;
      this.skipWs();
    }

    const first = this.parseCompound(depth, depth === 0 && !leadingCombinator);
    const parts: string[] = [
      depth === 0
        ? (first.isRootScope ? this.scopeSelector : `${this.scopeSelector} ${first.serialized}`)
        : `${leadingCombinator}${first.serialized}`,
    ];

    while (!this.eof()) {
      const hadWs = this.skipWs();
      const next = this.peek();
      if (!next || next === "," || next === ")") break;
      let combinator: string;
      if (next === ">" || next === "+" || next === "~") {
        combinator = ` ${next} `;
        this.pos += 1;
        this.skipWs();
      } else if (hadWs) {
        combinator = " ";
      } else {
        throw new Error(`${this.location}: unexpected token in selector near "${this.input.slice(this.pos)}".`);
      }
      const compound = this.parseCompound(depth, false);
      parts.push(`${combinator}${compound.serialized}`);
    }

    return parts.join("");
  }

  private parseCompound(depth: number, isFirstTopCompound: boolean): { serialized: string; isRootScope: boolean } {
    const parts: string[] = [];
    let simpleCount = 0;
    let sawRootScope = false;
    let sawPseudoElement = false;

    if (this.peek() === "*") {
      this.pos += 1;
      parts.push("*");
      simpleCount += 1;
    } else if (/^[a-zA-Z]/.test(this.peek())) {
      const tag = this.matchRegex(/^[a-zA-Z][a-zA-Z0-9-]*/);
      if (!tag) throw new Error(`${this.location}: invalid tag selector.`);
      const lowered = tag.toLowerCase();
      if (!ALLOWED_SELECTOR_TAGS.has(lowered)) {
        throw new Error(`${this.location}: selector element "${lowered}" is not allowed.`);
      }
      parts.push(lowered);
      simpleCount += 1;
    }

    while (!this.eof()) {
      const ch = this.peek();
      if (ch === "." || ch === "#" || ch === "[" || ch === ":") {
        if (sawPseudoElement) {
          throw new Error(`${this.location}: selector cannot continue after a pseudo-element.`);
        }
        simpleCount += 1;
        if (ch === ".") {
          this.pos += 1;
          const ident = this.matchRegex(/^[a-zA-Z_-][a-zA-Z0-9_-]{0,63}/);
          if (!ident || /^[a-zA-Z0-9_-]/.test(this.peek())) {
            throw new Error(`${this.location}: invalid class selector near "${this.input.slice(this.pos - 1)}".`);
          }
          parts.push(`.${CUSTOM_CSS_CLASS_PREFIX}${ident}`);
        } else if (ch === "#") {
          this.pos += 1;
          const ident = this.matchRegex(/^[a-zA-Z_-][a-zA-Z0-9_-]{0,63}/);
          if (!ident || ident.toLowerCase() === "root" || /^[a-zA-Z0-9_-]/.test(this.peek())) {
            throw new Error(`${this.location}: invalid or disallowed ID selector.`);
          }
          parts.push(`#${ident}`);
        } else if (ch === "[") {
          parts.push(this.parseAttributeSelector());
        } else {
          const pseudo = this.parsePseudoSelector(depth);
          if (pseudo.isRootScope) sawRootScope = true;
          else {
            if (pseudo.isPseudoElement) sawPseudoElement = true;
            parts.push(pseudo.serialized);
          }
        }
      } else {
        break;
      }
    }

    if (simpleCount === 0) {
      throw new Error(`${this.location}: empty or invalid selector near "${this.input.slice(this.pos)}".`);
    }
    if (sawRootScope) {
      if (depth > 0 || !isFirstTopCompound || simpleCount > 1) {
        throw new Error(`${this.location}: :root and :scope may only be used as a standalone root selector.`);
      }
      return { serialized: "", isRootScope: true };
    }
    return { serialized: parts.join(""), isRootScope: false };
  }

  private parseAttributeSelector(): string {
    this.pos += 1; // "["
    this.skipWs();
    const attr = this.matchRegex(/^[a-zA-Z_-][a-zA-Z0-9_-]*/)?.toLowerCase();
    if (!attr || !ALLOWED_SELECTOR_ATTRS.has(attr)) {
      throw new Error(`${this.location}: attribute selector "${attr ?? ""}" is not allowed.`);
    }
    this.skipWs();
    if (this.peek() === "]") {
      this.pos += 1;
      return `[${attr}]`;
    }
    const op = ALLOWED_ATTR_OPERATORS.find((candidate) => this.input.startsWith(candidate, this.pos));
    if (!op) throw new Error(`${this.location}: invalid attribute operator in [${attr}].`);
    this.pos += op.length;
    this.skipWs();

    let serializedValue: string;
    const quote = this.peek();
    if (quote === '"' || quote === "'") {
      this.pos += 1;
      const start = this.pos;
      while (!this.eof() && this.peek() !== quote) {
        if (/[\r\n\0\\<>]/.test(this.peek())) {
          throw new Error(`${this.location}: attribute selector value contains disallowed characters.`);
        }
        this.pos += 1;
      }
      if (this.peek() !== quote) throw new Error(`${this.location}: unclosed string in attribute selector.`);
      const raw = this.input.slice(start, this.pos);
      if (raw.length > 128) throw new Error(`${this.location}: attribute selector value is too long.`);
      this.pos += 1;
      serializedValue = `${quote}${raw}${quote}`;
    } else {
      const unquoted = this.matchRegex(/^[a-zA-Z0-9_/-]{1,128}/);
      if (!unquoted || !/[\s\]]/.test(this.peek())) {
        throw new Error(`${this.location}: invalid attribute selector value.`);
      }
      serializedValue = unquoted;
    }

    this.skipWs();
    let flag = "";
    if ((this.peek() === "i" || this.peek() === "I" || this.peek() === "s" || this.peek() === "S")
      && /[\s\]]/.test(this.peek(1))) {
      flag = ` ${this.peek().toLowerCase()}`;
      this.pos += 1;
      this.skipWs();
    }
    if (this.peek() !== "]") throw new Error(`${this.location}: unclosed attribute selector.`);
    this.pos += 1;
    return `[${attr}${op}${serializedValue}${flag}]`;
  }

  private parsePseudoSelector(depth: number): { serialized: string; isRootScope: boolean; isPseudoElement: boolean } {
    this.pos += 1; // ":"
    const doubleColon = this.peek() === ":";
    if (doubleColon) this.pos += 1;
    const name = this.matchRegex(/^[a-zA-Z][a-zA-Z0-9-]*/)?.toLowerCase();
    if (!name) throw new Error(`${this.location}: invalid pseudo-selector.`);

    if (doubleColon) {
      if (!ALLOWED_PSEUDO_ELEMENTS.has(name) || this.peek() === "(") {
        throw new Error(`${this.location}: pseudo-element ::${name} is not allowed.`);
      }
      return { serialized: `::${name}`, isRootScope: false, isPseudoElement: true };
    }

    if (this.peek() === "(") {
      this.pos += 1;
      if (ALLOWED_NTH_PSEUDO_CLASSES.has(name)) {
        const start = this.pos;
        while (!this.eof() && this.peek() !== ")") {
          if (this.peek() === "(" || this.peek() === '"' || this.peek() === "'") {
            throw new Error(`${this.location}: invalid :${name}() expression.`);
          }
          this.pos += 1;
        }
        if (this.peek() !== ")") throw new Error(`${this.location}: unclosed :${name}().`);
        const inner = this.input.slice(start, this.pos).trim().toLowerCase();
        this.pos += 1;
        if (!/^(?:odd|even|[+-]?\d*n(?:\s*[+-]\s*\d+)?|[+-]?\d+)$/.test(inner)) {
          throw new Error(`${this.location}: invalid :${name}(${inner}) argument.`);
        }
        return { serialized: `:${name}(${inner})`, isRootScope: false, isPseudoElement: false };
      }
      if (ALLOWED_FUNCTIONAL_PSEUDO_CLASSES.has(name)) {
        if (depth >= MAX_SELECTOR_NESTING) {
          throw new Error(`${this.location}: pseudo-class nesting exceeds limit.`);
        }
        const inner = this.parseSelectorList(depth + 1, name === "has");
        this.skipWs();
        if (this.peek() !== ")") throw new Error(`${this.location}: unclosed :${name}().`);
        this.pos += 1;
        return { serialized: `:${name}(${inner})`, isRootScope: false, isPseudoElement: false };
      }
      throw new Error(`${this.location}: pseudo-class :${name}() is not allowed.`);
    }

    if (name === "root" || name === "scope") {
      return { serialized: "", isRootScope: true, isPseudoElement: false };
    }
    if (LEGACY_PSEUDO_ELEMENTS.has(name)) {
      return { serialized: `::${name}`, isRootScope: false, isPseudoElement: true };
    }
    if (ALLOWED_SIMPLE_PSEUDO_CLASSES.has(name)) {
      return { serialized: `:${name}`, isRootScope: false, isPseudoElement: false };
    }
    throw new Error(`${this.location}: pseudo-class :${name} is not allowed.`);
  }
}

function validateMediaParams(params: string, location: string): string {
  const trimmed = params.trim();
  if (!trimmed || /[\\<>\0{};]/.test(trimmed)) {
    throw new Error(`${location}: invalid @media query "${params}".`);
  }
  const rawQueries = trimmed.split(",");
  if (rawQueries.length > MAX_MEDIA_QUERIES) {
    throw new Error(`${location}: @media cannot combine more than ${MAX_MEDIA_QUERIES} queries.`);
  }

  const normalizedQueries: string[] = [];
  for (const rawQuery of rawQueries) {
    const query = rawQuery.trim();
    if (!query) throw new Error(`${location}: empty @media query segment.`);
    let cursor = 0;
    const parts: string[] = [];

    const skipSpace = () => {
      while (cursor < query.length && /\s/.test(query[cursor])) cursor += 1;
    };
    const readWord = () => {
      const m = /^[a-zA-Z-]+/.exec(query.slice(cursor));
      if (!m) return null;
      cursor += m[0].length;
      return m[0].toLowerCase();
    };

    let sawPrefix = false;
    const firstWord = query[cursor] === "(" ? null : readWord();
    if (firstWord) {
      if (firstWord === "only" || firstWord === "not") {
        skipSpace();
        const mediaType = readWord();
        if (!mediaType || !["screen", "all", "print"].includes(mediaType)) {
          throw new Error(`${location}: unsupported @media target in "${query}".`);
        }
        parts.push(`${firstWord} ${mediaType}`);
        sawPrefix = true;
      } else if (["screen", "all", "print"].includes(firstWord)) {
        parts.push(firstWord);
        sawPrefix = true;
      } else {
        throw new Error(`${location}: unsupported @media keyword "${firstWord}".`);
      }
      skipSpace();
    }

    let firstFeature = true;
    while (cursor < query.length) {
      if (sawPrefix || !firstFeature) {
        const connector = readWord();
        if (connector !== "and") {
          throw new Error(`${location}: expected "and" in @media query "${query}".`);
        }
        parts.push("and");
        skipSpace();
      }
      if (query[cursor] !== "(") {
        throw new Error(`${location}: invalid @media feature in "${query}".`);
      }
      cursor += 1;
      const closeIndex = query.indexOf(")", cursor);
      if (closeIndex === -1) throw new Error(`${location}: unclosed @media feature in "${query}".`);
      const expr = query.slice(cursor, closeIndex);
      if (expr.includes("(")) throw new Error(`${location}: nested parentheses in @media are not allowed.`);
      cursor = closeIndex + 1;

      const colonIndex = expr.indexOf(":");
      if (colonIndex === -1) throw new Error(`${location}: @media feature "${expr}" must use name: value.`);
      const feature = expr.slice(0, colonIndex).trim().toLowerCase();
      const value = expr.slice(colonIndex + 1).trim().toLowerCase();
      if (!isValidMediaFeature(feature, value)) {
        throw new Error(`${location}: disallowed @media feature "(${feature}: ${value})".`);
      }
      parts.push(`(${feature}: ${value})`);
      firstFeature = false;
      skipSpace();
    }

    if (parts.length === 0) throw new Error(`${location}: empty @media query.`);
    normalizedQueries.push(parts.join(" "));
  }
  return normalizedQueries.join(", ");
}

function isValidMediaFeature(feature: string, value: string): boolean {
  if (feature === "min-width" || feature === "max-width" || feature === "min-height" || feature === "max-height") {
    return value === "0" || /^\d+(?:\.\d+)?(?:px|em|rem|vw|vh|ch)$/.test(value);
  }
  if (feature === "orientation") return value === "portrait" || value === "landscape";
  if (feature === "prefers-reduced-motion") return value === "reduce" || value === "no-preference";
  if (feature === "hover") return value === "hover" || value === "none";
  if (feature === "pointer") return value === "fine" || value === "coarse" || value === "none";
  if (feature === "aspect-ratio" || feature === "min-aspect-ratio" || feature === "max-aspect-ratio") {
    return /^\d+(?:\s*\/\s*\d+)?$/.test(value);
  }
  return false;
}

function stripCssComments(value: string, location: string): string {
  let out = "";
  let i = 0;
  while (i < value.length) {
    const ch = value[i];
    if (ch === '"' || ch === "'") {
      const start = i;
      i += 1;
      while (i < value.length && value[i] !== ch) i += 1;
      if (i >= value.length) throw new Error(`${location}: unclosed string literal in CSS value.`);
      i += 1;
      out += value.slice(start, i);
      continue;
    }
    if (ch === "/" && value[i + 1] === "*") {
      const end = value.indexOf("*/", i + 2);
      if (end === -1) throw new Error(`${location}: unclosed CSS comment in value.`);
      out += " ";
      i = end + 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

async function resolveBackgroundUrl(
  rawArg: string,
  options: CustomCssCompileOptions,
  location: string,
): Promise<string> {
  const trimmed = rawArg.trim();
  if (!trimmed) throw new Error(`${location}: empty url() is not allowed.`);
  let unquoted: string;
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    const quote = trimmed[0];
    unquoted = trimmed.slice(1, -1);
    if (unquoted.includes(quote)) throw new Error(`${location}: invalid quote inside url().`);
  } else {
    if (/[\s"']/.test(trimmed)) throw new Error(`${location}: unquoted url() cannot contain spaces or quotes.`);
    unquoted = trimmed;
  }

  if (!unquoted || unquoted.length > 200) {
    throw new Error(`${location}: invalid url() target length.`);
  }
  if (/[\\?#<>\0\r\n]/.test(unquoted) || unquoted.startsWith("//") || unquoted.startsWith("/") || URL_SCHEME_PATTERN.test(unquoted)) {
    throw new Error(`${location}: external, protocol-relative, absolute, or query URLs are not allowed in url().`);
  }
  if (!RASTER_IMAGE_EXTENSION.test(unquoted)) {
    throw new Error(`${location}: url() only supports local .png, .jpg, .jpeg, .webp, .gif, or .avif images.`);
  }

  const cssDir = path.posix.dirname(options.cssRelativePath);
  const joined = cssDir === "." ? unquoted : path.posix.join(cssDir, unquoted);
  const normalized = path.posix.normalize(joined);
  if (!normalized || normalized === "." || normalized === ".." || normalized.startsWith("../") || normalized.startsWith("/")) {
    throw new Error(`${location}: url() target escapes docs/: "${unquoted}".`);
  }

  const candidate = path.resolve(options.docsDirectory, normalized);
  let stats: Awaited<ReturnType<typeof lstat>>;
  try {
    stats = await lstat(candidate);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`${location}: url() image does not exist (${normalized}).`, { cause: error });
    }
    throw error;
  }
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new Error(`${location}: url() image must be a regular file (${normalized}).`);
  }
  const [realDocsDir, realFile] = await Promise.all([realpath(options.docsDirectory), realpath(candidate)]);
  if (!realFile.startsWith(`${realDocsDir}${path.sep}`)) {
    throw new Error(`${location}: url() image resolves outside docs/.`);
  }

  const encodedPath = normalized.split("/").map(encodeURIComponent).join("/");
  return `url("${options.assetBasePath}/${encodedPath}")`;
}

function splitFirstTopLevelComma(input: string): [string, string | null] {
  let depth = 0;
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (ch === '"' || ch === "'") {
      i += 1;
      while (i < input.length && input[i] !== ch) i += 1;
      i += 1;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    else if (ch === "," && depth === 0) {
      return [input.slice(0, i), input.slice(i + 1)];
    }
    i += 1;
  }
  return [input, null];
}

function findMatchingParen(input: string, openIndex: number, location: string): number {
  let depth = 1;
  let i = openIndex + 1;
  while (i < input.length) {
    const ch = input[i];
    if (ch === '"' || ch === "'") {
      i += 1;
      while (i < input.length && input[i] !== ch) i += 1;
      if (i >= input.length) throw new Error(`${location}: unclosed string in CSS function.`);
      i += 1;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  throw new Error(`${location}: unclosed parenthesis in CSS value.`);
}

async function sanitizeValueSegment(
  segment: string,
  prop: string,
  allowUrl: boolean,
  depth: number,
  options: CustomCssCompileOptions,
  location: string,
): Promise<string> {
  if (depth > MAX_VALUE_PAREN_DEPTH) {
    throw new Error(`${location}: CSS function nesting exceeds limit.`);
  }
  let output = "";
  let i = 0;
  while (i < segment.length) {
    const ch = segment[i];
    if (ch === '"' || ch === "'") {
      const start = i;
      i += 1;
      while (i < segment.length && segment[i] !== ch) {
        if (/[\r\n\0\\<>]/.test(segment[i])) {
          throw new Error(`${location}: quoted string contains disallowed characters.`);
        }
        i += 1;
      }
      if (i >= segment.length) throw new Error(`${location}: unclosed string literal.`);
      if (i - start > 256) throw new Error(`${location}: string literal exceeds length limit.`);
      i += 1;
      output += segment.slice(start, i);
      continue;
    }

    if (/[a-zA-Z_-]/.test(ch)) {
      const match = /^[a-zA-Z_-][a-zA-Z0-9_-]*/.exec(segment.slice(i));
      const ident = match![0];
      const afterIdent = i + ident.length;
      if (segment[afterIdent] === "(") {
        const closeIndex = findMatchingParen(segment, afterIdent, location);
        const rawArgs = segment.slice(afterIdent + 1, closeIndex);
        const fnLower = ident.toLowerCase();

        if (fnLower === "url") {
          if (!allowUrl) {
            throw new Error(`${location}: url() is only allowed directly on background or background-image.`);
          }
          output += await resolveBackgroundUrl(rawArgs, options, location);
        } else if (fnLower === "var") {
          const [rawVarName, rawFallback] = splitFirstTopLevelComma(rawArgs);
          const varName = rawVarName.trim();
          if (!VALID_CUSTOM_PROPERTY.test(varName) || BLOCKED_CUSTOM_PROPERTY_PREFIX.test(varName)) {
            throw new Error(`${location}: disallowed CSS variable in var(): "${varName}".`);
          }
          if (rawFallback !== null) {
            if (!rawFallback.trim()) throw new Error(`${location}: empty var() fallback is not allowed.`);
            const safeFallback = await sanitizeValueSegment(rawFallback.trim(), prop, false, depth + 1, options, location);
            output += `var(${varName}, ${safeFallback})`;
          } else {
            output += `var(${varName})`;
          }
        } else if (ALLOWED_FILTER_FUNCTIONS.has(fnLower)) {
          if (prop !== "filter") {
            throw new Error(`${location}: filter function ${fnLower}() is only allowed on the filter property.`);
          }
          const safeArgs = await sanitizeValueSegment(rawArgs, prop, false, depth + 1, options, location);
          output += `${fnLower}(${safeArgs})`;
        } else if (ALLOWED_GENERAL_FUNCTIONS.has(fnLower)) {
          const safeArgs = await sanitizeValueSegment(rawArgs, prop, false, depth + 1, options, location);
          output += `${fnLower}(${safeArgs})`;
        } else {
          throw new Error(`${location}: disallowed CSS function "${ident}()".`);
        }

        i = closeIndex + 1;
        continue;
      }
      output += ident;
      i = afterIdent;
      continue;
    }

    if (ch === "(") {
      if (depth === 0) throw new Error(`${location}: unexpected "(" in CSS value.`);
      const closeIndex = findMatchingParen(segment, i, location);
      const inner = await sanitizeValueSegment(segment.slice(i + 1, closeIndex), prop, false, depth + 1, options, location);
      output += `(${inner})`;
      i = closeIndex + 1;
      continue;
    }

    if (ch === ")") {
      throw new Error(`${location}: unexpected ")" in CSS value.`);
    }

    output += ch;
    i += 1;
  }
  return output;
}

async function compileDeclaration(decl: Declaration, options: CustomCssCompileOptions): Promise<string> {
  const line = decl.source?.start?.line ?? 0;
  const location = `${options.filePath}:${line}`;
  const rawProp = decl.prop.trim();
  const rawValue = decl.value;

  if (/[\\<>;{}\0]/.test(rawProp) || /[\\<>;{}\0]/.test(rawValue)) {
    throw new Error(`${location}: declaration "${rawProp}" contains disallowed characters.`);
  }
  if (rawValue.length > MAX_VALUE_LENGTH) {
    throw new Error(`${location}: declaration "${rawProp}" value exceeds ${MAX_VALUE_LENGTH} characters.`);
  }

  let prop: string;
  let allowUrl = false;
  if (rawProp.startsWith("--")) {
    if (!VALID_CUSTOM_PROPERTY.test(rawProp) || BLOCKED_CUSTOM_PROPERTY_PREFIX.test(rawProp)) {
      throw new Error(`${location}: custom property "${rawProp}" is not allowed.`);
    }
    prop = rawProp;
  } else {
    prop = rawProp.toLowerCase();
    if (!ALLOWED_CSS_PROPERTIES.has(prop)) {
      throw new Error(`${location}: CSS property "${prop}" is not allowed.`);
    }
    allowUrl = prop === "background" || prop === "background-image";
  }

  const commentFree = stripCssComments(rawValue, location).trim();
  if (!commentFree) throw new Error(`${location}: CSS declaration "${prop}" has an empty value.`);

  let safeValue: string;
  if (prop === "display") {
    const lowered = commentFree.toLowerCase();
    if (!ALLOWED_DISPLAY_VALUES.has(lowered)) {
      throw new Error(`${location}: display value "${lowered}" is not allowed.`);
    }
    safeValue = lowered;
  } else if (prop === "content") {
    if (/^(?:none|normal)$/i.test(commentFree)) {
      safeValue = commentFree.toLowerCase();
    } else if (/^(?:"[^"\\<>;{}\0\r\n]{0,120}"|'[^'\\<>;{}\0\r\n]{0,120}')$/.test(commentFree)) {
      safeValue = commentFree;
    } else {
      throw new Error(`${location}: content property only allows none, normal, or a short quoted string.`);
    }
  } else {
    safeValue = await sanitizeValueSegment(commentFree, prop, allowUrl, 0, options, location);
  }

  return `${prop}: ${safeValue}${decl.important ? " !important" : ""};`;
}

async function compileRule(
  rule: Rule,
  options: CustomCssCompileOptions,
  counts: { rules: number; declarations: number },
): Promise<string> {
  const line = rule.source?.start?.line ?? 0;
  const location = `${options.filePath}:${line}`;
  counts.rules += 1;
  if (counts.rules > MAX_RULES) {
    throw new Error(`${options.filePath}: custom CSS exceeds ${MAX_RULES} rules.`);
  }

  const scopedSelector = new SelectorParser(stripCssComments(rule.selector, location), options.scopeSelector, location).parse();
  const declarations: string[] = [];
  for (const child of rule.nodes) {
    if (child.type === "comment") continue;
    if (child.type !== "decl") {
      throw new Error(`${location}: nested rules and at-rules are not allowed inside rule blocks.`);
    }
    counts.declarations += 1;
    if (counts.declarations > MAX_DECLARATIONS) {
      throw new Error(`${options.filePath}: custom CSS exceeds ${MAX_DECLARATIONS} declarations.`);
    }
    declarations.push(await compileDeclaration(child, options));
  }
  return declarations.length ? `${scopedSelector} { ${declarations.join(" ")} }` : "";
}

async function compileAtRule(
  atRule: AtRule,
  options: CustomCssCompileOptions,
  counts: { rules: number; declarations: number },
): Promise<string> {
  const line = atRule.source?.start?.line ?? 0;
  const location = `${options.filePath}:${line}`;
  if (atRule.name.toLowerCase() !== "media") {
    throw new Error(`${location}: at-rule @${atRule.name} is not allowed.`);
  }
  const mediaParams = validateMediaParams(stripCssComments(atRule.params, location), location);
  if (!atRule.nodes) {
    throw new Error(`${location}: @media rule must have a block.`);
  }
  const rules: string[] = [];
  for (const child of atRule.nodes) {
    if (child.type === "comment") continue;
    if (child.type !== "rule") {
      throw new Error(`${location}: only style rules are allowed inside @media.`);
    }
    const compiled = await compileRule(child, options, counts);
    if (compiled) rules.push(compiled);
  }
  return rules.length ? `@media ${mediaParams} { ${rules.join(" ")} }` : "";
}

export async function compileCustomCss(source: string, options: CustomCssCompileOptions): Promise<string> {
  if (Buffer.byteLength(source, "utf8") > MAX_CUSTOM_CSS_BYTES) {
    throw new Error(`${options.filePath}: custom CSS exceeds the ${MAX_CUSTOM_CSS_BYTES} byte limit.`);
  }
  if (source.includes("\0")) {
    throw new Error(`${options.filePath}: custom CSS contains null bytes.`);
  }

  let root: postcss.Root;
  try {
    root = postcss.parse(source, { from: options.filePath });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${options.filePath}: invalid CSS syntax (${message}).`, { cause: error });
  }

  const counts = { rules: 0, declarations: 0 };
  const chunks: string[] = [];
  for (const node of root.nodes) {
    if (node.type === "comment") continue;
    if (node.type === "rule") {
      const compiled = await compileRule(node, options, counts);
      if (compiled) chunks.push(compiled);
    } else if (node.type === "atrule") {
      const compiled = await compileAtRule(node, options, counts);
      if (compiled) chunks.push(compiled);
    }
  }

  const result = chunks.join("\n");
  if (/[<\0\\]/.test(result)) {
    throw new Error(`${options.filePath}: compiled CSS contains disallowed characters.`);
  }
  return result;
}
