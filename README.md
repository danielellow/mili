# mili

Your interoperable music library, freestanding from any existing platform.

**Live site:** https://danielellow.github.io/mili/

mili (short for "milieu") is a music library that lives outside any single platform. Each release is one object in mili, and it points to every place the release can be heard or bought: Bandcamp, the streaming services, Discogs, SoundCloud and more. You keep your library in mili and go on listening wherever you already listen.

This repository holds the whole project: the data pipeline that builds the catalogue, the live database, and the website. It's my individual project for the Data Analyst programme at Hyper Island (DA27), December 2026.

## Why

Your music collection doesn't exist as one thing online. It's split across services that each hold a slice of it. Underneath that is a question of who holds the record of what music exists, and where. No single platform can do that well:

- **Legitimacy.** No platform can make a real claim to being the work itself rather than one place it can be found. A record of culture has to exist as a public good.
- **Persistence.** Companies are born and die with the market. They are too uncertain to keep a record that lasts for decades.
- **Interoperability.** Platforms control their data. A public record should be as open as possible, so that many different tools can be built on it.

This version is a test of that idea. The catalogue is 20 record labels I chose, and the only library in it is my own Bandcamp collection. The longer aim is a catalogue that the people who use it add to together, kept as a public good.

## What it does

### Key features

- **A catalogue** of every release on 20 record labels, my own Bandcamp collection and a set of DJ mixes: about 14,300 objects with around 80,000 listen links.
- **Release pages** with every place to listen (in your own platform order), buy links to Bandcamp and Discogs, the track list, and Bandcamp's own player where there is one.
- **Search** inside mili as you type, and outside mili (MusicBrainz, Apple Music, Deezer, Discogs and Mixcloud) when something is missing. Signed in, you can add what you find to the shared catalogue.
- **A library** with a queue, a collection and a rotation, plus notes and collages inspired by Are.na.
- **The garden and the atlas:** two ways to see a library that aren't a list. In the garden you plant releases on ground you shape, and they grow when you go back to listen. In the atlas, one release sits in the middle with rings of related releases around it.
- **A beta:** friends can try it with a guest space of their own.

## Architecture

```
Sources
  MusicBrainz · Apple Music · Deezer · Spotify · Odesli · Discogs
  SoundCloud · Mixcloud · NTS · Bandcamp (pages saved by hand)
  ↓ ingest/: 12 Python scripts, each at its source's own pace
data/raw/: every answer saved untouched, one folder per run
  ↓ dbt build
DuckDB (data/mili.duckdb)
  ├── bronze   14 models   the raw answers as rows
  ├── silver   25 models   cleaned and matched across platforms
  └── gold     27 models   finished tables: objects, links, library, labels
  ↓ export/
  ├── export_site_data.py  →  site/data/: static JSON on GitHub Pages
  └── load_supabase.py     →  Supabase (Postgres)
Supabase
  ├── catalogue tables and search (the website can only read them)
  ├── user tables with row-level security: notes, collages, gardens,
  │   rotation, library_changes, added_objects
  └── Edge Function search-outside → MusicBrainz, Apple Music, Deezer,
      Discogs, Mixcloud, Odesli
  ↕
Website (site/: HTML, CSS and JavaScript, published by GitHub Actions)
  ├── search, release pages, library, collages, notes
  └── the garden and the atlas
```

The pipeline runs localy and does the heavy work. Supabase is only the serving layer: it holds the finished tables the website needs, plus what people make on the site. Each layer is rebuilt from the one before it, so a matching mistake is fixed by changing a rule and running the build again.

## Project structure

```
mili/
  ingest/                        Python scripts that fetch from each source (steps 1–10)
  data/                          raw answers and the DuckDB file (not in git, can be fetched again)
  seeds/                         hand-kept CSV files: labels, my library, mixes, platforms
  models/
    bronze/                      raw answers as rows
    silver/                      cleaned and matched
    gold/                        finished tables, and the analysis tables (*_summary, *_coverage)
    schema.yml                   descriptions and tests
  macros/                        shared SQL: title cleaning, matching, mili IDs
  tests/                         checks across models (e.g. every seed label has works)
  export/                        export_site_data.py (JSON for the site), load_supabase.py
  supabase/
    schema.sql                   catalogue tables, search function, read-only rules
    user_data.sql                notes, collages, gardens, library, added releases
    functions/search-outside/    the Edge Function
  site/
    index.html, style.css
    js/                          app, pages, data, account, garden, atlas, plants …
    data/                        the exported JSON (index, labels, library, objects/)
    icons/                       mili's dot icons
  .github/workflows/pages.yml    publishes site/ on GitHub Pages
  dbt_project.yml, profiles.yml, requirements.txt, .env.example
```

More detail: [`site/README.md`](site/README.md) for the website, [`supabase/README.md`](supabase/README.md) for the database and the function.

## The data model

- **Object:** one musical work, like an album, an EP, a track or a DJ mix. For releases MusicBrainz knows, an object is a MusicBrainz release group (the album above all its editions).
- **Version:** a deluxe edition, a remaster or a bonus-track version stays under the same object, so a saved release isn't split in two.
- **Instance:** one place the work can be heard or bought. A work can have several on the same platform, for example both the label's and the artist's Bandcamp page.

Every object has a **mili ID**: the first 12 characters of the SHA-256 of where it came from (a MusicBrainz release group, a Bandcamp item or a link). The same release gets the same ID whether the pipeline finds it or someone adds it on the site, so releases that MusicBrainz doesn't know (Bandcamp-only records, mixes) can still exist.

Where sources disagree, mili keeps each source's answer as a **claim**, with a confidence that depends on how the match was made (`seeds/match_confidence.csv`), instead of quietly picking one.

## Running it yourself

### What you need

- Python 3.12 and a terminal (I use a conda environment called `mili`)
- A free Supabase project, if you want live search and sign-in
- Keys for the sources that need them (see below)

### Set up

```
git clone https://github.com/danielellow/mili.git
cd mili
pip install -r requirements.txt
cp .env.example .env
```

Then open `.env` and fill in your own values. `.env` is never uploaded to GitHub.

| In `.env` | What it is | Needed for |
|---|---|---|
| `MB_CONTACT` | your email or GitHub link, so MusicBrainz knows who is asking | every MusicBrainz step |
| `DISCOGS_TOKEN` | a personal access token from Discogs | step 7 |
| `ODESLI_API_KEY` | an Odesli (song.link) key, given on application | step 6 |
| `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET` | a Spotify developer app | step 3 (Spotify) |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | your Supabase project's address and publishable key | the export (live search on the site) |
| `SUPABASE_DB_URL` | the Session pooler connection string, with the database password | loading Supabase |

### Build the catalogue

Each script saves the answers untouched in `data/raw/`, and dbt reads them from there. Most scripts have a `--label "AD 93"` or `--limit 10` option for a quick test first. The long runs can take hours, so on a Mac start them with `caffeinate -i` in front.

| Step | Command | Then |
|---|---|---|
| 1 | `python ingest/musicbrainz_find_labels.py` | pick each label's ID from `data/review/label_candidates.csv` into `seeds/labels.csv` |
| 2 | `python ingest/musicbrainz_fetch_releases.py` | `dbt seed` and `dbt build` |
| 3 | `python ingest/lookup_platforms_by_barcode.py --platform deezer` (also `apple`, `spotify`) | `dbt build` |
| 4 | `python ingest/search_deezer_by_title.py` | `dbt build` |
| 5 | `python ingest/fetch_bandcamp_label_pages.py --from-folder <folder>` | `dbt build` |
| 6 | `python ingest/lookup_odesli.py` | `dbt build` |
| 7 | `python ingest/lookup_discogs.py` | `dbt build` |
| 8 | `python ingest/musicbrainz_fetch_tracks.py` and `python ingest/search_apple_by_title.py` | `dbt build`, then step 6 again for the new Apple links |
| 9 | `python ingest/read_bandcamp_collection.py --file <saved page>` | `dbt build`, then `search_apple_by_title.py --library`, `lookup_odesli.py --library` and `lookup_apple_tracks.py`, with `dbt build` after each |
| 10 | `python ingest/lookup_mixes.py` (after adding links to `seeds/mixes.csv`) | `dbt build` |

Bandcamp blocks automated visits, so for steps 5 and 9 you open the pages in your own browser and save them (File → Save Page As → "Webpage, Complete"). The scripts read the saved files.

`dbt build` also runs the tests: 140 checks across the 66 models and 9 seeds.

### Publish

```
python export/export_site_data.py     # the JSON files in site/data/
python export/load_supabase.py        # the same tables into Supabase
python site/serve.py                  # look at it on http://localhost:8000
```

Pushing a change to `site/` publishes the website on GitHub Pages. The search-outside function is deployed from the Supabase dashboard, with its own secrets there: see [`supabase/README.md`](supabase/README.md).

## What I found

The main thing I found is that music metadata exists in many forms online, each with its own kind of access: open databases kept by volunteers, public search, APIs behind quotas and applications, and pages that can only be read by hand. The same release can also look different from one place to the next.

- **A few companies decide what can be seen.** Spotify's developer mode allows five users, and my lookups ran out of quota after 525 releases. Odesli (song.link) closed its open API in July 2026, and I got access only by applying. What made the catalogue possible were the open sources: MusicBrainz, the Cover Art Archive, and Apple's and Deezer's public search.
- **Platforms don't agree on what a release is.** Singles get folded into the album they later became part of, barcodes change when a label switches distributor, about 1 in 10 releases have several versions, and about 1 in 10 release dates differ between platforms.
- **Bandcamp share by label.** Every label in the catalogue is mostly on streaming. What differs is how much is also on Bandcamp: Music From Memory (96%) and STROOM.tv (95%) have almost everything there, and XL Recordings (17%) and 4AD (20%) have the least.
- **"Nowhere" often meant "not found yet".** Releases that first looked missing turned up once I searched by name as well as by barcode, and added the labels' own Bandcamp pages and Odesli.

## Next steps

1. Test with real listeners: find a release and choose where to listen or buy it, the way they do it today and then in mili.
2. Test a decision model on the matches that stay unclear, compared with the ones I checked by hand.
3. Work out what a shared catalogue needs before it opens more widely: moderation, an edit history and clear licensing.
4. Keep building mili as a community-scale, open-source project.

## Data and responsible use

- mili only uses metadata: titles, artists, labels, dates, barcodes and links. It never stores or plays audio. Listening happens on the platforms, or in their own embedded players.
- It never gets around a platform's protections. Bandcamp pages are saved by hand in the browser, and Odesli is used with a key given on application.
- The scripts keep to each source's pace limits and introduce themselves to MusicBrainz and Discogs.
- Keys live only in `.env`. The website only has Supabase's publishable key, which can read the catalogue but not change it. What people write on the site is protected by row-level security.
- The only personal library in the data is my own. Beta testers get anonymous guest accounts.

## Credits

Data comes from [MusicBrainz](https://musicbrainz.org) and the [Cover Art Archive](https://coverartarchive.org), [Odesli](https://odesli.co) (song.link), [Discogs](https://www.discogs.com), Apple Music, Deezer and Spotify, and from Bandcamp, SoundCloud, Mixcloud and NTS pages and players.

I decided the data model, the sources and the matching rules, ran every step on my own laptop and checked the results. I collaborated with Claude on the scripts, the dbt models and tests. Claude built the website's front end, from my own design decisions, sketches and icons.

## License

There's no license yet. The code is public to read, but not yet open for reuse.
