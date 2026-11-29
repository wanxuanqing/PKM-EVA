# Database refresh - November 28, 2026

Updated from `2026-11-22-247a3868b291` to `2026-11-29-429d29362e68`. The review date is November 28 in Los Angeles; snapshot filenames use the UTC capture date, November 29.

| Coverage                                               |          Before |           After |
| ------------------------------------------------------ | --------------: | --------------: |
| Catalog forms / distinct Pokedex species               |     1,637 / 959 |     1,638 / 959 |
| GL / UL / ML top-100 recommendations                   | 100 / 100 / 100 | 100 / 100 / 100 |
| Qualifying raid forms / type roles                     |       243 / 361 |       240 / 355 |
| Useful-path Max attackers / type roles                 |         67 / 87 |         67 / 87 |
| Top-five-per-type Max attackers after A filter / roles |         60 / 72 |         60 / 72 |
| Max support forms / roles                              |         20 / 21 |         18 / 19 |
| Gym defenders                                          |              18 |              18 |

All 1,637 previous catalog IDs and all 1,608 original CSV forms are retained. Existing base stats, CP multipliers, IV calculations and recommendation cutoffs are unchanged.

## New debut form: Mega Clefable

- **[Mega Clefable](https://pokemongo.com/news/clefable-super-mega-raid-day-2026)** (`clefable_mega`) officially debuted on **November 28, 2026** during Clefable Super Mega Raid Day, so its prior deferral expired and `deferredRaidForms` is now empty.
- Added `clefable_mega` with verified Fairy/Flying types, base stats (`253 / 205 / 216`), inherited Clefable gender (`female` / `male`), temporary evolution edge (`Cleffa → Clefairy → Clefable → Clefable (Mega)`), and verified PokéAPI official artwork (`10278.png`).
- Enters Fairy-type raid recommendations at **SS tier, Type rank #2** with **Fairy Wind + Moonblast+**.

## PvP changes

PvPoke updated from `a8c817915e2978b433a38317b93dce267b64bde7` (November 20) to `797820327642f49deb8e9706492090ccac680bc7` (November 24). Open GL, UL and ML top-100 membership, ranks and recommended moves are unchanged ahead of the upcoming December 1 _Daydream Destinations_ GBL season update.

## Raid changes

Qualifying A-tier-or-better non-Normal raid coverage changed from **243 forms / 361 roles** to **240 forms / 355 roles**:

- **Entered (+1):** `Clefable (Mega)` — Fairy · SS tier · Type rank #2 (`Fairy Wind` + `Moonblast+`).
- **Left (−7 Dark-type A-tier roles moved below A tier):** `Honchkrow (Shadow)` (#23), `Incineroar` (#24), `Yveltal` (#25), `Ampharos (Mega)` (#26), `Hoopa (Unbound)` (#27), `Sharpedo (Mega)` (#28) and `Absol` (#29).
- **Notable raid move updates:**
  - `Kingambit` (Dark): `Snarl + Kowtow Cleave *` replaces `Snarl + Foul Play` (moving from Dark #20 to #9, A tier, preserving its limited/event marker).
  - `Chandelure (Mega)` (Fire): `Fire Spin + Overheat` replaces `Fire Spin + Ominous Wind+` (S tier, #5 to #6).

## Max Battles, gym defense and upcoming events

- **Max Attackers:** Unchanged at 67 useful-path forms (87 roles) and 60 top-five A-or-better forms (72 roles). Gigantamax Melmetal remains excluded pending verified exact-form GO debut evidence; Dynamax Melmetal remains supported.
- **Max Support:** GO Hub updated its Max Defenders tier list on **November 28, 2026** (`2026-11-28T12:20:07Z`), moving `Regice` and `Latias` from A tier to B tier. Qualifying support coverage is now **7 defender forms** and **12 healer forms** across **18 distinct forms** (19 roles).
- **Gym defense:** Fresh capture (`data/gym-defense-2026-11-28.json`) retains the same **18 SS/S/A forms** and tiers.
- **Upcoming December announcements:** _Gigantamax Inteleon Max Battle Day_ (December 5), _Tropical Paradise_ (December 7–9) and _Pokémon Champions Celebration Event_ (December 14–16) are upcoming and do not introduce new live forms in this snapshot.

## Sources and validation

- PvPoke pinned to `797820327642f49deb8e9706492090ccac680bc7` (November 24).
- PokeMiners checked again and remains at `8e227be44f288d34463e23bf04e9b564d3c16f79` (August 29).
- Artwork mapping now covers **229 named forms**: 222 images (including `clefable_mega` → `10278.png`) and 7 explicitly unavailable.
- Gender audit reports **1,635 source-backed forms** (including 64 temporary forms inheriting base gender) and the same 3 unverified entries (`golisopodsh`, `goodra_hisuian`, `sliggoo_hisuian`), with all evolution traversals passing.
