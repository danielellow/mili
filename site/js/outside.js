// mili: bringing a release or mix found outside mili into it ("add to mili").
//
// The outside search (MusicBrainz, Apple Music, Deezer, Discogs, Mixcloud) and
// pasted links find things mili's catalogue doesn't have. "add to mili" makes
// one a mili object: saved in Supabase (the added_objects table, in
// supabase/user_data.sql), with mili's own ID, made the way the pipeline
// makes it (gold_objects):
//   a MusicBrainz album   from "musicbrainz:<release group ID>"
//   a mix                 from "link:<its own link, cleaned>"
//   anything else         from "link:<its link, cleaned>": Apple Music first,
//                         then Deezer, Spotify, Tidal, Discogs
// So if the pipeline brings in the same thing later, it gets the same ID, and
// the queue, collections, collages and notes stay with it.
//
// What's added is part of the catalogue for everyone. The queue, the
// collection, collages and notes on it stay each person's own.

import { data, miliIdFor, normalizeUrl, mergeAdded } from "./data.js";
import { rest, me } from "./account.js";

const FIRST_LINK = ["apple_music", "deezer", "spotify", "tidal", "discogs"];

// What a find is born from, written the way the pipeline writes it (or null)
export function bornFromFor(found) {
  const links = found.links || [];
  for (const l of links) {
    const mb = String(l.url || "").match(/musicbrainz\.org\/release-group\/([0-9a-f-]{36})/i);
    if (mb) return `musicbrainz:${mb[1].toLowerCase()}`;
  }
  if (found.kind === "mix" && found.url) return `link:${normalizeUrl(found.url)}`;
  const first = FIRST_LINK.map((p) => links.find((l) => (l.platform || l.source) === p)).find(Boolean) || links[0];
  return first?.url ? `link:${normalizeUrl(first.url)}` : null;
}

// The mili ID it has (or would have) in mili
export async function idFor(found) {
  const bornFrom = bornFromFor(found);
  return bornFrom && crypto.subtle ? miliIdFor(bornFrom) : null;
}

// The listen links and the buy menu, from the links a find came with
// ({platform or source, url}): only mili's platforms, in their usual order,
// and Bandcamp and Discogs in the buy menu
function linksFor(found) {
  const platforms = new Map(data.platforms.map((p) => [p.id, p]));
  const listen = [];
  const buy = [];
  for (const l of found.links || []) {
    const id = l.platform || l.source;
    const platform = platforms.get(id);
    if (!l.url || !platform) continue;
    if (id === "discogs") {
      if (!buy.some((b) => b.platform === "discogs")) buy.push({ platform: "discogs", name: "Discogs", url: l.url, kind: "page" });
      continue;
    }
    if (platform.listen === false || listen.some((x) => x.platform === id)) continue;
    if (found.kind !== "mix" && platform.for_releases === false) continue;
    listen.push({ platform: id, name: platform.name, url: l.url });
    if (id === "bandcamp") buy.unshift({ platform: "bandcamp", name: "Bandcamp", url: l.url, kind: "page" });
  }
  const order = (p) => platforms.get(p)?.default_order ?? 99;
  listen.sort((a, b) => order(a.platform) - order(b.platform));
  return { listen, buy };
}

// The bigger picture for the release's own page: the Cover Art Archive's 500 px,
// Apple's 600 px
const bigCover = (cover) => (cover
  ? cover.replace(/\/front-250$/, "/front-500").replace(/\/\d+x\d+bb\./, "/600x600bb.")
  : null);

// found: { kind: "release" | "mix", title, artist, year, type, cover,
//          links: [{platform or source, name, url}], url (a mix's own link),
//          mix: {date, length, uploader}, found_on: "musicbrainz, apple_music" … }
// Makes it a mili object (if it isn't one already) and gives back its mili ID.
export async function addToMili(found) {
  if (!me()) throw new Error("sign in to add to mili");
  const bornFrom = bornFromFor(found);
  if (!bornFrom) throw new Error("it has no link to make it from");
  const id = await miliIdFor(bornFrom);
  if (data.byId.has(id)) return id;
  const { listen, buy } = linksFor(found);
  const row = {
    born_from: bornFrom,
    kind: found.kind === "mix" ? "mix" : "release",
    title: String(found.title || "").slice(0, 300) || "untitled",
    artist: found.artist ? String(found.artist).slice(0, 300) : null,
    year: Number(found.year) || (found.mix?.date ? Number(String(found.mix.date).slice(0, 4)) || null : null),
    type: found.kind === "mix" ? null : found.type || null,
    cover: bigCover(found.cover),
    listen,
    buy,
    mix: found.kind === "mix" ? found.mix || null : null,
    found_on: found.found_on || null,
  };
  // if someone added it already, theirs is kept (Postgres works out the ID itself)
  await rest("added_objects?on_conflict=born_from", {
    method: "POST", body: row, prefer: "resolution=ignore-duplicates,return=minimal",
  });
  const [saved] = await rest(`added_objects?born_from=eq.${encodeURIComponent(bornFrom)}&select=id,kind,title,artist,year,type,cover,listen,buy,mix,found_on,added_at`);
  mergeAdded([saved || { ...row, id, added_at: new Date().toISOString() }]);
  return saved?.id || id;
}

// A mix found outside (Mixcloud's search, or a pasted link), the way addToMili takes it
export function mixToAdd(m, foundOn) {
  return {
    kind: "mix", title: m.title, artist: m.artist, cover: m.cover, url: m.url,
    links: m.links || [], found_on: foundOn,
    mix: { date: m.date || null, length: m.length ?? null, uploader: m.uploader || null },
  };
}
