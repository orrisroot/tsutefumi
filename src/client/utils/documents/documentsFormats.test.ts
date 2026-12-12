import { describe, expect, it } from "vitest";
import { decodeSegmentBatch, encodeSegmentBatch } from "./chunking";
import { parseHtmlDocument } from "./htmlDoc";
import { parseDocumentFile, translateParsedDocument } from "./index";
import { parsePoDocument } from "./poDoc";
import { parsePptxDocument } from "./pptxDoc";
import { detectDocumentFormat } from "./types";
import { parseVttDocument } from "./vttDoc";
import { parseXliffDocument } from "./xliffDoc";
import { parseXlsxDocument } from "./xlsxDoc";
import { readZipEntries, writeZipEntries } from "./zip";

function batchTranslator(expected: string[], translated: string[], seenInputs?: string[]) {
  return async ({ text }: { text: string }) => {
    seenInputs?.push(text);
    const nonce = /\[\[\[SEG_([0-9a-f]+)_0\]\]\]/.exec(text)?.[1];
    expect(nonce).toBeTruthy();
    expect(decodeSegmentBatch(text, expected.length, nonce)).toEqual(expected);
    return encodeSegmentBatch(translated, nonce);
  };
}

describe("extended document format detection", () => {
  it("detects the added formats and their aliases", () => {
    expect(detectDocumentFormat("subs.vtt")).toBe("vtt");
    expect(detectDocumentFormat("deck.PPTX")).toBe("pptx");
    expect(detectDocumentFormat("book.xlsx")).toBe("xlsx");
    expect(detectDocumentFormat("page.html")).toBe("html");
    expect(detectDocumentFormat("page.htm")).toBe("html");
    expect(detectDocumentFormat("app.po")).toBe("po");
    expect(detectDocumentFormat("app.xliff")).toBe("xliff");
    expect(detectDocumentFormat("app.xlf")).toBe("xliff");
    expect(detectDocumentFormat("data.csv")).toBeNull();
  });

  it("routes files through parseDocumentFile and lists new formats in errors", async () => {
    const vtt = new File(["WEBVTT\n\n00:00.000 --> 00:01.000\nHello\n"], "subs.vtt", {
      type: "text/vtt",
    });
    const doc = await parseDocumentFile(vtt);
    expect(doc.format).toBe("vtt");

    const unsupported = new File(["x"], "data.csv");
    await expect(parseDocumentFile(unsupported)).rejects.toThrow(/\.vtt.*\.xliff/);
  });
});

describe("WebVTT subtitle translation", () => {
  const sampleVtt = [
    "WEBVTT - Sample",
    "",
    "NOTE",
    "This comment stays.",
    "",
    "STYLE",
    "::cue { color: lime; }",
    "",
    "cue-1",
    "00:00.000 --> 00:04.000 align:start",
    "Hello, everyone.",
    "<b>Welcome</b> back.",
    "",
    "00:05.000 --> 00:08.500",
    "Second cue line.",
    "",
  ].join("\n");

  it("preserves header, NOTE/STYLE blocks, identifiers, and cue settings", async () => {
    const doc = parseVttDocument(sampleVtt, "talk.vtt", sampleVtt.length);
    expect(doc.stats.unitCount).toBe(2);

    const seenInputs: string[] = [];
    const output = await translateParsedDocument({
      doc,
      targetLang: "ja",
      translateChunk: batchTranslator(
        ["Hello, everyone.\n<b>Welcome</b> back.", "Second cue line."],
        ["皆さん、こんにちは。\n<b>おかえりなさい</b>。", "2行目の字幕。"],
        seenInputs,
      ),
    });

    expect(seenInputs.join("\n")).not.toContain("This comment stays.");
    expect(seenInputs.join("\n")).not.toContain("color: lime");
    expect(output.filename).toBe("talk.ja.vtt");
    expect(String(output.data)).toBe(
      [
        "WEBVTT - Sample",
        "",
        "NOTE",
        "This comment stays.",
        "",
        "STYLE",
        "::cue { color: lime; }",
        "",
        "cue-1",
        "00:00.000 --> 00:04.000 align:start",
        "皆さん、こんにちは。",
        "<b>おかえりなさい</b>。",
        "",
        "00:05.000 --> 00:08.500",
        "2行目の字幕。",
        "",
      ].join("\n"),
    );
  });

  it("rejects files without a WEBVTT header or cues", () => {
    expect(() => parseVttDocument("00:00.000 --> 00:01.000\nHello\n", "bad.vtt", 10)).toThrow(
      "WEBVTT",
    );
    expect(() => parseVttDocument("WEBVTT\n", "empty.vtt", 8)).toThrow("cues");
  });
});

describe("HTML document translation", () => {
  const sampleHtml = [
    "<!DOCTYPE html>",
    '<html lang="en"><head><title>Guide &amp; Tips</title>',
    "<style>.note { color: red; }</style>",
    '<script>const label = "Do not translate";</script></head>',
    "<body>",
    '<h1 title="Main title">Hello <em>beautiful</em> world</h1>',
    "<pre>preformatted   text</pre>",
    "<p>First &amp; foremost.</p>",
    '<img alt="A diagram" src="diagram.png">',
    '<p>Visit <a href="https://example.com/?a=1&b=2">our site</a> today.</p>',
    "</body></html>",
  ].join("\n");

  it("translates text nodes and selected attributes while preserving markup and raw blocks", async () => {
    const doc = parseHtmlDocument(sampleHtml, "page.html", sampleHtml.length);
    expect(doc.stats.unitCount).toBe(10);

    const seenInputs: string[] = [];
    const output = await translateParsedDocument({
      doc,
      targetLang: "ja",
      translateChunk: batchTranslator(
        [
          "Guide & Tips",
          "Main title",
          "Hello",
          "beautiful",
          "world",
          "First & foremost.",
          "A diagram",
          "Visit",
          "our site",
          "today.",
        ],
        [
          "ガイドとヒント",
          "メインのタイトル",
          "こんにちは",
          "美しい",
          "世界",
          "まず第一に & 最優先。",
          "図",
          "こちら:",
          "当サイト",
          "へどうぞ。",
        ],
        seenInputs,
      ),
    });

    const joinedInputs = seenInputs.join("\n");
    expect(joinedInputs).not.toContain("Do not translate");
    expect(joinedInputs).not.toContain("preformatted");
    expect(joinedInputs).not.toContain("color: red");

    const htmlOut = String(output.data);
    expect(output.filename).toBe("page.ja.html");
    expect(htmlOut).toContain("<title>ガイドとヒント</title>");
    expect(htmlOut).toContain('title="メインのタイトル"');
    expect(htmlOut).toContain("こんにちは <em>美しい</em> 世界");
    expect(htmlOut).toContain("<p>まず第一に &amp; 最優先。</p>");
    expect(htmlOut).toContain('alt="図"');
    expect(htmlOut).toContain('href="https://example.com/?a=1&b=2"');
    expect(htmlOut).toContain("こちら: <a");
    expect(htmlOut).toContain(">当サイト</a> へどうぞ。");
    // Raw blocks and declarations are byte-for-byte identical to the source
    expect(htmlOut).toContain('const label = "Do not translate";');
    expect(htmlOut).toContain(".note { color: red; }");
    expect(htmlOut).toContain("preformatted   text");
    expect(htmlOut).toContain("<!DOCTYPE html>");
  });

  it("rejects HTML without translatable text", () => {
    expect(() => parseHtmlDocument("<script>onlyCode();</script>", "x.html", 10)).toThrow(
      "No translatable text",
    );
  });
});

describe("PO localization file translation", () => {
  const samplePo = [
    "# Header comment",
    'msgid ""',
    'msgstr ""',
    '"Project-Id-Version: demo 1.0\\n"',
    '"Language: en\\n"',
    "",
    "#: src/app.ts:10",
    'msgctxt "button"',
    'msgid "Save"',
    'msgstr ""',
    "",
    "#: src/files.ts:3",
    'msgid "One file"',
    'msgid_plural "%d files"',
    'msgstr[0] ""',
    'msgstr[1] ""',
    "",
    "# Multiline entry",
    'msgid ""',
    '"Hello "',
    '"world"',
    'msgstr ""',
    '""',
    "",
    'msgid "Line \\"quoted\\" text"',
    'msgstr "old translation"',
    "",
    '#~ msgid "Obsolete entry"',
    '#~ msgstr ""',
    "",
  ].join("\n");

  it("translates msgid/msgid_plural into msgstr slots and preserves everything else", async () => {
    const doc = parsePoDocument(samplePo, "app.po", samplePo.length);
    expect(doc.stats.unitCount).toBe(5);

    const seenInputs: string[] = [];
    const output = await translateParsedDocument({
      doc,
      targetLang: "ja",
      translateChunk: batchTranslator(
        ["Save", "One file", "%d files", "Hello world", 'Line "quoted" text'],
        ["保存", "ファイル1件", "ファイル%d件", "こんにちは世界", '引用 "text" テキスト'],
        seenInputs,
      ),
    });

    const joinedInputs = seenInputs.join("\n");
    expect(joinedInputs).not.toContain("Project-Id-Version");
    expect(joinedInputs).not.toContain("Obsolete entry");

    const poOut = String(output.data);
    expect(output.filename).toBe("app.ja.po");
    // Header, comments, context, and obsolete entries are verbatim
    expect(poOut).toContain('"Project-Id-Version: demo 1.0\\n"');
    expect(poOut).toContain("#: src/app.ts:10");
    expect(poOut).toContain('msgctxt "button"');
    expect(poOut).toContain('#~ msgid "Obsolete entry"');
    // Translations land in msgstr slots with PO escaping applied
    expect(poOut).toContain('msgstr "保存"');
    expect(poOut).toContain('msgstr[0] "ファイル1件"');
    expect(poOut).toContain('msgstr[1] "ファイル%d件"');
    expect(poOut).toContain('msgstr "こんにちは世界"');
    expect(poOut).toContain('msgstr "引用 \\"text\\" テキスト"');
  });

  it("rejects a PO file with only a header entry", () => {
    expect(() => parsePoDocument('msgid ""\nmsgstr ""\n"Language: en\\n"\n', "h.po", 10)).toThrow(
      "No translatable entries",
    );
  });
});

describe("PPTX presentation translation", () => {
  it("translates slides and notes while preserving shapes, layouts, and ZIP structure", async () => {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const slideXml = (body: string) =>
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:sp><p:txBody>${body}</p:txBody></p:sp></p:cSld></p:sld>`;
    const slide1 = slideXml(
      '<a:p><a:pPr lvl="0"/><a:r><a:rPr lang="en-US"/><a:t>Project </a:t></a:r><a:r><a:t>Plan</a:t></a:r></a:p><a:p><a:r><a:t>Agenda items</a:t></a:r></a:p>',
    );
    const slide2 = slideXml("<a:p><a:r><a:t>Thank you</a:t></a:r></a:p>");
    const notes1 = slideXml("<a:p><a:r><a:t>Speaker notes here</a:t></a:r></a:p>");
    const layout = slideXml("<a:p><a:r><a:t>Layout placeholder</a:t></a:r></a:p>");

    const inputZip = await writeZipEntries([
      { name: "[Content_Types].xml", data: encoder.encode("<Types/>"), compressionMethod: 8 },
      { name: "ppt/slides/slide1.xml", data: encoder.encode(slide1), compressionMethod: 8 },
      { name: "ppt/slides/slide2.xml", data: encoder.encode(slide2), compressionMethod: 8 },
      {
        name: "ppt/notesSlides/notesSlide1.xml",
        data: encoder.encode(notes1),
        compressionMethod: 8,
      },
      {
        name: "ppt/slideLayouts/slideLayout1.xml",
        data: encoder.encode(layout),
        compressionMethod: 8,
      },
    ]);

    const doc = await parsePptxDocument(inputZip, "deck.pptx");
    expect(doc.stats.unitCount).toBe(4);
    expect(doc.sourcePreview).toContain("<!-- Slide 1 -->");
    expect(doc.sourcePreview).toContain("<!-- Slide 2 -->");
    expect(doc.sourcePreview).toContain("<!-- Slide 1 notes -->");

    const output = await translateParsedDocument({
      doc,
      targetLang: "ja",
      translateChunk: batchTranslator(
        ["Project Plan", "Agenda items", "Thank you", "Speaker notes here"],
        ["プロジェクト計画", "議題", "ありがとうございました", "発表者ノート"],
      ),
    });

    expect(output.filename).toBe("deck.ja.pptx");
    const rebuilt = await readZipEntries(output.data as Uint8Array);
    const rebuiltSlide1 = decoder.decode(
      rebuilt.find((e) => e.name === "ppt/slides/slide1.xml")?.data,
    );
    const rebuiltNotes = decoder.decode(
      rebuilt.find((e) => e.name === "ppt/notesSlides/notesSlide1.xml")?.data,
    );
    const rebuiltLayout = decoder.decode(
      rebuilt.find((e) => e.name === "ppt/slideLayouts/slideLayout1.xml")?.data,
    );
    expect(rebuiltSlide1).toContain('<a:pPr lvl="0"/>');
    expect(rebuiltSlide1).toContain('lang="en-US"');
    expect(rebuiltSlide1).toContain("プロジェクト計画");
    expect(rebuiltSlide1).toContain("<a:t></a:t>");
    expect(rebuiltSlide1).toContain("議題");
    expect(rebuiltNotes).toContain("発表者ノート");
    expect(rebuiltLayout).toContain("Layout placeholder");
  });
});

describe("XLSX spreadsheet translation", () => {
  it("translates shared and inline strings while preserving numbers, formulas, and phonetic runs", async () => {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const sharedStrings = `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="3" uniqueCount="3"><si><t>Hello</t></si><si><r><rPr><b/></rPr><t>Bold </t></r><r><t>text</t></r><rPh sbId="0"><t>phonetic</t></rPh></si><si><t xml:space="preserve">  Spaced  </t></si></sst>`;
    const sheet1 = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>Inline note</t></is></c><c r="C1"><v>42</v></c><c r="D1"><f>SUM(C1:C1)</f><v>42</v></c></row></sheetData></worksheet>`;
    const sheet2 = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Second sheet note</t></is></c></row></sheetData></worksheet>`;

    const inputZip = await writeZipEntries([
      { name: "[Content_Types].xml", data: encoder.encode("<Types/>"), compressionMethod: 8 },
      { name: "xl/sharedStrings.xml", data: encoder.encode(sharedStrings), compressionMethod: 8 },
      { name: "xl/worksheets/sheet1.xml", data: encoder.encode(sheet1), compressionMethod: 8 },
      { name: "xl/worksheets/sheet2.xml", data: encoder.encode(sheet2), compressionMethod: 8 },
    ]);

    const doc = await parseXlsxDocument(inputZip, "book.xlsx");
    expect(doc.stats.unitCount).toBe(5);

    const seenInputs: string[] = [];
    const output = await translateParsedDocument({
      doc,
      targetLang: "ja",
      translateChunk: batchTranslator(
        ["Hello", "Bold text", "Spaced", "Inline note", "Second sheet note"],
        ["こんにちは", "太字テキスト", "間隔あり", "インラインメモ", "2枚目のメモ"],
        seenInputs,
      ),
    });

    expect(seenInputs.join("\n")).not.toContain("phonetic");
    expect(output.filename).toBe("book.ja.xlsx");

    const rebuilt = await readZipEntries(output.data as Uint8Array);
    const rebuiltShared = decoder.decode(
      rebuilt.find((e) => e.name === "xl/sharedStrings.xml")?.data,
    );
    const rebuiltSheet1 = decoder.decode(
      rebuilt.find((e) => e.name === "xl/worksheets/sheet1.xml")?.data,
    );
    const rebuiltSheet2 = decoder.decode(
      rebuilt.find((e) => e.name === "xl/worksheets/sheet2.xml")?.data,
    );
    expect(rebuiltShared).toContain("こんにちは");
    expect(rebuiltShared).toContain("<rPr><b/></rPr>");
    expect(rebuiltShared).toContain("太字テキスト");
    expect(rebuiltShared).toContain("<t>phonetic</t>");
    expect(rebuiltShared).toContain("間隔あり");
    expect(rebuiltSheet1).toContain("インラインメモ");
    expect(rebuiltSheet1).toContain("<v>42</v>");
    expect(rebuiltSheet1).toContain("<f>SUM(C1:C1)</f>");
    expect(rebuiltSheet2).toContain("2枚目のメモ");
  });
});

describe("XLIFF localization file translation", () => {
  const sampleXliff12 = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2" source-language="en" target-language="de">',
    '<file source-language="en" target-language="de" datatype="plaintext" original="ui">',
    "<body>",
    '<trans-unit id="1"><source>Hello <g id="1">beautiful</g> world</source><target/></trans-unit>',
    '<trans-unit id="2"><source>English only plain &amp; simple</source><target>old</target></trans-unit>',
    '<trans-unit id="3"><source>Click <x id="1" ctype="bpt"/> now</source></trans-unit>',
    '<trans-unit id="4"><alt-trans><source>Alt text should stay</source><target>Alt</target></alt-trans><source>Main four</source></trans-unit>',
    "</body></file></xliff>",
  ].join("\n");

  it("fills targets in XLIFF 1.2, preserving inline markup tokens and alt-trans copies", async () => {
    const doc = parseXliffDocument(sampleXliff12, "app.xliff", sampleXliff12.length);
    expect(doc.stats.unitCount).toBe(4);

    const seenInputs: string[] = [];
    const output = await translateParsedDocument({
      doc,
      targetLang: "ja",
      translateChunk: batchTranslator(
        [
          "Hello [[PH1]]beautiful[[PH2]] world",
          "English only plain & simple",
          "Click [[PH1]] now",
          "Main four",
        ],
        [
          "Hallo [[PH1]]schöne[[PH2]] Welt",
          "Nur Englisch & einfach",
          "Klicken [[PH1]] jetzt",
          "Haupt vier",
        ],
        seenInputs,
      ),
    });

    expect(seenInputs.join("\n")).not.toContain("Alt text should stay");

    const xliffOut = String(output.data);
    expect(output.filename).toBe("app.ja.xliff");
    expect(xliffOut.match(/target-language="ja"/g)).toHaveLength(2);
    expect(xliffOut).toContain('<target>Hallo <g id="1">schöne</g> Welt</target>');
    expect(xliffOut).toContain("<target>Nur Englisch &amp; einfach</target>");
    expect(xliffOut).toContain('<target>Klicken <x id="1" ctype="bpt"/> jetzt</target>');
    expect(xliffOut).toContain("<target>Haupt vier</target>");
    expect(xliffOut).toContain("<source>Alt text should stay</source><target>Alt</target>");
    expect(output.previewText).not.toContain("[[PH");
  });

  it("keeps the original source markup when a placeholder token is dropped", async () => {
    const sample =
      '<xliff version="1.2"><file><body><trans-unit id="1"><source>Hello <ph id="1">{0}</ph></source></trans-unit></body></file></xliff>';
    const doc = parseXliffDocument(sample, "app.xlf", sample.length);
    const output = await translateParsedDocument({
      doc,
      targetLang: "ja",
      // A single-segment chunk is translated without batch markers
      translateChunk: async ({ text }) => {
        expect(text).toBe("Hello [[PH1]]{0}[[PH2]]");
        return "Hallo [[PH1]]Welt";
      },
    });
    expect(String(output.data)).toContain('<target>Hello <ph id="1">{0}</ph></target>');
    expect(output.filename).toBe("app.ja.xlf");
  });

  it("skips <seg-source> mirrors in XLIFF 2.0 and updates trgLang", async () => {
    const sample = [
      '<xliff version="2.0" xmlns="urn:oasis:names:tc:xliff:document:2.0" srcLang="en" trgLang="de">',
      '<file id="f1"><unit id="1"><segment id="1"><source>Segment one</source><target>old</target></segment><seg-source><mrk id="1"><source>Segment one copy</source></mrk></seg-source></unit></file>',
      "</xliff>",
    ].join("\n");
    const doc = parseXliffDocument(sample, "app.xliff", sample.length);
    expect(doc.stats.unitCount).toBe(1);

    const output = await translateParsedDocument({
      doc,
      targetLang: "ja",
      translateChunk: async ({ text }) => {
        expect(text).toBe("Segment one");
        return "セグメント1";
      },
    });

    const xliffOut = String(output.data);
    expect(xliffOut).toContain('trgLang="ja"');
    expect(xliffOut).toContain("<target>セグメント1</target>");
    expect(xliffOut).toContain("<source>Segment one copy</source>");
  });

  it("finds an existing <target> separated by a comment and processing instruction", async () => {
    const sample =
      '<xliff version="1.2"><file><body><trans-unit id="1"><source>Hello</source><!-- note --><?pi data?><target>old</target></trans-unit></body></file></xliff>';
    const doc = parseXliffDocument(sample, "app.xliff", sample.length);
    const output = await translateParsedDocument({
      doc,
      targetLang: "ja",
      translateChunk: async ({ text }) => {
        expect(text).toBe("Hello");
        return "Hallo";
      },
    });

    const xliffOut = String(output.data);
    expect(xliffOut).toContain("<!-- note --><?pi data?><target>Hallo</target>");
    expect(xliffOut.match(/<target>/g)).toHaveLength(1);
    expect(xliffOut).not.toContain("old");
  });
});
