// utils/kenyaLocations.js
import {
  getCounties,
  getSubCountiesInCounty,
  getLocalitiesInCounty,
  getWardsInCounty,
  getWardsInSubCounty,
  getAreasInCounty,
  search
} from 'kenya-locations';

export const normalizeCountyKey = (county) => (
  String(county || '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
);

// Capitalize each word segment across spaces, hyphens, and slashes while preserving apostrophes (e.g. "Kong'asis")
export const titleCaseLocation = (name) => (
  String(name || '')
    .trim()
    .replace(/(^|[\s\-\/])([a-z])/g, (_, sep, ch) => `${sep}${ch.toUpperCase()}`)
);

// Preserve familiar legacy town labels alongside official localities/sub-counties/areas
const LEGACY_TOWNS = {
  nairobi: ['Nairobi CBD', 'Westlands', 'Langata'],
  mombasa: ['Mombasa Island', 'Nyali', 'Likoni'],
  kiambu: ['Thika', 'Kiambu Town', 'Limuru', 'Kikuyu', 'Ruiru', 'Juja'],
  machakos: ['Machakos Town', 'Athi River', 'Mlolongo', 'Syokimau'],
  kajiado: ['Ongata Rongai', 'Kitengela', 'Ngong', 'Kajiado Town', 'Isinya'],
  nakuru: ['Nakuru Town', 'Naivasha', 'Gilgil', 'Molo', 'Njoro'],
  'uasin gishu': ['Eldoret', 'Eldoret CBD', 'Burnt Forest', 'Turbo'],
  kisumu: ['Kisumu City', 'Maseno', 'Ahero'],
  'trans nzoia': ['Kitale', 'Endebess'],
  nyeri: ['Nyeri Town', 'Karatina', 'Othaya'],
  meru: ['Meru Town', 'Maua'],
  bomet: ['Bomet Town', 'Sotik', 'Sotik Town', 'Mulot'],
  kericho: ['Kericho Town', 'Litein'],
  mandera: ['Mandera Town'],
  wajir: ['Wajir Town'],
  turkana: ['Lodwar']
};

// Ensure well-known town/commercial names appear under their corresponding sub-county
const SUB_COUNTY_MAJOR_TOWNS = {
  'bomet central': ['Bomet Town'],
  sotik: ['Sotik Town'],
  chepalungu: ['Mulot'],
  starehe: ['Nairobi CBD', 'Upper Hill', 'South B'],
  westlands: ['Westlands', 'Parklands', 'Runda', 'Muthaiga', 'Lavington', 'Riverside'],
  langata: ['South C', 'Karen', 'Langata'],
  'kajiado north': ['Ongata Rongai', 'Ngong', 'Kiserian'],
  'kajiado east': ['Kitengela', 'Isinya'],
  'kajiado central': ['Kajiado Town'],
  'kiambu town': ['Kiambu Town'],
  'thika town': ['Thika Town'],
  'nakuru east': ['Nakuru Town'],
  'nakuru west': ['Nakuru Town'],
  ainabkoi: ['Eldoret CBD', 'Burnt Forest'],
  kapseret: ['Eldoret CBD'],
  turbo: ['Eldoret CBD'],
  'kisumu central': ['Kisumu City'],
  mvita: ['Mombasa CBD'],
  saboti: ['Kitale'],
  kwanza: ['Kitale']
};

const dedupeSortedNames = (names = []) => {
  const seen = new Set();
  const result = [];
  for (const raw of names) {
    const clean = titleCaseLocation(raw);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
  }
  return result.sort((a, b) => a.localeCompare(b));
};

const ALL_COUNTIES = [...getCounties()].sort((a, b) => a.name.localeCompare(b.name));

// 3-level hierarchy: { [CountyName]: { [SubCountyName]: string[] /* Towns, Wards & Areas */ } }
export const KENYA_HIERARCHY = ALL_COUNTIES.reduce((acc, county) => {
  const subCounties = [...getSubCountiesInCounty(county.code)].sort((a, b) => a.name.localeCompare(b.name));
  const countyAreas = getAreasInCounty(county.code);
  const subMap = {};

  for (const sub of subCounties) {
    const subName = titleCaseLocation(sub.name);
    const subKey = normalizeCountyKey(sub.name);
    const wardNames = getWardsInSubCounty(sub.code).map((w) => w.name);
    const wardKeys = new Set(wardNames.map((w) => normalizeCountyKey(w)));

    const matchedAreas = countyAreas
      .filter((area) => {
        const locKey = normalizeCountyKey(area.locality);
        if (!locKey) return false;
        return (
          locKey === subKey ||
          subKey.startsWith(`${locKey} `) ||
          wardKeys.has(locKey)
        );
      })
      .map((area) => area.name);

    const majorAdditions = SUB_COUNTY_MAJOR_TOWNS[subKey] || [];
    const combined = [...wardNames, ...matchedAreas, ...majorAdditions];
    subMap[subName] = dedupeSortedNames(combined.length > 0 ? combined : [subName]);
  }

  acc[county.name] = subMap;
  return acc;
}, {});

export const KENYA_LOCATIONS = ALL_COUNTIES.reduce((acc, county) => {
  const localities = getLocalitiesInCounty(county.code).map((l) => l.name);
  const areas = getAreasInCounty(county.code).map((a) => a.name);
  const wards = getWardsInCounty(county.code).map((w) => w.name);
  const subCounties = getSubCountiesInCounty(county.code).map((s) => s.name);
  const legacy = LEGACY_TOWNS[normalizeCountyKey(county.name)] || [];

  acc[county.name] = dedupeSortedNames([
    ...localities,
    ...areas,
    ...wards,
    ...subCounties,
    ...legacy
  ]);
  return acc;
}, {});

export const KENYA_COUNTIES = ALL_COUNTIES.map((c) => c.name);

export const findKenyaCounty = (countyName) => {
  const target = normalizeCountyKey(countyName);
  if (!target) return null;
  return ALL_COUNTIES.find(
    (c) => normalizeCountyKey(c.name) === target || String(c.code) === String(countyName || '').trim()
  ) || null;
};

export const getKenyaCountyDetails = (countyName) => {
  const county = findKenyaCounty(countyName);
  if (!county) return null;

  return {
    code: county.code,
    name: county.name,
    subCounties: getSubCountiesInCounty(county.code).map((s) => titleCaseLocation(s.name)),
    localities: getLocalitiesInCounty(county.code).map((l) => titleCaseLocation(l.name)),
    wards: getWardsInCounty(county.code).map((w) => titleCaseLocation(w.name)),
    areas: getAreasInCounty(county.code).map((a) => titleCaseLocation(a.name)),
    subCountyTowns: KENYA_HIERARCHY[county.name] || {},
    towns: KENYA_LOCATIONS[county.name] || []
  };
};

export const searchKenyaLocations = (query, limit = 15) => {
  const clean = String(query || '').trim();
  if (!clean) return [];
  const safeLimit = Math.max(1, Math.min(Number(limit) || 15, 50));
  return search(clean).slice(0, safeLimit);
};

export const getShippingZone = (county) => {
  const zones = {
    nairobi: 'Nairobi',
    kiambu: 'Metropolitan',
    machakos: 'Metropolitan',
    kajiado: 'Metropolitan',
    mombasa: 'Major City',
    kisumu: 'Major City',
    nakuru: 'Major City',
    'uasin gishu': 'Major City'
  };

  return zones[normalizeCountyKey(county)] || 'Rest of Kenya';
};

export const calculateShippingByZone = (county) => {
  const zone = getShippingZone(county);
  const costs = {
    Nairobi: 200,
    Metropolitan: 350,
    'Major City': 450,
    'Rest of Kenya': 600
  };

  return costs[zone];
};
