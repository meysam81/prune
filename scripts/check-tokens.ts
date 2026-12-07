const BLOCKS = /<style\b[^>]*>[\s\S]*?<\/style>|\bstyle\s*=\s*(?:"[^"]*"|'[^']*')/gi;
const LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/i;

/** 1-based lines holding a colour literal inside a <style> block or a style="" attribute. */
export function findColorLiterals(source: string): number[] {
  const lines = new Set<number>();
  for (const block of source.matchAll(BLOCKS)) {
    const startLine = source.slice(0, block.index).split("\n").length;
    block[0].split("\n").forEach((text, i) => {
      if (LITERAL.test(text)) lines.add(startLine + i);
    });
  }
  return [...lines].sort((a, b) => a - b);
}

if (import.meta.main) {
  let hits = 0;
  for await (const file of new Bun.Glob("src/**/*.{vue,astro}").scan(".")) {
    for (const line of findColorLiterals(await Bun.file(file).text())) {
      console.error(`${file}:${line}`);
      hits++;
    }
  }
  if (hits > 0) {
    console.error(`${hits} colour literal(s): use tokens from shared/design-tokens.css`);
    process.exit(1);
  }
}
