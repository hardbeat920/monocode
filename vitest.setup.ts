// happy-dom does not implement the browser dialog APIs, and Vitest 5's
// `vi.spyOn()` rejects spying on Vitest's undefined accessor wrappers for
// them. Install the standard no-op dialog stubs before tests run so tests can
// spy on real UI dialog calls and suppress native prompts.
if (typeof window !== "undefined") {
  if (typeof window.alert !== "function") {
    window.alert = () => {};
  }
  if (typeof window.confirm !== "function") {
    window.confirm = () => false;
  }
  if (typeof window.prompt !== "function") {
    window.prompt = () => null;
  }
}
