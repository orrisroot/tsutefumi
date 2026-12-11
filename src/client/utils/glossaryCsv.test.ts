import { describe, expect, it } from "vitest";
import { DEFAULT_PROFILE_ID } from "../../shared/constants.ts";
import type { GlossaryEntryRecord } from "../types";
import { formatGlossaryAsCsv, parseGlossaryCsv } from "./glossaryCsv";

function makeGlossaryEntry(overrides: Partial<GlossaryEntryRecord>): GlossaryEntryRecord {
  return {
    id: "g-1",
    schema_version: 1,
    profile_id: DEFAULT_PROFILE_ID,
    source_term: "Tenant",
    source_term_normalized: "tenant",
    target_term: "組織",
    do_not_translate: false,
    case_sensitive: false,
    note: "",
    scope: { source_lang: "en", target_lang: "ja", tones: [] },
    enabled: true,
    priority: 0,
    origin: "manual",
    provenance: null,
    created_at: "2026-12-09T00:00:00.000Z",
    updated_at: "2026-12-09T00:00:00.000Z",
    ...overrides,
  };
}

describe("glossaryCsv utilities", () => {
  it("parses CSV with English headers, quoted cells, UTF-8 BOM, and DNT flags", () => {
    const csv = [
      "\uFEFFsource_term,target_term,do_not_translate,case_sensitive,note,source_lang,target_lang",
      'Tenant,組織,false,false,"Enterprise, SaaS account",en,ja',
      "TsuteFumi,,true,true,Brand name,en,ja",
      ",Missing source,false,false,,,",
      "Missing target,,false,false,,,",
    ].join("\r\n");

    const parsed = parseGlossaryCsv(csv, { profileId: "tech" });
    expect(parsed.skipped).toBe(2);
    expect(parsed.entries).toHaveLength(2);
    expect(parsed.entries[0]).toMatchObject({
      profile_id: "tech",
      source_term: "Tenant",
      target_term: "組織",
      do_not_translate: false,
      case_sensitive: false,
      note: "Enterprise, SaaS account",
      scope: { source_lang: "en", target_lang: "ja", tones: [] },
      origin: "import",
    });
    expect(parsed.entries[1]).toMatchObject({
      source_term: "TsuteFumi",
      target_term: "",
      do_not_translate: true,
      case_sensitive: true,
      note: "Brand name",
    });
  });

  it("auto-detects TSV, supports Japanese headers, and falls back to headerless 2-column tables", () => {
    const tsvJa = [
      "原文語\t訳語\t翻訳禁止\tメモ",
      "Workspace\tワークスペース\tfalse\tUI表記",
      "Kubernetes\t\tはい\t製品名",
    ].join("\n");

    const resJa = parseGlossaryCsv(tsvJa, { targetLang: "ja" });
    expect(resJa.skipped).toBe(0);
    expect(resJa.entries).toHaveLength(2);
    expect(resJa.entries[1]).toMatchObject({
      source_term: "Kubernetes",
      target_term: "",
      do_not_translate: true,
      note: "製品名",
      scope: { source_lang: null, target_lang: "ja", tones: [] },
    });

    const headerless = "API Gateway\tAPI ゲートウェイ\tInfrastructure\nZero Trust\tゼロトラスト";
    const resHeaderless = parseGlossaryCsv(headerless);
    expect(resHeaderless.entries).toHaveLength(2);
    expect(resHeaderless.entries[0]).toMatchObject({
      source_term: "API Gateway",
      target_term: "API ゲートウェイ",
      note: "Infrastructure",
    });
  });

  it("canonicalizes language codes case-insensitively and skips rows with unsupported codes", () => {
    const csv = [
      "source_term,target_term,source_lang,target_lang",
      "Tenant,組織,EN,JA",
      "Workspace,工作区,en,zh-hans",
      "Ticket,チケット,en,jp",
      "Dashboard,ダッシュボード,any,*",
    ].join("\n");

    const parsed = parseGlossaryCsv(csv, { targetLang: "ja" });
    expect(parsed.skipped).toBe(1);
    expect(parsed.invalidLanguage).toBe(1);
    expect(parsed.entries.map((e) => [e.source_term, e.scope])).toEqual([
      ["Tenant", { source_lang: "en", target_lang: "ja", tones: [] }],
      ["Workspace", { source_lang: "en", target_lang: "zh-Hans", tones: [] }],
      ["Dashboard", { source_lang: null, target_lang: null, tones: [] }],
    ]);
  });

  it("exports UTF-8 BOM CSV with spreadsheet formula injection neutralized", () => {
    const csv = formatGlossaryAsCsv([
      makeGlossaryEntry({
        source_term: "=HYPERLINK(1)",
        target_term: "+SUM(A1)",
        note: "Contains, comma",
      }),
      makeGlossaryEntry({
        id: "g-2",
        source_term: "TsuteFumi",
        target_term: "",
        do_not_translate: true,
        case_sensitive: true,
      }),
    ]);

    expect(csv.startsWith("\uFEFFsource_term,target_term,do_not_translate")).toBe(true);
    expect(csv).toContain("'=HYPERLINK(1),'+SUM(A1)");
    expect(csv).toContain('"Contains, comma"');
    expect(csv).toContain("TsuteFumi,,true,true,,en,ja");
  });

  it("reads its own export back without the formula guard quotes", () => {
    const terms = ["-v", "@user", "=SUM(A1)", " +1", "'=quoted", "''@two", "it's", "'plain"];
    const csv = formatGlossaryAsCsv(
      terms.map((term, i) =>
        makeGlossaryEntry({ id: `g-${i}`, source_term: term, target_term: term, note: term }),
      ),
    );
    const parsed = parseGlossaryCsv(csv);
    expect(parsed.entries.map((e) => [e.source_term, e.target_term, e.note])).toEqual(
      terms.map((term) => {
        // Cells are trimmed on import, so only the leading space of " +1" is lost
        const trimmed = term.trim();
        return [trimmed, trimmed, trimmed];
      }),
    );
  });
});
