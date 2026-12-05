// client/src/utils/kenyaLocations.js
import API from '../api/api';

export const KENYA_LOCATIONS = {
    'Nairobi': ['Westlands', 'Dagoretti', 'Langata', 'Kibra', 'Ruaraka', 'Embakasi', 'Kasarani', 'Makadara', 'Kamukunji', 'Starehe'],
    'Mombasa': ['Mvita', 'Nyali', 'Changamwe', 'Jomvu', 'Likoni', 'Kisauni'],
    'Kiambu': ['Thika', 'Kiambu Town', 'Limuru', 'Kikuyu', 'Ruiru', 'Juja', 'Gatundu'],
    'Machakos': ['Machakos Town', 'Athi River', 'Mlolongo', 'Syokimau', 'Kangundo', 'Tala'],
    'Kajiado': ['Ongata Rongai', 'Kitengela', 'Ngong', 'Kajiado Town', 'Isinya'],
    'Nakuru': ['Nakuru Town', 'Naivasha', 'Gilgil', 'Molo', 'Njoro'],
    'Uasin Gishu': ['Eldoret', 'Burnt Forest', 'Turbo'],
    'Kisumu': ['Kisumu City', 'Maseno', 'Ahero'],
    'Trans Nzoia': ['Kitale', 'Endebess'],
    'Kakamega': ['Kakamega Town', 'Mumias', 'Butere'],
    'Bungoma': ['Bungoma Town', 'Webuye', 'Kimilili'],
    'Nyeri': ['Nyeri Town', 'Karatina', 'Othaya'],
    'Meru': ['Meru Town', 'Nanyuki (Meru side)', 'Maua'],
    'Laikipia': ['Nanyuki', 'Nyahururu', 'Rumuruti'],
    'Kilifi': ['Malindi', 'Kilifi Town', 'Watamu', 'Mtwapa', 'Mariakani'],
    'Kwale': ['Diani', 'Ukunda', 'Kwale Town', 'Msambweni'],
    'Taita Taveta': ['Voi', 'Wundanyi', 'Taveta', 'Mwatate'],
    'Garissa': ['Garissa Town', 'Dadaab'],
    'Wajir': ['Wajir Town'],
    'Mandera': ['Mandera Town'],
    'Marsabit': ['Marsabit Town', 'Moyale'],
    'Isiolo': ['Isiolo Town'],
    'Tharaka Nithi': ['Chuka', 'Chogoria'],
    'Embu': ['Embu Town', 'Runyenjes'],
    'Kitui': ['Kitui Town', 'Mwingi'],
    'Makueni': ['Wote', 'Mtito Andei'],
    'Nyandarua': ['Ol Kalou', 'Njabini'],
    'Kirinyaga': ['Kerugoya', 'Kutus', 'Sagana'],
    'Muranga': ['Muranga Town', 'Kenol', 'Kangema'],
    'Turkana': ['Lodwar'],
    'West Pokot': ['Kapenguria'],
    'Samburu': ['Maralal'],
    'Elgeyo Marakwet': ['Iten'],
    'Nandi': ['Kapsabet'],
    'Baringo': ['Kabarnet', 'Eldama Ravine'],
    'Kericho': ['Kericho Town', 'Litein'],
    'Bomet': ['Bomet Town', 'Sotik', 'Mulot'],
    'Narok': ['Narok Town', 'Kilgoris'],
    'Siaya': ['Siaya Town', 'Bondo'],
    'Homa Bay': ['Homa Bay Town', 'Mbita'],
    'Migori': ['Migori Town', 'Kuria'],
    'Kisii': ['Kisii Town'],
    'Nyamira': ['Nyamira Town'],
    'Vihiga': ['Mbale', 'Chavakali'],
    'Busia': ['Busia Town', 'Malaba'],
    'Tana River': ['Hola'],
    'Lamu': ['Lamu Town', 'Mpeketoni']
};

export const getShippingZone = (county) => {
    const zones = {
        'Nairobi': 'Nairobi',
        'Kiambu': 'Metropolitan',
        'Machakos': 'Metropolitan',
        'Kajiado': 'Metropolitan',
        'Mombasa': 'Major City',
        'Kisumu': 'Major City',
        'Nakuru': 'Major City',
        'Uasin Gishu': 'Major City'
    };

    return zones[county] || 'Rest of Kenya';
};

export const calculateShippingByZone = (county) => {
    const zone = getShippingZone(county);
    const costs = {
        'Nairobi': 200,
        'Metropolitan': 350,
        'Major City': 450,
        'Rest of Kenya': 600
    };

    return costs[zone];
};

export const normalizeCountyKey = (county) => (
    String(county || '')
        .toLowerCase()
        .replace(/['’]/g, '')
        .replace(/-/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
);

export const getTownsForCounty = (locationsMap, county) => {
    const source = locationsMap && typeof locationsMap === 'object' ? locationsMap : KENYA_LOCATIONS;
    if (!county) return [];
    if (Array.isArray(source[county])) return source[county];
    const targetKey = normalizeCountyKey(county);
    const matchedKey = Object.keys(source).find((k) => normalizeCountyKey(k) === targetKey);
    if (matchedKey && Array.isArray(source[matchedKey])) {
        return source[matchedKey];
    }
    return KENYA_LOCATIONS[county] || [];
};

const getCountyEntry = (mapObj, county) => {
    if (!mapObj || typeof mapObj !== 'object' || !county) return null;
    if (mapObj[county]) return mapObj[county];
    const targetKey = normalizeCountyKey(county);
    const matchedKey = Object.keys(mapObj).find((k) => normalizeCountyKey(k) === targetKey);
    return matchedKey ? mapObj[matchedKey] : null;
};

export const getSubCountiesForCounty = (hierarchy, county) => {
    const countyMap = getCountyEntry(hierarchy, county);
    if (!countyMap || typeof countyMap !== 'object') return [];
    return Object.keys(countyMap).sort((a, b) => a.localeCompare(b));
};

export const getTownsForSubCounty = (hierarchy, locationsMap, county, subCounty) => {
    if (!county) return [];
    const countyMap = getCountyEntry(hierarchy, county);
    if (countyMap && typeof countyMap === 'object' && subCounty) {
        if (Array.isArray(countyMap[subCounty])) {
            return countyMap[subCounty];
        }
        const targetSub = normalizeCountyKey(subCounty);
        const matchedSub = Object.keys(countyMap).find((k) => normalizeCountyKey(k) === targetSub);
        if (matchedSub && Array.isArray(countyMap[matchedSub])) {
            return countyMap[matchedSub];
        }
    }
    return getTownsForCounty(locationsMap, county);
};

export const getGroupedTownsForSubCounty = (hierarchy, locationsMap, county, subCounty) => {
    if (!county) return { primaryTowns: [], otherCountyTowns: [] };

    const allCountyTowns = getTownsForCounty(locationsMap, county);
    const subTowns = subCounty ? getTownsForSubCounty(hierarchy, locationsMap, county, subCounty) : allCountyTowns;

    if (!subCounty || subTowns === allCountyTowns) {
        return {
            primaryTowns: allCountyTowns,
            otherCountyTowns: []
        };
    }

    const seen = new Set(subTowns.map((t) => String(t).trim().toLowerCase()));
    const otherCountyTowns = [];
    for (const town of allCountyTowns) {
        const key = String(town || '').trim().toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        otherCountyTowns.push(town);
    }

    return {
        primaryTowns: subTowns,
        otherCountyTowns
    };
};

let cachedKenyaLocations = null;
let inFlightKenyaPromise = null;

export const fetchKenyaLocations = async () => {
    if (cachedKenyaLocations) {
        return cachedKenyaLocations;
    }
    if (inFlightKenyaPromise) {
        return inFlightKenyaPromise;
    }

    inFlightKenyaPromise = (async () => {
        try {
            const res = await API.get('/locations/kenya');
            const data = res?.data;
            if (data?.success && data?.locations && Object.keys(data.locations).length > 0) {
                const payload = {
                    counties: Array.isArray(data.counties) && data.counties.length > 0
                        ? data.counties
                        : Object.keys(data.locations).sort(),
                    locations: data.locations,
                    hierarchy: data.hierarchy && typeof data.hierarchy === 'object' ? data.hierarchy : {}
                };
                cachedKenyaLocations = payload;
                return payload;
            }
        } catch {
            // Fall back cleanly to local static dataset
        } finally {
            inFlightKenyaPromise = null;
        }
        return {
            counties: Object.keys(KENYA_LOCATIONS).sort(),
            locations: KENYA_LOCATIONS,
            hierarchy: {}
        };
    })();

    return inFlightKenyaPromise;
};
