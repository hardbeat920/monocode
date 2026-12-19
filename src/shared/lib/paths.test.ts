import { describe, expect, it } from "vitest";
import {
  displayPath,
  isEqualOrInside,
  joinPath,
  parentPath,
  pathKey,
  prettyCwd,
  projectName,
  rebasePath,
  resolveDocumentImage,
  setHomeDir,
  slash,
  resolveWorkspaceFileReference,
  resolveWorkspacePath,
} from "./paths";

describe("workspace file references", () => {
  it.each([
    ["main.ts:12", "/repo", "/repo/main.ts", { line: 12 }],
    ["main.ts:12:3", "/repo", "/repo/main.ts", { line: 12, column: 3 }],
    ["main.ts:12#heading", "/repo", "/repo/main.ts", { line: 12 }],
    [".gitignore:2", "/repo", "/repo/.gitignore", { line: 2 }],
    ["Dockerfile:4", "/repo", "/repo/Dockerfile", { line: 4 }],
    ["src/main.ts:12:3", "/repo", "/repo/src/main.ts", { line: 12, column: 3 }],
    [
      "./docs/My%20Guide.md#L7-L9",
      "/repo",
      "/repo/docs/My Guide.md",
      { line: 7 },
    ],
    ["C:\\repo\\main.ts:4", "C:/repo", "C:/repo/main.ts", { line: 4 }],
    [
      "file:///C:/My%20Project/main.ts#L2",
      "C:/repo",
      "C:/My Project/main.ts",
      { line: 2 },
    ],
    ["file://localhost/repo/main.ts:2", "/repo", "/repo/main.ts", { line: 2 }],
    ["report%23L2.md", "/repo", "/repo/report#L2.md", undefined],
    ["docs/guide.md#installation", "/repo", "/repo/docs/guide.md", undefined],
    [
      "docs/guide.md#installation:12",
      "/repo",
      "/repo/docs/guide.md",
      undefined,
    ],
    ["report%23L2.md#installation", "/repo", "/repo/report#L2.md", undefined],
    ["progress%done.md", "/repo", "/repo/progress%done.md", undefined],
    ["Dockerfile", "/repo", "/repo/Dockerfile", undefined],
    ["src/main.ts:0", "/repo", "/repo/src/main.ts", undefined],
  ] as const)(
    "resolves %s with its source location",
    (href, cwd, path, navigation) => {
      expect(resolveWorkspaceFileReference(href, cwd)).toEqual({
        path,
        navigation,
      });
    },
  );

  it.each([
    "https://example.com/src/main.ts",
    "//example.com/main.ts",
    "/%2Fhost/share/file.md",
    "/%5Chost/share/file.md",
    "%2f%2fhost/share/file.md:12",
    "%5C%5Chost/share/file.md",
    "\\\\host\\share\\file.md",
    "javascript:../main.ts",
    "javascript:main.ts:12",
    "javascript%3A../main.ts",
    "data:text/html,file.md",
    "mailto:readme@example.com",
    "#section",
  ])("does not turn %s into a local file", (href) => {
    expect(resolveWorkspaceFileReference(href, "/repo")).toBeUndefined();
  });

  it("does not decode a literal percent sequence again in an already-resolved filesystem path", () => {
    const file = resolveWorkspaceFileReference(
      "/repo/progress%2520.md",
      "/repo",
    )!;
    expect(file.path).toBe("/repo/progress%20.md");
    expect(resolveWorkspacePath(file.path, "/repo")).toBe(file.path);
  });

  it("resolves bare file locations without decoding native filesystem names", () => {
    expect(resolveWorkspacePath("main.ts:12:3", "/repo")).toBe("/repo/main.ts");
    expect(resolveWorkspacePath("/%2Fhost/share/file.md", "/repo")).toBe(
      "/%2Fhost/share/file.md",
    );
  });

  it("keeps remote Markdown file links on their machine", () => {
    const cwd = "remote://env/home/dev/repo";
    expect(resolveWorkspaceFileReference("src/app.ts:4", cwd)).toEqual({
      path: "remote://env/home/dev/repo/src/app.ts",
      navigation: { line: 4 },
    });
    expect(resolveWorkspacePath("/home/dev/repo/src/app.ts", cwd)).toBe(
      "remote://env/home/dev/repo/src/app.ts",
    );
    expect(resolveWorkspacePath("~/notes.md", cwd)).toBe(
      "remote://env/home/dev/notes.md",
    );
    expect(resolveWorkspacePath("remote://env/home/dev/repo/src/app.ts", cwd)).toBe(
      "remote://env/home/dev/repo/src/app.ts",
    );
    expect(resolveWorkspacePath("remote://other/repo/app.ts", cwd)).toBeUndefined();
  });

  it.each([
    "file://localhost/%2Fhost/share/file.md",
    "file://localhost/%5Chost/share/file.md",
    "file:////host/share/file.md",
    "file:///%2fhost/share/file.md:12",
    "file://%5C%5Chost/share/file.md",
  ])("rejects a network file URL through either resolver: %s", (href) => {
    expect(resolveWorkspaceFileReference(href, "/repo")).toBeUndefined();
    expect(resolveWorkspacePath(href, "/repo")).toBeUndefined();
  });

  it("keeps native UNC filesystem paths separate from untrusted URLs", () => {
    expect(resolveWorkspacePath("//server/share/file.md", "C:/repo")).toBe(
      "//server/share/file.md",
    );
  });

  it("expands a leading ~/ to the home directory recognised in cwd, not a path relative to cwd", () => {
    expect(
      resolveWorkspacePath(
        "~/.codex/skills/zuse/SKILL.md",
        "/Users/dev/project",
      ),
    ).toBe("/Users/dev/.codex/skills/zuse/SKILL.md");
    expect(resolveWorkspacePath("~", "/Users/dev/project")).toBe(
      "/Users/dev",
    );
    expect(
      resolveWorkspacePath("~/skills/SKILL.md", "C:/Users/dev/project"),
    ).toBe("C:/Users/dev/skills/SKILL.md");
  });

  it("recognises a Windows home directory regardless of the Users segment's case", () => {
    // A cwd like "C:/users/dev/project" (lowercase "users") is just as valid
    // a Windows home shape as "C:/Users/dev/project" - the OS itself is not
    // case-sensitive here, so cwd-based inference should not be either.
    expect(
      resolveWorkspacePath("~/notes.md", "c:/users/dev/project"),
    ).toBe("c:/users/dev/notes.md");
  });

  it("leaves a ~/ reference unresolved when cwd has no recognisable home directory", () => {
    expect(
      resolveWorkspacePath("~/.codex/skills/zuse/SKILL.md", "/data/project"),
    ).toBeUndefined();
    expect(
      resolveWorkspacePath("~/.codex/skills/zuse/SKILL.md", undefined),
    ).toBeUndefined();
  });

  it("prefers a primed real home directory over inferring one from cwd", () => {
    setHomeDir("/opt/ci-runner-home");
    try {
      expect(
        resolveWorkspacePath("~/.codex/skills/zuse/SKILL.md", "/data/project"),
      ).toBe("/opt/ci-runner-home/.codex/skills/zuse/SKILL.md");
      // Wins even when cwd itself would resolve to a different home - it is
      // the real OS home directory, not a guess.
      expect(
        resolveWorkspacePath("~/notes.md", "/Users/dev/project"),
      ).toBe("/opt/ci-runner-home/notes.md");
    } finally {
      setHomeDir(undefined);
    }
  });

  it("falls back to cwd inference once the primed home directory is cleared", () => {
    setHomeDir("/opt/ci-runner-home");
    setHomeDir(undefined);
    expect(
      resolveWorkspacePath("~/.codex/skills/zuse/SKILL.md", "/data/project"),
    ).toBeUndefined();
  });
});

describe("slash", () => {
  it("preserves backslashes in absolute Unix filenames", () => {
    expect(slash("/tmp/a\\b.txt")).toBe("/tmp/a\\b.txt");
    expect(joinPath("/tmp", "a\\b.txt")).toBe("/tmp/a\\b.txt");
    expect(parentPath("/tmp/a\\b.txt")).toBe("/tmp");
  });
  it("normalizes Windows separators", () => {
    expect(slash("C:\\Users\\me\\code")).toBe("C:/Users/me/code");
  });
});

describe("prettyCwd", () => {
  it("collapses unix and Windows home prefixes", () => {
    expect(prettyCwd("/Users/me")).toBe("~");
    expect(prettyCwd("/Users/me/code")).toBe("~/code");
    expect(prettyCwd("C:\\Users\\me")).toBe("~");
    expect(prettyCwd("C:/Users/me/code/app")).toBe("~/code/app");
  });
});

describe("parentPath and joinPath", () => {
  it("preserves Windows filesystem roots", () => {
    expect(parentPath("//server/share")).toBe("//server/share");
    expect(rebasePath("C:/old", "C:/old", "D:/")).toBe("D:/");
  });
  it("walks Windows drive paths", () => {
    expect(parentPath("C:/Users/me/code")).toBe("C:/Users/me");
    expect(parentPath("C:/Users")).toBe("C:/");
    expect(parentPath("C:/")).toBe("C:/");
    expect(joinPath("C:/Users/me", "code/app")).toBe("C:/Users/me/code/app");
    expect(joinPath("C:/Users/me/code", "..")).toBe("C:/Users/me");
    expect(joinPath("C:/", "Users")).toBe("C:/Users");
  });
});

describe("path relations", () => {
  it("treats backslash and slash as the same path", () => {
    expect(isEqualOrInside("C:\\Users\\me\\app\\src", "C:/Users/me/app")).toBe(
      true,
    );
    expect(isEqualOrInside("C:/Users/me", "C:/")).toBe(true);
    expect(
      rebasePath("C:\\Users\\me\\app\\src\\a.ts", "C:/Users/me/app", "D:/x"),
    ).toBe("D:/x/src/a.ts");
    expect(
      displayPath("C:\\Users\\me\\app\\src\\a.ts", "C:/Users/me/app"),
    ).toBe("src/a.ts");
    expect(projectName("C:\\Users\\me\\app")).toBe("app");
  });

  it("compares Windows paths without case", () => {
    expect(isEqualOrInside("c:/USERS/me/App/src", "C:/Users/ME/app")).toBe(
      true,
    );
    expect(
      rebasePath("c:/USERS/me/App/src/a.ts", "C:/Users/ME/app", "D:/x"),
    ).toBe("D:/x/src/a.ts");
    expect(displayPath("c:/USERS/me/App/src/a.ts", "C:/Users/ME/app")).toBe(
      "src/a.ts",
    );
  });
});

describe("document images", () => {
  it.each([
    [".github/readme/hero.png", "/repo/README.md", "/repo/.github/readme/hero.png"],
    ["./shot.PNG", "/repo/README.md", "/repo/shot.PNG"],
    ["../assets/a.png", "/repo/docs/guide.md", "/repo/assets/a.png"],
    ["/img/a.png", "/repo/docs/guide.md", "/repo/img/a.png"],
    ["a.png?raw=true#top", "/repo/docs/guide.md", "/repo/docs/a.png"],
    ["My%20Shot%231.jpg", "/repo/README.md", "/repo/My Shot#1.jpg"],
    ["logo.svg", "/repo/README.md", "/repo/logo.svg"],
    ["docs/../x.webp", "/repo/README.md", "/repo/x.webp"],
  ])("resolves %s from %s inside the project", (src, document, path) => {
    expect(resolveDocumentImage(src, document, "/repo")).toEqual({
      path,
      relative: path.slice("/repo/".length),
    });
  });

  it.each([
    "../outside.png",
    "../../etc/x.png",
    "/../outside.png",
    "a%2F..%2F..%2Fb.png",
    "%2e%2e/outside.png",
    "https://img.shields.io/badge.svg",
    "http://example.com/a.png",
    "HTTPS://example.com/a.png",
    "data:image/png;base64,AAAA",
    "file:///etc/x.png",
    "javascript:alert(1)//.png",
    "//host/x.png",
    "~/x.png",
    "%7E/x.png",
    "C:/repo/x.png",
    "..\\outside.png",
    "a%5C..%5C..%5Cb.png",
    "a%00.png",
    "%E0%A4%A.png",
    "notes.md",
    "image.png.html",
    "folder",
    "",
    "   ",
  ])("refuses %j", (src) => {
    expect(resolveDocumentImage(src, "/repo/README.md", "/repo")).toBeUndefined();
  });

  it("refuses every image without a usable project root", () => {
    expect(resolveDocumentImage("a.png", "/repo/README.md", "")).toBeUndefined();
    expect(resolveDocumentImage("a.png", "/Users/me/README.md", "~")).toBeUndefined();
    expect(resolveDocumentImage("a.png", "", "/repo")).toBeUndefined();
  });

  it("refuses images beside a document outside the project", () => {
    expect(
      resolveDocumentImage("a.png", "/elsewhere/README.md", "/repo"),
    ).toBeUndefined();
    expect(
      resolveDocumentImage("a.png", "/repo-other/README.md", "/repo"),
    ).toBeUndefined();
  });

  it("resolves Windows projects without case or separator differences", () => {
    expect(
      resolveDocumentImage("../img/a.png", "C:\\Repo\\docs\\guide.md", "c:/repo"),
    ).toEqual({ path: "C:/Repo/img/a.png", relative: "img/a.png" });
    expect(
      resolveDocumentImage("/a.png", "C:\\Repo\\README.md", "C:\\Repo\\"),
    ).toEqual({ path: "C:/Repo/a.png", relative: "a.png" });
    expect(
      resolveDocumentImage("../../a.png", "C:/Repo/docs/guide.md", "C:/Repo"),
    ).toBeUndefined();
  });

  it("resolves projects on a connected machine", () => {
    expect(
      resolveDocumentImage(
        "../shot.png",
        "remote://box/home/me/repo/docs/guide.md",
        "remote://box/home/me/repo",
      ),
    ).toEqual({ path: "remote://box/home/me/repo/shot.png", relative: "shot.png" });
    expect(
      resolveDocumentImage(
        "../../shot.png",
        "remote://box/home/me/repo/docs/guide.md",
        "remote://box/home/me/repo",
      ),
    ).toBeUndefined();
  });
});

describe("Windows verbatim paths", () => {
  it("matches verbatim drive and UNC paths against standard Windows paths", () => {
    expect(pathKey("\\\\?\\C:\\Users\\me\\Repo")).toBe(
      pathKey("C:/Users/me/Repo"),
    );
    expect(pathKey("//?/C:/Users/me/Repo")).toBe(pathKey("C:/Users/me/Repo"));
    expect(pathKey("\\\\?\\UNC\\Server\\Share\\Repo")).toBe(
      pathKey("\\\\Server\\Share\\Repo"),
    );
    expect(isEqualOrInside("\\\\?\\C:\\Users\\me\\Repo\\src", "C:/Users/me/Repo")).toBe(
      true,
    );
    expect(displayPath("\\\\?\\C:\\Users\\me\\Repo\\src\\a.ts", "C:/Users/me/Repo")).toBe(
      "src/a.ts",
    );
    expect(
      rebasePath("\\\\?\\C:\\Users\\me\\Repo\\src\\a.ts", "C:/Users/me/Repo", "D:/x"),
    ).toBe("D:/x/src/a.ts");
    expect(prettyCwd("\\\\?\\C:\\Users\\me\\Repo")).toBe("~/Repo");
    expect(projectName("\\\\?\\C:\\Users\\me\\Repo")).toBe("Repo");
  });
});
