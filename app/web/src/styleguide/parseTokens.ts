// Reads the colour tokens out of tokens.css text, so the styleguide shows the real values and the tests can
// compare them with design/book/palette.json.

export type TokenSet = Record<string, string>;
export type ParsedTokens = { light: TokenSet; darkSystem: TokenSet; dark: TokenSet };

function declarations(body: string): TokenSet {
  const out: TokenSet = {};
  for (const m of body.matchAll(/--([a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    const [, name, hex] = m;
    if (name && hex) out[name] = hex.toUpperCase();
  }
  return out;
}

export function parseTokens(css: string): ParsedTokens {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const blocks = [...clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector = "", body = ""]) => ({
    selector: selector.replace(/\s+/g, " ").trim(),
    tokens: declarations(body),
  }));
  const find = (selector: string): TokenSet => {
    const block = blocks.find((b) => b.selector === selector);
    if (!block) throw new Error(`tokens.css has no rule for ${selector}`);
    return block.tokens;
  };
  return {
    light: find(":root, .scope-light"),
    darkSystem: find(':root:not([data-theme="light"])'),
    dark: find(':root[data-theme="dark"], .scope-dark'),
  };
}
