import { emptyState, validateState, createInitiative, createLink, setArchived, mergeBackup, toBackup } from "./core.mjs?v=dc10762c9bb2";
import { DEFAULT_DESIGN } from "./studio.mjs?v=9dc9b02e86b0";

export const DATABASE_NAME = "learn-campaign-links";

function openDatabase(name) {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(new Error("Browser storage is unavailable. Enable site storage or use a supported browser."));
      return;
    }
    const request = indexedDB.open(name, 1);
    let blocked = false;
    request.onupgradeneeded = () => request.result.createObjectStore("library");
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error("Storage upgrade is blocked. Close other tabs of this site, then reload."));
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      if (blocked) db.close();
      else resolve(db);
    };
  });
}

export class Store {
  constructor(name = DATABASE_NAME) {
    this.name = name;
  }

  async transact(mutate) {
    let db;
    try {
      db = await openDatabase(this.name);
      return await new Promise((resolve, reject) => {
        // Read, validate, and write in one transaction so tabs cannot overwrite stale snapshots.
        const transaction = db.transaction("library", mutate ? "readwrite" : "readonly");
        const objectStore = transaction.objectStore("library");
        const request = objectStore.get("state");
        let result;
        let failure;
        transaction.oncomplete = () => resolve(result);
        transaction.onabort = () => reject(failure || transaction.error || new Error("Storage transaction was interrupted."));
        transaction.onerror = () => { failure ||= transaction.error; };
        request.onsuccess = () => {
          try {
            const state = request.result === undefined ? emptyState() : validateState(request.result);
            if (mutate) {
              result = mutate(state);
              state.updatedAt = new Date().toISOString();
              const validated = validateState(state);
              toBackup(validated);
              objectStore.put(validated, "state");
            } else result = state;
          } catch (error) {
            failure = error;
            transaction.abort();
          }
        };
      });
    } catch (error) {
      throw new Error(`${mutate ? "Could not save" : "Could not read"} your browser library: ${error.message} No existing data was overwritten. If storage is full or blocked, allow site storage or free space, then retry. Keep JSON backups.`);
    } finally {
      db?.close();
    }
  }

  read() { return this.transact(); }
  createInitiative(input) { return this.transact((state) => createInitiative(state, input)); }
  createLink(input) { return this.transact((state) => createLink(state, input)); }
  setArchived(input) { return this.transact((state) => setArchived(state, input)); }
  updateLink(id, changes) {
    return this.transact((state) => {
      const link = state.links.find((item) => item.id === id);
      if (!link) throw new Error("Link no longer exists. Refresh and retry.");
      for (const key of ["title", "notes", "design"]) if (changes[key] !== undefined) link[key] = changes[key];
      return link;
    });
  }
  saveDesign(id, design) {
    return this.transact((state) => {
      const link = state.links.find((item) => item.id === id);
      if (!link) throw new Error("Link no longer exists. Refresh and retry.");
      if (JSON.stringify(link.design ?? DEFAULT_DESIGN) !== JSON.stringify(design)) link.design = design;
      state.settings.design = design;
      return link;
    });
  }
  deleteLink(id) {
    return this.transact((state) => { state.links = state.links.filter((item) => item.id !== id); });
  }
  clearLinks() { return this.transact((state) => { state.links = []; }); }
  updateInitiative(id, input) {
    return this.transact((state) => {
      const item = state.initiatives.find((entry) => entry.id === id);
      if (!item) throw new Error("Initiative no longer exists.");
      item.name = input.name; item.notes = input.notes;
    });
  }
  deleteInitiative(id) {
    return this.transact((state) => {
      if (state.links.some((link) => link.initiativeId === id)) throw new Error("This initiative has saved links, including archived links. Delete those records first; campaign keys and shared URLs are not changed.");
      state.initiatives = state.initiatives.filter((item) => item.id !== id);
    });
  }
  settings(changes) { return this.transact((state) => { Object.assign(state.settings, changes); }); }
  addAsset(field, item) {
    return this.transact((state) => {
      if (!["images", "presets"].includes(field)) throw new Error("Invalid asset collection.");
      state[field].push(item);
      if (field === "presets") state.settings.design = item.design;
    });
  }
  deleteAsset(field, id) {
    return this.transact((state) => {
      if (!["images", "presets"].includes(field)) throw new Error("Invalid asset collection.");
      state[field] = state[field].filter((item) => item.id !== id);
    });
  }
  importBackup(input) {
    const incoming = validateState(input);
    return this.transact((state) => mergeBackup(state, incoming));
  }
}
