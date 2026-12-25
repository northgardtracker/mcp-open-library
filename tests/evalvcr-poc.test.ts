import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import axios from "axios";
import { CassetteDriftError, CassetteMissError, createVCRFetch, VCREngine } from "evalvcr";
import { afterEach, describe, expect, it } from "vitest";

import { getBookByTitleTool } from "../src/tools/get-book-by-title/index.js";
import { API_BASE_URL, OpenLibraryClients } from "../src/utils/http.js";

const CASSETTE_DIR = path.resolve(process.cwd(), "cassettes");
const CASSETTE_NAME = "open-library-book-search";

describe("evalvcr offline HTTP cassette replay PoC", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("replays recorded Open Library search responses completely offline through getBookByTitleTool", async () => {
    const engine = new VCREngine({
      name: CASSETTE_NAME,
      cassetteDir: CASSETTE_DIR,
      mode: "replay",
    });
    const deadFetch: typeof fetch = async () => {
      throw new Error("Network disabled during offline replay");
    };
    globalThis.fetch = createVCRFetch(engine, deadFetch);

    const clients: OpenLibraryClients = {
      api: axios.create({
        baseURL: API_BASE_URL,
        adapter: "fetch",
      }),
      covers: axios.create({
        baseURL: "https://covers.openlibrary.org",
        adapter: "fetch",
      }),
    };

    const result = await getBookByTitleTool.handler(
      { title: "Dune", page: 1, limit: 2 },
      clients,
    );
    await engine.close();

    expect(result.isError).toBeFalsy();
    const text = result.content.map((c) => ("text" in c ? c.text : "")).join("\n");
    expect(text).toContain("Dune");
    expect(text).toContain("Frank Herbert");
  });

  it("redacts sensitive Authorization headers before persisting recorded cassettes", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "evalvcr-openlib-"));
    try {
      const mockUpstream: typeof fetch = async () =>
        new Response(JSON.stringify({ numFound: 1, docs: [{ title: "Dune" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });

      const recEngine = new VCREngine({
        name: "redact-check",
        cassetteDir: tmpDir,
        mode: "record",
      });
      const recFetch = createVCRFetch(recEngine, mockUpstream);
      await recFetch("https://openlibrary.org/search.json?title=Dune", {
        headers: { Authorization: "Bearer super-secret-token-123" },
      });
      await recEngine.close();

      const cassette = recEngine.getCassette();
      expect(cassette.interactions.length).toBe(1);
      const rawJson = JSON.stringify(cassette);
      expect(rawJson).not.toContain("super-secret-token-123");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("fails fast with CassetteMissError or CassetteDriftError when a query drifts in strict replay mode", async () => {
    const engine = new VCREngine({
      name: CASSETTE_NAME,
      cassetteDir: CASSETTE_DIR,
      mode: "replay",
    });
    const deadFetch: typeof fetch = async () => {
      throw new Error("Network disabled during offline replay");
    };
    const vcrFetch = createVCRFetch(engine, deadFetch);

    await expect(
      vcrFetch("https://openlibrary.org/search.json?title=NonExistentDriftQuery"),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof CassetteMissError || err instanceof CassetteDriftError,
    );
  });
});
