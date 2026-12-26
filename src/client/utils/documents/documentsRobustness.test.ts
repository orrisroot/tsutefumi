import { describe, expect, it } from "vitest";
import { splitTextIntoChunks } from "./chunking";
import { applyTranslatedParagraphsToXml, extractDocxParagraphs } from "./docxDoc";
import { extractHtmlTextUnits } from "./htmlDoc";
import { parsePoDocument } from "./poDoc";
import { applyTranslatedPptxParagraphs, extractPptxParagraphs } from "./pptxDoc";
import { parseSrtCues, parseSrtDocument } from "./srtDoc";
import { parseVttDocument, parseWebVttBlocks } from "./vttDoc";
import { extractXliffSourceUnits, parseXliffDocument } from "./xliffDoc";
import { applyTranslatedXlsxUnits, extractXlsxTextUnits } from "./xlsxDoc";

const translated = <T extends { runs: readonly unknown[] }>(units: readonly T[]) =>
  units.map((unit) => ({ runs: unit.runs as T["runs"], translatedText: "T" }));

describe("empty self-closing text runs", () => {
  it("are left alone, with the markup after them", () => {
    const docx = '<w:p><w:r><w:t xml:space="preserve"/></w:r><w:r><w:b/><w:t>Hi</w:t></w:r></w:p>';
    expect(applyTranslatedParagraphsToXml(docx, translated(extractDocxParagraphs(docx, "x")))).toBe(
      docx.replace("<w:t>Hi", '<w:t xml:space="preserve">T'),
    );

    const pptx = docx.replaceAll("w:", "a:");
    expect(applyTranslatedPptxParagraphs(pptx, translated(extractPptxParagraphs(pptx, "x")))).toBe(
      pptx.replace("<a:t>Hi", '<a:t xml:space="preserve">T'),
    );

    const xlsx = '<sst><si><r><t xml:space="preserve"/></r><r><rPr/><t>Hi</t></r></si></sst>';
    expect(applyTranslatedXlsxUnits(xlsx, translated(extractXlsxTextUnits(xlsx, "x", "si")))).toBe(
      xlsx.replace("<t>Hi", '<t xml:space="preserve">T'),
    );
  });
});

describe("large and malformed documents", () => {
  // Each took 10 seconds or more when the work grew with the square of the size
  const COUNT = 40_000;
  const LIMIT_MS = 5_000;

  it("replaces many paragraphs without copying the document for each", {
    timeout: LIMIT_MS,
  }, () => {
    const xml = "<w:p><w:r><w:t>Hello world text</w:t></w:r></w:p>".repeat(COUNT);
    const result = applyTranslatedParagraphsToXml(xml, translated(extractDocxParagraphs(xml, "x")));
    expect(result.split(">T</w:t>")).toHaveLength(COUNT + 1);
  });

  it("scans unclosed tags once", { timeout: LIMIT_MS }, () => {
    extractDocxParagraphs(`<w:p>${"<w:pStyle ".repeat(COUNT)}><w:t>a</w:t></w:p>`, "x");
    expect(extractXlsxTextUnits("<si><t></si>".repeat(COUNT), "x", "si")).toEqual([]);
    expect(extractXlsxTextUnits("<si><rPh ></si>".repeat(COUNT), "x", "si")).toEqual([]);
    expect(extractXliffSourceUnits(`<a b="${"<a ".repeat(COUNT)}`).units).toEqual([]);
    expect(extractXliffSourceUnits("<source>a</source><target>".repeat(COUNT)).units).toHaveLength(
      COUNT,
    );
  });
});

describe("document text edge cases", () => {
  it("finds HTML text after letters that grow when lowercased", () => {
    const html = `<p>${"İ".repeat(20)}</p><SCRIPT>var a = 1;</SCRIPT><p>after</p>`;
    expect(extractHtmlTextUnits(html).units.map((unit) => unit.text)).toEqual([
      "İ".repeat(20),
      "after",
    ]);
  });

  it("reuses or adds the XLIFF target after <seg-source>", async () => {
    const xliff = (target: string) =>
      `<xliff><trans-unit><source>Hi</source><seg-source><mrk>Hi</mrk></seg-source>${target}</trans-unit></xliff>`;
    for (const target of ["<target>old</target>", "<target></target>", "<target/>", ""]) {
      const doc = parseXliffDocument(xliff(target), "a.xlf", 1);
      expect((await doc.rebuild([["T"]], "ja")).data).toBe(xliff("<target>T</target>"));
    }
  });

  it("reads a PO escape past the last Unicode code point", () => {
    const po = (sequence: string) => `msgid "a${sequence}"\nmsgstr ""\n`;
    expect(parsePoDocument(po("\\UFFFFFFFF"), "a.po", 1).sourcePreview).toBe("aUFFFFFFFF");
    expect(parsePoDocument(po("\\U0001F600"), "a.po", 1).sourcePreview).toBe("a😀");
  });

  it("keeps a subtitle translation with blank lines or arrows in its cue", async () => {
    const srt = parseSrtDocument("1\n00:00:01,000 --> 00:00:02,000\nHi", "a.srt", 1);
    const srtOut = (await srt.rebuild([["a\n\n \nb"]], "ja")).data as string;
    expect(parseSrtCues(srtOut).map((cue) => cue.text)).toEqual(["a\nb"]);

    const vtt = parseVttDocument("WEBVTT\n\n00:01.000 --> 00:02.000\nHi", "a.vtt", 1);
    const vttOut = (await vtt.rebuild([["a\n\nb --> c"]], "ja")).data as string;
    expect(parseWebVttBlocks(vttOut)[1]).toMatchObject({ cue: { text: "a\nb --&gt; c" } });
  });

  it("never splits an emoji between chunks", () => {
    const text = `${"x".repeat(9)}😀${"y".repeat(9)}`;
    const chunks = splitTextIntoChunks(text, 10);
    expect(chunks.join("")).toBe(text);
    expect(chunks.every((chunk) => !/\p{Surrogate}/u.test(chunk))).toBe(true);
  });
});
