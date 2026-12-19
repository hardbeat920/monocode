import { describe, expect, it } from "vitest";
import {
  findPrReferences,
  monocodePrHref,
  parseGithubWorkItemUrl,
  parseMonocodePrHref,
  remarkPrReferences,
} from "./prReferences";

describe("findPrReferences", () => {
  it("finds bare and owner/repo-qualified PR references", () => {
    const text = "See #5, (acme/mono#42), and [#7] — plus acme/mono-2.0#99.";
    expect(findPrReferences(text)).toEqual([
      { start: 4, end: 6, number: 5, raw: "#5" },
      { start: 9, end: 21, repo: "acme/mono", number: 42, raw: "acme/mono#42" },
      { start: 29, end: 31, number: 7, raw: "#7" },
      {
        start: 40,
        end: 56,
        repo: "acme/mono-2.0",
        number: 99,
        raw: "acme/mono-2.0#99",
      },
    ]);
  });

  it("ignores hex colors, URL fragments, entities, headings, zero, and trailing word chars", () => {
    const text =
      "Color #123abc, anchor https://example.com/a#5, &#39;, ##5, $#5, @#5, foo#12, #0, #05, #12px, #12345678, file.ts#L10, #abc, a/b/c#5";
    expect(findPrReferences(text)).toEqual([]);
  });

  it("does not match inside URLs", () => {
    const text = "Check https://github.com/acme/mono/pull/42#discussion_r123";
    expect(findPrReferences(text)).toEqual([]);
  });
});

describe("monocodePrHref and parseMonocodePrHref", () => {
  it("round-trips bare and qualified PR references", () => {
    const bare = monocodePrHref(undefined, 5);
    expect(bare).toBe("https://monocode-pr.invalid/5");
    expect(parseMonocodePrHref(bare)).toEqual({ number: 5 });

    const qualified = monocodePrHref("acme/mono", 42);
    expect(qualified).toBe("https://monocode-pr.invalid/acme/mono/42");
    expect(parseMonocodePrHref(qualified)).toEqual({
      repo: "acme/mono",
      number: 42,
    });
  });

  it("ignores non-monocode URLs and invalid numbers", () => {
    expect(parseMonocodePrHref("https://github.com/acme/mono/pull/5")).toBeNull();
    expect(parseMonocodePrHref("https://monocode-pr.invalid/0")).toBeNull();
    expect(parseMonocodePrHref("https://monocode-pr.invalid/abc")).toBeNull();
  });
});

describe("parseGithubWorkItemUrl", () => {
  it("parses GitHub pull request and issue URLs with subpaths", () => {
    expect(
      parseGithubWorkItemUrl("https://github.com/acme/mono/pull/42/files#diff-1"),
    ).toEqual({
      repo: "acme/mono",
      kind: "pr",
      number: 42,
    });
    expect(
      parseGithubWorkItemUrl("https://www.github.com/acme/mono/issues/17?foo=1"),
    ).toEqual({
      repo: "acme/mono",
      kind: "issue",
      number: 17,
    });
  });

  it("rejects non-work-item GitHub URLs and other hosts", () => {
    expect(parseGithubWorkItemUrl("https://github.com/acme/mono/pulls")).toBeNull();
    expect(parseGithubWorkItemUrl("https://gitlab.com/acme/mono/pull/5")).toBeNull();
    expect(parseGithubWorkItemUrl("https://github.com/acme/mono/pull/0")).toBeNull();
  });
});

describe("remarkPrReferences", () => {
  it("links PR references in text nodes while skipping code and existing links", () => {
    type MdNode = {
      type: string;
      value?: string;
      url?: string;
      children?: MdNode[];
    };
    const tree: MdNode = {
      type: "root",
      children: [
        {
          type: "paragraph",
          children: [
            { type: "text", value: "Fixes #5 and acme/mono#42 " },
            { type: "inlineCode", value: "#99" },
            { type: "text", value: " and " },
            {
              type: "link",
              url: "https://example.com",
              children: [{ type: "text", value: "see #77" }],
            },
          ],
        },
      ],
    };

    const transform = remarkPrReferences();
    transform(tree);

    const paragraph = tree.children?.[0];
    expect(paragraph?.children).toEqual([
      { type: "text", value: "Fixes " },
      {
        type: "link",
        url: "https://monocode-pr.invalid/5",
        children: [{ type: "text", value: "#5" }],
      },
      { type: "text", value: " and " },
      {
        type: "link",
        url: "https://monocode-pr.invalid/acme/mono/42",
        children: [{ type: "text", value: "acme/mono#42" }],
      },
      { type: "text", value: " " },
      { type: "inlineCode", value: "#99" },
      { type: "text", value: " and " },
      {
        type: "link",
        url: "https://example.com",
        children: [{ type: "text", value: "see #77" }],
      },
    ]);
  });
});
