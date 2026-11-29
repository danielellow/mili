// mili: loading the exported data and finding things in it.
//
// The export (export/export_site_data.py) writes these files into site/data/:
//   index.json         every release and mix (light version)
//   objects/<xx>.json  the full release pages, grouped by the first two
//                      characters of the mili ID
//   library.json       Daniel's library: items and collages
//   platforms.json     the platforms and their order
//   labels.json        the labels, in Daniel's order, with their pictures
//   supabase.json      where the live database is (address + publishable key)
//   meta.json          counts and where the data comes from

const cache = new Map();          // objects/<xx>.json files already loaded

export const data = {
  index: [],                      // every object, from index.json
  byId: new Map(),                // mili ID -> object
  byArtist: new Map(),            // MusicBrainz artist ID -> objects
  byLabel: new Map(),             // label name -> objects
  labels: [],                     // label names, A to Z
  labelInfo: [],                  // the labels with pictures, from labels.json
  supabase: null,                 // {url, key} for live search, from supabase.json
  library: { items: [], collages: [] },   // the library you see (applyLibraryChanges)
  inLibrary: new Map(),           // mili ID -> library item (added_on, status, collages)
  libraryFile: [],                // the items in library.json, as exported
  added: new Map(),               // mili ID -> full object, for what was added from outside (loadAdded)
  platforms: [],
  meta: {},
};

async function getJson(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`Could not load ${path} (${response.status})`);
  return response.json();
}

// Make text comparable: lowercase, no accents, punctuation as spaces.
// "Björk – Homogenic!" -> "bjork homogenic"
export function normalize(text) {
  return (text || "")
    .normalize("NFD").replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export async function loadAll() {
  const [index, library, platforms, meta, labelInfo, supabase] = await Promise.all([
    getJson("data/index.json"),
    getJson("data/library.json").catch(() => ({ items: [], collages: [] })),
    getJson("data/platforms.json"),
    getJson("data/meta.json"),
    getJson("data/labels.json").catch(() => []),
    getJson("data/supabase.json").catch(() => null),
  ]);

  data.index = index;
  data.library = library;
  data.platforms = platforms;
  data.meta = meta;
  data.labelInfo = labelInfo || [];
  data.supabase = supabase && supabase.url && supabase.key ? supabase : null;

  for (const obj of index) indexObject(obj);
  data.labels = [...data.byLabel.keys()].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));

  data.libraryFile = library.items.slice();
  applyLibraryChanges();
}

// Put one object in the lookups: by ID, by artist, by label, and what search
// looks through, made comparable once, up front
function indexObject(obj) {
  data.byId.set(obj.id, obj);
  obj._search = normalize(`${obj.title} ${obj.artist || ""} ${(obj.labels || []).join(" ")}`);
  obj._title = normalize(obj.title);
  obj._artist = normalize(obj.artist);
  for (const artistId of obj.artist_ids || []) {
    if (!data.byArtist.has(artistId)) data.byArtist.set(artistId, []);
    data.byArtist.get(artistId).push(obj);
  }
  for (const label of obj.labels || []) {
    if (!data.byLabel.has(label)) data.byLabel.set(label, []);
    data.byLabel.get(label).push(obj);
  }
}

// The library you see: the library file (your library, from the pipeline),
// with what's been queued, collected or taken out on the site on top
// (account.js keeps those changes, per account, in Supabase).
// changes: mili ID -> { status: "queue" | "collection" | "removed", changed_at }
// Newest first, as in the file; something added on the site counts as added that day.
export function applyLibraryChanges(changes = new Map()) {
  const items = new Map();
  const inFile = new Map(data.libraryFile.map((i) => [i.id, i]));
  // what was changed most recently first, so it leads among items added the same day
  const changed = [...changes].sort((a, b) => (b[1].changed_at || "").localeCompare(a[1].changed_at || ""));
  for (const [id, change] of changed) {
    if (!data.byId.has(id) || change.status === "removed") continue;
    const before = inFile.get(id);
    items.set(id, {
      collages: [], ...before, id, status: change.status,
      added_on: before?.added_on || (change.changed_at || new Date().toISOString()).slice(0, 10),
    });
  }
  for (const item of data.libraryFile) {
    if (!data.byId.has(item.id) || items.has(item.id) || changes.get(item.id)?.status === "removed") continue;
    items.set(item.id, item);
  }
  data.library.items = [...items.values()]
    .sort((a, b) => (b.added_on || "").localeCompare(a.added_on || ""));   // (a stable sort: ties keep their order)
  data.inLibrary.clear();
  for (const item of data.library.items) data.inLibrary.set(item.id, item);
}

// The full version of one object (listen links, buy menu, versions).
// Each objects/<xx>.json file is loaded once and then kept.
export async function getObject(id) {
  if (data.added.has(id)) return data.added.get(id);
  const prefix = id.slice(0, 2);
  if (!cache.has(prefix)) cache.set(prefix, getJson(`data/objects/${prefix}.json`));
  const chunk = await cache.get(prefix);
  return chunk[id];
}

// Search titles, artists and labels. Every word typed has to appear somewhere.
// Best first: library items, then titles or artists that start with what was
// typed, then the rest; newer before older.
export function search(query, limit = 60) {
  const words = normalize(query).split(" ").filter(Boolean);
  if (!words.length) return { total: 0, results: [] };
  const q = words.join(" ");
  const hits = [];
  for (const obj of data.index) {
    if (!words.every((w) => obj._search.includes(w))) continue;
    let score = 0;
    if (data.inLibrary.has(obj.id)) score += 4;
    if (obj._title === q || obj._artist === q) score += 3;
    if (obj._title.startsWith(q) || obj._artist.startsWith(q)) score += 2;
    hits.push({ obj, score });
  }
  hits.sort((a, b) => b.score - a.score || (b.obj.year || 0) - (a.obj.year || 0));
  return { total: hits.length, results: hits.slice(0, limit).map((h) => h.obj) };
}

// Live search: asks the search_objects function in Supabase (see
// supabase/schema.sql), which also finds near-misses like typos.
// If Supabase isn't set up, or doesn't answer within 4 seconds, it searches
// in the browser instead, like search() above.
// After a failed try it searches in the browser for a minute before trying
// Supabase again, so a paused or unreachable database doesn't slow every search.
// Returns { total, results, source: "supabase" | "browser", close, ms, why }.
let liveResumesAt = 0;
let liveTrouble = "";

export async function searchLive(query, limit = 60) {
  if (!normalize(query)) return { total: 0, results: [], source: "browser" };
  if (!data.supabase) return { ...search(query, limit), source: "browser" };
  if (Date.now() < liveResumesAt) return { ...search(query, limit), source: "browser", why: liveTrouble };

  const { url, key } = data.supabase;
  const headers = { apikey: key, "Content-Type": "application/json" };
  // the older kind of key (a long "eyJ…" token) also has to be sent as Authorization
  if (!key.startsWith("sb_publishable_")) headers.Authorization = `Bearer ${key}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  const started = performance.now();
  try {
    const response = await fetch(`${url}/rest/v1/rpc/search_objects`, {
      method: "POST",
      headers,
      body: JSON.stringify({ query, max_results: limit }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`Supabase answered ${response.status}`);
    const rows = await response.json();
    // what was added from outside isn't in Supabase's search yet: it's
    // searched here, and comes first
    const ids = new Set(rows.map((row) => row.id));
    const added = searchAdded(query).filter((o) => !ids.has(o.id));
    return {
      total: (rows.length ? Number(rows[0].total) : 0) + added.length,
      // use the object the site already knows when it can, so covers and
      // library marks work the same; otherwise the row from Supabase itself
      results: [...added, ...rows.map((row) => data.byId.get(row.id) || row)].slice(0, limit),
      close: rows.some((row) => row.close_match),
      source: "supabase",
      ms: Math.round(performance.now() - started),
    };
  } catch (error) {
    const why = error.name === "AbortError" ? "Supabase didn't answer"
      : error instanceof TypeError ? "couldn't reach Supabase" : error.message;
    console.warn(`Live search: ${why} (${error.message}). Searching in the browser for a minute.`);
    liveResumesAt = Date.now() + 60_000;
    liveTrouble = why;
    return { ...search(query, limit), source: "browser", why };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Added from outside: releases and mixes someone brought into mili from the
// outside search or a pasted link ("add to mili", outside.js). They're kept in
// Supabase (added_objects, in supabase/user_data.sql) and join the catalogue
// here, so their pages, the library, collages and notes work as for the rest.
// ---------------------------------------------------------------------------

// mili's own ID: the first 12 characters of the SHA-256 of what the object was
// born from, as in macros/object_helpers.sql ("musicbrainz:<release group ID>",
// or "link:<cleaned link>")
export async function miliIdFor(bornFrom) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(bornFrom));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 12);
}

// A link cleaned the way the pipeline cleans it (normalize_url in
// macros/object_helpers.sql): without the #… and ?… tails (YouTube keeps its
// ?v=…), lowercase, without "https://www." and without a last "/"
export function normalizeUrl(link) {
  let u = String(link || "");
  u = /youtube\.com|youtu\.be/.test(u) ? u.split("#")[0] : u.split("#")[0].split("?")[0];
  return u.toLowerCase().replace(/^https?:\/\/(www\.)?/, "").replace(/\/+$/, "");
}

const STREAMING = new Set(["apple_music", "youtube_music", "tidal", "qobuz", "deezer", "spotify", "amazon_music", "pandora"]);

// where it can be heard, as in gold_site_objects
function availabilityOf(kind, listen) {
  if (kind === "mix") return "mix";
  if (!listen.length) return "nowhere";
  const bandcamp = listen.some((l) => l.platform === "bandcamp");
  const streaming = listen.some((l) => STREAMING.has(l.platform));
  return bandcamp && streaming ? "bandcamp_and_streaming" : streaming ? "streaming_only" : bandcamp ? "bandcamp_only" : "elsewhere";
}

// The artist page it belongs on: the same as a release in mili by that same
// artist alone, or "name:<cleaned name>" like the pipeline's own
function artistIdsFor(name) {
  const key = normalize(name);
  if (!key) return [];
  const same = data.index.find((o) => !o.added && o.artist_ids?.length === 1 && o._artist === key);
  return same ? same.artist_ids.slice() : [`name:${key.replace(/ /g, "-")}`];
}

// Rows from added_objects into the catalogue (only those it doesn't have:
// once the pipeline has something itself, its own version is used)
export function mergeAdded(rows) {
  for (const row of rows || []) {
    if (!row?.id || data.byId.has(row.id)) continue;
    const listen = row.listen || [];
    const bandcamp = listen.find((l) => l.platform === "bandcamp");
    const light = {
      id: row.id,
      kind: row.kind,
      title: row.title,
      artist: row.artist || null,
      artist_ids: artistIdsFor(row.artist),
      type: row.type || null,
      year: row.year || null,
      labels: [],
      cover: row.cover || null,
      genres: [],
      availability: availabilityOf(row.kind, listen),
      versions_total: 0,
      bandcamp_page: bandcamp ? (bandcamp.url.match(/^https?:\/\/([^./]+)\.bandcamp\.com/) || [])[1] || null : null,
      added: { at: row.added_at || new Date().toISOString(), found_on: row.found_on || null },
    };
    data.index.push(light);
    indexObject(light);
    data.added.set(row.id, { ...light, listen, buy: row.buy || [], versions: [], tracks: [], mix: row.mix || null });
  }
}

// What was added from outside, from Supabase: once per visit (again after a failure)
let addedLoading = null;
export function loadAdded() {
  if (!data.supabase) return Promise.resolve();
  if (!addedLoading) {
    addedLoading = (async () => {
      const { url, key } = data.supabase;
      const headers = { apikey: key };
      if (!key.startsWith("sb_publishable_")) headers.Authorization = `Bearer ${key}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      try {
        const response = await fetch(`${url}/rest/v1/added_objects?select=id,kind,title,artist,year,type,cover,listen,buy,mix,found_on,added_at&order=added_at.desc`,
          { headers, signal: controller.signal });
        if (!response.ok) throw new Error(`answered ${response.status}`);
        mergeAdded(await response.json());
      } finally {
        clearTimeout(timer);
      }
    })().catch((error) => {
      console.warn(`Added from outside: couldn't load (${error.message})`);
      addedLoading = null;          // try again next time
    });
  }
  return addedLoading;
}

// search() for what was added from outside only
function searchAdded(query) {
  const words = normalize(query).split(" ").filter(Boolean);
  if (!words.length) return [];
  return [...data.added.keys()].map((id) => data.byId.get(id))
    .filter((o) => o && words.every((w) => o._search.includes(w)));
}

// Search outside mili: asks the search-outside function at Supabase (see
// supabase/functions/search-outside), which asks MusicBrainz, Apple Music and
// Deezer. Results that are already in mili are marked with their mili ID.
// Returns { results, sources, ms } or { error }.
export async function searchOutside(query) {
  if (!data.supabase) return { error: "live search isn't set up" };
  const { url, key } = data.supabase;
  const headers = { apikey: key, "Content-Type": "application/json" };
  if (!key.startsWith("sb_publishable_")) headers.Authorization = `Bearer ${key}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(`${url}/functions/v1/search-outside`, {
      method: "POST", headers, body: JSON.stringify({ query }), signal: controller.signal,
    });
    if (!response.ok) throw new Error(`the search answered ${response.status}`);
    const answer = await response.json();
    for (const result of answer.results || []) {
      result.inMili = findInMili(result.artist, result.title);
    }
    for (const mix of answer.mixes || []) {
      mix.inMili = findInMili(mix.artist, mix.title);
    }
    return answer;
  } catch (error) {
    return { error: error.name === "AbortError" ? "it didn't answer in time" : error.message };
  } finally {
    clearTimeout(timer);
  }
}

// Find everywhere: from one Apple Music or Deezer link, the same release on the
// other platforms (through Odesli, in the same function at Supabase).
// Returns { links: [{platform, name, url}], ms } or { error }.
export async function findEverywhere(link) {
  if (!data.supabase) return { error: "live search isn't set up" };
  const { url, key } = data.supabase;
  const headers = { apikey: key, "Content-Type": "application/json" };
  if (!key.startsWith("sb_publishable_")) headers.Authorization = `Bearer ${key}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(`${url}/functions/v1/search-outside`, {
      method: "POST", headers, body: JSON.stringify({ everywhere: link }), signal: controller.signal,
    });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok && !answer.error) throw new Error(`the search answered ${response.status}`);
    return answer;
  } catch (error) {
    return { error: error.name === "AbortError" ? "it didn't answer in time" : error.message };
  } finally {
    clearTimeout(timer);
  }
}

// A mix: what a SoundCloud, Mixcloud or NTS link is (title, DJ, artwork, date,
// length, and where else it can be heard), from the same function at Supabase.
// Returns { platform, title, artist, cover, date, length, links } or { error }.
export async function lookUpMix(link) {
  if (!data.supabase) return { error: "live search isn't set up" };
  const { url, key } = data.supabase;
  const headers = { apikey: key, "Content-Type": "application/json" };
  if (!key.startsWith("sb_publishable_")) headers.Authorization = `Bearer ${key}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(`${url}/functions/v1/search-outside`, {
      method: "POST", headers, body: JSON.stringify({ mix: link }), signal: controller.signal,
    });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok && !answer.error) throw new Error(`the search answered ${response.status}`);
    return answer;
  } catch (error) {
    return { error: error.name === "AbortError" ? "it didn't answer in time" : error.message };
  } finally {
    clearTimeout(timer);
  }
}

// A mix's date and length, the way pages show them: "12 Mar 2025", "1 h 59 min"
export function mixDate(date) {
  return date ? new Date(`${date}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "";
}
export function mixLength(seconds) {
  if (!seconds) return "";
  const total = Math.round(seconds / 60);          // whole minutes first, so 1:59:40 is "2 h 0 min"
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return hours ? `${hours} h ${minutes} min` : `${minutes} min`;
}

// The mili object with this artist and title, if there is one
export function findInMili(artist, title) {
  const a = normalize(artist).replace(/^the /, "");
  const t = normalize((title || "").replace(/\s*[\(\[][^\)\]]*[\)\]]/g, "").replace(/\s+-\s+(ep|single)$/i, ""));
  if (!a || !t) return null;
  const hit = data.index.find((o) =>
    o._title.startsWith(t) && normalize(o.artist).replace(/^the /, "") === a);
  return hit ? hit.id : null;
}

// Everything by the same artist(s), the object itself left out.
export function sameArtist(obj) {
  const seen = new Map();
  for (const artistId of obj.artist_ids || []) {
    for (const other of data.byArtist.get(artistId) || []) {
      if (other.id !== obj.id) seen.set(other.id, other);
    }
  }
  return [...seen.values()];
}

// Watering: each time a listen link is opened from mili, that object gets a
// can of water, and the day is noted. Kept in this browser (localStorage);
// the garden reads it, and "in rotation" means watered in the last 30 days.
function readWater() {
  try {
    return JSON.parse(localStorage.getItem("mili.water") || "{}");
  } catch {
    return {};
  }
}

export function water(id) {
  try {
    const all = readWater();
    const before = typeof all[id] === "number" ? { cans: all[id] } : all[id] || { cans: 0 };
    all[id] = { cans: before.cans + 1, last: Date.now() };
    localStorage.setItem("mili.water", JSON.stringify(all));
  } catch {
    // private browsing or storage turned off: the link still opens
  }
}

export function cansOfWater(id) {
  const entry = readWater()[id];
  return typeof entry === "number" ? entry : entry ? entry.cans : 0;
}

export function inRotation(id, days = 30) {
  const entry = readWater()[id];
  return Boolean(entry && entry.last && Date.now() - entry.last < days * 24 * 60 * 60 * 1000);
}
