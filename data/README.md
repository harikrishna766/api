# India location seed data

`india-locations.json` seeds `mst_states`, `mst_districts` and `mst_citys` (loaded by `npm run migrate`).
It holds all 36 states / union territories, all LGD districts, and the towns of each district.

## Sources and licence

- **States and districts:** Local Government Directory (LGD), Ministry of Panchayati Raj, Government of India
  (lgdirectory.gov.in), via the export in https://github.com/kalyangupta12/indian-cities-data (MIT), synced 2026-09-23.
  The LGD state / district codes are kept in the `lgd_code` columns.
- **Cities (towns):** *India place → district → PIN code crosswalk*,
  https://github.com/JasonTKG/india-place-district-pin-crosswalk, data as of 2026-11-22,
  licensed CC BY 4.0. Its towns come from GeoNames (geonames.org, CC BY 4.0) joined to LGD district codes.
  Only rows of type `town` (GeoNames populated places of about 1,000 people or more) are used.
- Districts with no town in that dataset get their headquarters town, listed in `build-india-locations.js`.

Attribution required by CC BY 4.0: GeoNames, the Local Government Directory, and
which-district-india.at01.io/data/.

## Known limits

- The crosswalk estimates about 1% of towns have the wrong district, mostly where districts were split recently
  (Andhra Pradesh 2022 / 2025, Rajasthan 2023). Fix individual rows in the database or in the JSON.
- A "city" here is a town of roughly 1,000+ people, not every village.

## Refreshing

Download the two sources, then:

```bash
node data/build-india-locations.js <folder with states.json + districts.json> <crosswalk.csv> > data/india-locations.json
```

Re-running `npm run migrate` only inserts rows that are missing; it never renames or deletes existing ones.
