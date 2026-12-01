// Import the same module instance as the application, without test-only network
// requests for unversioned URLs contaminating the privacy assertions.
export function loadedModuleUrl(page, file) {
  return page.evaluate((file) => {
    const path = new URL(file, location.href).pathname;
    const resource = performance.getEntriesByType("resource").find((entry) => new URL(entry.name).pathname === path);
    if (!resource) throw new Error(`Application module was not loaded: ${file}`);
    return resource.name;
  }, file);
}
