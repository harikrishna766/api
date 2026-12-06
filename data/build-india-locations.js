#!/usr/bin/env node
/**
 * Rebuilds data/india-locations.json (seed data for mst_states, mst_districts, mst_citys).
 * Not used at runtime; run it only to refresh the data. See data/README.md for sources.
 *
 *   node data/build-india-locations.js <lgd-dir> <crosswalk.csv> > data/india-locations.json
 *
 * <lgd-dir>      folder with states.json and districts.json from
 *                https://github.com/kalyangupta12/indian-cities-data/tree/main/data/generated
 * <crosswalk.csv> india-place-district-pin-crosswalk.csv from
 *                https://github.com/JasonTKG/india-place-district-pin-crosswalk
 */
'use strict';
const fs = require('fs');
const path = require('path');

const [lgdDir, csvPath] = process.argv.slice(2);
if (!lgdDir || !csvPath) {
  console.error('Usage: node data/build-india-locations.js <lgd-dir> <crosswalk.csv>');
  process.exit(1);
}

const readJson = (file) => JSON.parse(fs.readFileSync(path.join(lgdDir, file), 'utf8'));

const parseCsv = (text) => {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (c !== '\r') field += c;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  const header = rows.shift();
  return rows.filter((r) => r.length === header.length).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])));
};

const tidy = (name) => name.trim().replace(/\s+/g, ' ');
const stateName = (name) => tidy(name).replace(/\bAnd\b/g, 'and');

// Districts the crosswalk has no town for: their headquarters town, so every district has a city.
const DISTRICT_HQ = {
  Bichom: 'Napangphung',
  'Keyi Panyor': 'Yachuli',
  Kinnaur: 'Reckong Peo',
  'Kra Daadi': 'Jamin',
  'Lower Siang': 'Likabali',
  Meluri: 'Meluri',
  Niuland: 'Niuland',
  Noklak: 'Noklak',
  Noney: 'Noney',
  'Old Delhi': 'Old Delhi',
  'Pakke Kessang': 'Lemmi',
  Senapati: 'Senapati',
  Shamator: 'Shamator',
  'South West Khasi Hills': 'Mawkyrwat',
  Tamulpur: 'Tamulpur',
};

const states = readJson('states.json');
const districts = readJson('districts.json');
const towns = parseCsv(fs.readFileSync(csvPath, 'utf8')).filter((r) => r.type === 'town');

const districtByCode = new Map(districts.map((d) => [d.code, d]));
const lgdSpelling = new Map(); // crosswalk keeps LGD's own capitalisation ("NTR", not "Ntr")
const citiesByDistrict = new Map();
for (const t of towns) {
  const d = districtByCode.get(t.district_lgd_code);
  if (!d || d.stateCode !== t.state_lgd_code) continue;
  lgdSpelling.set(d.code, tidy(t.district));
  if (!citiesByDistrict.has(d.code)) citiesByDistrict.set(d.code, new Map());
  const name = tidy(t.place);
  citiesByDistrict.get(d.code).set(name.toLowerCase(), name);
}

const out = {
  sources: [
    'Local Government Directory (lgdirectory.gov.in) via github.com/kalyangupta12/indian-cities-data',
    'GeoNames + LGD via github.com/JasonTKG/india-place-district-pin-crosswalk (CC BY 4.0)',
  ],
  states: states
    .map((s) => ({
      lgd_code: Number(s.code),
      name: stateName(s.name),
      type: s.type === 'U' ? 'UT' : 'State',
      districts: districts
        .filter((d) => d.stateCode === s.code)
        .map((d) => {
          const name = lgdSpelling.get(d.code) ?? tidy(d.name);
          const cities = [...(citiesByDistrict.get(d.code)?.values() ?? [])];
          if (cities.length === 0 && DISTRICT_HQ[tidy(d.name)]) cities.push(DISTRICT_HQ[tidy(d.name)]);
          return { lgd_code: Number(d.code), name, cities: cities.sort((a, b) => a.localeCompare(b)) };
        })
        .sort((a, b) => a.name.localeCompare(b.name)),
    }))
    .sort((a, b) => a.name.localeCompare(b.name)),
};

const missing = out.states.flatMap((s) => s.districts.filter((d) => d.cities.length === 0).map((d) => `${d.name} (${s.name})`));
if (missing.length) console.error(`Districts without any city: ${missing.join(', ')}`);

process.stdout.write(`${JSON.stringify(out)}\n`);
