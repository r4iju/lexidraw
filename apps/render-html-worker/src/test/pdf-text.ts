import { inflateSync } from "node:zlib";

/**
 * The words on a PDF's pages, in the order Chrome painted them, one line per
 * run of text. It reads Chrome's own output only: Skia writes each run as glyph
 * numbers and says in the font's ToUnicode table which letters they are.
 */
export function pdfText(pdf: Uint8Array): string {
  const objects = new Map(
    [
      ...Buffer.from(pdf)
        .toString("latin1")
        .matchAll(/(?:^|\n)(\d+) 0 obj\s([\s\S]*?)\nendobj/g),
    ].map(([, id, body]) => [id, body]),
  );
  const get = (id: string | undefined) => {
    const body = id && objects.get(id);
    if (!body) throw new Error(`The PDF has no object ${id}`);
    return body;
  };
  const stream = (body: string) => {
    const data = body.match(/stream\r?\n([\s\S]*)\r?\nendstream/)?.[1];
    if (data === undefined) throw new Error("The PDF object has no stream");
    return body.includes("/FlateDecode")
      ? inflateSync(Buffer.from(data, "latin1")).toString("latin1")
      : data;
  };
  const letters = (font: string) => {
    const table = stream(get(font.match(/\/ToUnicode (\d+) 0 R/)?.[1]));
    const map = new Map<number, string>();
    for (const [, block] of table.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
      for (const [, glyph, text] of block.matchAll(/<(\w+)> <(\w+)>/g))
        map.set(
          Number.parseInt(glyph, 16),
          Buffer.from(text, "hex").swap16().toString("utf16le"),
        );
    for (const [, block] of table.matchAll(/beginbfrange([\s\S]*?)endbfrange/g))
      for (const [, first, last, text] of block.matchAll(
        /<(\w+)> <(\w+)> <(\w+)>/g,
      )) {
        const start = Number.parseInt(first, 16);
        for (let glyph = start; glyph <= Number.parseInt(last, 16); glyph++)
          map.set(
            glyph,
            String.fromCodePoint(Number.parseInt(text, 16) + glyph - start),
          );
      }
    return map;
  };

  const lines: string[] = [];
  for (const page of objects.values()) {
    if (!/\/Type \/Page\b(?!s)/.test(page)) continue;
    const fonts = new Map(
      [
        ...(page.match(/\/Font\s*<<([\s\S]*?)>>/)?.[1] ?? "").matchAll(
          /\/(\w+) (\d+) 0 R/g,
        ),
      ].map(([, name, id]) => [name, letters(get(id))]),
    );
    const content = stream(get(page.match(/\/Contents (\d+) 0 R/)?.[1]));
    for (const [, run] of content.matchAll(/\bBT\b([\s\S]*?)\bET\b/g)) {
      const font = fonts.get(run.match(/\/(\w+) [\d.]+ Tf/)?.[1] ?? "");
      lines.push(
        [...run.matchAll(/<(\w+)> Tj/g)]
          .flatMap(([, glyphs]) => glyphs.match(/.{4}/g) ?? [])
          .map((glyph) => font?.get(Number.parseInt(glyph, 16)) ?? "\uFFFD")
          .join(""),
      );
    }
  }
  return lines.join("\n");
}
