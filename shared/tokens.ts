export type TokenMap = Map<string, string>;

const DECL = /(--[\w-]+)\s*:\s*([^;]+);/g;
const VAR = /var\(\s*(--[\w-]+)\s*\)/g;
const HAS_VAR = /var\(\s*--[\w-]+\s*\)/;
const DARK_QUERY = "@media (prefers-color-scheme: dark)";

function declarations(css: string): TokenMap {
  const out: TokenMap = new Map();
  for (const m of css.matchAll(DECL)) out.set(m[1]!, m[2]!.trim());
  return out;
}

function resolve(tokens: TokenMap): TokenMap {
  const resolved: TokenMap = new Map();
  for (const [name, raw] of tokens) {
    let value = raw;
    for (let depth = 0; depth < 16 && HAS_VAR.test(value); depth++) {
      value = value.replace(VAR, (whole, ref: string) => tokens.get(ref) ?? whole);
    }
    resolved.set(name, value);
  }
  return resolved;
}

/** Light tokens, and dark tokens (light overlaid by the dark block), with every var() resolved. */
export function parseTokens(css: string): { light: TokenMap; dark: TokenMap } {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const start = stripped.indexOf(DARK_QUERY);
  let lightCss = stripped;
  let darkCss = "";
  if (start !== -1) {
    const open = stripped.indexOf("{", start);
    let depth = 0;
    let end = open;
    for (; end < stripped.length; end++) {
      if (stripped[end] === "{") depth++;
      else if (stripped[end] === "}" && --depth === 0) break;
    }
    darkCss = stripped.slice(open + 1, end);
    lightCss = stripped.slice(0, start) + stripped.slice(end + 1);
  }
  const lightRaw = declarations(lightCss);
  const darkRaw = new Map([...lightRaw, ...declarations(darkCss)]);
  return { light: resolve(lightRaw), dark: resolve(darkRaw) };
}

function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}

/** WCAG 2.x contrast ratio of two #RRGGBB colours. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}
