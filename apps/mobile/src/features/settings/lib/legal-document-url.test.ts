import { describe, expect, it } from "vite-plus/test";

import { isLegalDocumentUrl, LEGAL_URL } from "./legal-document-url";

describe("isLegalDocumentUrl", () => {
  it.each(["https://example.com/legal", "https://t3.codes/legal"])(
    "rejects a URL outside the legal-document allowlist: %s",
    (url) => {
      expect(isLegalDocumentUrl(url)).toBe(false);
    },
  );

  it("allows the Korus legal document URL", () => {
    expect(isLegalDocumentUrl(LEGAL_URL)).toBe(true);
    expect(LEGAL_URL).not.toContain("t3.codes");
  });
});
